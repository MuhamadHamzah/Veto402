import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  buildApprovedChallenge,
  verifyX402SignatureAndSettle,
} from '@/lib/server/x402';
import { encodeBase64Json } from '@veto402/sdk';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  const challenge = buildApprovedChallenge(req.nextUrl.origin);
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

export async function POST(req: NextRequest) {
  const challenge = buildApprovedChallenge(req.nextUrl.origin);
  let headerSig = req.headers.get('payment-signature');

  if (!headerSig) {
    try {
      const body = (await req.json()) as { paymentSignature?: string };
      if (typeof body?.paymentSignature === 'string') {
        headerSig = body.paymentSignature;
      }
    } catch {
      // Ignore invalid JSON body when header is absent
    }
  }

  const res = verifyX402SignatureAndSettle(headerSig, challenge);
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
      transaction: res.settlement.transaction,
      network: res.settlement.network,
      payer: res.settlement.payer,
      data: {
        service: 'stellar-weather-telemetry',
        region: 'testnet-node-01',
        latencySlot: 30,
        reading: { tempC: 21.4, windKts: 9.2, pressureHpa: 1014 },
      },
    },
    {
      status: 200,
      headers: {
        'PAYMENT-RESPONSE': res.paymentResponseHeader,
      },
    }
  );
}
