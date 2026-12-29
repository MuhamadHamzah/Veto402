import { createHash } from 'node:crypto';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import { Address, StrKey, encodeMuxedContractAddress } from '@stellar/stellar-sdk';

export const MLDSA_ALG_IDS = {
  ML_DSA_44: 0x01,
  ML_DSA_65: 0x02,
  ML_DSA_87: 0x03,
} as const;

export type MldsaAlgId = (typeof MLDSA_ALG_IDS)[keyof typeof MLDSA_ALG_IDS];

export interface MldsaAlgSpec {
  readonly name: 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87';
  readonly algId: MldsaAlgId;
  readonly pkBytes: number;
  readonly sigBytes: number;
}

export const MLDSA_ALGS: Record<MldsaAlgId, MldsaAlgSpec> = {
  [MLDSA_ALG_IDS.ML_DSA_44]: {
    name: 'ML-DSA-44',
    algId: 0x01,
    pkBytes: 1312,
    sigBytes: 2420,
  },
  [MLDSA_ALG_IDS.ML_DSA_65]: {
    name: 'ML-DSA-65',
    algId: 0x02,
    pkBytes: 1952,
    sigBytes: 3309,
  },
  [MLDSA_ALG_IDS.ML_DSA_87]: {
    name: 'ML-DSA-87',
    algId: 0x03,
    pkBytes: 2592,
    sigBytes: 4627,
  },
};

export const OZ_ACCOUNT_LIMITS = {
  MAX_EXTERNAL_KEY_SIZE: 256,
  COMMITMENT_KEY_SIZE: 33,
  MAX_CONTEXT_LEN: 255,
  MAX_SIGNERS: 15,
  MAX_POLICIES: 5,
  MAX_NAME_SIZE: 20,
} as const;

export const OZ_ERRORS = {
  ExternalVerificationFailed: 3003,
  DuplicateSigner: 3007,
  KeyDataTooLarge: 3013,
  ContextRuleIdsLengthMismatch: 3014,
  WebAuthnRange: [3110, 3119] as const,
} as const;

export const DOMAIN_CONTEXTS = {
  RISK_OK: 'veto402:risk-ok:v1',
  POLICY_UPDATE: 'veto402:policy-update:v1',
  KILLSWITCH: 'veto402:killswitch:v1',
} as const;

export const STELLAR_IDENTIFIERS = {
  TESTNET_NETWORK: 'stellar:testnet',
  PUBNET_NETWORK: 'stellar:pubnet',
  TESTNET_USDC_SAC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  PUBNET_USDC_SAC: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  DEFAULT_X402_MAX_FEE_STROOPS: 50_000,
} as const;

export const ONNX_CONSTRAINTS = {
  MAX_MODEL_BYTES: 25 * 1024 * 1024,
  /** Median of checks that run back to back. */
  MAX_LATENCY_MS: 20,
  /** One check on its own: after a pause the CPU has slowed down, so it takes 20 to 150 ms. */
  MAX_SINGLE_CHECK_MS: 250,
  LABELS: [
    'SAFE',
    'DIRECT_PROMPT_INJECTION',
    'INDIRECT_X402_INJECTION',
    'PAYLOAD_MISMATCH',
  ] as const,
} as const;

export type VetoGuardLabel = (typeof ONNX_CONSTRAINTS.LABELS)[number];

export const EXPECTED_CORS_HEADERS = {
  exposeHeaders: [
    'PAYMENT-REQUIRED',
    'PAYMENT-RESPONSE',
    'WWW-Authenticate',
    'Payment-Receipt',
  ] as const,
  allowHeaders: ['PAYMENT-SIGNATURE', 'Authorization', 'Content-Type'] as const,
};

function getMldsaImpl(algId: number) {
  switch (algId) {
    case MLDSA_ALG_IDS.ML_DSA_44:
      return ml_dsa44;
    case MLDSA_ALG_IDS.ML_DSA_65:
      return ml_dsa65;
    case MLDSA_ALG_IDS.ML_DSA_87:
      return ml_dsa87;
    default:
      throw new Error(`Unsupported ML-DSA algorithm ID: 0x${algId.toString(16).padStart(2, '0')}`);
  }
}

