/** Answers that many visitors share for a while. Every server keeps its own. */
import 'server-only';

const answers = new Map<string, { until: number; answer: Promise<unknown> }>();

/** Asks once for all visitors who want to know the same at about the same time. */
export function cached<T>(question: string, ms: number, ask: () => Promise<T>): Promise<T> {
  const now = Date.now();
  for (const [key, { until }] of answers) if (until <= now) answers.delete(key);
  const known = answers.get(question);
  if (known) return known.answer as Promise<T>;
  const answer = ask();
  answers.set(question, { until: now + ms, answer });
  answer.catch(() => answers.delete(question));
  return answer;
}

/** Asks again the next time, because the answer has just changed. */
export function forget(...questions: string[]): void {
  for (const question of questions) answers.delete(question);
}
