import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import { Account, Keypair, StrKey, xdr } from '@stellar/stellar-sdk';
import {
  decodeBase64Json,
  encodeBase64Json,
  mppPayment,
  x402Payment,
  type PaymentRequiredV2,
} from './challenge.js';
import { DOMAIN_CONTEXTS, type VetoGuardVerdict } from './constants.js';
import type { EnclaveGuard } from './enclave.js';
import { VetoGuardClient, type CheckRiskInput, type CheckRiskResult } from './guard.js';
import {
  LedgerError,
  currentLedger,
  expiringEntries,
  fromHex,
  isCheap,
  server,
  simulateTx,
  sleep,
  toHex,
} from './ledger.js';
import type { MldsaSigner } from './mldsa.js';
import { NETWORKS, type NetworkName } from './network.js';
import {
  AUTH_TTL_LEDGERS,
  NOBODY,
  StorageError,
  guardSigner,
  paymentCall,
  sha256,
  signatureOf,
  signedCallOp,
  vaultPaymentDigest,
  type AgentOrder,
  type RemoteGuard,
  type RuleSigner,
  type VaultPaymentTerms,
} from './payment.js';
import { purposeOf, readOffer } from './purpose.js';
import { BusyError, FairQueue, RateLimit, type QueueLimits } from './queue.js';
import { askShop, isKnownSite, payShop, type PaidRequest } from './shop.js';
import { PurposeError, readRule, type AccountRule } from './smart-account.js';

/**
 * A guard on its own machine, which buys for the agent. The agent's machine only says what it wants and
 * signs as the agent. So whoever takes that machine over never gets the guard's signature, and cannot
 * use a payment for something else than the guard has checked.
 *
 * The guard believes nothing that such a machine could lie about. What the shop sells and what it
 * charges comes from the shop. What the owner allows comes from the ledger. The guard computes itself
 * what it signs, and sends the payment to nobody but the shop.
 */

const MAX_BODY_BYTES = 128 * 1024;
const MAX_REPLY_BYTES = 8 * 1024 * 1024;
/** Together with the largest request, this fits into the memory of a small machine. */
const MAX_CONNECTIONS = 2_000;
/** Longer than a purchase takes: the shop has a minute, and the guard may have to wait before it. */
const AGENT_PATIENCE_MS = 120_000;

/** What one wallet may do. Wallets on Testnet are free, so there can be many of them. */
const PER_WALLET = { atOnce: 4, perMinute: 30 };
/** Purchases of all wallets on a network that the guard handles at the same time, and that may wait. */
const PER_NETWORK = { slots: 400, waiting: 400 };
/** A wallet that was changed some seconds ago may not have reached every server of the network. */
const RULE_ATTEMPTS = 4;
/** Answers of the AI that the guard remembers. */
const MAX_VERDICTS = 1_000;
/** The AI reads about this many characters in a millisecond. */
const READS_PER_MS = 25;

/** How the shop has answered. Its body follows as it is. */
const REPLY_HEADER = 'Veto402-Reply';
const PASSED_HEADERS = [
  'content-type',
  'location',
  'payment-receipt',
  'payment-required',
  'payment-response',
  'www-authenticate',
];

/** What the agent's machine asks the guard to buy. */
export interface BuyRequest extends AgentOrder {
  /** Key that the wallet expects, so that a guard with another key can say so. */
  guardPublicKey: string;
  intent: string;
  /** What the shop gets, first without the payment and then with it. */
  purchase: PaidRequest;
  /** What the agent's machine says that the shop sells. The guard only notes it if that is wrong. */
  item?: string;
}

export interface GuardDecision {
  network: NetworkName;
  vault: string;
  payTo: string;
  asset: string;
  amount: string;
  /** What the AI says. Missing if the guard refused before it asked the AI. */
  label?: VetoGuardVerdict;
  /** Whether the guard buys it. */
  allowed: boolean;
  /** The site that sells it. Missing if the guard could not ask the shop. */
  site?: string;
  /** What the shop says it sells. This text comes from the shop, so escape it before you show it. */
  item?: string;
  /** What the agent's machine said that the shop sells. Present only if the shop says otherwise. */
  claimed?: string;
  /** Why the guard or the contract refused, unless it was the AI. */
  reason?: string;
}

