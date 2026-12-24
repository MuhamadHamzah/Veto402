import { describe, expect, it } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import {
  DOMAIN_CONTEXTS,
  MLDSA_ALGS,
  MLDSA_ALG_IDS,
  ONNX_CONSTRAINTS,
  OZ_ACCOUNT_LIMITS,
  STELLAR_IDENTIFIERS,
  assertNotMuxedStrKey,
  buildAuthorizationPayment,
  buildKeyCommitment,
  decodeMuxedContractStrKey,
  decodeMuxedContractWithSdk,
  decodeSigData,
  encodeBase64Json,
  encodeBase64UrlNoPad,
  encodeMuxedContractPayloadWithSdk,
  encodeMuxedContractStrKey,
  encodeMuxedContractWithSdk,
  encodeSigData,
  evaluateCap88Cooldown,
  isValidMuxedContractStrKey,
  matchesKeyCommitment,
  mldsaKeygen,
  mldsaSign,
  mldsaVerify,
  parseAuthorizationPayment,
  parseKeyCommitment,
  parsePaymentRequired,
  parsePaymentResponse,
  parseWwwAuthenticatePayment,
  verifyCorsHeaders,
  type MldsaAlgId,
} from './contracts.ts';
import {
  assertZeroSecretEnv,
  getEnvConfig,
  scanTextForLeakedSecrets,
} from './env.ts';
import { TEST_IDS } from './selectors.ts';

