import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StrKey } from '@stellar/stellar-sdk';
import type { PaymentRequiredV2 } from './challenge.js';
import type { VetoGuardVerdict } from './constants.js';
import type { EnclaveGuard } from './enclave.js';
import { VetoGuardClient, readOffer } from './guard.js';
import { LedgerError, currentLedger, toHex } from './ledger.js';
import type { MldsaSigner } from './mldsa.js';
import { networkById, type NetworkName } from './network.js';
import {
  AUTH_TTL_LEDGERS,
  vaultPaymentDigest,
  type AccountVersion,
  type RemoteGuard,
} from './payment.js';
import { askShop, isKnownSite, type PaidRequest } from './shop.js';
import { PurposeError, readPurpose } from './smart-account.js';

/**
 * A guard on its own machine. The agent's machine then holds only the agent key, so whoever takes
 * it over cannot produce the co-signature that the vault contract requires.
 *
 * The guard believes nothing that such a machine could lie about. What the shop sells and what it
 * charges comes from the shop. What the owner allows comes from the ledger. The guard never signs a
 * hash that it is given, but computes the hash of the payment that it has just checked.
 */

const MAX_BODY_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

export interface CoSignRequest {
  /** Key the vault expects, so that a guard with another key can say so. */
  guardPublicKey: string;
  intent: string;
  /** What the agent pays for. The guard sends the same request to the shop, without paying. */
  purchase: PaidRequest;
  /** The merchant's payment request, reduced to the one option that will be paid. */
  payload: PaymentRequiredV2;
  /** The vault or smart account that pays. */
  vault: string;
  nonce: string;
  signatureExpirationLedger: number;
  /** The next two are only needed for a smart account, see `VaultPaymentTerms`. */
  contextRuleId?: number;
  accountVersion?: AccountVersion;
}

export interface CoSignResponse {
  label: VetoGuardVerdict;
  allowed: boolean;
  /** What the owner allows. Present only when the purchase does not fit it. */
  purpose?: string;
  /** Hex. Present only when the payment is allowed. */
  sigData?: string;
}

export interface GuardDecision {
  network: NetworkName;
  vault: string;
  payTo: string;
  asset: string;
  amount: string;
  /** What the AI says. Missing if the guard refused before it asked the AI. */
  label?: VetoGuardVerdict;
  allowed: boolean;
  /** The site that sells it. Missing if the guard could not ask the shop. */
  site?: string;
  /** What the shop says it sells. This text comes from the shop, so escape it before you show it. */
  item?: string;
  /** What the agent's machine said that the shop sells. Present only if the shop says otherwise. */
  claimed?: string;
  /** Why the guard refused without asking the AI. */
  reason?: string;
}

/**
 * Remembers which sites sell for which payment address, for example a `Map`. Otherwise a page of an
 * attacker could describe a purchase from a shop that the owner allows.
 */
export interface ShopBook {
  get(payTo: string): readonly string[] | undefined;
  set(payTo: string, sites: readonly string[]): unknown;
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string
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
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'The payment request is too large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The request is not valid JSON');
  }
}

const isRuleId = (id: unknown) => Number.isInteger(id) && Number(id) >= 0 && Number(id) < 2 ** 32;
const isOptionalText = (value: unknown) => value === undefined || typeof value === 'string';

function parseRequest(body: unknown): CoSignRequest & { network: NetworkName } {
  const input = (body ?? {}) as Partial<CoSignRequest>;
  const options = input.payload?.accepts;
  // More than one option would leave open which of them the guard has checked.
  if (!Array.isArray(options) || options.length !== 1) {
    throw new RequestError(400, 'The payment request must have exactly one payment option');
  }
  const { purchase } = input;
  if (typeof purchase?.url !== 'string') {
    throw new RequestError(
      400,
      'This guard asks the shop itself, so it needs the address of the purchase. Update veto402-mcp or @veto402/sdk on the agent’s machine to version 0.2.0 or newer'
    );
  }
  const { payTo, asset, amount, network } = options[0] ?? {};
  const valid =
    typeof input.intent === 'string' &&
    URL.canParse(purchase.url) &&
    [purchase.method, purchase.contentType, purchase.body].every(isOptionalText) &&
    typeof input.vault === 'string' &&
    StrKey.isValidContract(input.vault) &&
    typeof input.nonce === 'string' &&
    /^\d{1,19}$/.test(input.nonce) &&
    Number.isSafeInteger(input.signatureExpirationLedger) &&
    isRuleId(input.contextRuleId ?? 0) &&
    ['0.7', '0.8'].includes(input.accountVersion ?? '0.8') &&
    typeof payTo === 'string' &&
    (StrKey.isValidEd25519PublicKey(payTo) || StrKey.isValidContract(payTo)) &&
    typeof asset === 'string' &&
    StrKey.isValidContract(asset) &&
    typeof amount === 'string' &&
    /^[1-9]\d{0,37}$/.test(amount);
  if (!valid) throw new RequestError(400, 'The request is incomplete or has an invalid value');
  const name = networkById(network);
  if (!name) {
    throw new RequestError(400, `This guard does not sign payments on ${String(network)}`);
  }
  return { ...(input as CoSignRequest), network: name };
}

