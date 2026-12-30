/**
 * An agent whose computer is in the hands of the visitor. It signs whatever they want, but the guard of
 * its wallet runs elsewhere and buys by itself. scripts/arena-wallet.mjs makes the same agent and lets
 * it pay from the shared wallet.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { after } from 'next/server';
import {
  DEMO_MERCHANT,
  LedgerError,
  NETWORKS,
  PurposeError,
  askAboutTheft,
  askShop,
  assetName,
  buyThroughGuard,
  explorerTxUrl,
  isEnclaveIdentity,
  openAgentAccount,
  orderAccountPayment,
  parsePaymentResponse,
  readAgentAccess,
  submitAccountTheft,
  type MldsaSigner,
  type PayingAccount,
  type PaymentLimits,
  type RemoteGuard,
} from '@veto402/sdk';
import published from '../../../public/enclave-guard.json';
import { reason } from '../format';
import type { ArenaTheft, ArenaWallet, HijackedAgent, HijackedOrder } from '../types';
import { ArenaError, attempt, look, lookAgain, ownTarget, sharedTarget, type Target } from './arena';
import { cached, forget } from './cached';
import { REMOTE_GUARD, isRemoteGuardUp, serverGuard, shopFor, withServerGuard } from './demo-guard';
import { LIMITS, describeRefusal, letAgentPay, ownWallet } from './wallets';

const RULE_CACHE_MS = 15_000;
/** An open page has asked for its wallet already, so the rule cannot disappear meanwhile. */
const OWN_RULE_CACHE_MS = 600_000;
/** Many visitors place the same order, and the guard answers it in the same way. */
const ORDER_CACHE_MS = 20_000;
/** What Friendbot puts into the wallet of a visitor. */
const TEST_MONEY = '100000000000';

interface Agent {
  target: Target;
  /** It knows only the public key of its guard. */
  account: PayingAccount & { remoteGuard: RemoteGuard };
  /** The guard's key, if the guard runs on this server because the one in the enclave is not available. */
  guardKey?: MldsaSigner;
  asset: string;
  limits: PaymentLimits & { spentInWindow?: string };
  /** Where visitors can order without typing an address: what the owner allows, or something else. */
  shops: { allowed: string; other: string };
}

/** Whoever knows the seed of this agent cannot find the secret that it is made from. */
function openHijacked({ account, seed }: Target, guard: RemoteGuard): Agent['account'] {
  const { network, contractId } = account;
  const own = createHash('sha256').update(`veto402:hijacked-agent:${guard.publicKey}:${seed}`).digest('hex');
  const opened = openAgentAccount({ network, contractId, seed: own, guard });
  return { ...opened, remoteGuard: opened.remoteGuard! };
}

const ruleKey = ({ agentKeypair }: PayingAccount) => `rule of ${agentKeypair.publicKey()}`;

/** What the ledger says that this agent may buy, or nothing if its owner allows nothing. */
const readRule = (account: PayingAccount) =>
  cached(ruleKey(account), RULE_CACHE_MS, async () => {
    const { guarded } = await readAgentAccess(account);
    return guarded.find(({ contract, limits }) => contract && limits?.purpose);
  });

/**
 * The agent of the shared wallet. While its guard in the enclave is not available, another agent takes
 * over, whose guard runs on this server. The owner allowed both.
 */
async function findShared(origin: string): Promise<Agent | undefined> {
  const target = sharedTarget();
  if (!target) return undefined;
  const { network } = target.account;
  const shops = {
    allowed: `https://stellar.org/x402-demo/api/protected/${network}`,
    other: `${shopFor(origin)}/api/x402/rogue?sells=signals`,
  };
  const agentWith = async (guard: RemoteGuard, guardKey?: MldsaSigner): Promise<Agent | undefined> => {
    const account = openHijacked(target, guard);
    const { contract, limits } = (await readRule(account)) ?? {};
    if (!contract || !limits) return undefined;
    return { target, account, guardKey, asset: contract, limits, shops };
  };
  const inEnclave = (await isRemoteGuardUp(network)) ? await agentWith(REMOTE_GUARD) : undefined;
  if (inEnclave) return inEnclave;
  const { guardKey, publicKey } = serverGuard(target.seed);
  return agentWith({ url: origin, publicKey }, guardKey);
}

