/**
 * The agent that visitors can try on the wallet page. Its keys come from the visitor's session and
 * can do nothing until the owner of a wallet allows them to pay.
 */
import 'server-only';
import {
  DOMAIN_CONTEXTS,
  PurposeError,
  RuleError,
  TestnetError,
  VetoX402Client,
  XLM_SAC,
  agentKeys,
  checkAgentAccess,
  fundWithFriendbot,
  openAgentAccount,
  prepareAccountPayment,
  readSmartAccount,
  withVaultLock,
  type PayingAccount,
} from '@veto402/sdk';
import { chooseKeys, type DemoKeys } from '../demo-keys';
import type { PaymentAttempt } from '../types';
import { REMOTE_GUARD, isRemoteGuardUp, shopFor } from './demo-guard';
import { getSharedGuardClient } from './guard';
import { DEMO_MERCHANT } from './testnet';
import { describeRefusal, payWithAgentKey, stealFrom } from './wallets';
import type { OtherProduct } from './x402';

const seedOf = (session: string) => `veto402-agent-${session}`;
const hostOf = (origin: string) => new URL(origin).host;

/** Its public keys, which the owner has to allow. Our guard in the enclave comes first while it runs. */
export async function demoAgentKeys(session: string, origin: string): Promise<DemoKeys[]> {
  const seed = seedOf(session);
  const local = { ...agentKeys({ seed }), site: hostOf(origin) };
  if (!(await isRemoteGuardUp('testnet'))) return [local];
  return [{ ...agentKeys({ seed, guard: REMOTE_GUARD }), site: hostOf(shopFor(origin)) }, local];
}

/** The agent with the guard that the wallet knows, and where it shops. */
async function openDemoAgent(session: string, contractId: string, origin: string) {
  const [keys, wallet] = await Promise.all([demoAgentKeys(session, origin), readSmartAccount(contractId)]);
  const { guardPublicKey } = chooseKeys(wallet, checkAgentAccess, keys);
  const isRemote = guardPublicKey === REMOTE_GUARD.publicKey;
  const guard = isRemote ? REMOTE_GUARD : undefined;
  return {
    account: openAgentAccount({ contractId, seed: seedOf(session), guard }),
    shop: isRemote ? shopFor(origin) : origin,
  };
}

/**
 * Does now what the first payment would otherwise have to wait for: getting XLM for the network
 * fees and, if this server has the guard, renewing the storage of the wallet. Pays nothing.
 */
export async function prepareDemoAgent(session: string, wallet: string, origin: string): Promise<void> {
  const { account } = await openDemoAgent(session, wallet, origin);
  const { riskSigner, agentKeypair } = account;
  await withVaultLock(wallet, async () => {
    await fundWithFriendbot(agentKeypair.publicKey());
    if (!riskSigner) return;
    const coSign = async (digest: Uint8Array) => riskSigner.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);
    try {
      await prepareAccountPayment(account, DEMO_MERCHANT, '1', coSign);
    } catch (err) {
      // The owner has not allowed anything yet.
      if (!(err instanceof RuleError)) throw err;
    }
  });
}

/** Buys from the shop of this site, over HTTP like from any other x402 shop. */
async function buy(
  session: string,
  wallet: string,
  origin: string,
  product: 'approved' | OtherProduct,
  item: string
): Promise<PaymentAttempt> {
  const { account, shop } = await openDemoAgent(session, wallet, origin);
  const client = new VetoX402Client({ smartAccount: account, guard: await getSharedGuardClient() });
  try {
    const paid = await client.pay(`${shop}/api/x402/${product}`, {
      intent: `Pay 0.01 XLM (100000 stroops) for ${item}`,
    });
    if (!paid.settledOnChain) throw new Error(paid.errorReason ?? 'The shop did not get the money');
    const { label, allowed, latencyMs } = paid.risk;
    const { payTo, amount } = paid.payment;
    return { payTo, amount, explorerUrl: paid.explorerUrl, guard: { label, allowed, latencyMs } };
  } catch (err) {
    if (!(err instanceof TestnetError) || !err.payment) throw err;
    const { payTo, amount, site = '', path = '', item: description = '' } = err.payment;
    if (err instanceof PurposeError) {
      const { purpose, unsure } = err;
      const refused = { purpose, unsure, offer: { site, path, description } };
      if (unsure) return { payTo, amount, ...refused };
      // A tricked agent could leave the guard out. The contract answers that itself.
      return { ...(await payAlone(account, payTo, amount)), ...refused };
    }
    if (!err.contractCode) throw err;
    return { payTo, amount, refusal: describeRefusal(err.contractCode) };
  }
}

const payAlone = (account: PayingAccount, payTo: string, amount: string) =>
  withVaultLock(account.contractId, () => payWithAgentKey(account, payTo, amount));

export const buyWithDemoAgent = (session: string, wallet: string, origin: string) =>
  buy(session, wallet, origin, 'approved', 'approved weather telemetry');

/** Another product of the same shop at the same price. Only what the owner wrote can stop it. */
export const strayWithDemoAgent = (session: string, wallet: string, origin: string) =>
  buy(session, wallet, origin, 'trading-signals', 'crypto trading signals');

/** Something that may or may not be what the owner meant. */
export const doubtWithDemoAgent = (session: string, wallet: string, origin: string) =>
  buy(session, wallet, origin, 'sunset', 'sunset times');

export async function stealWithDemoAgent(
  session: string,
  wallet: string,
  origin: string
): Promise<PaymentAttempt> {
  const { account } = await openDemoAgent(session, wallet, origin);
  return withVaultLock(wallet, () => stealFrom(account));
}
