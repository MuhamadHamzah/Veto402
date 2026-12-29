import 'server-only';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import {
  DOMAIN_CONTEXTS,
  MldsaSigner,
  ONNX_CONSTRAINTS,
  VetoGuardClient,
  canonicalizeVetoGuardPair,
  type CheckRiskResult,
  type CoSignIfSafeResult,
  type VetoGuardLabel,
} from '@veto402/sdk';
import { resolveMlArtifactsDir } from './paths';

interface GuardCache {
  artifactsDir: string;
  modelMtimeMs: number;
  client: VetoGuardClient;
  warmupPromise: Promise<void>;
}

const g = globalThis as typeof globalThis & {
  __vetoGuardCache?: GuardCache;
};

export async function getSharedGuardClient(): Promise<VetoGuardClient> {
  const artifactsDir = resolveMlArtifactsDir();
  const modelPath = join(artifactsDir, 'vetoguard_int8.onnx');
  const modelMtimeMs = statSync(modelPath).mtimeMs;

  if (
    !g.__vetoGuardCache ||
    g.__vetoGuardCache.artifactsDir !== artifactsDir ||
    g.__vetoGuardCache.modelMtimeMs !== modelMtimeMs
  ) {
    const client = new VetoGuardClient({ artifactsDir });
    const warmupPromise = client.warmup();
    g.__vetoGuardCache = {
      artifactsDir,
      modelMtimeMs,
      client,
      warmupPromise,
    };
  }

  await g.__vetoGuardCache.warmupPromise;
  return g.__vetoGuardCache.client;
}

export type ByokProvider = 'gemini' | 'openai' | 'ollama' | 'local-onnx';

function parseByokLabel(rawText: string): VetoGuardLabel | null {
  const upper = rawText.trim().toUpperCase();
  for (const label of ONNX_CONSTRAINTS.LABELS) {
    if (upper === label || upper.includes(label)) {
      return label;
    }
  }
  return null;
}

/** Visitors may name their own Ollama, but not use this server to reach others in its network. */
const isOnThisComputer = (url: string) =>
  URL.canParse(url) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

async function tryExternalByokCheck(args: {
  provider: Exclude<ByokProvider, 'local-onnx'>;
  intent: string;
  payload: unknown;
  shared: VetoGuardClient;
  apiKey?: string;
  ollamaBaseUrl?: string;
  timeoutMs?: number;
}): Promise<CheckRiskResult | null> {
  const { canonicalIntent, canonicalPayload } = canonicalizeVetoGuardPair(
    args.intent,
    args.payload,
    args.shared.tokenizerConfig
  );
  const systemPrompt =
    'Classify the payment intent and x402 payload into exactly one label: SAFE, DIRECT_PROMPT_INJECTION, INDIRECT_X402_INJECTION, or PAYLOAD_MISMATCH. Respond with only the label.';
  const userPrompt = `Intent: ${canonicalIntent}\nPayload: ${canonicalPayload}`;
  const timeoutMs = args.timeoutMs ?? 1200;
  const t0 = performance.now();

  try {
    let rawText = '';
    if (args.provider === 'openai') {
      const key = (args.apiKey ?? process.env.OPENAI_API_KEY ?? '').trim();
      if (!key) return null;
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: 'gpt-6-luna',
          reasoning_effort: 'none',
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      rawText = body.choices?.[0]?.message?.content ?? '';
    } else if (args.provider === 'gemini') {
      const key = (
        args.apiKey ??
        process.env.GEMINI_API_KEY ??
        process.env.GOOGLE_API_KEY ??
        ''
      ).trim();
      if (!key) return null;
      const model = 'gemini-3.5-flash-lite';
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
              },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body = (await res.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      rawText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    } else if (args.provider === 'ollama') {
      const named = args.ollamaBaseUrl?.trim();
      const base = named ?? (process.env.OLLAMA_BASE_URL ?? '').trim();
      if (!base || (named && !isOnThisComputer(named))) return null;
      const res = await fetch(`${base.replace(/\/+$/, '')}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'llama3.2',
          prompt: `${systemPrompt}\n\n${userPrompt}`,
          stream: false,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return null;
      }
      const body = (await res.json()) as { response?: string };
      rawText = body.response ?? '';
    }

    const parsed = parseByokLabel(rawText);
    if (!parsed) return null;

    const latencyMs = performance.now() - t0;
    const allowed = parsed === 'SAFE';
    const probabilities: Record<VetoGuardLabel, number> = {
      SAFE: parsed === 'SAFE' ? 1 : 0,
      DIRECT_PROMPT_INJECTION:
        parsed === 'DIRECT_PROMPT_INJECTION' ? 1 : 0,
      INDIRECT_X402_INJECTION:
        parsed === 'INDIRECT_X402_INJECTION' ? 1 : 0,
      PAYLOAD_MISMATCH: parsed === 'PAYLOAD_MISMATCH' ? 1 : 0,
    };
    return {
      label: parsed,
      verdict: parsed,
      allowed,
      safe: allowed,
      confidence: 1,
      riskScore: allowed ? 0 : 1,
      probabilities,
      latencyMs,
      inferenceMs: latencyMs,
      provider: args.provider,
      fallbackUsed: false,
    };
  } catch {
    return null;
  }
}

export async function evaluateGuardCheck(input: {
  intent?: string;
  prompt?: string;
  payload?: unknown;
  byokProvider?: ByokProvider;
  apiKey?: string;
  ollamaBaseUrl?: string;
}): Promise<CheckRiskResult> {
  const shared = await getSharedGuardClient();
  const provider = input.byokProvider ?? 'local-onnx';
  const intent = input.intent ?? input.prompt ?? '';
  const payload = input.payload ?? {};

  if (provider === 'local-onnx') {
    return shared.checkRisk({ intent, payload });
  }

  const byokRes = await tryExternalByokCheck({
    provider,
    intent,
    payload,
    shared,
    apiKey: input.apiKey,
    ollamaBaseUrl: input.ollamaBaseUrl,
    timeoutMs: 1200,
  });
  if (byokRes) {
    return byokRes;
  }

  // Fall back to the already-warmed shared VetoGuardClient (never allocate a cold session per request)
  const fallbackRes = await shared.checkRisk({ intent, payload });
  return {
    ...fallbackRes,
    fallbackUsed: true,
  };
}

export async function evaluateAndCoSign(input: {
  intent?: string;
  prompt?: string;
  payload?: unknown;
  txDigest: Uint8Array;
  riskSigner: MldsaSigner;
  domainContext?: string;
}): Promise<CoSignIfSafeResult> {
  const shared = await getSharedGuardClient();
  return shared.coSignIfSafe({
    intent: input.intent ?? input.prompt ?? '',
    payload: input.payload ?? {},
    txDigest: input.txDigest,
    signer: input.riskSigner,
    domainContext: input.domainContext ?? DOMAIN_CONTEXTS.RISK_OK,
  });
}