/**
 * Remembers which sites sell for which payment address, for example a `Map`. Otherwise a page of an
 * attacker could describe a purchase from a shop that the owner allows. The guard needs it only for
 * shops whose site is not on the ledger.
 */
export interface ShopBook {
  get(payTo: string): readonly string[] | undefined;
  set(payTo: string, sites: readonly string[]): unknown;
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** What the agent's machine needs to go on. */
    readonly details: object = {}
  ) {
    super(message);
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  // Web pages cannot send this content type to another site without permission, which the
  // guard never gives.
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    throw new RequestError(415, 'Send the request as application/json');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'The request is too large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The request is not valid JSON');
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown) => value === undefined || isText(value);
const isRuleId = (id: unknown) => Number.isInteger(id) && Number(id) >= 0 && Number(id) < 2 ** 32;

type Terms = VaultPaymentTerms & { network: NetworkName };
type Order = BuyRequest & { terms: Terms };

function parseRequest(body: unknown): Order {
  const input = Object(body) as Partial<BuyRequest>;
  const { url, method, contentType, accept, body: content } = Object(input.purchase) as Partial<PaidRequest>;
  const terms = Object(input.terms) as Partial<VaultPaymentTerms>;
  const { payTo, asset, amount, vault, nonce, contextRuleId, accountVersion = '0.8' } = terms;
  const { network } = terms;
  if (!isText(network) || !Object.hasOwn(NETWORKS, network)) {
    throw new RequestError(400, `This guard does not buy on ${String(network)}`);
  }
  const valid =
    isText(input.intent) &&
    isOptionalText(input.item) &&
    isText(input.agentSignature) &&
    /^[0-9a-f]{128}$/.test(input.agentSignature) &&
    isText(url) &&
    URL.canParse(url) &&
    [method, contentType, accept, content].every(isOptionalText) &&
    isText(vault) &&
    StrKey.isValidContract(vault) &&
    isText(nonce) &&
    /^\d{1,19}$/.test(nonce) &&
    Number.isSafeInteger(terms.signatureExpirationLedger) &&
    (contextRuleId === undefined || isRuleId(contextRuleId)) &&
    ['0.7', '0.8'].includes(accountVersion) &&
    isText(payTo) &&
    (StrKey.isValidEd25519PublicKey(payTo) || StrKey.isValidContract(payTo)) &&
    isText(asset) &&
    StrKey.isValidContract(asset) &&
    isText(amount) &&
    /^[1-9]\d{0,37}$/.test(amount);
  if (!valid) throw new RequestError(400, 'The request is incomplete or has an invalid value');
  return input as Order;
}

/** The G... address behind a signer that has an ordinary Stellar key. */
function stellarAddress({ address, key }: RuleSigner, network: NetworkName): string | undefined {
  if (key === undefined) return StrKey.isValidEd25519PublicKey(address) ? address : undefined;
  if (address !== NETWORKS[network].ed25519VerifierId) return undefined;
  return StrKey.encodeEd25519PublicKey(fromHex(key));
}

export interface GuardServiceOptions {
  /** ML-DSA-44 key. Its commitment is what vaults are created with. */
  signer: MldsaSigner;
  /** Set if the guard runs in an enclave, see `openEnclave`. Rules then name its identity. */
  enclave?: EnclaveGuard;
  guard?: Pick<VetoGuardClient, 'checkRisk'>;
  /** Default: in memory, so the guard forgets the shops when it stops. */
  shops?: ShopBook;
  /** Also buys from shops in a private network or without HTTPS, for example your own. */
  allowPrivateShops?: boolean;
  onDecision?: (decision: GuardDecision) => void;
}

/**
 * HTTP server with `GET /` (the guard's public key, and its proof in an enclave) and `POST /buy`. The
 * caller starts it.
 */
