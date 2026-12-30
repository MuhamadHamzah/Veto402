import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  XLM_SAC,
  parseTransferEnvelope,
  settlePayment,
  type VaultPaymentTerms,
} from '../src/index.js';
import { server } from '../src/ledger.js';
import { NOBODY, paymentCall, signedCallOp } from '../src/payment.js';
import { recorded } from './fixtures/recorded-ledger.js';

const shop = Keypair.random();
const customer = recorded.contractId;
const terms: VaultPaymentTerms = {
  vault: customer,
  asset: XLM_SAC,
  payTo: DEMO_MERCHANT,
  amount: '100000',
  nonce: '9007199254740993',
  signatureExpirationLedger: 1000,
};
const payment = signedCallOp(paymentCall(terms), []);

/** What a customer sends: these calls in a transaction that nobody has signed. */
function envelope(...operations: xdr.Operation[]) {
  const options = { fee: '100', networkPassphrase: Networks.TESTNET };
  const builder = new TransactionBuilder(new Account(NOBODY, '0'), options);
  for (const operation of operations) builder.addOperation(operation);
  return builder.setTimeout(60).build().toXDR();
}

describe('A shop that pays the network fee', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** Settles the payment until the ledger is asked what it would do. Returns what it was asked. */
  async function simulated(paymentXdr: string) {
    const { prototype } = server('testnet').constructor;
    vi.spyOn(prototype, 'getAccount').mockResolvedValue(new Account(shop.publicKey(), '7'));
    const simulate = vi.spyOn(prototype, 'simulateTransaction').mockRejectedValue(new Error('asked'));
    await expect(settlePayment(paymentXdr, shop, 'testnet')).rejects.toThrow('asked');
    return simulate.mock.calls[0]! as [ReturnType<TransactionBuilder['build']>, unknown, string];
  }

  it('sends the payment of the customer from its own account, with the same signatures', async () => {
    const sent = envelope(payment);
    expect(parseTransferEnvelope(sent)).toMatchObject({ from: customer, nonce: terms.nonce, amount: 100_000n });
    const [tx, , mode] = await simulated(sent);
    expect([tx.source, mode]).toEqual([shop.publicKey(), 'enforce']);
    expect(tx.operations).toHaveLength(1);
    const [{ func, auth, source }] = tx.operations as [Operation.InvokeHostFunction];
    const { func: wanted, auth: signed } = Operation.fromXDRObject(payment) as Operation.InvokeHostFunction;
    expect(func.toXDR('hex')).toBe(wanted.toXDR('hex'));
    expect(auth!.map((entry) => entry.toXDR('hex'))).toEqual(signed!.map((entry) => entry.toXDR('hex')));
    expect(source).toBeUndefined();
  });

  it('never lets a customer act for that account', async () => {
    const { func, auth } = Operation.fromXDRObject(payment) as Operation.InvokeHostFunction;
    const [{ rootInvocation }] = auth as [xdr.SorobanAuthorizationEntry];
    const credentials = xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
    const forged = new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation });
    const both = Operation.invokeHostFunction({ func, auth: [...auth!, forged] });
    await expect(settlePayment(envelope(both), shop, 'testnet')).rejects.toThrow(/only sign for their own/);
    // The account that the customer names in the operation does not matter.
    const named = Operation.invokeHostFunction({ func, auth, source: shop.publicKey() });
    const [tx] = await simulated(envelope(named));
    expect(tx.operations[0]!.source).toBeUndefined();
  });

  it('sends nothing but one call', async () => {
    const other = Operation.bumpSequence({ bumpTo: '99' });
    for (const calls of [[other], [payment, payment], [payment, other]]) {
      await expect(settlePayment(envelope(...calls), shop, 'testnet')).rejects.toThrow(/not a payment/);
    }
  });
});
