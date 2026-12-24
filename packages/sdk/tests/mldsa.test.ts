import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DOMAIN_CONTEXTS,
  MLDSA_ALGS,
  MLDSA_ALG_IDS,
  MldsaSigner,
  OZ_ACCOUNT_LIMITS,
  buildKeyCommitment,
  decodeSigData,
  encodeSigData,
  matchesKeyCommitment,
  parseKeyCommitment,
} from '../src/index.js';

describe('MldsaSigner & Binary Framing', () => {
  it('generates exact FIPS 204 key and signature lengths for ML-DSA-44/65/87 (string & numeric alg IDs)', () => {
    const msg = new Uint8Array(createHash('sha256').update('fips204-msg').digest());

    const cases = [
      { algName: 'ML-DSA-44' as const, algId: MLDSA_ALG_IDS.ML_DSA_44, ctx: DOMAIN_CONTEXTS.RISK_OK },
      { algName: 'ML-DSA-65' as const, algId: MLDSA_ALG_IDS.ML_DSA_65, ctx: DOMAIN_CONTEXTS.POLICY_UPDATE },
      { algName: 'ML-DSA-87' as const, algId: MLDSA_ALG_IDS.ML_DSA_87, ctx: DOMAIN_CONTEXTS.KILLSWITCH },
    ];

    for (const c of cases) {
      const spec = MLDSA_ALGS[c.algId];
      const byName = MldsaSigner.generate(c.algName);
      const byId = MldsaSigner.generate(c.algId);

      expect(byName.publicKey).toHaveLength(spec.pkBytes);
      expect(byId.publicKey).toHaveLength(spec.pkBytes);

      const sig = byName.sign(msg, c.ctx);
      expect(sig).toHaveLength(spec.sigBytes);
      expect(byName.verify(sig, msg, c.ctx)).toBe(true);
      expect(MldsaSigner.verify(c.algId, sig, msg, byName.publicKey, c.ctx)).toBe(true);

      const commitment = byName.getCommitment();
      expect(commitment).toHaveLength(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE);
      expect(commitment[0]).toBe(c.algId);
      expect(Buffer.from(byName.commitment)).toEqual(Buffer.from(commitment));
      expect(Buffer.from(byName.buildCommitment())).toEqual(Buffer.from(commitment));
      expect(Buffer.from(byName.toCommitment())).toEqual(Buffer.from(commitment));
      expect(Buffer.from(buildKeyCommitment(c.algId, byName.publicKey))).toEqual(
        Buffer.from(commitment)
      );

      const parsedCommit = parseKeyCommitment(commitment);
      expect(parsedCommit.algId).toBe(c.algId);
    }
  });

  it('rejects unsupported ML-DSA algorithm IDs (0x00, 0x04, 0xFF, unknown string)', () => {
    for (const bad of [0x00, 0x04, 0xff, Number.NaN, 'ML-DSA-128']) {
      expect(() => MldsaSigner.generate(bad as never)).toThrow();
      expect(() => buildKeyCommitment(bad as never, new Uint8Array(1312))).toThrow();
    }
  });

  it('rejects mismatched public key length in buildKeyCommitment', () => {
    const signer44 = MldsaSigner.generate('ML-DSA-44');
    expect(() =>
      buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_65, signer44.publicKey)
    ).toThrow();
  });

  it('enforces strict context BVA (255B pass, 256B throw) and sigData framing invariants', () => {
    const signer = MldsaSigner.generate('ML-DSA-44');
    const msg = new Uint8Array(createHash('sha256').update('ctx-bva').digest());

    const ctx255 = 'a'.repeat(255);
    const ctx256 = 'a'.repeat(256);

    const sig = signer.sign(msg, ctx255);
    const encoded = signer.encodeSigData(sig, ctx255);
    const decoded = decodeSigData(encoded);
    expect(decoded.algId).toBe(MLDSA_ALG_IDS.ML_DSA_44);
    expect(Buffer.from(decoded.context).toString('utf8')).toBe(ctx255);
    expect(matchesKeyCommitment(signer.getCommitment(), encoded)).toBe(true);

    expect(() =>
      encodeSigData({
        algId: MLDSA_ALG_IDS.ML_DSA_44,
        pk: signer.publicKey,
        sig,
        context: ctx256,
      })
    ).toThrow();

    // Truncated, trailing byte, and mutated pk_len checks
    expect(() => decodeSigData(encoded.subarray(0, encoded.length - 1))).toThrow();
    const withTrailing = new Uint8Array(encoded.length + 1);
    withTrailing.set(encoded, 0);
    withTrailing[encoded.length] = 0x42;
    expect(() => decodeSigData(withTrailing)).toThrow();

    const badPkLen = encoded.slice();
    badPkLen[1] = 0x00;
    badPkLen[2] = 0x07;
    expect(() => decodeSigData(badPkLen)).toThrow();
  });

  it('returns false on 1-byte tamper in signature, message, or context', () => {
    const signer = MldsaSigner.generate('ML-DSA-65');
    const msg = new Uint8Array(createHash('sha256').update('tamper-test').digest());
    const sig = signer.sign(msg, DOMAIN_CONTEXTS.POLICY_UPDATE);

    const badSig = sig.slice();
    badSig[5] = (badSig[5] ?? 0) ^ 0xff;
    const badMsg = msg.slice();
    badMsg[0] = (badMsg[0] ?? 0) ^ 0xff;

    expect(signer.verify(badSig, msg, DOMAIN_CONTEXTS.POLICY_UPDATE)).toBe(false);
    expect(signer.verify(sig, badMsg, DOMAIN_CONTEXTS.POLICY_UPDATE)).toBe(false);
    expect(signer.verify(sig, msg, DOMAIN_CONTEXTS.KILLSWITCH)).toBe(false);
  });
});
