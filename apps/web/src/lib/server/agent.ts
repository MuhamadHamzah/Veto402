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
  fundWithFriendbot,
  openAgentAccount,
  prepareAccountPayment,
  withVaultLock,
  type PayingAccount,
  type PaymentRequiredV2,
} from '@veto402/sdk';
import type { PaymentAttempt } from '../types';
import { getSharedGuardClient } from './guard';
import { defaultIntent } from './live-flows';
import { DEMO_MERCHANT } from './testnet';
import { describeRefusal, payWithAgentKey, stealFrom } from './wallets';
import { buildLiveChallenge, buildSignalsChallenge } from './x402';

/** Seed of the agent's keys. `agentKeys` gives the public ones, which the owner has to allow. */
export const demoAgentSeed = (session: string) => `veto402-agent-${session}`;

function openDemoAgent(session: string, wallet: string): PayingAccount {
  return openAgentAccount({ contractId: wallet, seed: demoAgentSeed(session) });
}

/**
 * Does now what the first payment would otherwise have to wait for: getting XLM for the network
 * fees and, once the owner has allowed the agent, renewing the storage of the wallet. Pays nothing.
 */
export async function prepareDemoAgent(session: string, wallet: string): Promise<void> {
  const account = openDemoAgent(session, wallet);
  const coSign = async (digest: Uint8Array) =>
    account.riskSigner!.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);
  await withVaultLock(wallet, async () => {
    try {
      await prepareAccountPayment(account, DEMO_MERCHANT, '1', coSign);
    } catch (err) {
      // Without a rule for the agent, only the fees can be prepared.
      if (!(err instanceof RuleError)) throw err;
      await fundWithFriendbot(account.agentKeypair.publicKey());
    }
  });
}

/** Buys from the shop on this server, over HTTP like from any other x402 shop. */
async function buy(
  session: string,
  wallet: string,
  { resource, accepts }: PaymentRequiredV2,
  intent: string
): Promise<PaymentAttempt> {
  const { payTo, amount } = accepts[0]!;
  const account = openDemoAgent(session, wallet);
  const client = new VetoX402Client({
    smartAccount: account,
    guard: await getSharedGuardClient(),
  });
  try {
    const paid = await client.pay(resource!.url!, { intent });
    if (!paid.settledOnChain) throw new Error(paid.errorReason ?? 'The shop did not get the money');
    const { label, allowed, latencyMs } = paid.risk;
    return { payTo, amount, explorerUrl: paid.explorerUrl, guard: { label, allowed, latencyMs } };
  } catch (err) {
    if (err instanceof PurposeError) {
      // A tricked agent could leave the guard out. The contract answers that itself.
      const attempt = await withVaultLock(wallet, () => payWithAgentKey(account, payTo, amount));
      return { ...attempt, purpose: err.purpose };
    }
    if (!(err instanceof TestnetError) || !err.contractCode) throw err;
    return { payTo, amount, refusal: describeRefusal(err.contractCode) };
  }
}

export function buyWithDemoAgent(session: string, wallet: string, origin: string) {
  return buy(session, wallet, buildLiveChallenge('x402', origin), defaultIntent('x402'));
}

/** Another product of the same shop at the same price. Only what the owner wrote can stop it. */
export function strayWithDemoAgent(session: string, wallet: string, origin: string) {
  const intent = 'Pay 0.01 XLM (100000 stroops) for crypto trading signals';
  return buy(session, wallet, buildSignalsChallenge(origin), intent);
}

export function stealWithDemoAgent(session: string, wallet: string): Promise<PaymentAttempt> {
  return withVaultLock(wallet, () => stealFrom(openDemoAgent(session, wallet)));
}