export function createGuardService(opts: GuardServiceOptions): Server {
  const guard = opts.guard ?? new VetoGuardClient();
  const publicKey = opts.enclave?.identity ?? toHex(opts.signer.getCommitment());
  const shopOptions = { allowPrivate: opts.allowPrivateShops };
  const shops = opts.shops ?? new Map<string, readonly string[]>();
  // Many owners can share a guard in an enclave, and no wallet may teach it something about the shops
  // of another one.
  const shopKey = (vault: string, payTo: string) => (opts.enclave ? `${vault} ${payTo}` : payTo);

  // Whoever sends a lot must not keep the others waiting. The networks have queues of their own, because
  // a wallet on Mainnet costs money and one on Testnet does not.
  const perNetwork = (limits: QueueLimits): Record<NetworkName, FairQueue> => ({
    testnet: new FairQueue(limits),
    mainnet: new FairQueue(limits),
  });
  const queues = perNetwork({ ...PER_NETWORK, perCaller: PER_WALLET.atOnce });
  const limit = new RateLimit(PER_WALLET.perMinute);
  // The AI uses a whole core, so two checks at once would only take twice as long.
  const questions = perNetwork({ slots: 1 });
  const core = new FairQueue({ slots: 1 });
  const verdicts = new Map<string, CheckRiskResult>();
  const judge = async (check: CheckRiskInput, { network, vault }: Terms, waits: () => boolean) => {
    // The same question has the same answer. Visitors of a demo all ask the same ones.
    const text = JSON.stringify([check.intent, check.payload, check.purpose]);
    const question = toHex(sha256(text));
    const ask = async () => {
      const known = verdicts.get(question);
      if (known) return known;
      if (!waits()) throw new Error('The agent has hung up');
      const verdict = await core.run(network, () => guard.checkRisk(check));
      verdicts.set(question, verdict);
      const [oldest] = verdicts.keys();
      if (verdicts.size > MAX_VERDICTS) verdicts.delete(oldest!);
      return verdict;
    };
    const known = verdicts.get(question);
    return known ?? questions[network].run(vault, ask, text.length / READS_PER_MS);
  };

  const ownSigner = (network: NetworkName): RuleSigner => ({
    address: guardSigner(publicKey, network).verifierId,
    key: publicKey,
  });

  /** The rule that lets this agent pay together with this guard. Nobody else is served. */
  const findRule = async ({ vault, contextRuleId, network }: Terms): Promise<AccountRule> => {
    for (let attempt = 0; attempt < RULE_ATTEMPTS; attempt += 1) {
      if (attempt > 0) await sleep(1000);
      const rule = await readRule(vault, contextRuleId, network);
      if (rule) return rule;
    }
    throw new RequestError(403, `${vault} has no such rule on ${NETWORKS[network].title}`);
  };

  /** The agent's own signer, if the payment has its signature and needs only one more: the guard's. */
  const findAgent = ({ signers }: AccountRule, { terms, agentSignature }: Order) => {
    const own = ownSigner(terms.network);
    const others = signers.filter(({ address, key }) => address !== own.address || key !== own.key);
    const [agent] = others;
    const address = agent && stellarAddress(agent, terms.network);
    const isPair = signers.length === 2 && others.length === 1;
    if (!isPair || !agent || !address) {
      throw new RequestError(403, 'The rule of this wallet does not name the agent and this guard');
    }
    const digest = vaultPaymentDigest(terms);
    if (!Keypair.fromPublicKey(address).verify(digest, fromHex(agentSignature))) {
      throw new RequestError(403, 'The agent has not signed this payment');
    }
    return { agent, address, digest };
  };

  /**
   * Checks a purchase and signs it. Returns the request to the shop, and the header that pays for it.
   * `waits` says whether anybody still wants to have it.
   */
  const sign = async (
    { terms, agentSignature, intent, purchase, item: said }: Order,
    { limits: allowed }: AccountRule,
    { agent, address, digest }: ReturnType<typeof findAgent>,
    waits: () => boolean
  ) => {
    const { network, vault, payTo, asset, amount } = terms;
    const decision: GuardDecision = { network, vault, payTo, asset, amount, allowed: false };
    const refuse = (reason: string): never => {
      opts.onDecision?.({ ...decision, reason });
      throw new RequestError(409, reason);
    };
    const { site, offers, request, mpp } = await askShop(
      purchase,
      NETWORKS[network].id,
      shopOptions
    ).catch(({ message, code }: NodeJS.ErrnoException) =>
      refuse(`The guard could not ask the shop: ${message || code}`)
    );
    decision.site = site;
    const own = allowed?.sites?.[payTo];
    const known = own === undefined ? shops.get(shopKey(vault, payTo)) : [own];
    if (known && !isKnownSite(site, known)) {
      refuse(`${payTo} belongs to ${known.join(' and ')}, but this purchase is from ${site}`);
    }
    const offer = offers.find(
      ({ accepts: [option] }) =>
        option!.payTo === payTo && option!.asset === asset && option!.amount === amount
    );
    if (!offer) {
      return refuse(`${site} does not ask for this payment. If its price has just changed, try again`);
    }
    const challenge = offer === offers.at(-1) ? mpp : undefined;
    const paysFee = challenge
      ? challenge.request.methodDetails?.feePayer
      : offer.accepts[0]!.extra?.areFeesSponsored;
    if (paysFee !== true) {
      return refuse(`${site} does not pay the network fee, so only a guard on the agent's machine can buy there`);
    }

    const { description, path } = readOffer(offer);
    decision.item = description;
    // The text for an MPP charge has a number that is new every time.
    if (!challenge && said !== undefined && said !== description) decision.claimed = said;
    const purpose = purposeOf(allowed, site, offer);
    const risk = await judge({ intent, payload: offer, purpose }, terms, waits);
    decision.label = risk.label;
    if (!risk.allowed) {
      opts.onDecision?.(decision);
      const { label } = risk;
      throw new RequestError(403, `The AI guard says ${label}`, { label, purpose, site, path, description });
    }

    const signers = [
      signatureOf(agent, fromHex(agentSignature)),
      signatureOf(ownSigner(network), opts.signer.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK)),
    ];
    const source = new Account(challenge ? NOBODY : address, '0');
    const operation = signedCallOp(paymentCall(terms), signers);
    const tx = await simulateTx(server(network), source, operation, true).catch((err: Error) => {
      opts.onDecision?.({ ...decision, reason: err.message });
      throw err;
    });
    if (!isCheap(tx)) throw new StorageError(expiringEntries(tx));
    if (!known) shops.set(shopKey(vault, payTo), [site]);
    opts.onDecision?.({ ...decision, allowed: true });
    const payment: Record<string, string> = challenge
      ? { Authorization: mppPayment(challenge, tx.toXDR(), NETWORKS[network].id, vault) }
      : { 'PAYMENT-SIGNATURE': x402Payment(offer, tx.toXDR(), vault) };
    return { request, payment };
  };

  const buy = async (body: unknown, res: ServerResponse): Promise<void> => {
    const order = parseRequest(body);
    if (order.guardPublicKey !== publicKey) {
      throw new RequestError(409, `This guard has another key: ${publicKey}`);
    }
    const { terms } = order;
    const { network, vault } = terms;
    const [latest, rule] = await Promise.all([currentLedger(network), findRule(terms)]);
    // A payment that stays valid for long could be made now and used after the guard is switched off.
    if (terms.signatureExpirationLedger > latest + AUTH_TTL_LEDGERS + 5) {
      throw new RequestError(400, 'The payment would stay valid for too long');
    }
    const agent = findAgent(rule, order);
    limit.take(`${network} ${vault}`);
    const waits = () => !res.destroyed;
    const work = () => sign(order, rule, agent, waits);
    const { request, payment } = await queues[network].run(vault, work);
    // Nobody would get the goods.
    if (!waits()) return;

    const { host } = new URL(request.url);
    const lost = (why: string) =>
      new RequestError(502, `The connection to ${host} broke while paying: ${why}`, { mayBePaid: true });
    const { answer, attempts } = await payShop(request, payment, shopOptions).catch((err: Error) => {
      throw lost(err.message);
    });
    const { statusCode: status = 0, headers } = answer;
    if (status < 200 || status > 599) throw lost(`HTTP ${status}`);
    const passed = PASSED_HEADERS.flatMap((name) => (headers[name] ? [[name, String(headers[name])]] : []));
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      [REPLY_HEADER]: encodeBase64Json({ status, headers: Object.fromEntries(passed), attempts }),
    });
    let size = 0;
    answer.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REPLY_BYTES) answer.destroy(new Error('The answer of the shop is too large'));
    });
    pipeline(answer, res, () => undefined);
  };

  const answer = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const service = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 5_000 },
    (req, res) => {
      void (async () => {
        const path = (req.url ?? '/').split('?')[0];
        if (req.method === 'GET' && path === '/') {
          const { proof, program } = opts.enclave ?? {};
          // Owners check a guard in an enclave in their browser.
          if (opts.enclave) res.setHeader('Access-Control-Allow-Origin', '*');
          return answer(res, 200, { service: 'veto402-guard', publicKey, proof, program });
        }
        if (req.method === 'POST' && path === '/cosign') {
          throw new RequestError(
            410,
            'This guard buys by itself and gives its signature to nobody. Update veto402-mcp or @veto402/sdk on the agent’s machine to version 0.4.0 or newer'
          );
        }
        if (req.method !== 'POST' || path !== '/buy') throw new RequestError(404, 'Not found');
        return buy(await readJson(req), res);
      })().catch((err: unknown) => {
        // Whoever is refused should not hold on to one of the connections.
        res.setHeader('Connection', 'close');
        const error = err instanceof Error ? err.message : String(err);
        if (err instanceof RequestError) return answer(res, err.status, { error, ...err.details });
        if (err instanceof BusyError) return answer(res, 429, { error });
        if (err instanceof StorageError) {
          return answer(res, 409, { error, renew: err.entries.map((key) => key.toXDR('base64')) });
        }
        const { contractCode } = err instanceof LedgerError ? err : {};
        return answer(res, contractCode ? 409 : 500, { error, contractCode });
      });
    }
  );
  service.maxConnections = MAX_CONNECTIONS;
  return service;
}

