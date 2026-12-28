import { XLM_SAC, cleanPurpose } from '@veto402/sdk';
import { DEMO_MERCHANT } from '@veto402/sdk/smart-account';
import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { getSharedGuardClient } from '@/lib/server/guard';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_OFFERS = 12;
const MAX_OFFER_CHARS = 300;

export async function OPTIONS() {
  return optionsWithCors();
}

const isOffer = (offer: unknown): offer is string =>
  typeof offer === 'string' && Boolean(offer.trim()) && offer.length <= MAX_OFFER_CHARS;

/** The same check as before a payment: which offers may an agent buy that is allowed `purpose`? */
export async function POST(req: NextRequest) {
  const { purpose, offers } = ((await req.json().catch(() => null)) ?? {}) as {
    purpose?: unknown;
    offers?: unknown;
  };
  const known = Array.isArray(offers) && offers.length > 0 && offers.length <= MAX_OFFERS;
  if (typeof purpose !== 'string' || !known || !offers.every(isOffer)) {
    const error = `Send a purpose and 1 to ${MAX_OFFERS} offers of at most ${MAX_OFFER_CHARS} characters`;
    return jsonWithCors({ error }, { status: 400 });
  }
  let sentence: string;
  try {
    sentence = cleanPurpose(purpose);
  } catch (err) {
    return jsonWithCors({ error: (err as Error).message }, { status: 400 });
  }

  const guard = await getSharedGuardClient();
  const verdicts = [];
  let latencyMs = 0;
  for (const description of offers) {
    const accept = { scheme: 'exact', network: 'stellar:testnet', amount: '100000', asset: XLM_SAC };
    const result = await guard.checkRisk({
      intent: 'Buy this for 0.01 XLM',
      purpose: sentence,
      payload: {
        x402Version: 2,
        resource: { url: '', description },
        accepts: [{ ...accept, payTo: DEMO_MERCHANT }],
      },
    });
    latencyMs += result.latencyMs;
    verdicts.push(result.label);
  }
  return jsonWithCors({ verdicts, latencyMs });
}
