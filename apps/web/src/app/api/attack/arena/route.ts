import { Keypair } from '@stellar/stellar-sdk';
import type { NextRequest } from 'next/server';
import { askAgent, askGuard, isPayee, openArena, recordRefused, steal } from '@/lib/server/arena';
import { bad, isAddress, takeStep } from '@/lib/server/attack-step';
import type { Limit } from '@/lib/server/rate-limit';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import type { ArenaPayment } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_MESSAGE = 1500;
const DAY = 86_400;

/** What the agent costs of the AI service's quota. Every message can end up on the ledger. */
const MESSAGES: Limit[] = [[8, 60], [60, DAY]];
/** Per visitor. */
const LIMITS = {
  wallet: [[6, 60]],
  agent: MESSAGES,
  guard: [[20, 60]],
  record: MESSAGES,
  // The network fee is ten times as high with both signatures.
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
 * `guard`: the AI guard judges that payment. `record`: puts an attempt on the ledger that one of the two
 * refused. `contract`: both sign a theft, and only the ledger is left.
 */
export function POST(req: NextRequest) {
  return takeStep(req, LIMITS, (step, session, body) => {
    const { message, address, payment, payTo, amount, agentSigned } = body;
    if (step === 'wallet') return openArena(session);
    if (step === 'contract' || step === 'record') {
      if (!isAddress(payTo) || !isAmount(amount)) throw bad('Unknown payment');
      if (!liveTestnetEnabled()) return { skipped: true };
      if (step === 'contract') return steal(session, payTo, amount);
      return recordRefused(session, payTo, amount, agentSigned === true);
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
