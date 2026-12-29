/** Calls from the browser to the demo routes of this site. */

/** A random number that our server makes the demo keys from. Whoever knows it can use them. */
export function newSession(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

let session: string | undefined;

/** The same number for everything on this page, so that its demos use the same wallets. */
export const pageSession = () => (session ??= newSession());

export async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (data.skipped) throw new Error('This server runs without Stellar Testnet. Only the AI answers.');
  if (!res.ok) throw new Error(data.error ?? 'The server did not answer. Try again.');
  return data;
}