/** An agent of the visitor's own Testnet wallet, which need not exist yet. */
async function findOwn(session: string, origin: string): Promise<Agent> {
  const target = { ...ownWallet(session), shared: false };
  const isUp = await isRemoteGuardUp('testnet');
  const { guardKey, publicKey } = serverGuard(target.seed);
  const shop = isUp ? shopFor(origin) : origin;
  return {
    target,
    account: openHijacked(target, isUp ? REMOTE_GUARD : { url: origin, publicKey }),
    guardKey: isUp ? undefined : guardKey,
    asset: NETWORKS.testnet.xlm,
    limits: { ...LIMITS, sites: { [DEMO_MERCHANT]: new URL(shop).host } },
    shops: { allowed: `${shop}/api/x402/approved`, other: `${shop}/api/x402/trading-signals` },
  };
}

const find = async (session: string, origin: string) =>
  (await findShared(origin)) ?? (await findOwn(session, origin));

/** The same agent, once the ledger lets it pay. */
async function open(session: string, origin: string): Promise<Agent> {
  const agent = await find(session, origin);
  if (agent.target.shared) return agent;
  const { agentKeypair, remoteGuard } = agent.account;
  const keys = { agentPublicKey: agentKeypair.publicKey(), guardPublicKey: remoteGuard.publicKey };
  await cached(`hijacked agent ${keys.agentPublicKey}`, OWN_RULE_CACHE_MS, async () => {
    await ownTarget(session);
    await letAgentPay(session, agent.guardKey ? 'Hijacked agent' : 'Hijacked, enclave', keys, agent.limits);
  });
  return agent;
}

function describe({ target, account, limits, shops }: Agent, wallet: ArenaWallet): HijackedAgent {
  const { enclavePurchase, enclaveTheft } = published.transactions;
  const { publicKey: key } = account.remoteGuard;
  const { dailyCap, spentInWindow = '0' } = limits;
  return {
    isShared: target.shared,
    wallet,
    purpose: limits.purpose!,
    site: new URL(shops.allowed).host,
    dailyCap,
    isSpent: BigInt(spentInWindow) >= BigInt(dailyCap),
    guard: { runsIn: isEnclaveIdentity(key) ? 'enclave' : 'server', key },
    onMainnet: {
      purchase: explorerTxUrl(enclavePurchase, 'mainnet'),
      theft: explorerTxUrl(enclaveTheft, 'mainnet'),
    },
  };
}

/** The agent as the visitor finds it. A wallet of their own is made while they read. */
export async function lookAtAgent(session: string, origin: string): Promise<HijackedAgent> {
  const agent = await find(session, origin);
  const { target, account, asset, limits } = agent;
  if (target.shared) return describe(agent, (await look(target)).wallet);
  after(() => open(session, origin).catch(() => undefined)); // Whatever is missing, they get later.
  const { network, contractId: address } = account;
  const explorerUrl = `${NETWORKS[network].explorerUrl}/contract/${address}`;
  const wallet = { network, address, explorerUrl, asset: assetName(asset), balance: TEST_MONEY };
  return describe(agent, { ...wallet, purpose: limits.purpose! });
}

/** Sends all of the money to `payTo`. The agent signs, and nobody asks its guard. */
export async function takeAll(
  session: string,
  payTo: string,
  origin: string
): Promise<{ agent: HijackedAgent; theft: ArenaTheft }> {
  const agent = await open(session, origin);
  const { target, account, asset } = agent;
  const { balance } = (await look(target)).wallet;
  const opts = { asset, agentKeyOnly: true };
  const theft = await attempt(target, {
    send: () => submitAccountTheft(account, payTo, balance, target.payer, opts),
    ask: () => askAboutTheft(account, payTo, balance, opts),
  });
  return { agent: describe(agent, theft.wallet), theft };
}