describe('Veto402 E2E Fixtures Smoke Suite', () => {
  it('verifies ML-DSA-44/65/87 keygen, domain-context sign/verify, 33B commitment, and sig_data round-trip', () => {
    const message = new Uint8Array(32).fill(0xab);
    const cases: Array<{ algId: MldsaAlgId; context: string }> = [
      { algId: MLDSA_ALG_IDS.ML_DSA_44, context: DOMAIN_CONTEXTS.RISK_OK },
      { algId: MLDSA_ALG_IDS.ML_DSA_65, context: DOMAIN_CONTEXTS.POLICY_UPDATE },
      { algId: MLDSA_ALG_IDS.ML_DSA_87, context: DOMAIN_CONTEXTS.KILLSWITCH },
    ];

    for (const { algId, context } of cases) {
      const spec = MLDSA_ALGS[algId];
      const { publicKey, secretKey } = mldsaKeygen(algId);
      expect(publicKey.length).toBe(spec.pkBytes);

      const commitment = buildKeyCommitment(algId, publicKey);
      expect(commitment.length).toBe(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE);
      expect(commitment.length).toBeLessThanOrEqual(OZ_ACCOUNT_LIMITS.MAX_EXTERNAL_KEY_SIZE);

      const parsedKey = parseKeyCommitment(commitment);
      expect(parsedKey.algId).toBe(algId);

      const sig = mldsaSign(algId, message, secretKey, context);
      expect(sig.length).toBe(spec.sigBytes);
      expect(mldsaVerify(algId, sig, message, publicKey, context)).toBe(true);
      expect(mldsaVerify(algId, sig, message, publicKey, 'wrong:context')).toBe(false);
      expect(mldsaVerify(algId, sig, message, publicKey)).toBe(false);

      const sigData = encodeSigData({ algId, pk: publicKey, sig, context });
      expect(matchesKeyCommitment(commitment, sigData)).toBe(true);

      const decoded = decodeSigData(sigData);
      expect(decoded.algId).toBe(algId);
      expect(decoded.pk).toEqual(publicKey);
      expect(decoded.sig).toEqual(sig);
      expect(new TextDecoder().decode(decoded.context)).toBe(context);
    }
  });

  it('enforces sig_data and commitment boundary/negative rules (255B vs 256B context, truncation, mismatch)', () => {
    const { publicKey, secretKey } = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const msg = new TextEncoder().encode('tx-digest-32-bytes-placeholder!!');

    const ctx255 = new Uint8Array(255).fill(0x41);
    const sig255 = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, secretKey, ctx255);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_44, sig255, msg, publicKey, ctx255)).toBe(true);
    const sigData255 = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: publicKey,
      sig: sig255,
      context: ctx255,
    });
    expect(decodeSigData(sigData255).context.length).toBe(255);

    const ctx256 = new Uint8Array(256).fill(0x41);
    expect(() =>
      encodeSigData({
        algId: MLDSA_ALG_IDS.ML_DSA_44,
        pk: publicKey,
        sig: sig255,
        context: ctx256,
      })
    ).toThrow(/MAX_CONTEXT_LEN/);

    expect(() => decodeSigData(sigData255.slice(0, sigData255.length - 1))).toThrow();

    const otherKey = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44).publicKey;
    const otherCommitment = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_44, otherKey);
    expect(matchesKeyCommitment(otherCommitment, sigData255)).toBe(false);
  });

  it('verifies CAP-84 W... StrKey encoding/decoding parity with @stellar/stellar-sdk for 0n and u64::MAX', () => {
    const contractId32 = StrKey.decodeContract(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC);
    const testIds = [0n, 42n, 18446744073709551615n];

    for (const muxId of testIds) {
      const wPure = encodeMuxedContractStrKey(contractId32, muxId);
      const wSdkStr = encodeMuxedContractWithSdk(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC, muxId);
      const wSdkBuf = encodeMuxedContractPayloadWithSdk(contractId32, muxId);

      expect(wPure.length).toBe(69);
      expect(wPure.startsWith('W')).toBe(true);
      expect(wPure).toBe(wSdkStr);
      expect(wPure).toBe(wSdkBuf);
      expect(isValidMuxedContractStrKey(wPure)).toBe(true);

      const decPure = decodeMuxedContractStrKey(wPure);
      const decSdk = decodeMuxedContractWithSdk(wPure);
      expect(decPure.muxId).toBe(muxId);
      expect(decSdk.muxId).toBe(muxId);
      expect(decSdk.baseAddress).toBe(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC);
      expect(decPure.contractId).toEqual(contractId32);

      expect(() => assertNotMuxedStrKey(wPure)).toThrow(TypeError);
    }

    const corrupted = `${encodeMuxedContractStrKey(contractId32, 1n).slice(0, 68)}A`;
    expect(isValidMuxedContractStrKey(corrupted)).toBe(false);
    expect(() => assertNotMuxedStrKey(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC)).not.toThrow();
  });

  it('evaluates CAP-88 cooldown invariants when consecutive ledgers share delta_t == 0s', () => {
    const sameLedger = evaluateCap88Cooldown({
      lastSeq: 500,
      lastTs: 1_766_000_000,
      currentSeq: 500,
      currentTs: 1_766_000_000,
      minLedgerCooldown: 1,
      minSecCooldown: 0,
    });
    expect(sameLedger.allowed).toBe(false);
    expect(sameLedger.deltaTs).toBe(0);

    const nextLedgerSameSecond = evaluateCap88Cooldown({
      lastSeq: 500,
      lastTs: 1_766_000_000,
      currentSeq: 501,
      currentTs: 1_766_000_000,
      minLedgerCooldown: 1,
      minSecCooldown: 0,
    });
    expect(nextLedgerSameSecond.allowed).toBe(true);
    expect(nextLedgerSameSecond.deltaSeq).toBe(1);
    expect(nextLedgerSameSecond.deltaTs).toBe(0);

    const blockedBySeconds = evaluateCap88Cooldown({
      lastSeq: 500,
      lastTs: 1_766_000_000,
      currentSeq: 501,
      currentTs: 1_766_000_000,
      minLedgerCooldown: 1,
      minSecCooldown: 5,
    });
    expect(blockedBySeconds.allowed).toBe(false);
  });

  it('validates x402 v2 Base64 JSON, MPP Base64url-nopad, and CORS expose/allow headers', () => {
    const prHeader = encodeBase64Json({
      x402Version: 2,
      error: 'PAYMENT-SIGNATURE header is required',
      resource: { url: 'http://127.0.0.1:3000/api/x402/approved', mimeType: 'application/json' },
      accepts: [
        {
          scheme: 'exact',
          network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
          amount: '100000',
          asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
          payTo: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
          maxTimeoutSeconds: 60,
        },
      ],
    });
    const pr = parsePaymentRequired(prHeader);
    expect(pr.accepts[0]?.amount).toBe('100000');

    const respHeader = encodeBase64Json({
      success: true,
      transaction: 'abc123',
      network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
      payer: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
    });
    const resp = parsePaymentResponse(respHeader);
    expect(resp.success).toBe(true);

    const reqB64u = encodeBase64UrlNoPad({
      amount: '100000',
      currency: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      recipient: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      methodDetails: { network: STELLAR_IDENTIFIERS.TESTNET_NETWORK, feePayer: true },
    });
    expect(reqB64u).not.toContain('=');

    const futureIso = new Date(Date.now() + 60_000).toISOString();
    const wwwAuth = `Payment id="chg_1", realm="veto402", method="stellar", intent="charge", request="${reqB64u}", expires="${futureIso}"`;
    const challenge = parseWwwAuthenticatePayment(wwwAuth);
    expect(challenge.request.amount).toBe('100000');

    const authHeader = buildAuthorizationPayment({
      challenge: { id: challenge.id },
      payload: { type: 'transaction', transaction: 'AAAA' },
      source: 'did:pkh:stellar:testnet:GABC',
    });
    const decodedAuth = parseAuthorizationPayment<{ challenge: { id: string } }>(authHeader);
    expect(decodedAuth.challenge.id).toBe('chg_1');

    const okHeaders = new Headers({
      'Access-Control-Expose-Headers':
        'PAYMENT-REQUIRED, PAYMENT-RESPONSE, WWW-Authenticate, Payment-Receipt',
      'Access-Control-Allow-Headers': 'PAYMENT-SIGNATURE, Authorization, Content-Type',
    });
    expect(verifyCorsHeaders(okHeaders).ok).toBe(true);

    const missingHeaders = new Headers({
      'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    const corsFail = verifyCorsHeaders(missingHeaders);
    expect(corsFail.ok).toBe(false);
    expect(corsFail.missingExpose).toContain('PAYMENT-RESPONSE');
    expect(corsFail.missingAllow).toContain('PAYMENT-SIGNATURE');
  });

  it('verifies frozen TEST_IDS uniqueness, ONNX label spec, and env zero-secret helpers', () => {
    const values = Object.values(TEST_IDS);
    expect(values.length).toBeGreaterThan(40);
    expect(new Set(values).size).toBe(values.length);
    expect(ONNX_CONSTRAINTS.LABELS).toEqual([
      'SAFE',
      'DIRECT_PROMPT_INJECTION',
      'INDIRECT_X402_INJECTION',
      'PAYLOAD_MISMATCH',
    ]);

    const cfg = getEnvConfig({});
    expect(cfg.webUrl).toBe('http://127.0.0.1:3000');
    expect(cfg.liveTestnet).toBe(false);
    expect(cfg.requireFullStack).toBe(false);

    const envCheck = assertZeroSecretEnv({});
    expect(envCheck.zeroSecretClean).toBe(true);

    const fakeSeed = `S${'A'.repeat(55)}`;
    expect(scanTextForLeakedSecrets(`SEED=${fakeSeed}`).length).toBe(1);
    expect(scanTextForLeakedSecrets('OPENAI_API_KEY=').length).toBe(0);
  });
});
