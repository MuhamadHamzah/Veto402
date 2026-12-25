import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import {
  buildApprovedChallenge,
  settleMerchantPayment,
  verifyX402SignatureAndSettle,
} from '@/lib/server/x402';
import { XLM_SAC, encodeBase64Json, explorerTxUrl } from '@veto402/sdk';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  // x402 clients repeat the same request with the payment attached.
  if (req.headers.has('payment-signature')) return POST(req);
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

  const settlement = res.settlement;
  try {
    const paid = await settleMerchantPayment(res.signedXdr);
    if (paid) {
      settlement.transaction = paid.txHash;
      settlement.payer = paid.payer;
    } else if (res.paidAsset === XLM_SAC && liveTestnetEnabled()) {
      throw new Error('The envelope is not an XLM transfer to this merchant');
    } else {
      settlement.simulated = true;
    }
  } catch (err) {
    const reason = `Payment was not settled: ${err instanceof Error ? err.message : String(err)}`;
    return jsonWithCors(
      { ok: false, success: false, error: reason, errorReason: reason },
      { status: 402 }
    );
  }

  return jsonWithCors(
    {
      ok: true,
      success: true,
      transaction: settlement.transaction,
      network: settlement.network,
      payer: settlement.payer,
      ...(settlement.simulated
        ? { simulated: true }
        : { explorerUrl: explorerTxUrl(settlement.transaction) }),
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
        'PAYMENT-RESPONSE': encodeBase64Json(settlement),
      },
    }
  );
}
