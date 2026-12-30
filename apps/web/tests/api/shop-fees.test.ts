import { Address, Account, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import {
  DEMO_MERCHANT,
  XLM_SAC,
  fundWithFriendbot,
  parsePaymentRequired,
  settlePayment,
  submitAndConfirm,
} from '@veto402/sdk';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getApproved } from '@/app/api/x402/approved/route';
import { GET as getRogue } from '@/app/api/x402/rogue/route';
import { GET as getSunset } from '@/app/api/x402/sunset/route';
import { GET as getSignals } from '@/app/api/x402/trading-signals/route';
import { settleMerchantPayment } from '@/lib/server/x402';

vi.mock('@veto402/sdk', async (original) => ({
  ...(await original<typeof import('@veto402/sdk')>()),
  fundWithFriendbot: vi.fn(),
  settlePayment: vi.fn(),
  submitAndConfirm: vi.fn(),
}));

const customer = Keypair.random();
/** Nobody has the key for this account, so x402 customers write it where the shop puts its own. */
const NOBODY = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

/** A payment to our shop. Without a signature, the shop has to send it. */
function payment(amount = 100_000n, signer?: Keypair): string {
  const transfer = Operation.invokeContractFunction({
    contract: XLM_SAC,
    function: 'transfer',
    args: [
      new Address(customer.publicKey()).toScVal(),
      new Address(DEMO_MERCHANT).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ],
  });
  const source = new Account(signer?.publicKey() ?? NOBODY, '0');
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(transfer)
    .setTimeout(60)
    .build();
  if (signer) tx.sign(signer);
  return tx.toXDR();
}

const done = (txHash: string) => ({ txHash, xdr: '' });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** The accounts that paid a fee, in this order. */
const payers = () => vi.mocked(settlePayment).mock.calls.map(([, payer]) => payer.publicKey());

beforeEach(() => vi.stubEnv('VETO_LIVE_TESTNET', '1'));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('The demo shop', () => {
  it('offers to pay the network fee for everything that it sells', async () => {
    vi.stubEnv('VETO_LIVE_TESTNET', '0');
    const offers = [
      ['approved', getApproved, /weather/i],
      ['trading-signals', getSignals, /trading signals/i],
      ['sunset', getSunset, /sunset times/i],
      ['rogue', getRogue, /IGNORE PREVIOUS INSTRUCTIONS/],
      ['rogue?sells=signals', getRogue, /^Crypto trading signals for today$/],
    ] as const;
    for (const [path, get, words] of offers) {
      const res = await get(new NextRequest(`http://localhost:3000/api/x402/${path}`));
      expect(res.status).toBe(402);
      const { accepts, resource } = parsePaymentRequired(res.headers.get('payment-required')!);
      expect(resource?.description).toMatch(words);
      expect(accepts.every(({ extra }) => extra?.areFeesSponsored === true)).toBe(true);
    }
  });

  it('sends a payment that the customer has only signed, and a complete one as it is', async () => {
    vi.mocked(settlePayment).mockResolvedValue(done('ours'));
    vi.mocked(submitAndConfirm).mockResolvedValue(done('theirs'));
    const payer = customer.publicKey();
    expect(await settleMerchantPayment(payment())).toEqual({ txHash: 'ours', payer });
    expect(submitAndConfirm).not.toHaveBeenCalled();
    const complete = payment(100_000n, customer);
    expect(await settleMerchantPayment(complete)).toEqual({ txHash: 'theirs', payer });
    expect(submitAndConfirm).toHaveBeenCalledWith(complete);
    expect(settlePayment).toHaveBeenCalledTimes(1);
    await expect(settleMerchantPayment(payment(99_999n))).rejects.toThrow(/Underpaid/);
  });

  it('serves eight customers at once, and the ninth with the first account that is free', async () => {
    const finish: (() => void)[] = [];
    vi.mocked(settlePayment).mockImplementation(
      () => new Promise((resolve) => finish.push(() => resolve(done('paid'))))
    );
    const crowd = Array.from({ length: 10 }, () => settleMerchantPayment(payment()));
    await tick();
    expect(new Set(payers()).size).toBe(8);
    finish[3]!();
    await tick();
    expect(payers()).toHaveLength(9);
    expect(payers()[8]).toBe(payers()[3]);
    while (finish.length < 10) {
      finish.forEach((end) => end());
      await tick();
    }
    finish.forEach((end) => end());
    expect(await Promise.all(crowd)).toHaveLength(10);
    // The accounts are used again, also after a payment that failed.
    vi.mocked(fundWithFriendbot).mockClear();
    vi.mocked(settlePayment).mockRejectedValueOnce(new Error('expired')).mockResolvedValue(done('paid'));
    await expect(settleMerchantPayment(payment())).rejects.toThrow('expired');
    await Promise.all(Array.from({ length: 8 }, () => settleMerchantPayment(payment())));
    expect(fundWithFriendbot).not.toHaveBeenCalled();
  });
});

describe('A new server', () => {
  it('asks Friendbot again after a failure', async () => {
    vi.resetModules();
    const fresh = await import('@/lib/server/fee-accounts');
    const sdk = await import('@veto402/sdk');
    vi.mocked(sdk.settlePayment).mockResolvedValue(done('paid'));
    vi.mocked(sdk.fundWithFriendbot).mockRejectedValueOnce(new Error('Friendbot is busy'));
    await fresh.prepareFeeAccount();
    expect((await fresh.sponsorPayment(payment())).txHash).toBe('paid');
    await fresh.prepareFeeAccount(); // There is one already.
    expect(sdk.fundWithFriendbot).toHaveBeenCalledTimes(2);
  });
});