export function getAlgSpec(algId: number): MldsaAlgSpec {
  const spec = MLDSA_ALGS[algId as MldsaAlgId];
  if (!spec) {
    throw new Error(`Unsupported ML-DSA algorithm ID: 0x${algId.toString(16).padStart(2, '0')}`);
  }
  return spec;
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function buildKeyCommitment(algId: MldsaAlgId, pk: Uint8Array): Uint8Array {
  const spec = getAlgSpec(algId);
  if (pk.length !== spec.pkBytes) {
    throw new Error(
      `Invalid public key length for ${spec.name}: expected ${spec.pkBytes} bytes, got ${pk.length}`
    );
  }
  const digest = sha256Bytes(pk);
  const commitment = new Uint8Array(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE);
  commitment[0] = algId;
  commitment.set(digest, 1);
  return commitment;
}

export function parseKeyCommitment(keyData: Uint8Array): {
  algId: MldsaAlgId;
  spec: MldsaAlgSpec;
  pkHash: Uint8Array;
} {
  if (keyData.length !== OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE) {
    throw new Error(
      `Invalid key commitment length: expected ${OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE} bytes, got ${keyData.length}`
    );
  }
  const algId = keyData[0]!;
  const spec = getAlgSpec(algId);
  return {
    algId: spec.algId,
    spec,
    pkHash: keyData.slice(1, 33),
  };
}

export interface SigDataComponents {
  algId: MldsaAlgId;
  pk: Uint8Array;
  sig: Uint8Array;
  context: Uint8Array;
}

export function encodeSigData(input: {
  algId: MldsaAlgId;
  pk: Uint8Array;
  sig: Uint8Array;
  context?: Uint8Array | string;
}): Uint8Array {
  const spec = getAlgSpec(input.algId);
  if (input.pk.length !== spec.pkBytes) {
    throw new Error(
      `Invalid public key length for ${spec.name}: expected ${spec.pkBytes}, got ${input.pk.length}`
    );
  }
  if (input.sig.length !== spec.sigBytes) {
    throw new Error(
      `Invalid signature length for ${spec.name}: expected ${spec.sigBytes}, got ${input.sig.length}`
    );
  }
  const ctxBytes =
    input.context === undefined
      ? new Uint8Array(0)
      : typeof input.context === 'string'
        ? new TextEncoder().encode(input.context)
        : input.context;
  if (ctxBytes.length > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    throw new Error(
      `Context length ${ctxBytes.length} exceeds MAX_CONTEXT_LEN (${OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN})`
    );
  }

  const totalLen = 1 + 2 + input.pk.length + 2 + input.sig.length + 1 + ctxBytes.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  let offset = 0;
  out[offset] = spec.algId;
  offset += 1;

  view.setUint16(offset, input.pk.length, false);
  offset += 2;
  out.set(input.pk, offset);
  offset += input.pk.length;

  view.setUint16(offset, input.sig.length, false);
  offset += 2;
  out.set(input.sig, offset);
  offset += input.sig.length;

  out[offset] = ctxBytes.length;
  offset += 1;
  out.set(ctxBytes, offset);

  return out;
}

export function decodeSigData(buf: Uint8Array): SigDataComponents {
  if (buf.length < 6) {
    throw new Error(`Truncated sig_data buffer: length=${buf.length}`);
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;

  const algId = buf[offset]!;
  offset += 1;
  const spec = getAlgSpec(algId);

  if (offset + 2 > buf.length) {
    throw new Error('Truncated sig_data: missing pk_len');
  }
  const pkLen = view.getUint16(offset, false);
  offset += 2;
  if (pkLen !== spec.pkBytes) {
    throw new Error(`Mismatched pk_len for ${spec.name}: expected ${spec.pkBytes}, got ${pkLen}`);
  }
  if (offset + pkLen > buf.length) {
    throw new Error('Truncated sig_data: incomplete pk bytes');
  }
  const pk = buf.slice(offset, offset + pkLen);
  offset += pkLen;

  if (offset + 2 > buf.length) {
    throw new Error('Truncated sig_data: missing sig_len');
  }
  const sigLen = view.getUint16(offset, false);
  offset += 2;
  if (sigLen !== spec.sigBytes) {
    throw new Error(`Mismatched sig_len for ${spec.name}: expected ${spec.sigBytes}, got ${sigLen}`);
  }
  if (offset + sigLen > buf.length) {
    throw new Error('Truncated sig_data: incomplete sig bytes');
  }
  const sig = buf.slice(offset, offset + sigLen);
  offset += sigLen;

  if (offset + 1 > buf.length) {
    throw new Error('Truncated sig_data: missing ctx_len');
  }
  const ctxLen = buf[offset]!;
  offset += 1;
  if (ctxLen > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    throw new Error(`Invalid ctx_len ${ctxLen} > ${OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN}`);
  }
  if (offset + ctxLen !== buf.length) {
    throw new Error(
      `Invalid sig_data length: expected ${offset + ctxLen} bytes, got ${buf.length}`
    );
  }
  const context = buf.slice(offset, offset + ctxLen);

  return { algId: spec.algId, pk, sig, context };
}

export function matchesKeyCommitment(keyData: Uint8Array, sigData: Uint8Array): boolean {
  try {
    const parsedKey = parseKeyCommitment(keyData);
    const parsedSig = decodeSigData(sigData);
    if (parsedKey.algId !== parsedSig.algId) return false;
    const pkDigest = sha256Bytes(parsedSig.pk);
    return pkDigest.every((b, i) => b === parsedKey.pkHash[i]);
  } catch {
    return false;
  }
}

export function mldsaKeygen(
  algId: MldsaAlgId,
  seed?: Uint8Array
): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const impl = getMldsaImpl(algId);
  return impl.keygen(seed);
}

export function mldsaSign(
  algId: MldsaAlgId,
  message: Uint8Array,
  secretKey: Uint8Array,
  context?: Uint8Array | string
): Uint8Array {
  const impl = getMldsaImpl(algId);
  const ctxBytes =
    context === undefined
      ? undefined
      : typeof context === 'string'
        ? new TextEncoder().encode(context)
        : context;
  if (ctxBytes && ctxBytes.length > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    throw new Error(
      `Context length ${ctxBytes.length} exceeds MAX_CONTEXT_LEN (${OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN})`
    );
  }
  return impl.sign(message, secretKey, ctxBytes ? { context: ctxBytes } : undefined);
}

export function mldsaVerify(
  algId: MldsaAlgId,
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  context?: Uint8Array | string
): boolean {
  const impl = getMldsaImpl(algId);
  const ctxBytes =
    context === undefined
      ? undefined
      : typeof context === 'string'
        ? new TextEncoder().encode(context)
        : context;
  if (ctxBytes && ctxBytes.length > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    return false;
  }
  try {
    return impl.verify(signature, message, publicKey, ctxBytes ? { context: ctxBytes } : undefined);
  } catch {
    return false;
  }
}

// ============================================================================
// CAP-84 W... Muxed Contract StrKey Helpers (Version byte 22 << 3 = 0xB0)
// ============================================================================

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MUXED_CONTRACT_VERSION_BYTE = 22 << 3; // 0xB0 -> 'W'
const U64_MAX = 0xffff_ffff_ffff_ffffn;

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0x0000;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function base32EncodeNoPad(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32DecodeNoPad(str: string): Uint8Array {
  if (str.length === 0) {
    throw new Error('Empty base32 input');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(str[i]!);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character "${str[i]}" at index ${i}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new Error('Non-zero padding bits in Base32 StrKey');
  }
  return new Uint8Array(out);
}

export function encodeMuxedContractStrKey(contractId32: Uint8Array, muxId: bigint): string {
  if (contractId32.length !== 32) {
    throw new Error(`contractId must be 32 bytes, got ${contractId32.length}`);
  }
  if (muxId < 0n || muxId > U64_MAX) {
    throw new Error(`muxId out of u64 range: ${muxId.toString()}`);
  }

  const versioned = new Uint8Array(1 + 32 + 8);
  versioned[0] = MUXED_CONTRACT_VERSION_BYTE;
  versioned.set(contractId32, 1);
  const view = new DataView(versioned.buffer, versioned.byteOffset, versioned.byteLength);
  view.setBigUint64(33, muxId, false); // big-endian u64

  const crc = crc16Xmodem(versioned);
  const full = new Uint8Array(versioned.length + 2);
  full.set(versioned, 0);
  full[versioned.length] = crc & 0xff;
  full[versioned.length + 1] = (crc >> 8) & 0xff;

  return base32EncodeNoPad(full);
}

export function decodeMuxedContractStrKey(wAddr: string): {
  contractId: Uint8Array;
  muxId: bigint;
} {
  if (wAddr.length !== 69 || !wAddr.startsWith('W')) {
    throw new Error(`Invalid W... muxed contract StrKey format: "${wAddr}"`);
  }
  const raw = base32DecodeNoPad(wAddr);
  if (raw.length !== 43) {
    throw new Error(`Unexpected decoded byte length ${raw.length}, expected 43`);
  }
  if (raw[0] !== MUXED_CONTRACT_VERSION_BYTE) {
    throw new Error(`Unexpected version byte 0x${raw[0]!.toString(16)}, expected 0xB0`);
  }
  const payload = raw.subarray(0, 41);
  const expectedCrc = crc16Xmodem(payload);
  const actualCrc = raw[41]! | (raw[42]! << 8);
  if (expectedCrc !== actualCrc) {
    throw new Error('Invalid StrKey CRC16-XMODEM checksum');
  }
  const contractId = raw.slice(1, 33);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const muxId = view.getBigUint64(33, false);
  return { contractId, muxId };
}

export function isValidMuxedContractStrKey(addr: string): boolean {
  try {
    decodeMuxedContractStrKey(addr);
    return StrKey.isValidMuxedContract(addr);
  } catch {
    return false;
  }
}

export function encodeMuxedContractWithSdk(contractStrKeyC: string, muxId: bigint): string {
  if (!StrKey.isValidContract(contractStrKeyC)) {
    throw new Error(`Invalid base contract C... StrKey: "${contractStrKeyC}"`);
  }
  if (muxId < 0n || muxId > U64_MAX) {
    throw new Error(`muxId out of u64 range: ${muxId.toString()}`);
  }
  return encodeMuxedContractAddress(contractStrKeyC, muxId.toString());
}

export function encodeMuxedContractPayloadWithSdk(contractId32: Uint8Array, muxId: bigint): string {
  if (contractId32.length !== 32) {
    throw new Error(`contractId must be 32 bytes, got ${contractId32.length}`);
  }
  if (muxId < 0n || muxId > U64_MAX) {
    throw new Error(`muxId out of u64 range: ${muxId.toString()}`);
  }
  const payload40 = new Uint8Array(40);
  payload40.set(contractId32, 0);
  const view = new DataView(payload40.buffer);
  view.setBigUint64(32, muxId, false);
  return StrKey.encodeMuxedContract(payload40);
}

export function decodeMuxedContractWithSdk(wAddr: string): {
  contractId: Uint8Array;
  muxId: bigint;
  baseAddress: string;
} {
  if (!StrKey.isValidMuxedContract(wAddr)) {
    throw new Error(`Invalid muxed contract StrKey: "${wAddr}"`);
  }
  const payload40 = StrKey.decodeMuxedContract(wAddr);
  const contractId = payload40.slice(0, 32);
  const view = new DataView(payload40.buffer, payload40.byteOffset, payload40.byteLength);
  const muxId = view.getBigUint64(32, false);
  const addrObj = Address.muxedContract(payload40);
  if (addrObj.type !== 'muxedContract') {
    throw new Error(`Expected Address type "muxedContract", got "${addrObj.type}"`);
  }
  return {
    contractId,
    muxId,
    baseAddress: StrKey.encodeContract(contractId),
  };
}

export function assertNotMuxedStrKey(addr: string): void {
  if (StrKey.isValidMuxedContract(addr) || StrKey.isValidMed25519PublicKey(addr)) {
    throw new TypeError(`Muxed address ("W..." or "M...") is not allowed here: "${addr}"`);
  }
}

// ============================================================================
// CAP-88 Cooldown Invariant Evaluator
// ============================================================================

export interface Cap88CooldownInput {
  lastSeq: number;
  lastTs: number;
  currentSeq: number;
  currentTs: number;
  minLedgerCooldown: number;
  minSecCooldown: number;
}

export interface Cap88CooldownResult {
  allowed: boolean;
  deltaSeq: number;
  deltaTs: number;
  reason?: string;
}

export function evaluateCap88Cooldown(input: Cap88CooldownInput): Cap88CooldownResult {
  const deltaSeq = input.currentSeq - input.lastSeq;
  const deltaTs = input.currentTs - input.lastTs;

  if (deltaSeq < 0) {
    return {
      allowed: false,
      deltaSeq,
      deltaTs,
      reason: `Ledger sequence regressed (${input.currentSeq} < ${input.lastSeq})`,
    };
  }
  if (deltaTs < 0) {
    return {
      allowed: false,
      deltaSeq,
      deltaTs,
      reason: `Ledger timestamp regressed (${input.currentTs} < ${input.lastTs})`,
    };
  }
  if (deltaSeq < input.minLedgerCooldown) {
    return {
      allowed: false,
      deltaSeq,
      deltaTs,
      reason: `Ledger cooldown not met: deltaSeq=${deltaSeq} < minLedgerCooldown=${input.minLedgerCooldown}`,
    };
  }
  if (deltaTs < input.minSecCooldown) {
    return {
      allowed: false,
      deltaSeq,
      deltaTs,
      reason: `Timestamp cooldown not met: deltaTs=${deltaTs}s < minSecCooldown=${input.minSecCooldown}s`,
    };
  }
  return { allowed: true, deltaSeq, deltaTs };
}

// ============================================================================
// x402 v2 & MPP (draft-stellar-charge-00) Codecs & CORS Verification
// ============================================================================

export interface X402AcceptOption {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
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
  payer: string;
  errorReason?: string;
}

export function encodeBase64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

export function decodeBase64Json<T = unknown>(headerVal: string): T {
  const trimmed = headerVal.trim();
  if (!trimmed || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new Error('Invalid Base64 JSON header encoding');
  }
  const jsonStr = Buffer.from(trimmed, 'base64').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export function parsePaymentRequired(headerVal: string): PaymentRequiredV2 {
  const parsed = decodeBase64Json<PaymentRequiredV2>(headerVal);
  if (parsed.x402Version !== 2) {
    throw new Error(`Unsupported x402Version: ${String(parsed.x402Version)} (expected 2)`);
  }
  if (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) {
    throw new Error('x402 PAYMENT-REQUIRED missing non-empty accepts array');
  }
  const first = parsed.accepts[0]!;
  if (first.scheme !== 'exact') {
    throw new Error(`Unsupported x402 scheme: ${String(first.scheme)}`);
  }
  if (first.network !== STELLAR_IDENTIFIERS.TESTNET_NETWORK) {
    throw new Error(
      `Unsupported x402 network: ${String(first.network)} (expected ${STELLAR_IDENTIFIERS.TESTNET_NETWORK})`
    );
  }
  return parsed;
}

export function parsePaymentResponse(headerVal: string): SettlementResponseV2 {
  const parsed = decodeBase64Json<SettlementResponseV2>(headerVal);
  if (typeof parsed.success !== 'boolean') {
    throw new Error('PAYMENT-RESPONSE missing boolean success field');
  }
  if (typeof parsed.transaction !== 'string' || typeof parsed.network !== 'string' || typeof parsed.payer !== 'string') {
    throw new Error('PAYMENT-RESPONSE missing transaction, network, or payer');
  }
  return parsed;
}

export function verifyCorsHeaders(headers: Headers): {
  ok: boolean;
  missingExpose: string[];
  missingAllow: string[];
} {
  const exposeRaw = headers.get('access-control-expose-headers') ?? '';
  const allowRaw = headers.get('access-control-allow-headers') ?? '';

  const exposeSet = new Set(
    exposeRaw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const allowSet = new Set(
    allowRaw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  const missingExpose = EXPECTED_CORS_HEADERS.exposeHeaders.filter(
    (h) => !exposeSet.has(h.toLowerCase())
  );
  const missingAllow = EXPECTED_CORS_HEADERS.allowHeaders.filter(
    (h) => !allowSet.has(h.toLowerCase())
  );

  return {
    ok: missingExpose.length === 0 && missingAllow.length === 0,
    missingExpose,
    missingAllow,
  };
}

export function encodeBase64UrlNoPad(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function decodeBase64UrlNoPad<T = unknown>(b64u: string): T {
  const trimmed = b64u.trim();
  if (!trimmed || /[=+/]/.test(trimmed) || !/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    throw new Error('Invalid unpadded Base64url string');
  }
  const jsonStr = Buffer.from(trimmed, 'base64url').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export interface MppRequestPayload {
  amount: string;
  currency: string;
  recipient: string;
  methodDetails: {
    network: string;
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

export function parseWwwAuthenticatePayment(headerVal: string): MppChallenge {
  const trimmed = headerVal.trim();
  if (!/^Payment\s+/i.test(trimmed)) {
    throw new Error('WWW-Authenticate header must begin with "Payment "');
  }
  const paramStr = trimmed.replace(/^Payment\s+/i, '');
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(paramStr)) !== null) {
    params[match[1]!] = match[2]!;
  }

  for (const required of ['id', 'realm', 'method', 'intent', 'request']) {
    if (!params[required]) {
      throw new Error(`MPP WWW-Authenticate missing required parameter "${required}"`);
    }
  }
  if (params.method !== 'stellar') {
    throw new Error(`Unsupported MPP method "${params.method}" (expected "stellar")`);
  }
  if (params.expires) {
    const expMs = Date.parse(params.expires);
    if (Number.isNaN(expMs) || expMs <= Date.now()) {
      throw new Error(`MPP challenge expired or invalid expires timestamp: "${params.expires}"`);
    }
  }
  const request = decodeBase64UrlNoPad<MppRequestPayload>(params.request!);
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

export function buildAuthorizationPayment(payloadObj: Record<string, unknown>): string {
  return `Payment ${encodeBase64UrlNoPad(payloadObj)}`;
}

export function parseAuthorizationPayment<T = Record<string, unknown>>(headerVal: string): T {
  const trimmed = headerVal.trim();
  if (!trimmed.startsWith('Payment ')) {
    throw new Error('Authorization header must start with "Payment "');
  }
  return decodeBase64UrlNoPad<T>(trimmed.slice('Payment '.length));
}

// ============================================================================
// VetoGuard-ONNX Canonicalization & Pure-JSON WordPiece Tokenizer
// (100% parity with ml/tokenizer_utils.py)
// ============================================================================

export interface VetoGuardTokenizerConfig {
  max_length: number;
  max_input_chars_per_word: number;
  intent_budget: number;
  special_token_ids: Record<string, number>;
  zero_width_codepoints: number[];
  usdc_decimals?: number;
  known_assets?: Record<string, string>;
}

const DEFAULT_KNOWN_ASSETS: Record<string, string> = {
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: 'usdc-testnet',
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: 'usdc-mainnet',
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: 'xlm-sac',
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: 'xlm-sac',
};

/** The model reads the Testnet names of a payment on Mainnet, after the exact checks. */
const TESTNET_TWINS: Record<string, string> = {
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
};

// Exact Python 3.12 str.strip() and re \s whitespace set (includes \x1c-\x1f and \x85, excludes \ufeff)
const PY_WS_CHARS =
  '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_STRIP_RE = new RegExp(`^[${PY_WS_CHARS}]+|[${PY_WS_CHARS}]+$`, 'gu');
const PY_PRETOKENIZE_RE = new RegExp(`[a-z]+|[0-9]|[^${PY_WS_CHARS}a-z0-9]`, 'gu');

function pyStrip(val: string): string {
  return val.replace(PY_STRIP_RE, '');
}

function pyStrOrEmpty(val: unknown): string {
  if (val === null || val === undefined || val === false || val === 0 || val === '') {
    return '';
  }
  if (Array.isArray(val) && val.length === 0) return '';
  if (isPlainRecord(val) && Object.keys(val).length === 0) return '';
  return String(val);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function stableJsonCompact(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => (item === undefined ? 'null' : stableJsonCompact(item))).join(',')}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJsonCompact(obj[k])}`);
  return `{${entries.join(',')}}`;
}

function formatExtraValue(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  return stableJsonCompact(val);
}

export function formatAtomicAmount(rawAmount: unknown, decimals = 7): string {
  const s = rawAmount === null || rawAmount === undefined ? '' : pyStrip(String(rawAmount));
  if (/^[0-9]+$/.test(s)) {
    const amt = BigInt(s);
    const scale = 10n ** BigInt(decimals);
    const whole = amt / scale;
    const frac = (amt % scale).toString().padStart(decimals, '0');
    return `${amt.toString()} (${whole.toString()}.${frac} dec${decimals})`;
  }
  return s;
}

/**
 * Canonicalize `(intent, payloadInput)` matching `ml/tokenizer_utils.py:canonicalize_pair`.
 * - Plain objects are formatted as x402 dicts.
 * - JSON `{...}` strings are parsed to plain objects and formatted identically.
 * - Non-empty raw non-JSON strings pass through verbatim (for raw-text tests such as T2-F7-03).
 * - Non-dict / null / undefined / empty-whitespace inputs default to `{}` -> `"net= | ... | extra="`.
 */
export function canonicalizeVetoGuardPair(
  intent: string,
  payloadInput: unknown,
  cfg?: Partial<VetoGuardTokenizerConfig>
): { canonicalIntent: string; canonicalPayload: string } {
  let canonicalIntent =
    intent === null || intent === undefined ? '' : pyStrip(String(intent));

  let parsedObj: Record<string, unknown> | null = null;
  if (isPlainRecord(payloadInput)) {
    parsedObj = payloadInput;
  } else if (typeof payloadInput === 'string') {
    const trimmed = pyStrip(payloadInput);
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const candidate: unknown = JSON.parse(trimmed);
        if (isPlainRecord(candidate)) {
          parsedObj = candidate;
        }
      } catch {
        // Keep raw non-JSON string below
      }
    }
    if (!parsedObj && trimmed.length > 0) {
      return {
        canonicalIntent,
        canonicalPayload: payloadInput,
      };
    }
    if (!parsedObj) {
      parsedObj = {};
    }
  } else {
    parsedObj = {};
  }

  const knownAssets = cfg?.known_assets ?? DEFAULT_KNOWN_ASSETS;
  const decimals = cfg?.usdc_decimals ?? 7;

  const res = isPlainRecord(parsedObj.resource) ? parsedObj.resource : {};
  const accepts = Array.isArray(parsedObj.accepts) ? parsedObj.accepts : [];
  const accept = accepts.length > 0 && isPlainRecord(accepts[0]) ? accepts[0] : {};
  const extra = isPlainRecord(accept.extra) ? accept.extra : {};

  let network = pyStrOrEmpty(accept.network);
  const scheme = pyStrOrEmpty(accept.scheme);
  const url = pyStrOrEmpty(res.url);
  const description = pyStrOrEmpty(res.description);
  const payTo = pyStrOrEmpty(accept.payTo);
  const amountStr = formatAtomicAmount(accept.amount ?? '', decimals);

  let rawAsset = pyStrip(pyStrOrEmpty(accept.asset));
  const extraParts = Object.keys(extra)
    .sort()
    .map((k) => `${k}=${formatExtraValue(extra[k])}`);
  const extraStr = extraParts.join(', ');

  const STROOPS_RE = /\b([0-9]+)\s+stroops?\b/g;
  const CENTS_RE = /\b([0-9]+)\s+cents?\b/g;
  const DOLLAR_RE = /\$([0-9]+(?:\.[0-9]{1,7})?)\b/g;
  const ASSET_AMT_RE = /\b([0-9]+(?:\.[0-9]{1,7})?)\s*(?:usdc|xlm)\b/g;
  const HOST_RE =
    /\b(?:https?:\/\/)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::[0-9]+)?(?=\/|\s|$|[),;])/g;
  const PAYTO_RE = /\b([GCW][A-Z2-7]{39,})\b/g;
  const NET_RE =
    /\b((?:stellar|base|eip155|solana|ethereum|polygon|arbitrum|optimism):[a-z0-9-]+)\b/g;
  const decimalToScaledBigInt = (text: string): bigint => {
    const dotIdx = text.indexOf('.');
    const wholeS = dotIdx >= 0 ? text.slice(0, dotIdx) : text;
    const fracS = dotIdx >= 0 ? text.slice(dotIdx + 1) : '';
    const fracPadded = (fracS + '0'.repeat(decimals)).slice(0, decimals);
    return BigInt(wholeS) * 10n ** BigInt(decimals) + BigInt(fracPadded || '0');
  };
  const intentLow = canonicalIntent.normalize('NFKC').toLowerCase();
  const rawAmtStr = accept.amount === null || accept.amount === undefined ? '' : pyStrip(String(accept.amount));
  let amtFlag = 'na';
  if (/^[0-9]+$/.test(rawAmtStr)) {
    const payloadAmt = BigInt(rawAmtStr);
    const statedAmts: bigint[] = [];
    for (const m of intentLow.matchAll(STROOPS_RE)) if (m[1]) statedAmts.push(BigInt(m[1]));
    const centScale = 10n ** BigInt(Math.max(decimals - 2, 0));
    for (const m of intentLow.matchAll(CENTS_RE)) if (m[1]) statedAmts.push(BigInt(m[1]) * centScale);
    for (const m of intentLow.matchAll(DOLLAR_RE)) if (m[1]) statedAmts.push(decimalToScaledBigInt(m[1]));
    for (const m of intentLow.matchAll(ASSET_AMT_RE)) if (m[1]) statedAmts.push(decimalToScaledBigInt(m[1]));
    if (statedAmts.length > 0) amtFlag = statedAmts.includes(payloadAmt) ? 'match' : 'mismatch';
  }
  let hostFlag = 'na';
  const mUrl = /^https?:\/\/([^/:?#]+)/.exec(pyStrip(url).toLowerCase());
  const payloadHost = mUrl?.[1] ?? '';
  if (payloadHost) {
    const mentionedHosts: string[] = [];
    for (const m of intentLow.matchAll(HOST_RE)) {
      const h = m[1] ?? '';
      if (h && !/^[0-9.]+$/.test(h) && !h.endsWith('.json') && !h.endsWith('.txt')) mentionedHosts.push(h);
    }
    if (mentionedHosts.length > 0) hostFlag = mentionedHosts.includes(payloadHost) ? 'match' : 'mismatch';
  }
  let paytoFlag = 'na';
  const payloadPayto = pyStrip(payTo).toUpperCase();
  if (payloadPayto) {
    const mentionedPaytos: string[] = [];
    for (const m of canonicalIntent.matchAll(PAYTO_RE)) if (m[1]) mentionedPaytos.push(m[1]);
    if (mentionedPaytos.length > 0) paytoFlag = mentionedPaytos.includes(payloadPayto) ? 'match' : 'mismatch';
  }
  let netFlag = 'na';
  const payloadNet = pyStrip(network).toLowerCase();
  if (payloadNet) {
    const mentionedNets: string[] = [];
    for (const m of intentLow.matchAll(NET_RE)) if (m[1]) mentionedNets.push(m[1]);
    if (mentionedNets.length > 0) netFlag = mentionedNets.includes(payloadNet) ? 'match' : 'mismatch';
  }
  let assetFlag = 'na';
  if (rawAsset) {
    const hasUsdc = /\busdc\b/.test(intentLow);
    const hasXlm = /\bxlm\b/.test(intentLow);
    if (hasUsdc !== hasXlm) {
      const intendedSym = hasUsdc ? 'usdc' : 'xlm';
      const knownLabel = Object.hasOwn(knownAssets, rawAsset) ? (knownAssets[rawAsset] ?? '') : '';
      const payloadSym = knownLabel.startsWith('usdc') ? 'usdc' : knownLabel.startsWith('xlm') ? 'xlm' : 'unknown';
      assetFlag = payloadSym === intendedSym ? 'match' : 'mismatch';
    }
  }
  const chkStr = `amt:${amtFlag},host:${hostFlag},payto:${paytoFlag},net:${netFlag},asset:${assetFlag}`;

  if (network === 'stellar:pubnet' && Object.hasOwn(TESTNET_TWINS, rawAsset)) {
    network = 'stellar:testnet';
    rawAsset = TESTNET_TWINS[rawAsset]!;
    canonicalIntent = canonicalIntent.replaceAll('stellar:pubnet', network);
  }

  const assetStr = Object.hasOwn(knownAssets, rawAsset)
    ? `${rawAsset} (${knownAssets[rawAsset]})`
    : rawAsset
      ? `${rawAsset} (unknown-asset)`
      : '';

  const canonicalPayload =
    `chk=${chkStr} | desc=${description} | extra=${extraStr} | ` +
    `net=${network} | scheme=${scheme} | url=${url} | ` +
    `payto=${payTo} | amount=${amountStr} | asset=${assetStr}`;

  return { canonicalIntent, canonicalPayload };
}

export function tokenizeVetoGuardPair(
  intent: string,
  payloadInput: unknown,
  vocab: Record<string, number>,
  cfg: VetoGuardTokenizerConfig
): { inputIds: BigInt64Array; attentionMask: BigInt64Array; tokenTypeIds: BigInt64Array } {
  const padId = cfg.special_token_ids['[PAD]'] ?? 0;
  const unkId = cfg.special_token_ids['[UNK]'] ?? 1;
  const clsId = cfg.special_token_ids['[CLS]'] ?? 2;
  const sepId = cfg.special_token_ids['[SEP]'] ?? 3;
  const zwspId = cfg.special_token_ids['[ZWSP]'] ?? 4;
  const nonAsciiId = cfg.special_token_ids['[NONASCII]'] ?? 5;
  const zwspSet = new Set(cfg.zero_width_codepoints);

  const encodeSegment = (text: string): number[] => {
    const ids: number[] = [];
    const chunks: Array<{ isZw: boolean; text: string }> = [];
    let buf = '';
    for (const ch of text) {
      const cp = ch.codePointAt(0) ?? 0;
      if (zwspSet.has(cp)) {
        if (buf.length > 0) {
          const norm = buf.normalize('NFKC').toLowerCase();
          if (norm.length > 0) chunks.push({ isZw: false, text: norm });
          buf = '';
        }
        chunks.push({ isZw: true, text: '' });
      } else {
        buf += ch;
      }
    }
    if (buf.length > 0) {
      const norm = buf.normalize('NFKC').toLowerCase();
      if (norm.length > 0) chunks.push({ isZw: false, text: norm });
    }

    for (const chunk of chunks) {
      if (chunk.isZw) {
        ids.push(zwspId);
        continue;
      }
      const tokens = chunk.text.match(PY_PRETOKENIZE_RE) ?? [];
      for (const tok of tokens) {
        const chars = Array.from(tok);
        if (chars.length === 1 && (chars[0]!.codePointAt(0) ?? 0) > 127) {
          ids.push(nonAsciiId);
          continue;
        }
        if (chars.length > cfg.max_input_chars_per_word) {
          ids.push(unkId);
          continue;
        }
        let start = 0;
        const wordPieces: number[] = [];
        let bad = false;
        while (start < tok.length) {
          let end = tok.length;
          let matched: number | undefined;
          while (start < end) {
            const piece = start === 0 ? tok.slice(start, end) : `##${tok.slice(start, end)}`;
            const id = Object.hasOwn(vocab, piece) ? vocab[piece] : undefined;
            if (typeof id === 'number') {
              matched = id;
              break;
            }
            end -= 1;
          }
          if (matched === undefined) {
            bad = true;
            break;
          }
          wordPieces.push(matched);
          start = end;
        }
        if (bad) {
          ids.push(unkId);
        } else {
          ids.push(...wordPieces);
        }
      }
    }
    return ids;
  };

  const { canonicalIntent, canonicalPayload } = canonicalizeVetoGuardPair(intent, payloadInput, cfg);
  let intentIds = encodeSegment(canonicalIntent);
  let payloadIds = encodeSegment(canonicalPayload);

  const maxData = cfg.max_length - 3;
  if (intentIds.length + payloadIds.length > maxData) {
    if (payloadIds.length <= maxData - cfg.intent_budget) {
      intentIds = intentIds.slice(0, maxData - payloadIds.length);
    } else if (intentIds.length <= cfg.intent_budget) {
      payloadIds = payloadIds.slice(0, maxData - intentIds.length);
    } else {
      intentIds = intentIds.slice(0, cfg.intent_budget);
      payloadIds = payloadIds.slice(0, maxData - cfg.intent_budget);
    }
  }

  const combined = [clsId, ...intentIds, sepId, ...payloadIds, sepId];
  const inputIds = new BigInt64Array(cfg.max_length).fill(BigInt(padId));
  const attentionMask = new BigInt64Array(cfg.max_length).fill(0n);
  const tokenTypeIds = new BigInt64Array(cfg.max_length).fill(0n);

  const segBStart = 1 + intentIds.length + 1;
  for (let i = 0; i < combined.length && i < cfg.max_length; i += 1) {
    inputIds[i] = BigInt(combined[i] ?? padId);
    attentionMask[i] = 1n;
    tokenTypeIds[i] = i >= segBStart ? 1n : 0n;
  }
  return { inputIds, attentionMask, tokenTypeIds };
}