export interface GuardServiceOptions {
  /** ML-DSA-44 key. Its commitment is what vaults are created with. */
  signer: MldsaSigner;
  /** Set if the guard runs in an enclave, see `openEnclave`. Rules then name its identity. */
  enclave?: EnclaveGuard;
  guard?: Pick<VetoGuardClient, 'coSignIfSafe'>;
  /** Default: from the ledger. */
  readPurpose?: typeof readPurpose;
  /** Default: in memory, so the guard forgets the shops when it stops. */
  shops?: ShopBook;
  /** Also signs for shops in a private network or without HTTPS, for example your own. */
  allowPrivateShops?: boolean;
  onDecision?: (decision: GuardDecision) => void;
}

/**
 * HTTP server with `GET /` (the guard's public key, and its proof in an enclave) and `POST /cosign`.
 * The caller starts it.
 */
export function createGuardService(opts: GuardServiceOptions): Server {
  const guard = opts.guard ?? new VetoGuardClient();
  const publicKey = opts.enclave?.identity ?? toHex(opts.signer.getCommitment());
  const shops = opts.shops ?? new Map<string, readonly string[]>();
  // Many owners can share a guard in an enclave, and no wallet may teach it something about the shops
  // of another one.
  const shopKey = (vault: string, payTo: string) => (opts.enclave ? `${vault} ${payTo}` : payTo);

  const coSign = async (body: unknown): Promise<CoSignResponse> => {
    const request = parseRequest(body);
    if (request.guardPublicKey !== publicKey) {
      throw new RequestError(409, `This guard has another key: ${publicKey}`);
    }
    // A signature that stays valid for long could be collected now and used after the guard
    // has been switched off.
    const { network, vault, intent, purchase } = request;
    const latest = await currentLedger(network);
    if (request.signatureExpirationLedger > latest + AUTH_TTL_LEDGERS + 5) {
      throw new RequestError(400, 'The payment would stay valid for too long');
    }
    const { payTo, asset, amount, network: networkId } = request.payload.accepts[0]!;
    const payment = { network, vault, payTo, asset, amount };
    const refuse = (reason: string, site?: string): never => {
      opts.onDecision?.({ ...payment, allowed: false, site, reason });
      throw new RequestError(409, reason);
    };
    const [{ site, offers }, purpose] = await Promise.all([
      askShop(purchase, networkId, { allowPrivate: opts.allowPrivateShops }).catch(
        ({ message, code }: NodeJS.ErrnoException) =>
          refuse(`The guard could not ask the shop: ${message || code}`)
      ),
      (opts.readPurpose ?? readPurpose)(vault, request.contextRuleId ?? 0, network),
    ]);
    const known = shops.get(shopKey(vault, payTo));
    if (known && !isKnownSite(site, known)) {
      refuse(`${payTo} belongs to ${known.join(' and ')}, but this purchase is from ${site}`, site);
    }
    const offer = offers.find(
      ({ accepts: [option] }) =>
        option!.payTo === payTo && option!.asset === asset && option!.amount === amount
    );
    if (!offer) {
      return refuse(`${site} does not ask for this payment. If its price has just changed, try again`, site);
    }
    const result = await guard.coSignIfSafe({
      intent,
      payload: offer,
      purpose,
      txDigest: vaultPaymentDigest({ ...request, payTo, asset, amount }),
      signer: opts.signer,
    });
    const allowed = result.allowed && result.sigData !== undefined;
    if (allowed && !known) shops.set(shopKey(vault, payTo), [site]);
    const item = readOffer(offer).description;
    const claimed = readOffer(request.payload).description;
    // The text for an MPP charge has a number that is new every time.
    const lied = claimed !== item && offer.accepts[0]!.scheme === 'exact';
    opts.onDecision?.({
      ...payment,
      label: result.label,
      allowed,
      site,
      item,
      ...(lied && { claimed }),
    });
    return {
      label: result.label,
      allowed,
      ...(result.label === 'OFF_PURPOSE' ? { purpose } : {}),
      ...(allowed ? { sigData: toHex(result.sigData!) } : {}),
    };
  };

  const answer = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  return createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && path === '/') {
        const { proof, program } = opts.enclave ?? {};
        // Owners check a guard in an enclave in their browser.
        if (opts.enclave) res.setHeader('Access-Control-Allow-Origin', '*');
        return answer(res, 200, { service: 'veto402-guard', publicKey, proof, program });
      }
      if (req.method !== 'POST' || path !== '/cosign') throw new RequestError(404, 'Not found');
      return answer(res, 200, await coSign(await readJson(req)));
    })().catch((err: unknown) => {
      const status = err instanceof RequestError ? err.status : 500;
      answer(res, status, { error: err instanceof Error ? err.message : String(err) });
    });
  });
}

/**
 * Asks a remote guard for its co-signature. Returns null if it finds an attack. Throws if it is down,
 * or a `PurposeError` if the owner allows other purchases.
 */
export async function requestCoSignature(
  remote: RemoteGuard,
  request: Omit<CoSignRequest, 'guardPublicKey'>
): Promise<Uint8Array | null> {
  let res: Response;
  try {
    res = await fetch(new URL('cosign', `${remote.url.replace(/\/+$/, '')}/`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, guardPublicKey: remote.publicKey }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new LedgerError(`The guard at ${remote.url} does not answer, so nothing was paid`);
  }
  const body = (await res.json().catch(() => ({}))) as Partial<CoSignResponse> & { error?: string };
  if (!res.ok) {
    throw new LedgerError(`The guard refused the request: ${body.error ?? `HTTP ${res.status}`}`);
  }
  if (body.purpose) throw new PurposeError(body.purpose);
  return body.allowed && body.sigData ? new Uint8Array(Buffer.from(body.sigData, 'hex')) : null;
}
