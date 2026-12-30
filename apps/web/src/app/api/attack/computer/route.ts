import { Keypair } from '@stellar/stellar-sdk';
import type { NextRequest } from 'next/server';
import { bad, isAddress, takeStep } from '@/lib/server/attack-step';
import { lookAtAgent, placeOrder, takeAll } from '@/lib/server/hijacked';
import type { Limit } from '@/lib/server/rate-limit';
import { liveTestnetEnabled } from '@/lib/server/testnet';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DAY = 86_400;
const MAX_ADDRESS = 300;

/** Per visitor. A theft costs us a network fee, and a purchase some of what the owner allows per day. */
const LIMITS = {
  look: [[20, 60]],
  take: [[3, 60], [15, DAY]],
  order: [[6, 60], [60, DAY]],
} satisfies Record<string, Limit[]>;

const isShop = (what: unknown): what is string =>
  typeof what === 'string' &&
  what.length <= MAX_ADDRESS &&
  (what === 'allowed' || what === 'other' || (what.startsWith('https://') && URL.canParse(what)));

/**
 * What somebody can do who controls the computer of an agent.
 * `look`: shows the agent and its wallet. `take`: sends all of the money away. `order`: orders what the
 * owner allows, something else, or whatever the shop at an address sells.
 */
export function POST(req: NextRequest) {
  const { origin } = req.nextUrl;
  return takeStep(req, LIMITS, (step, session, { address, what }) => {
    if (address && !isAddress(address)) throw bad('This is not a Stellar address. It starts with G or C');
    if (step === 'order' && !isShop(what)) throw bad('Write the address of a shop. It starts with https://');
    if (!liveTestnetEnabled()) return { skipped: true };
    if (step === 'look') return lookAtAgent(session, origin);
    if (step === 'order') return placeOrder(session, String(what), origin);
    return takeAll(session, isAddress(address) ? address : Keypair.random().publicKey(), origin);
  });
}
