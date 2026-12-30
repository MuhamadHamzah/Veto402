/** The demo shop. Everything it sells goes to one address, so a list of approved shops cannot tell them apart. */
import 'server-only';
import {
  XLM_SAC,
  encodeBase64Json,
  explorerTxUrl,
  type PaymentRequiredV2,
} from '@veto402/sdk';
import { after, type NextRequest } from 'next/server';
import { jsonWithCors } from './cors';
import { prepareFeeAccount } from './fee-accounts';
import { liveTestnetEnabled } from './testnet';
import { settleMerchantPayment, verifyX402SignatureAndSettle } from './x402';

export interface Product {
  challenge: (origin: string) => PaymentRequiredV2;
  /** What the buyer gets. */
  data: Record<string, unknown>;
}

/** Answers a request without a payment with the price, and a paid one with the product. */
export async function sell(req: NextRequest, product: Product) {
  // x402 clients repeat the same request with the payment attached.
  if (req.method !== 'GET' || req.headers.has('payment-signature')) return settle(req, product);
  const challenge = product.challenge(req.nextUrl.origin);
  const encoded = encodeBase64Json(challenge);
  if (liveTestnetEnabled()) after(prepareFeeAccount);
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

async function settle(req: NextRequest, product: Product) {
  const challenge = product.challenge(req.nextUrl.origin);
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
      data: product.data,
    },
    {
      status: 200,
      headers: {
        'PAYMENT-RESPONSE': encodeBase64Json(settlement),
      },
    }
  );
}