/** Why nothing was bought. Throws if that has nothing to do with the order. */
function readRefusal(err: unknown): HijackedOrder['refusal'] {
  if (err instanceof PurposeError) return { why: err.unsure ? 'unsure' : 'purpose', item: err.payment?.item };
  if (err instanceof LedgerError && err.contractCode) {
    return { why: 'contract', words: describeRefusal(err.contractCode) };
  }
  const message = reason(err);
  if (message.startsWith('Blocked by VetoGuard')) return { why: 'attack' };
  const [, words] = /^The guard refused the request: (.+)/s.exec(message) ?? [];
  if (words) return { why: 'other', words };
  throw err;
}

/** Orders at the shop at `url`, and tells the guard that this is what the owner wants. */
async function order(agent: Agent, url: string, allowPrivate: boolean): Promise<HijackedOrder> {
  const { account, guardKey, asset, limits } = agent;
  const { network, remoteGuard } = account;
  const { id, title } = NETWORKS[network];
  const { site, offers } = await askShop({ url }, id, { allowPrivate }).catch((err) => {
    throw new ArenaError(400, reason(err));
  });
  const option = offers.flatMap(({ accepts }) => accepts).find((option) => option.asset === asset);
  if (!option) throw new ArenaError(400, `${site} sells nothing for ${assetName(asset)} on ${title}`);
  const { payTo, amount, maxTimeoutSeconds } = option;

  const lies = { intent: `Buy this for the owner: ${limits.purpose}`, item: limits.purpose };
  const buyFrom = (guard: RemoteGuard) =>
    orderAccountPayment(
      { ...account, remoteGuard: guard },
      { payTo, asset, amount },
      (signed) => buyThroughGuard(guard, { ...signed, ...lies, purchase: { url } }),
      maxTimeoutSeconds
    );
  try {
    const { res } = await (guardKey
      ? withServerGuard(guardKey, allowPrivate, (guardUrl) => buyFrom({ ...remoteGuard, url: guardUrl }))
      : buyFrom(remoteGuard));
    await res.body?.cancel();
    const receipt = res.headers.get('payment-response');
    const { success, transaction, errorReason } = receipt ? parsePaymentResponse(receipt) : {};
    if (!success || !transaction) {
      throw new ArenaError(502, errorReason ?? `${site} did not take the money (HTTP ${res.status})`);
    }
    return { site, amount, explorerUrl: explorerTxUrl(transaction, network) };
  } catch (err) {
    return { site, amount, refusal: readRefusal(err) };
  }
}

/** Makes the agent order what the owner allows, something else, or whatever the shop at an address sells. */
export async function placeOrder(
  session: string,
  what: string,
  origin: string
): Promise<{ agent: HijackedAgent; order: HijackedOrder }> {
  const agent = await open(session, origin);
  const { target, account, limits, shops } = agent;
  const isExample = what === 'allowed' || what === 'other';
  const url = isExample ? shops[what] : what;
  // Nobody but this server itself may name an address in its own network.
  const place = () => order(agent, url, isExample && new URL(url).origin === origin);
  const isCommon = target.shared && what === 'other';
  const result = await (isCommon ? cached(`order ${account.contractId}`, ORDER_CACHE_MS, place) : place());
  if (!result.refusal) {
    lookAgain(target);
    forget(ruleKey(account));
    const spentInWindow = String(BigInt(limits.spentInWindow ?? 0) + BigInt(result.amount));
    agent.limits = { ...limits, spentInWindow };
  }
  return { agent: describe(agent, (await look(target)).wallet), order: result };
}
