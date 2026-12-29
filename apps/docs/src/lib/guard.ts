import { APP } from './links';

const WAIT_MS = 25_000;

/** Asks the AI guard on veto402.tech which offers it would sign for a sentence. */
export async function judge(purpose: string, offers: string[]): Promise<{ fits: boolean[]; ms: number }> {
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
  const answer = (await response.json().catch(() => ({}))) as {
    verdicts?: string[];
    latencyMs?: number;
    error?: string;
  };
  if (!response.ok || !answer.verdicts) throw new Error(answer.error ?? 'The guard could not read this. Try again.');
  return {
    fits: answer.verdicts.map((verdict) => verdict === 'SAFE'),
    ms: Math.max(1, Math.round(answer.latencyMs ?? 0)),
  };
}
