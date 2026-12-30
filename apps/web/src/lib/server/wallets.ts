/** Two real OpenZeppelin wallets per visitor, for the attack demo. */
import 'server-only';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Keypair } from '@stellar/stellar-sdk';
import {
  VETO_ERROR_CODES,
  XLM_SAC,
  agentKeys,
  createSmartAccount,
  deriveContractId,
  fundWithFriendbot,
  guardRule,
  openAgentAccount,
  readSmartAccount,
  readTokenBalance,
  submitAccountTheft,
  submitAddRule,
  withVaultLock,
  type AgentKeys,
  type PayingAccount,
  type PaymentLimits,
} from '@veto402/sdk';
import type { DemoWallet, WalletKind, WalletTheft } from '../types';
import { DEMO_MERCHANT } from './testnet';
import { explorerTxUrl } from './vault-store';

const THEFT_AMOUNT = '10000000000'; // 1,000 XLM
/** What the owner of a wallet lets an agent do. */
export const LIMITS = {
  purpose: 'Weather data for Jakarta',
  merchants: [DEMO_MERCHANT],
  perTxCap: '10000000',
  dailyCap: '50000000',
};

/** A random number from the visitor's browser. Whoever knows it can use the same demo keys. */
export const SESSION_ID = /^[0-9a-f]{32}$/;

/** The name and number of a refusal, such as "MerchantNotAllowlisted (#4105)". */
export function describeRefusal(code: number): string {
  const error = Object.entries(VETO_ERROR_CODES).find(([, value]) => value === code);
  return `${error?.[0] ?? 'Refused'} (#${code})`;
}

async function take(
  account: PayingAccount,
  payTo: string,
  amount: string,
  payer?: Keypair,
  opts?: { agentKeyOnly: boolean }
) {
  const { txHash, errorCode } = await submitAccountTheft(account, payTo, amount, payer, opts);
  return {
    payTo,
    amount,
    explorerUrl: explorerTxUrl(txHash),
    ...(errorCode && { refusal: describeRefusal(errorCode) }),
  };
}

/** Steals with every key that the agent's machine has. `payer` pays the network fee. */
export function stealFrom(account: PayingAccount, payer?: Keypair) {
  return take(account, Keypair.random().publicKey(), THEFT_AMOUNT, payer);
}

/** Pays without asking the AI guard. */
export function payWithAgentKey(account: PayingAccount, payTo: string, amount: string) {
  return take(account, payTo, amount, undefined, { agentKeyOnly: true });
}

/**
 * The keys come from the visitor's session, so any server can continue with the same wallets. Both
 * are the same OpenZeppelin account. Only the rule for the agent differs.
 */
function deriveWallet(session: string, kind: WalletKind) {
  const seed = `veto402-attack-${session}-${kind}`;
  const hash = (name: string) => createHash('sha256').update(`${seed}:${name}`).digest();
  const owner = Keypair.fromRawEd25519Seed(hash('owner'));
  const salt = hash('salt');
  const account = openAgentAccount({
    contractId: deriveContractId(owner.publicKey(), salt),
    seed,
  });
  const rule = guardRule({ ...agentKeys({ seed }), limits: LIMITS });
  const agentAlone = {
    ...rule,
    name: 'Agent',
    signers: rule.signers.slice(0, 1),
    policies: undefined,
  };
  return { owner, salt, seed, account, rule: kind === 'protected' ? rule : agentAlone };
}

type Wallet = Pick<ReturnType<typeof deriveWallet>, 'owner' | 'salt' | 'account' | 'rule'>;

/** Creates what is still missing. Another request may be doing the same, so a failure is retried. */
async function ensureCreated({ owner, salt, account, rule }: Wallet): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const snapshot = await readSmartAccount(account.contractId);
    if (snapshot?.rules.some(({ name }) => name === rule.name)) return;
    try {
      let filled: Promise<void> | undefined;
      if (!snapshot) {
        await fundWithFriendbot(owner.publicKey());
        await createSmartAccount(owner, salt);
        // Only one request can create the wallet, so nobody fills it twice.
        filled = fundWithFriendbot(account.contractId);
      }
      await Promise.all([submitAddRule(owner, account.contractId, rule), filled]);
      return;
    } catch (err) {
      if (attempt === 3) throw err;
      await sleep(2000);
    }
  }
}

/** Runs `work` once the wallet exists, then adds what the wallet holds to its result. */
async function withWallet<T>(
  session: string,
  kind: WalletKind,
  work: (wallet: Wallet) => Promise<T>
): Promise<T & DemoWallet> {
  const wallet = deriveWallet(session, kind);
  const address = wallet.account.contractId;
  const result = await withVaultLock(address, async () => {
    await ensureCreated(wallet);
    return work(wallet);
  });
  return { ...result, address, balance: await readTokenBalance(address, XLM_SAC) };
}

/** The visitor's wallet with Veto402. It is on the ledger only after `openOwnWallet`. */
export function ownWallet(session: string) {
  const { account, owner, seed } = deriveWallet(session, 'protected');
  return { account, payer: owner, seed };
}

/** Creates the visitor's wallet with Veto402 unless it exists. */
export async function openOwnWallet(session: string) {
  const wallet = deriveWallet(session, 'protected');
  await withVaultLock(wallet.account.contractId, () => ensureCreated(wallet));
  return ownWallet(session);
}

/** Lets one more agent pay from the visitor's wallet. */
export async function letAgentPay(
  session: string,
  name: string,
  keys: AgentKeys,
  limits: PaymentLimits
): Promise<void> {
  const wallet = deriveWallet(session, 'protected');
  const rule = guardRule({ ...keys, name, limits });
  await withVaultLock(wallet.account.contractId, () => ensureCreated({ ...wallet, rule }));
}

export function openDemoWallet(session: string, kind: WalletKind): Promise<DemoWallet> {
  return withWallet(session, kind, async () => ({}));
}

export function robDemoWallet(session: string, kind: WalletKind): Promise<WalletTheft> {
  return withWallet(session, kind, ({ account, owner }) => stealFrom(account, owner));
}
