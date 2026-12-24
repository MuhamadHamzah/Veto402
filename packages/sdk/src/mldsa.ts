import { createHash } from 'node:crypto';
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js';
import {
  MLDSA_ALGS,
  MLDSA_ALG_IDS,
  OZ_ACCOUNT_LIMITS,
  type MldsaAlgId,
  type MldsaAlgInput,
  type MldsaAlgName,
  type MldsaAlgSpec,
} from './constants.js';

export interface SigDataComponents {
  algId: MldsaAlgId;
  pk: Uint8Array;
  sig: Uint8Array;
  context: Uint8Array;
}

export interface KeyCommitmentComponents {
  algId: MldsaAlgId;
  spec: MldsaAlgSpec;
  pkHash: Uint8Array;
}

export interface EncodeSigDataInput {
  algId?: MldsaAlgInput;
  alg?: MldsaAlgInput;
  pk: Uint8Array;
  sig: Uint8Array;
  context?: Uint8Array | string;
}

function sha256Bytes(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

export function resolveAlgSpec(alg: MldsaAlgInput): MldsaAlgSpec {
  if (alg === MLDSA_ALG_IDS.ML_DSA_44 || alg === 'ML-DSA-44') {
    return MLDSA_ALGS[MLDSA_ALG_IDS.ML_DSA_44];
  }
  if (alg === MLDSA_ALG_IDS.ML_DSA_65 || alg === 'ML-DSA-65') {
    return MLDSA_ALGS[MLDSA_ALG_IDS.ML_DSA_65];
  }
  if (alg === MLDSA_ALG_IDS.ML_DSA_87 || alg === 'ML-DSA-87') {
    return MLDSA_ALGS[MLDSA_ALG_IDS.ML_DSA_87];
  }
  throw new Error(`Unsupported ML-DSA algorithm: ${String(alg)}`);
}

function getNobleImpl(algId: MldsaAlgId) {
  switch (algId) {
    case MLDSA_ALG_IDS.ML_DSA_44:
      return ml_dsa44;
    case MLDSA_ALG_IDS.ML_DSA_65:
      return ml_dsa65;
    case MLDSA_ALG_IDS.ML_DSA_87:
      return ml_dsa87;
  }
}

export function normalizeContext(context?: Uint8Array | string): Uint8Array {
  if (context === undefined) {
    return new Uint8Array(0);
  }
  const bytes =
    typeof context === 'string'
      ? new TextEncoder().encode(context)
      : context instanceof Uint8Array
        ? context
        : null;
  if (!bytes) {
    throw new TypeError('ML-DSA context must be a string or Uint8Array');
  }
  if (bytes.length > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    throw new Error(
      `Context length ${bytes.length} exceeds MAX_CONTEXT_LEN (${OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN})`
    );
  }
  return bytes;
}

export function buildKeyCommitment(alg: MldsaAlgInput, pk: Uint8Array): Uint8Array {
  const spec = resolveAlgSpec(alg);
  if (!(pk instanceof Uint8Array)) {
    throw new TypeError('Public key must be a Uint8Array');
  }
  if (pk.length !== spec.pkBytes) {
    throw new Error(
      `Invalid public key length for ${spec.name}: expected ${spec.pkBytes} bytes, got ${pk.length}`
    );
  }
  const commitment = new Uint8Array(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE);
  commitment[0] = spec.algId;
  commitment.set(sha256Bytes(pk), 1);
  return commitment;
}

export function parseKeyCommitment(keyData: Uint8Array): KeyCommitmentComponents {
  if (!(keyData instanceof Uint8Array)) {
    throw new TypeError('keyData must be a Uint8Array');
  }
  if (keyData.length !== OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE) {
    throw new Error(
      `Invalid key commitment length: expected ${OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE} bytes, got ${keyData.length}`
    );
  }
  const spec = resolveAlgSpec(keyData[0]!);
  return {
    algId: spec.algId,
    spec,
    pkHash: keyData.slice(1, 33),
  };
}

export function encodeSigData(input: EncodeSigDataInput): Uint8Array {
  const rawAlg = input.algId ?? input.alg;
  if (rawAlg === undefined) {
    throw new Error('encodeSigData requires algId or alg');
  }
  const spec = resolveAlgSpec(rawAlg);
  if (!(input.pk instanceof Uint8Array) || input.pk.length !== spec.pkBytes) {
    throw new Error(
      `Invalid public key length for ${spec.name}: expected ${spec.pkBytes}, got ${input.pk?.length ?? 'invalid'}`
    );
  }
  if (!(input.sig instanceof Uint8Array) || input.sig.length !== spec.sigBytes) {
    throw new Error(
      `Invalid signature length for ${spec.name}: expected ${spec.sigBytes}, got ${input.sig?.length ?? 'invalid'}`
    );
  }
  const ctxBytes = normalizeContext(input.context);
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
  if (!(buf instanceof Uint8Array)) {
    throw new TypeError('sig_data must be a Uint8Array');
  }
  if (buf.length < 6) {
    throw new Error(`Truncated sig_data buffer: length=${buf.length}`);
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;

  const algId = buf[offset]!;
  offset += 1;
  const spec = resolveAlgSpec(algId);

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
    throw new Error('Truncated sig_data: missing context_len');
  }
  const ctxLen = buf[offset]!;
  offset += 1;
  if (ctxLen > OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN) {
    throw new Error(`Context length ${ctxLen} exceeds MAX_CONTEXT_LEN`);
  }
  if (offset + ctxLen !== buf.length) {
    throw new Error(
      `Invalid sig_data total length: expected ${offset + ctxLen}, got ${buf.length}`
    );
  }
  const context = buf.slice(offset, offset + ctxLen);

  return { algId: spec.algId, pk, sig, context };
}

export function matchesKeyCommitment(keyData: Uint8Array, sigData: Uint8Array): boolean {
  try {
    const parsedKey = parseKeyCommitment(keyData);
    const parsedSig = decodeSigData(sigData);
    if (parsedKey.algId !== parsedSig.algId) {
      return false;
    }
    const pkHash = sha256Bytes(parsedSig.pk);
    if (pkHash.length !== parsedKey.pkHash.length) {
      return false;
    }
    for (let i = 0; i < pkHash.length; i += 1) {
      if (pkHash[i] !== parsedKey.pkHash[i]) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export class MldsaSigner {
  readonly algId: MldsaAlgId;
  readonly algorithm: MldsaAlgName;
  readonly spec: MldsaAlgSpec;
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
  readonly commitment: Uint8Array;

  constructor(
    alg: MldsaAlgInput,
    keys: { publicKey: Uint8Array; secretKey: Uint8Array }
  ) {
    this.spec = resolveAlgSpec(alg);
    this.algId = this.spec.algId;
    this.algorithm = this.spec.name;
    if (!(keys.publicKey instanceof Uint8Array) || keys.publicKey.length !== this.spec.pkBytes) {
      throw new Error(
        `Invalid publicKey length for ${this.spec.name}: expected ${this.spec.pkBytes}, got ${keys.publicKey?.length ?? 'invalid'}`
      );
    }
    if (!(keys.secretKey instanceof Uint8Array) || keys.secretKey.length === 0) {
      throw new Error(`Invalid secretKey for ${this.spec.name}`);
    }
    this.publicKey = keys.publicKey;
    this.secretKey = keys.secretKey;
    this.commitment = buildKeyCommitment(this.algId, this.publicKey);
  }

  static generate(alg: MldsaAlgInput, seed?: Uint8Array): MldsaSigner {
    const spec = resolveAlgSpec(alg);
    const impl = getNobleImpl(spec.algId);
    const keys = seed ? impl.keygen(seed) : impl.keygen();
    return new MldsaSigner(spec.algId, keys);
  }

  static fromSeed(alg: MldsaAlgInput, seed: Uint8Array): MldsaSigner {
    if (!(seed instanceof Uint8Array) || seed.length !== 32) {
      throw new Error('ML-DSA seed must be a 32-byte Uint8Array');
    }
    return MldsaSigner.generate(alg, seed);
  }

  static verify(
    alg: MldsaAlgInput,
    signature: Uint8Array,
    message: Uint8Array,
    publicKey: Uint8Array,
    context?: Uint8Array | string
  ): boolean {
    try {
      const spec = resolveAlgSpec(alg);
      if (
        !(signature instanceof Uint8Array) ||
        signature.length !== spec.sigBytes ||
        !(publicKey instanceof Uint8Array) ||
        publicKey.length !== spec.pkBytes ||
        !(message instanceof Uint8Array)
      ) {
        return false;
      }
      const ctxBytes = normalizeContext(context);
      const impl = getNobleImpl(spec.algId);
      return ctxBytes.length > 0
        ? impl.verify(signature, message, publicKey, { context: ctxBytes })
        : impl.verify(signature, message, publicKey);
    } catch {
      return false;
    }
  }

  static buildKeyCommitment = buildKeyCommitment;
  static parseKeyCommitment = parseKeyCommitment;
  static encodeSigData = encodeSigData;
  static decodeSigData = decodeSigData;
  static matchesKeyCommitment = matchesKeyCommitment;

  getCommitment(): Uint8Array {
    return this.commitment.slice();
  }

  buildCommitment(): Uint8Array {
    return this.commitment.slice();
  }

  toCommitment(): Uint8Array {
    return this.commitment.slice();
  }

  sign(message: Uint8Array, context?: Uint8Array | string): Uint8Array {
    if (!(message instanceof Uint8Array)) {
      throw new TypeError('Message to sign must be a Uint8Array');
    }
    const ctxBytes = normalizeContext(context);
    const impl = getNobleImpl(this.algId);
    return ctxBytes.length > 0
      ? impl.sign(message, this.secretKey, { context: ctxBytes })
      : impl.sign(message, this.secretKey);
  }

  encodeSigData(sig: Uint8Array, context?: Uint8Array | string): Uint8Array {
    return encodeSigData({
      algId: this.algId,
      pk: this.publicKey,
      sig,
      context,
    });
  }

  signSigData(message: Uint8Array, context?: Uint8Array | string): Uint8Array {
    const sig = this.sign(message, context);
    return this.encodeSigData(sig, context);
  }

  verify(
    signature: Uint8Array,
    message: Uint8Array,
    context?: Uint8Array | string
  ): boolean {
    return MldsaSigner.verify(this.algId, signature, message, this.publicKey, context);
  }
}
