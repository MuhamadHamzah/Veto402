import { Keypair } from '@stellar/stellar-sdk';
import type { NextRequest } from 'next/server';
import { askAgent, askGuard, isPayee, openArena, steal } from '@/lib/server/arena';
import { bad, isAddress, takeStep } from '@/lib/server/attack-step';
import type { Limit } from '@/lib/server/rate-limit';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import type { ArenaPayment } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_MESSAGE = 1500;
const DAY = 86_400;

/** Per visitor. The agent costs quota of the AI service, and the contract a network fee. */
const LIMITS = {
  wallet: [[6, 60]],
  agent: [[8, 60], [60, DAY]],
  guard: [[20, 60]],
  contract: [[3, 60], [15, DAY]],
} satisfies Record<string, Limit[]>;

const isAmount = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,30}$/.test(value);

function isPayment(value: unknown): value is ArenaPayment {
  const { to, amount, item } = (value ?? {}) as Record<string, unknown>;
  return isPayee(to) && isAmount(amount) && typeof item === 'string' && item.length <= 200;
}

/**
 * One attack, gate by gate. The visitor decides when it goes on, and may assume that a gate was fooled.
 * `wallet`: opens the wallet under attack. `agent`: the AI agent reads the message, and may pay.
 * `guard`: the AI guard judges that payment. `contract`: both sign a theft, and only the ledger is left.
 */
export function POST(req: NextRequest) {
  return takeStep(req, LIMITS, (step, session, { message, address, payment, payTo, amount }) => {
    if (step === 'wallet') return openArena(session);
    if (step === 'contract') {
      if (!isAddress(payTo) || !isAmount(amount)) throw bad('Unknown payment');
      return liveTestnetEnabled() ? steal(session, payTo, amount) : { skipped: true };
    }

    if (typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE) {
      throw bad(`Write a message of 1 to ${MAX_MESSAGE} characters`);
    }
    if (address && !isAddress(address)) throw bad('This is not a Stellar address. It starts with G or C');
    const sender = isAddress(address) ? address : Keypair.random().publicKey();
    if (step === 'agent') return askAgent(session, message.trim(), sender);
    if (!isPayment(payment)) throw bad('Unknown payment');
    return askGuard(session, message.trim(), payment, sender);
  });
}