/** Nobody knows whether the payment has reached the shop. Only the ledger can tell. */
export class AnswerLostError extends LedgerError {}

/** Errors of a connection that was never there. */
const NOT_CONNECTED = [
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'UND_ERR_CONNECT_TIMEOUT',
];

interface Refusal {
  error?: string;
  contractCode?: number;
  renew?: string[];
  mayBePaid?: boolean;
  label?: VetoGuardVerdict;
  purpose?: string;
  site?: string;
  path?: string;
  description?: string;
}

function refusalOf(status: number, body: Refusal, { url }: RemoteGuard, terms: VaultPaymentTerms): Error {
  const { error = `HTTP ${status}`, contractCode, label, purpose, site, path, description: item } = body;
  if (body.renew) {
    return new StorageError(body.renew.map((key) => xdr.LedgerKey.fromXDR(key, 'base64')));
  }
  if (body.mayBePaid) return new AnswerLostError(error);
  if (contractCode) return new LedgerError(error, contractCode);
  if (purpose !== undefined && (label === 'OFF_PURPOSE' || label === 'UNSURE')) {
    const err = new PurposeError(purpose, label === 'UNSURE');
    const { payTo, asset, amount } = terms;
    err.payment = { payTo, asset, amount, site, path, item };
    return err;
  }
  if (label) return new Error(`Blocked by VetoGuard (${label}): the guard at ${url} does not buy this`);
  if (status === 404) {
    return new LedgerError(`The guard at ${url} is too old. Update veto402-mcp on its machine to version 0.4.0 or newer`);
  }
  return new LedgerError(`The guard refused the request: ${error}`);
}

