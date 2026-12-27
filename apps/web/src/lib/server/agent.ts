/**
 * The agent that visitors can try on the wallet page. Its keys come from the visitor's session and
 * can do nothing until the owner of a wallet allows them to pay.
 */
import 'server-only';
import {
  DOMAIN_CONTEXTS,
  RuleError,
  TestnetError,
  VetoX402Client,
  fundWithFriendbot,
  openAgentAccount,
  prepareAccountPayment,
  withVaultLock,
  type PayingAccount,
} from '@veto402/sdk';
import type { PaymentAttempt } from '../types';
import { getSharedGuardClient } from './guard';
import { defaultIntent } from './live-flows';
import { DEMO_MERCHANT } from './testnet';
import { describeRefusal, stealFrom } from './wallets';
import { buildLiveChallenge } from './x402';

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

/** Buys weather data from the shop on this server, over HTTP like from any other x402 shop. */
export async function buyWithDemoAgent(
  session: string,
  wallet: string,
  origin: string
): Promise<PaymentAttempt> {
  const { resource, accepts } = buildLiveChallenge('x402', origin);
  const { payTo, amount } = accepts[0]!;
  const client = new VetoX402Client({
    smartAccount: openDemoAgent(session, wallet),
    guard: await getSharedGuardClient(),
  });
  try {
    const paid = await client.pay(resource!.url!, { intent: defaultIntent('x402') });
    if (!paid.settledOnChain) throw new Error(paid.errorReason ?? 'The shop did not get the money');
    const { label, allowed, latencyMs } = paid.risk;
    return { payTo, amount, explorerUrl: paid.explorerUrl, guard: { label, allowed, latencyMs } };
  } catch (err) {
    if (!(err instanceof TestnetError) || !err.contractCode) throw err;
    return { payTo, amount, refusal: describeRefusal(err.contractCode) };
  }
}

export function stealWithDemoAgent(session: string, wallet: string): Promise<PaymentAttempt> {
  return withVaultLock(wallet, () => stealFrom(openDemoAgent(session, wallet)));
}
