/**
 * Pays the network fee for the customers of our demo shop, as x402 and MPP describe it: they sign only
 * the payment, and the shop sends it. The accounts hold free Testnet money, and every server makes its
 * own, so that no two servers use the same one.
 */
import 'server-only';
import { Keypair } from '@stellar/stellar-sdk';
import { fundWithFriendbot, settlePayment, type SubmittedTx } from '@veto402/sdk';

/** The ledger takes one transaction of an account at a time, so this many customers can pay at once. */
const MAX_ACCOUNTS = 8;

/** Accounts that nobody uses. The last one may still be waiting for its money. */
const idle: Promise<Keypair>[] = [];
const waiting: ((account: Promise<Keypair>) => void)[] = [];
let opened = 0;

async function open(): Promise<Keypair> {
  opened += 1;
  const account = Keypair.random();
  try {
    await fundWithFriendbot(account.publicKey());
    return account;
  } catch (err) {
    opened -= 1;
    throw err;
  }
}

function release(account: Promise<Keypair>): void {
  const next = waiting.shift();
  if (next) next(account);
  else idle.push(account);
}

function take(): Promise<Keypair> {
  if (idle.length > 0) return idle.pop()!;
  if (opened < MAX_ACCOUNTS) return open();
  return new Promise((resolve) => waiting.push(resolve));
}

/** Opens the first account while a customer still reads the price, because that takes some seconds. */
export async function prepareFeeAccount(): Promise<void> {
  if (opened > 0) return;
  const account = open();
  idle.push(account);
  await account.catch(() => {
    const i = idle.indexOf(account);
    if (i >= 0) idle.splice(i, 1);
  });
}

/** Sends a payment that the customer has signed, and waits until it is on the ledger. */
export async function sponsorPayment(paymentXdr: string): Promise<SubmittedTx> {
  const account = await take();
  try {
    return await settlePayment(paymentXdr, account, 'testnet');
  } finally {
    release(Promise.resolve(account));
  }
}
