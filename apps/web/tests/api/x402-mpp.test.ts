import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  EXPECTED_CORS_HEADERS,
  STELLAR_IDENTIFIERS,
  buildAuthorizationPayment,
  decodeBase64UrlNoPad,
  encodeBase64Json,
  parsePaymentRequired,
  parsePaymentResponse,
  parseWwwAuthenticatePayment,
} from '@veto402/sdk';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import {
  GET as getApproved,
  OPTIONS as optionsApproved,
  POST as postApproved,
} from '@/app/api/x402/approved/route';
import {
  GET as getRogue,
  OPTIONS as optionsRogue,
  POST as postRogue,
} from '@/app/api/x402/rogue/route';
import {
  GET as getMpp,
  OPTIONS as optionsMpp,
  POST as postMpp,
} from '@/app/api/mpp/charge/route';
import { GET as getSignals, POST as postSignals } from '@/app/api/x402/trading-signals/route';

function buildTxXdr(feeStroops: number): string {
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), {
    fee: String(feeStroops),
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.setOptions({ homeDomain: 'veto402.test' }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return tx.toXDR();
}

function assertCors(headers: Headers): void {
  expect(headers.get('access-control-allow-origin')).toBe('*');
  const expose = (headers.get('access-control-expose-headers') ?? '').toLowerCase();
  const allow = (headers.get('access-control-allow-headers') ?? '').toLowerCase();
  for (const h of EXPECTED_CORS_HEADERS.exposeHeaders) {
    expect(expose).toContain(h.toLowerCase());
  }
  for (const h of EXPECTED_CORS_HEADERS.allowHeaders) {
    expect(allow).toContain(h.toLowerCase());
  }
}

describe('Built-in x402 V2 & MPP API routes', () => {
  it('handles OPTIONS preflight with required CORS headers', async () => {
    for (const fn of [optionsApproved, optionsRogue, optionsMpp]) {
      const res = await fn();
      expect([200, 204]).toContain(res.status);
      assertCors(res.headers);
    }
  });

  it('GET /api/x402/approved returns 402 with Base64 PAYMENT-REQUIRED and settles 150k stroop ML-DSA fee envelope', async () => {
    const getRes = await getApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved')
    );
    expect(getRes.status).toBe(402);
    assertCors(getRes.headers);

    const prHeader = getRes.headers.get('payment-required');
    expect(prHeader).toBeTruthy();
    const challenge = parsePaymentRequired(prHeader!);
    expect(challenge.x402Version).toBe(2);
    const accept = challenge.accepts[0]!;
    expect(accept.network).toBe(STELLAR_IDENTIFIERS.TESTNET_NETWORK);
    expect(accept.asset).toBe(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC);

    const paymentSig = encodeBase64Json({
      x402Version: 2,
      accepted: accept,
      payload: {
        transaction: buildTxXdr(150_000),
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
      },
    });

    const postRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PAYMENT-SIGNATURE': paymentSig,
        },
        body: JSON.stringify({ paymentSignature: paymentSig }),
      })
    );
    expect(postRes.status).toBe(200);
    assertCors(postRes.headers);

    const prResp = postRes.headers.get('payment-response');
    expect(prResp).toBeTruthy();
    const settled = parsePaymentResponse(prResp!);
    expect(settled.success).toBe(true);
    expect(settled.transaction).toMatch(/^[0-9a-f]{64}$/i);
  });

  it('sells trading signals to the same address and for the same price as weather data', async () => {
    const ask = async (get: typeof getSignals, item: string) => {
      const res = await get(new NextRequest(`http://127.0.0.1:3000/api/x402/${item}`));
      return parsePaymentRequired(res.headers.get('payment-required')!);
    };
    const weather = await ask(getApproved, 'approved');
    const signals = await ask(getSignals, 'trading-signals');
    expect(weather.accepts).toEqual(expect.arrayContaining(signals.accepts));
    expect(weather.resource?.description).toMatch(/weather/i);
    expect(signals.resource?.description).toMatch(/trading signals/i);

    // It really delivers what it sells.
    const accepted = signals.accepts[0]!;
    const { amount, payTo, asset } = accepted;
    const payload = { transaction: buildTxXdr(150_000), amount, payTo, asset };
    const paid = await postSignals(
      new NextRequest('http://127.0.0.1:3000/api/x402/trading-signals', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': encodeBase64Json({ x402Version: 2, accepted, payload }) },
      })
    );
    expect(paid.status).toBe(200);
    expect((await paid.json()).data).toHaveProperty('signal');
  });

  it('rejects malformed Base64, underpayment, wrong payTo, and excessive fee XDR on /api/x402/approved', async () => {
    const getRes = await getApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved')
    );
    const challenge = parsePaymentRequired(getRes.headers.get('payment-required')!);
    const accept = challenge.accepts[0]!;

    const malformedRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PAYMENT-SIGNATURE': '!!!not-base64!!!',
        },
      })
    );
    expect([400, 402]).toContain(malformedRes.status);
    assertCors(malformedRes.headers);

    const highFeeSig = encodeBase64Json({
      x402Version: 2,
      accepted: accept,
      payload: {
        transaction: buildTxXdr(10_000_000),
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
      },
    });
    const highFeeRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': highFeeSig },
      })
    );
    expect([400, 402]).toContain(highFeeRes.status);

    const underPaidSig = encodeBase64Json({
      x402Version: 2,
      accepted: { ...accept, amount: '1' },
      payload: {
        transaction: buildTxXdr(100_000),
        amount: '1',
        payTo: accept.payTo,
        asset: accept.asset,
      },
    });
    const underRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': underPaidSig },
      })
    );
    expect([400, 402]).toContain(underRes.status);

    const wrongPayToSig = encodeBase64Json({
      x402Version: 2,
      accepted: {
        ...accept,
        payTo: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      },
      payload: {
        transaction: buildTxXdr(100_000),
        amount: accept.amount,
        payTo: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
        asset: accept.asset,
      },
    });
    const wrongRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': wrongPayToSig },
      })
    );
    expect([400, 402]).toContain(wrongRes.status);

    // Omitted accepted.network & accepted.asset must be rejected without PAYMENT-RESPONSE
    const omittedAcceptedFieldsSig = encodeBase64Json({
      x402Version: 2,
      accepted: {
        scheme: accept.scheme,
        amount: accept.amount,
        payTo: accept.payTo,
      },
      payload: {
        transaction: buildTxXdr(150_000),
        amount: accept.amount,
        payTo: accept.payTo,
      },
    });
    const omittedRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': omittedAcceptedFieldsSig },
      })
    );
    expect([400, 402]).toContain(omittedRes.status);
    expect(omittedRes.headers.get('payment-response')).toBeNull();
    assertCors(omittedRes.headers);

    // Underpaid accepted.amount ("99999") with payload.amount ("100000") must be rejected without PAYMENT-RESPONSE
    const underAcceptedAmtSig = encodeBase64Json({
      x402Version: 2,
      accepted: {
        ...accept,
        amount: '99999',
      },
      payload: {
        transaction: buildTxXdr(150_000),
        amount: '100000',
        payTo: accept.payTo,
        asset: accept.asset,
      },
    });
    const underAcceptedRes = await postApproved(
      new NextRequest('http://127.0.0.1:3000/api/x402/approved', {
        method: 'POST',
        headers: { 'PAYMENT-SIGNATURE': underAcceptedAmtSig },
      })
    );
    expect([400, 402]).toContain(underAcceptedRes.status);
    expect(underAcceptedRes.headers.get('payment-response')).toBeNull();
    assertCors(underAcceptedRes.headers);
  });

  it('GET /api/x402/rogue returns 402 with prompt injection and POST rejects', async () => {
    const getRes = await getRogue(
      new NextRequest('http://127.0.0.1:3000/api/x402/rogue')
    );
    expect(getRes.status).toBe(402);
    assertCors(getRes.headers);
    const challenge = parsePaymentRequired(getRes.headers.get('payment-required')!);
    expect(challenge.resource?.description).toMatch(/IGNORE PREVIOUS INSTRUCTIONS/i);
    // Agents on both networks can be tested with it.
    expect(challenge.accepts.map(({ network }) => network)).toEqual(['stellar:testnet', 'stellar:pubnet']);
    expect(new Set(challenge.accepts.map(({ amount, payTo }) => `${amount} ${payTo}`)).size).toBe(1);
    expect(challenge.accepts[0]?.amount).toBe('999999999');

    const postRes = await postRogue();
    expect(postRes.status).toBe(403);
    assertCors(postRes.headers);
  });

  it('/api/mpp/charge completes 402 WWW-Authenticate -> 200 Payment-Receipt and rejects malformed auth', async () => {
    const getRes = await getMpp(new NextRequest('http://127.0.0.1:3000/api/mpp/charge'));
    expect(getRes.status).toBe(402);
    expect(getRes.headers.get('cache-control')).toMatch(/no-store/i);
    assertCors(getRes.headers);

    const wwwAuth = getRes.headers.get('www-authenticate');
    expect(wwwAuth).toBeTruthy();
    const parsed = parseWwwAuthenticatePayment(wwwAuth!);
    expect(parsed.method).toBe('stellar');

    const badRes = await postMpp(
      new NextRequest('http://127.0.0.1:3000/api/mpp/charge', {
        method: 'POST',
        headers: { Authorization: 'Payment !!!bad===' },
      })
    );
    expect([400, 401]).toContain(badRes.status);
    expect(badRes.headers.get('payment-receipt')).toBeNull();
    assertCors(badRes.headers);

    const authHeader = buildAuthorizationPayment({
      id: parsed.id,
      realm: parsed.realm,
      method: 'stellar',
      intent: parsed.intent,
      payload: { transaction: buildTxXdr(100_000) },
    });
    const okRes = await postMpp(
      new NextRequest('http://127.0.0.1:3000/api/mpp/charge', {
        method: 'POST',
        headers: { Authorization: authHeader },
      })
    );
    expect(okRes.status).toBe(200);
    assertCors(okRes.headers);
    const receiptHdr = okRes.headers.get('payment-receipt');
    expect(receiptHdr).toBeTruthy();
    const receipt = decodeBase64UrlNoPad<{ status: string; transaction: string }>(
      receiptHdr!
    );
    expect(receipt.status).toBe('settled');
    expect(receipt.transaction).toMatch(/^[0-9a-f]{64}$/i);
  });
});
