import { DOMAIN_CONTEXTS, encodeSigData } from '@veto402/sdk';
import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { evaluateGuardCheck, type ByokProvider } from '@/lib/server/guard';
import { isOverLimit, type Limit } from '@/lib/server/rate-limit';
import { getActiveVault, resolveSessionIdFromRequest } from '@/lib/server/vault-store';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** How often one visitor may use the AI services that this server has keys for. */
const SERVER_KEY_LIMITS: Limit[] = [
  [10, 60],
  [100, 86_400],
];

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      intent?: string;
      prompt?: string;
      payload?: unknown;
      byokProvider?: ByokProvider;
      apiKey?: string;
      ollamaBaseUrl?: string;
      txDigestHex?: string;
      signCoSig?: boolean;
      vaultId?: string;
    };

    const intent = body.intent ?? body.prompt ?? '';
    const payload = body.payload ?? {};

    const { byokProvider = 'local-onnx' } = body;
    const usesServerKey = byokProvider !== 'local-onnx' && !body.apiKey;
    const tooOften = usesServerKey && isOverLimit(req, 'byok', SERVER_KEY_LIMITS);
    const res = await evaluateGuardCheck({
      intent,
      payload,
      byokProvider,
      // Without a key or an address, the local model answers.
      apiKey: tooOften ? '' : body.apiKey,
      ollamaBaseUrl: tooOften ? '' : body.ollamaBaseUrl,
    });

    let coSignatureHex: string | undefined;
    let sigDataHex: string | undefined;

    if (body.signCoSig && res.allowed && res.label === 'SAFE') {
      const sessionId = resolveSessionIdFromRequest(req);
      const { vault } = getActiveVault(body.vaultId, sessionId);
      const digestHex = (body.txDigestHex || '00'.repeat(32)).replace(/^0x/, '');
      const txDigest = new Uint8Array(Buffer.from(digestHex, 'hex'));
      const sig = vault.riskSigner.sign(txDigest, DOMAIN_CONTEXTS.RISK_OK);
      const sigData = encodeSigData({
        algId: vault.riskSigner.algId,
        pk: vault.riskSigner.publicKey,
        sig,
        context: DOMAIN_CONTEXTS.RISK_OK,
      });
      coSignatureHex = Buffer.from(sig).toString('hex');
      sigDataHex = Buffer.from(sigData).toString('hex');
    }

    return jsonWithCors({
      label: res.label,
      verdict: res.verdict,
      allowed: res.allowed,
      safe: res.safe,
      confidence: res.confidence,
      riskScore: res.riskScore,
      probabilities: res.probabilities,
      latencyMs: res.latencyMs,
      inferenceMs: res.inferenceMs,
      provider: res.provider,
      fallbackUsed: res.fallbackUsed,
      ...(coSignatureHex && sigDataHex
        ? {
            coSignature: coSignatureHex,
            sigDataHex,
          }
        : {}),
    });
  } catch (err) {
    return jsonWithCors(
      {
        error: err instanceof Error ? err.message : String(err),
        errorReason: err instanceof Error ? err.message : String(err),
      },
      { status: 400 }
    );
  }
}
