/**
 * Asks a shop what it charges for a request, without paying. A guard on another machine does this
 * itself, because the agent's machine could claim that the shop sells something else.
 *
 * The address comes from that machine, too. So the guard talks only to public servers with HTTPS.
 * Otherwise, somebody who controls the agent could reach into the network that the guard runs in.
 */
import { lookup } from 'node:dns';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, isIPv4, type LookupFunction } from 'node:net';
import {
  canonicalizeMppAsX402,
  decodeBase64Json,
  parseWwwAuthenticatePayment,
  type PaymentRequiredV2,
} from './challenge.js';

const TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;
const MAX_HEADER_BYTES = 64 * 1024;

/** The request that an agent wants to pay for. */
export interface PaidRequest {
  url: string;
  /** Default: GET. */
  method?: string;
  contentType?: string;
  body?: string;
}

export interface ShopAnswer {
  /** The site that answered, for example `api.example.com`. */
  site: string;
  /** Every payment that the shop accepts on the network. Each entry has exactly one option. */
  offers: PaymentRequiredV2[];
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

function readHeaders(
  url: URL,
  { method = 'GET', contentType, body }: PaidRequest,
  allowPrivate: boolean
): Promise<{ status: number; headers: IncomingHttpHeaders }> {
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
          Accept: '*/*',
          'User-Agent': 'veto402-guard',
          ...(contentType && { 'Content-Type': contentType }),
          ...(body && { 'Content-Length': Buffer.byteLength(body) }),
        },
        maxHeaderSize: MAX_HEADER_BYTES,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(!allowPrivate && { lookup: lookupPublic }),
      },
      (res) => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers });
        res.destroy();
      }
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
  const mpp = headers['www-authenticate'];
  if (mpp && /^Payment\s/i.test(mpp)) {
    try {
      const challenge = parseWwwAuthenticatePayment(mpp, { allowedNetworks: [network] });
      offers.push(canonicalizeMppAsX402(challenge, network, url));
    } catch (err) {
      // It does not matter to an agent that pays with x402, for example on another network.
      if (offers.length === 0) throw err;
    }
  }
  return offers;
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
  { allowPrivate = false }: AskShopOptions = {}
): Promise<ShopAnswer> {
  let url = new URL(paid.url);
  let request = paid;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const { status, headers } = await readHeaders(url, request, allowPrivate);
    if (status === 402) return { site: url.host, offers: readOffers(headers, url.href, network) };
    if (status < 300 || status >= 400 || !headers.location) {
      throw new Error(`${url.host} answered the guard with HTTP ${status} instead of a price`);
    }
    if (status !== 307 && status !== 308) request = { url: url.href };
    url = new URL(headers.location, url);
  }
  throw new Error(`${url.host} sends the guard from one address to the next`);
}
