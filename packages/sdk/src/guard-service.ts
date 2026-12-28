import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StrKey } from '@stellar/stellar-sdk';
import { STELLAR_IDENTIFIERS, type VetoGuardVerdict } from './constants.js';
import { VetoGuardClient } from './guard.js';
import { TestnetError, currentLedger, toHex } from './ledger.js';
import type { MldsaSigner } from './mldsa.js';
import {
  AUTH_TTL_LEDGERS,
  vaultPaymentDigest,
  type AccountVersion,
  type RemoteGuard,
} from './payment.js';
import { PurposeError, readPurpose } from './smart-account.js';
import type { PaymentRequiredV2 } from './x402.js';

/**
 * A guard on its own machine. The agent's machine then holds only the agent key, so whoever takes
 * it over cannot produce the co-signature that the vault contract requires.
 *
 * The guard never signs a hash it is given. It reads the amount, recipient and asset from the
 * payment it has just checked and computes the hash itself. What the owner allows the agent to buy
 * comes from the ledger, so the agent cannot claim something else.
 */

const MAX_BODY_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

export interface CoSignRequest {
  /** Key the vault expects, so that a guard with another key can say so. */
  guardPublicKey: string;
  intent: string;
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
  vault: string;
  payTo: string;
  asset: string;
  amount: string;
  label: VetoGuardVerdict;
  allowed: boolean;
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

function parseRequest(body: unknown): CoSignRequest {
  const input = (body ?? {}) as Partial<CoSignRequest>;
  const options = input.payload?.accepts;
  // More than one option would leave open which of them the guard has checked.
  if (!Array.isArray(options) || options.length !== 1) {
    throw new RequestError(400, 'The payment request must have exactly one payment option');
  }
  const { payTo, asset, amount, network } = options[0] ?? {};
  const valid =
    typeof input.intent === 'string' &&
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
  if (network !== STELLAR_IDENTIFIERS.TESTNET_NETWORK) {
    throw new RequestError(400, `This guard does not sign payments on ${String(network)}`);
  }
  return input as CoSignRequest;
}

export interface GuardServiceOptions {
  /** ML-DSA-44 key. Its commitment is what vaults are created with. */
  signer: MldsaSigner;
  guard?: Pick<VetoGuardClient, 'coSignIfSafe'>;
  /** Default: the Testnet ledger. */
  readPurpose?: typeof readPurpose;
  onDecision?: (decision: GuardDecision) => void;
}

/** HTTP server with `GET /` (the guard's public key) and `POST /cosign`. The caller starts it. */
export function createGuardService(opts: GuardServiceOptions): Server {
  const guard = opts.guard ?? new VetoGuardClient();
  const publicKey = toHex(opts.signer.getCommitment());

  const coSign = async (body: unknown): Promise<CoSignResponse> => {
    const request = parseRequest(body);
    if (request.guardPublicKey !== publicKey) {
      throw new RequestError(409, `This guard has another key: ${publicKey}`);
    }
    // A signature that stays valid for long could be collected now and used after the guard
    // has been switched off.
    const latest = await currentLedger();
    if (request.signatureExpirationLedger > latest + AUTH_TTL_LEDGERS + 5) {
      throw new RequestError(400, 'The payment would stay valid for too long');
    }
    const { payTo, asset, amount } = request.payload.accepts[0]!;
    const purpose = await (opts.readPurpose ?? readPurpose)(
      request.vault,
      request.contextRuleId ?? 0
    );
    const result = await guard.coSignIfSafe({
      intent: request.intent,
      payload: request.payload,
      purpose,
      txDigest: vaultPaymentDigest({ ...request, payTo, asset, amount }),
      signer: opts.signer,
    });
    const allowed = result.allowed && result.sigData !== undefined;
    opts.onDecision?.({ vault: request.vault, payTo, asset, amount, label: result.label, allowed });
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
        return answer(res, 200, { service: 'veto402-guard', publicKey });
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
    throw new TestnetError(`The guard at ${remote.url} does not answer, so nothing was paid`);
  }
  const body = (await res.json().catch(() => ({}))) as Partial<CoSignResponse> & { error?: string };
  if (!res.ok) {
    throw new TestnetError(`The guard refused the request: ${body.error ?? `HTTP ${res.status}`}`);
  }
  if (body.purpose) throw new PurposeError(body.purpose);
  return body.allowed && body.sigData ? new Uint8Array(Buffer.from(body.sigData, 'hex')) : null;
}