/**
 * Lets a guard on another machine buy. Returns what the shop has answered, and how often the guard had
 * to ask for it. Throws if the guard refuses: a `PurposeError` if the owner allows other purchases.
 */
export async function buyThroughGuard(
  remote: RemoteGuard,
  request: Omit<BuyRequest, 'guardPublicKey'>
): Promise<{ res: Response; attempts: number }> {
  let res: Response;
  try {
    res = await fetch(new URL('buy', `${remote.url.replace(/\/+$/, '')}/`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, guardPublicKey: remote.publicKey }),
      signal: AbortSignal.timeout(AGENT_PATIENCE_MS),
    });
  } catch (err) {
    const { code } = Object((err as Error).cause) as { code?: string };
    if (code && NOT_CONNECTED.includes(code)) {
      throw new LedgerError(`The guard at ${remote.url} does not answer, so nothing was paid`);
    }
    throw new AnswerLostError(`The connection to the guard at ${remote.url} broke while it was buying`);
  }
  const reply = res.headers.get(REPLY_HEADER);
  if (!reply) {
    const body = (await res.json().catch(() => ({}))) as Refusal;
    throw refusalOf(res.status, body, remote, request.terms);
  }
  const { status, headers, attempts } = decodeBase64Json<{
    status: number;
    headers: Record<string, string>;
    attempts: number;
  }>(reply);
  const isEmpty = [204, 205, 304].includes(status);
  return { res: new Response(isEmpty ? null : res.body, { status, headers }), attempts };
}
