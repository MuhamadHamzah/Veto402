import { jsonWithCors, optionsWithCors } from '@/lib/server/cors';
import { prepareFeeAccount } from '@/lib/server/fee-accounts';
import { liveTestnetEnabled } from '@/lib/server/testnet';
import { encodeBase64UrlNoPad, explorerTxUrl } from '@veto402/sdk';
import {
  buildMppChallengeHeader,
  settleMerchantPayment,
  verifyMppAuthorizationAndSettle,
} from '@/lib/server/x402';
import { after, type NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  // MPP clients repeat the same request with the payment attached.
  if (req.headers.has('authorization')) return POST(req);
  const challenge = buildMppChallengeHeader();
  if (liveTestnetEnabled()) after(prepareFeeAccount);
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

  const receipt = res.receipt;
  let transaction = res.transaction;
  try {
    const paid = await settleMerchantPayment(res.signedXdr);
    if (paid) receipt.transaction = transaction = paid.txHash;
    else receipt.simulated = true;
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
      transaction,
      receipt,
      ...(receipt.simulated
        ? { simulated: true }
        : { explorerUrl: explorerTxUrl(transaction) }),
      data: {
        service: 'mpp-stellar-charge',
        status: 'settled',
      },
    },
    {
      status: 200,
      headers: {
        'Payment-Receipt': encodeBase64UrlNoPad(receipt),
      },
    }
  );
}
