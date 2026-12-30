import { StrKey } from '@stellar/stellar-sdk';
import {
  buyWithDemoAgent,
  demoAgentKeys,
  doubtWithDemoAgent,
  prepareDemoAgent,
  stealWithDemoAgent,
  strayWithDemoAgent,
} from '@/lib/server/agent';
import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import { SESSION_ID } from '@/lib/server/wallets';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** What a visitor can tell the demo agent to do with their wallet. */
const STEPS = new Map<unknown, (session: string, wallet: string, origin: string) => unknown>([
  ['prepare', prepareDemoAgent],
  ['buy', buyWithDemoAgent],
  ['doubt', doubtWithDemoAgent],
  ['stray', strayWithDemoAgent],
  ['steal', stealWithDemoAgent],
]);

export async function OPTIONS() {
  return optionsWithCors();
}

export async function POST(req: NextRequest) {
  const { step, session, wallet } = (await req.json().catch(() => null)) ?? {};
  const work = STEPS.get(step);
  const known = step === 'keys' || (work && StrKey.isValidContract(String(wallet)));
  if (!known || !SESSION_ID.test(session)) {
    return jsonWithCors({ error: 'Unknown step, session or wallet' }, { status: 400 });
  }
  if (!liveTestnetEnabled()) return jsonWithCors({ skipped: true });
  const { origin } = req.nextUrl;
  try {
    if (!work) return jsonWithCors(await demoAgentKeys(session, origin));
    return jsonWithCors((await work(session, wallet, origin)) ?? { ready: true });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return jsonWithCors({ error }, { status: 502 });
  }
}
