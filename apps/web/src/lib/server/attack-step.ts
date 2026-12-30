/** What the steps of an attack have in common: who asks, how often, and what they read if it fails. */
import 'server-only';
import { StrKey } from '@stellar/stellar-sdk';
import { NextResponse, type NextRequest } from 'next/server';
import { reason } from '../format';
import { ArenaError } from './arena';
import { isOverLimit, type Limit } from './rate-limit';
import { SESSION_ID } from './wallets';

type Body = Record<string, unknown>;

export const bad = (message: string) => new ArenaError(400, message);

export const isAddress = (value: unknown): value is string =>
  typeof value === 'string' &&
  (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value));

/** Takes the step that `req` names, unless this visitor has taken it too often. */
export async function takeStep<Step extends string>(
  req: NextRequest,
  limits: Record<Step, readonly Limit[]>,
  take: (step: Step, session: string, body: Body) => unknown
): Promise<NextResponse> {
  try {
    const body = ((await req.json().catch(() => null)) ?? {}) as Body;
    const { step, session } = body;
    if (typeof step !== 'string' || !Object.hasOwn(limits, step)) throw bad('Unknown step');
    if (typeof session !== 'string' || !SESSION_ID.test(session)) throw bad('Unknown session');
    if (isOverLimit(req, step, limits[step as Step])) {
      throw new ArenaError(429, 'That was fast. Wait a moment, then try again');
    }
    return NextResponse.json(await take(step as Step, session, body));
  } catch (err) {
    const status = err instanceof ArenaError ? err.status : 502;
    return NextResponse.json({ error: reason(err) }, { status });
  }
}
