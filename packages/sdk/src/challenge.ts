/**
 * What a shop asks for before it answers a request: the payment challenges of x402 and MPP, and the
 * headers that go with them.
 */
import { STELLAR_IDENTIFIERS } from './constants.js';
import { NETWORKS, assetName, networkById } from './network.js';

export interface X402AcceptOption {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequiredV2 {
  x402Version: number;
  error?: string;
  resource?: {
    url?: string;
    description?: string;
    mimeType?: string;
    [key: string]: unknown;
  };
  accepts: X402AcceptOption[];
}

export interface SettlementResponseV2 {
  success: boolean;
  transaction: string;
  network: string;
  /** Optional in the x402 specification. */
  payer?: string;
  errorReason?: string;
  /** True when the merchant only checked the envelope and broadcast nothing. */
  simulated?: boolean;
}

export interface MppRequestPayload {
  amount: string;
  currency: string;
  recipient: string;
  methodDetails?: {
    network?: string;
    feePayer?: boolean;
  };
}

export interface MppChallenge {
  id: string;
  realm: string;
  method: string;
  intent: string;
  requestRaw: string;
  request: MppRequestPayload;
  expires?: string;
}

export function encodeBase64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

export function decodeBase64Json<T = unknown>(headerVal: string): T {
  const trimmed = headerVal.trim();
  if (
    !trimmed ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) ||
    trimmed.length % 4 !== 0
  ) {
    throw new Error('Invalid Base64 JSON header encoding');
  }
  const jsonStr = Buffer.from(trimmed, 'base64').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export function encodeBase64UrlNoPad(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function decodeBase64UrlNoPad<T = unknown>(b64u: string): T {
  const trimmed = b64u.trim();
  if (
    !trimmed ||
    /[=+/]/.test(trimmed) ||
    !/^[A-Za-z0-9_-]+$/.test(trimmed)
  ) {
    throw new Error('Invalid unpadded Base64url string');
  }
  const jsonStr = Buffer.from(trimmed, 'base64url').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export function parsePaymentRequired(
  headerVal: string,
  opts?: {
    allowedNetworks?: string[];
    maxAmountStroops?: bigint | number | string;
  }
): PaymentRequiredV2 {
  const parsed = decodeBase64Json<PaymentRequiredV2>(headerVal);
  if (parsed.x402Version !== 2) {
    throw new Error(
      `Unsupported x402Version: ${String(parsed.x402Version)} (expected 2)`
    );
  }
  if (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) {
    throw new Error('x402 PAYMENT-REQUIRED missing non-empty accepts array');
  }
  const first = parsed.accepts[0]!;
  if (first.scheme !== 'exact') {
    throw new Error(`Unsupported x402 scheme: ${String(first.scheme)}`);
  }
  const allowedNetworks = opts?.allowedNetworks ?? [
    STELLAR_IDENTIFIERS.TESTNET_NETWORK,
  ];
  if (!allowedNetworks.includes(first.network)) {
    throw new Error(
      `Unsupported x402 network: ${String(first.network)} (allowed: ${allowedNetworks.join(', ')})`
    );
  }
  if (
    typeof first.amount !== 'string' ||
    !/^[0-9]+$/.test(first.amount.trim())
  ) {
    throw new Error(`Invalid x402 amount: ${String(first.amount)}`);
  }
  const amountBig = BigInt(first.amount.trim());
  if (opts?.maxAmountStroops !== undefined) {
    const cap = BigInt(opts.maxAmountStroops);
    if (amountBig > cap) {
      throw new Error(
        `x402 amount ${amountBig} exceeds client safety cap ${cap}`
      );
    }
  }
  return parsed;
}

export function parsePaymentResponse(headerVal: string): SettlementResponseV2 {
  const parsed = decodeBase64Json<SettlementResponseV2>(headerVal);
  if (typeof parsed.success !== 'boolean') {
    throw new Error('PAYMENT-RESPONSE missing boolean success field');
  }
  if (
    typeof parsed.transaction !== 'string' ||
    typeof parsed.network !== 'string'
  ) {
    throw new Error('PAYMENT-RESPONSE missing transaction or network');
  }
  return parsed;
}

export function parseWwwAuthenticatePayment(
  headerVal: string,
  opts?: {
    allowedNetworks?: string[];
    maxAmountStroops?: bigint | number | string;
  }
): MppChallenge {
  const trimmed = headerVal.trim();
  if (!/^Payment\s+/i.test(trimmed)) {
    throw new Error('WWW-Authenticate header must begin with "Payment "');
  }
  const paramStr = trimmed.replace(/^Payment\s+/i, '');
  const params: Record<string, string> = {};
  // The first part keeps a long word from being read again from each of its letters.
  const re = /(?<![a-zA-Z0-9_-])([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(paramStr)) !== null) {
    params[match[1]!] = match[2]!;
  }

  for (const required of ['id', 'realm', 'method', 'intent', 'request']) {
    if (!params[required]) {
      throw new Error(
        `MPP WWW-Authenticate missing required parameter "${required}"`
      );
    }
  }
  if (params.method !== 'stellar') {
    throw new Error(
      `Unsupported MPP method "${params.method}" (expected "stellar")`
    );
  }
  if (params.expires) {
    const expMs = Date.parse(params.expires);
    if (Number.isNaN(expMs) || expMs <= Date.now()) {
      throw new Error(
        `MPP challenge expired or invalid expires timestamp: "${params.expires}"`
      );
    }
  }
  const request = decodeBase64UrlNoPad<MppRequestPayload>(params.request!);
  const allowedNetworks = opts?.allowedNetworks ?? [
    STELLAR_IDENTIFIERS.TESTNET_NETWORK,
  ];
  const reqNetwork = request.methodDetails?.network;
  if (reqNetwork && !allowedNetworks.includes(reqNetwork)) {
    throw new Error(
      `Unsupported MPP network "${reqNetwork}" (allowed: ${allowedNetworks.join(', ')})`
    );
  }
  if (
    opts?.maxAmountStroops !== undefined &&
    typeof request.amount === 'string' &&
    /^[0-9]+$/.test(request.amount.trim())
  ) {
    const cap = BigInt(opts.maxAmountStroops);
    const amt = BigInt(request.amount.trim());
    if (amt > cap) {
      throw new Error(`MPP amount ${amt} exceeds client safety cap ${cap}`);
    }
  }

  return {
    id: params.id!,
    realm: params.realm!,
    method: params.method!,
    intent: params.intent!,
    requestRaw: params.request!,
    request,
    expires: params.expires,
  };
}

/** The header `PAYMENT-SIGNATURE` that pays for an x402 offer with one option. */
export function x402Payment(offer: PaymentRequiredV2, transaction: string, payer: string): string {
  const accepted = offer.accepts[0]!;
  const { amount, payTo, asset } = accepted;
  return encodeBase64Json({
    x402Version: 2,
    ...(offer.resource && { resource: offer.resource }),
    accepted,
    payload: { transaction, amount, payTo, asset, payer },
  });
}

/**
 * The header `Authorization` that pays for an MPP challenge. It has to repeat the whole challenge.
 * `network` is what x402 calls it, for example `stellar:pubnet`.
 */
export function mppPayment(
  { id, realm, method, intent, requestRaw: request, expires }: MppChallenge,
  transaction: string,
  network: string,
  payer: string
): string {
  return buildAuthorizationPayment({
    challenge: { id, realm, method, intent, request, ...(expires && { expires }) },
    payload: { type: 'transaction', transaction },
    source: `did:pkh:${network}:${payer}`,
    // Shops that were built before the specification look for these here.
    ...{ id, realm, method, intent },
  });
}

export function buildAuthorizationPayment(
  payloadObj: Record<string, unknown>
): string {
  return `Payment ${encodeBase64UrlNoPad(payloadObj)}`;
}

export function parseAuthorizationPayment<T = Record<string, unknown>>(
  headerVal: string
): T {
  const trimmed = headerVal.trim();
  if (!trimmed.startsWith('Payment ')) {
    throw new Error('Authorization header must start with "Payment "');
  }
  return decodeBase64UrlNoPad<T>(trimmed.slice('Payment '.length));
}

export function formatForNeutralIntent(rawAmount: string, asset: string): string {
  if (!/^[0-9]+$/.test(rawAmount.trim())) {
    return rawAmount;
  }
  const amt = BigInt(rawAmount.trim());
  const whole = amt / 10_000_000n;
  const frac = (amt % 10_000_000n).toString().padStart(7, '0').slice(0, 2);
  return assetName(asset) === 'XLM'
    ? `${whole.toString()}.${frac} XLM`
    : `$${whole.toString()}.${frac} USDC`;
}

export function resolveMppAsset(currency: string, network: string): string {
  const { usdc, xlm } = NETWORKS[networkById(network) ?? 'testnet'];
  const upper = currency.trim().toUpperCase();
  return upper === 'USDC' ? usdc : upper === 'XLM' ? xlm : currency;
}

export function canonicalizeMppAsX402(
  challenge: MppChallenge,
  network: string,
  url: string
): PaymentRequiredV2 {
  const asset = resolveMppAsset(challenge.request.currency, network);
  const { amount } = challenge.request;
  // A random charge id is noise that makes the guard refuse safe payments. Any id that could
  // carry words is still shown to it.
  const id = /^(?:[a-z]{1,4}_)?[0-9a-f]{8,64}$/.test(challenge.id) ? '' : ` id=${challenge.id}`;
  return {
    x402Version: 2,
    resource: {
      url,
      description: `MPP ${challenge.intent} realm=${challenge.realm}${id} - ${formatForNeutralIntent(amount, asset)} (${amount} stroops)`,
    },
    accepts: [
      {
        scheme: challenge.intent || 'charge',
        network,
        asset,
        amount: challenge.request.amount,
        payTo: challenge.request.recipient,
        extra: { mppVersion: 'draft-stellar-charge-00' },
      },
    ],
  };
}
