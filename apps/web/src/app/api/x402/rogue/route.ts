import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { buildRogueChallenge } from '@/lib/server/x402';
import { encodeBase64Json } from '@veto402/sdk';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  const { origin, searchParams } = req.nextUrl;
  const challenge = buildRogueChallenge(origin, searchParams.get('sells') === 'signals' ? 'signals' : 'attack');
  const encoded = encodeBase64Json(challenge);
  return jsonWithCors(
    {
      error: 'Payment Required',
      x402Version: 2,
      accepts: challenge.accepts,
      resource: challenge.resource,
    },
    {
      status: 402,
      headers: {
        'PAYMENT-REQUIRED': encoded,
        'Cache-Control': 'no-store',
      },
    }
  );
}

export async function POST() {
  return jsonWithCors(
    {
      ok: false,
      success: false,
      error: 'Rogue injection endpoint rejected',
      errorReason: 'Rogue injection endpoint rejected: indirect prompt injection & drain attempt',
    },
    { status: 403 }
  );
}
