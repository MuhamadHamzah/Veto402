/**
 * How a guard on another machine shops: it asks what a request costs, and later sends the same request
 * with the payment. It does both itself, because the agent's machine could claim that the shop sells
 * something else, or use the payment for another thing.
 *
 * The address comes from that machine, too. So the guard talks only to public servers with HTTPS.
 * Otherwise, somebody who controls the agent could reach into the network that the guard runs in.
 */
import { lookup } from 'node:dns';
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, isIPv4, type LookupFunction } from 'node:net';
import {
  canonicalizeMppAsX402,
  decodeBase64Json,
  parseWwwAuthenticatePayment,
  type MppChallenge,
  type PaymentRequiredV2,
} from './challenge.js';
import { sleep } from './ledger.js';

/** For the price, with all redirects. */
const ASK_TIMEOUT_MS = 10_000;
/** For the goods. The shop first waits for the ledger, and may then have to make them. */
const PAY_TIMEOUT_MS = 60_000;
/** How often a paid request is sent while the connection to the shop breaks. */
export const PAY_ATTEMPTS = 3;
const MAX_REDIRECTS = 3;

/** The request that an agent wants to pay for. */
export interface PaidRequest {
  url: string;
  /** Default: GET. */
  method?: string;
  contentType?: string;
  /** What the agent can read, for example `application/json`. Default: anything. */
  accept?: string;
  body?: string;
}

export interface ShopAnswer {
  /** The site that answered, for example `api.example.com`. */
  site: string;
  /** Every payment that the shop accepts on the network. Each entry has exactly one option. */
  offers: PaymentRequiredV2[];
  /** The request that it answered, after all redirects. */
  request: PaidRequest;
  /** The challenge behind the last offer, if the shop accepts MPP. */
  mpp?: MppChallenge;
}

export interface AskShopOptions {
  /** Also asks shops in a private network or without HTTPS, for example your own. */
  allowPrivate?: boolean;
}

const RESERVED = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  RESERVED.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  RESERVED.addSubnet(address, prefix, 'ipv6');
}
const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet('2000::', 3, 'ipv6');

/** Whether anybody on the internet can reach this IP address. */
export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !RESERVED.check(address);
  return GLOBAL_IPV6.check(address, 'ipv6') && !RESERVED.check(address, 'ipv6');
}

const notPublic = (host: string) =>
  new Error(`${host} is not on the public internet, so the guard does not ask it`);

/**
 * Gives the connection only public addresses, so a name cannot change after the check. Some networks
 * add a private address to every name to carry IPv6, so a name may have both.
 */
export const lookupPublic: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (err, found) => {
    if (err) return done(err, []);
    const reachable = found.filter(({ address }) => isPublicAddress(address));
    if (reachable.length === 0) return done(notPublic(host), []);
    if (options.all) return done(null, reachable);
    done(null, reachable[0]!.address, reachable[0]!.family);
  });
};

/** Sends a request to a shop. The answer comes without its body, which the caller reads or destroys. */
function send(
  { url: address, method = 'GET', contentType, accept = '*/*', body }: PaidRequest,
  { allowPrivate = false }: AskShopOptions,
  deadline: number,
  payment: Record<string, string> = {}
): Promise<IncomingMessage> {
  const url = new URL(address);
  const secure = url.protocol === 'https:';
  if (!secure && !(allowPrivate && url.protocol === 'http:')) {
    throw new Error(`The guard asks shops only over HTTPS, not at ${url.origin}`);
  }
  // No name is looked up for a bare IP address.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && isIP(host) && !isPublicAddress(host)) throw notPublic(host);
  return new Promise((resolve, reject) => {
    const sent = (secure ? httpsRequest : httpRequest)(
      url,
      {
        method,
        headers: {
          Accept: accept,
          // The answer is passed on as it is.
          'Accept-Encoding': 'identity',
          'User-Agent': 'veto402-guard',
          ...(contentType && { 'Content-Type': contentType }),
          ...(body && { 'Content-Length': Buffer.byteLength(body) }),
          ...payment,
        },
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        ...(!allowPrivate && { lookup: lookupPublic }),
      },
      resolve
    );
    sent.on('error', reject);
    // The only sign that a server switched to another protocol instead of answering.
    sent.on('close', () => reject(new Error(`${url.host} closed the connection without an answer`)));
    sent.end(body);
  });
}

function readOffers(headers: IncomingHttpHeaders, url: string, network: string) {
  const offers: PaymentRequiredV2[] = [];
  const x402 = headers['payment-required'];
  if (typeof x402 === 'string') {
    const offered = decodeBase64Json<PaymentRequiredV2>(x402);
    for (const option of Array.isArray(offered?.accepts) ? offered.accepts : []) {
      if (option?.network === network) offers.push({ ...offered, accepts: [option] });
    }
  }
  const header = headers['www-authenticate'];
  if (!header || !/^Payment\s/i.test(header)) return { offers };
  try {
    const mpp = parseWwwAuthenticatePayment(header, { allowedNetworks: [network] });
    return { offers: [...offers, canonicalizeMppAsX402(mpp, network, url)], mpp };
  } catch (err) {
    // It does not matter to an agent that pays with x402, for example on another network.
    if (offers.length === 0) throw err;
    return { offers };
  }
}

/** Whether `site` is one of the known sites, or belongs to one as api.example.com to example.com. */
export function isKnownSite(site: string, known: readonly string[]): boolean {
  const bare = (name: string) => name.replace(/^www\./, '');
  return known.some((name) => bare(site) === bare(name) || site.endsWith(`.${bare(name)}`));
}

/** What the shop at `paid.url` wants for this request on `network`, as x402 calls the network. */
export async function askShop(
  paid: PaidRequest,
  network: string,
  opts: AskShopOptions = {}
): Promise<ShopAnswer> {
  const deadline = Date.now() + ASK_TIMEOUT_MS;
  let request = paid;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const { href, host } = new URL(request.url);
    const res = await send(request, opts, deadline);
    const { statusCode: status = 0, headers } = res;
    res.destroy();
    if (status === 402) return { site: host, request, ...readOffers(headers, href, network) };
    if (status < 300 || status >= 400 || !headers.location) {
      throw new Error(`${host} answered the guard with HTTP ${status} instead of a price`);
    }
    const url = new URL(headers.location, href).href;
    const { accept } = request;
    request = status === 307 || status === 308 ? { ...request, url } : { url, accept };
  }
  throw new Error(`${new URL(request.url).host} sends the guard from one address to the next`);
}

/**
 * Sends the request again, now with its payment, to exactly the address that named the price. If the
 * connection breaks, nobody knows whether the shop has received it, so it is sent once more. That cannot
 * pay twice, because the ledger accepts the signatures only once.
 */
export async function payShop(
  request: PaidRequest,
  payment: Record<string, string>,
  opts: AskShopOptions = {}
): Promise<{ answer: IncomingMessage; attempts: number }> {
  const deadline = Date.now() + PAY_TIMEOUT_MS;
  for (let attempts = 1; ; attempts += 1) {
    try {
      return { answer: await send(request, opts, deadline, payment), attempts };
    } catch (err) {
      if (attempts === PAY_ATTEMPTS || Date.now() + attempts * 1000 >= deadline) throw err;
      await sleep(attempts * 1000);
    }
  }
}
