import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  buildMppChallengeHeader,
  verifyMppAuthorizationAndSettle,
} from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET() {
  const challenge = buildMppChallengeHeader();
  return jsonWithCors(
    {
      error: 'Payment Required',
      protocol: 'mpp',
      id: challenge.id,
      realm: challenge.realm,
      method: challenge.method,
      intent: challenge.intent,
      request: challenge.requestPayload,
      expires: challenge.expires,
    },
    {
      status: 402,
      headers: {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': challenge.wwwAuthenticate,
      },
    }
  );
}

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const res = verifyMppAuthorizationAndSettle(authHeader);

  if (!res.ok) {
    return jsonWithCors(
      {
        ok: false,
        success: false,
        error: res.errorReason,
        errorReason: res.errorReason,
      },
      { status: res.status }
    );
  }

  return jsonWithCors(
    {
      ok: true,
      success: true,
      transaction: res.transaction,
      receipt: res.receipt,
      data: {
        service: 'mpp-stellar-charge',
        status: 'settled',
      },
    },
    {
      status: 200,
      headers: {
        'Payment-Receipt': res.receiptHeader,
      },
    }
  );
}
