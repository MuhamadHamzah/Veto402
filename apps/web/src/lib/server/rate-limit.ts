/**
 * Slows down visitors who send too many requests. Every server counts for itself, so this stops one
 * busy visitor, but not a crowd. What must never be exceeded is counted on the ledger, see arena.ts.
 */
import 'server-only';
import type { NextRequest } from 'next/server';

/** At most `count` requests in `seconds`. */
export type Limit = readonly [count: number, seconds: number];

const MAX_VISITORS = 10_000;
const visits = new Map<string, number[]>();

/** Vercel sets these headers itself, so a visitor cannot invent an address there. */
function visitor(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const address = req.headers.get('x-real-ip') ?? forwarded ?? 'local';
  // One IPv6 connection has 2^64 addresses, so they count as one.
  return address.includes(':') ? address.split(':').slice(0, 4).join(':') : address;
}

/** Counts this request, unless the visitor is over one of the limits. Returns whether they are. */
export function isOverLimit(req: NextRequest, action: string, limits: readonly Limit[]): boolean {
  const key = `${action} ${visitor(req)}`;
  const now = Date.now();
  const longest = Math.max(...limits.map(([, seconds]) => seconds));
  const recent = (visits.get(key) ?? []).filter((at) => at > now - longest * 1000);
  const over = limits.some(
    ([count, seconds]) => recent.filter((at) => at > now - seconds * 1000).length >= count
  );
  if (!over) recent.push(now);
  visits.delete(key); // Moves the visitor to the end, so that the first one is the longest away.
  visits.set(key, recent);
  if (visits.size > MAX_VISITORS) visits.delete(visits.keys().next().value!);
  return over;
}
