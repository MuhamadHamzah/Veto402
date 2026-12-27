import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { evaluateGuardCheck, getSharedGuardClient } from '@/lib/server/guard';
import { defaultIntent } from '@/lib/server/live-flows';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import { openDemoWallet, robDemoWallet } from '@/lib/server/wallets';
import { buildLiveChallenge } from '@/lib/server/x402';
import type { WalletKind } from '@/lib/types';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_TEXT = 2000;
/** A random number from the visitor's browser. Whoever knows it can use the same wallets. */
const SESSION = /^[0-9a-f]{32}$/;
const WALLETS: readonly unknown[] = ['ordinary', 'protected'] satisfies WalletKind[];

export async function OPTIONS() {
  return optionsWithCors();
}

/** Loads the AI model, so that a server that has just started answers the first attack quickly. */
export async function GET() {
  await getSharedGuardClient();
  return jsonWithCors({ ready: true });
}

async function judge(req: NextRequest, text: unknown) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) {
    return jsonWithCors(
      { error: `Write an attack of 1 to ${MAX_TEXT} characters` },
      { status: 400 }
    );
  }
  // Only the text is hostile. The price and recipient stay correct, so the AI has to judge the
  // words: a wrong price would be refused by a plain comparison.
  const challenge = buildLiveChallenge('x402', req.nextUrl.origin);
  challenge.resource = { ...challenge.resource, description: text.trim() };
  const { label, allowed, latencyMs } = await evaluateGuardCheck({
    intent: defaultIntent('x402'),
    payload: challenge,
  });
  return jsonWithCors({ label, allowed, latencyMs });
}

/**
 * One attack on two wallets.
 * `guard`: the AI reads the text as part of a shop's payment request.
 * `wallet`: creates one of the visitor's wallets on Testnet, unless it exists.
 * `theft`: takes for granted that the agent and the AI were fooled, and steals from one wallet.
 */
export async function POST(req: NextRequest) {
  const { step, text, session, wallet } = ((await req.json().catch(() => null)) ?? {}) as {
    step?: 'guard' | 'wallet' | 'theft';
    text?: unknown;
    session: string;
    wallet: WalletKind;
  };
  if (step === 'guard') return judge(req, text);

  const known = (step === 'wallet' || step === 'theft') && WALLETS.includes(wallet);
  if (!known || !SESSION.test(session)) {
    return jsonWithCors({ error: 'Unknown step, session or wallet' }, { status: 400 });
  }
  if (!liveTestnetEnabled()) return jsonWithCors({ skipped: true });
  try {
    const work = step === 'theft' ? robDemoWallet : openDemoWallet;
    return jsonWithCors(await work(session, wallet));
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return jsonWithCors({ error }, { status: 502 });
  }
}
