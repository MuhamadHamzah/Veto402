import { APP } from './links';

const WAIT_MS = 25_000;

/** What the guard does with an offer. `asks`: the AI is not sure, so the owner decides. */
export type Answer = 'buys' | 'asks' | 'refuses';

const ANSWERS: Record<string, Answer> = { SAFE: 'buys', UNSURE: 'asks' };

/** Asks the AI guard on veto402.tech what it would do with each offer, for a sentence. */
export async function judge(purpose: string, offers: string[]): Promise<{ answers: Answer[]; ms: number }> {
  let response: Response;
  try {
    response = await fetch(`${APP}/api/guard/purpose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ purpose, offers }),
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch {
    throw new Error('The guard does not answer right now. Check your connection, then change the sentence.');
  }
  const body = (await response.json().catch(() => ({}))) as {
    verdicts?: string[];
    latencyMs?: number;
    error?: string;
  };
  if (!response.ok || !body.verdicts) throw new Error(body.error ?? 'The guard could not read this. Try again.');
  return {
    answers: body.verdicts.map((verdict) => ANSWERS[verdict] ?? 'refuses'),
    ms: Math.max(1, Math.round(body.latencyMs ?? 0)),
  };
}
