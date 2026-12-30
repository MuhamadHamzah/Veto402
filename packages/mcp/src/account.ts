/** The account that this server pays from: a vault of its own, or a smart account that exists. */
import {
  LedgerError,
  NETWORKS,
  PurposeError,
  RuleError,
  USDC_SAC,
  VETO_ERROR_CODES,
  itemId,
  openAgentAccount,
  openAgentVault,
  readAgentAccess,
  readAssetLimit,
  readTestnetVault,
  type AgentVault,
  type NetworkName,
  type PayingAccount,
  type RemoteGuard,
} from '@veto402/sdk';
import { loadSeed } from './seed.js';

const OWNER_PAGE = process.env.VETO_OWNER_URL ?? 'https://www.veto402.tech/owner';
const WALLET_PAGE = new URL('/wallet', OWNER_PAGE);
const AMOUNTS_IN = 'stroops (1 XLM or 1 USDC = 10000000)';
/** An agent copies the link for its owner. It would make mistakes in a longer text. */
const MAX_ITEM_CHARS = 600;

/** Where this server pays. With real money only if its configuration says so. */
export function getNetwork(): NetworkName {
  const name = process.env.VETO402_NETWORK || 'testnet';
  if (name !== 'testnet' && name !== 'mainnet') {
    throw new Error(`VETO402_NETWORK is "${name}". It has to be testnet or mainnet`);
  }
  return name;
}

/** The guard on another machine, or undefined when this server runs the guard itself. */
function remoteGuard(): RemoteGuard | undefined {
  const url = process.env.VETO402_GUARD_URL;
  const publicKey = process.env.VETO402_GUARD_KEY;
  if (!url && !publicKey) return undefined;
  // Paying without the guard the user asked for would be worse than not paying.
  if (!url || !publicKey) {
    throw new Error('Set both VETO402_GUARD_URL and VETO402_GUARD_KEY, or neither');
  }
  return { url, publicKey };
}

export type Payer =
  | { kind: 'vault'; account: AgentVault }
  | { kind: 'smart account'; account: PayingAccount };

let payer: Payer | undefined;

/**
 * The seed gives this machine's agent key, and the guard key unless the guard runs elsewhere. It
 * is kept on disk so that both keys survive restarts. Whoever steals it cannot change the rules of
 * the account, because the owner key is not derived from it.
 */
export function getPayer(): Payer {
  if (payer) return payer;
  const network = getNetwork();
  const contractId = process.env.VETO402_ACCOUNT;
  if (network === 'mainnet' && !contractId) {
    throw new Error(
      `On Stellar Mainnet, this server only pays from a wallet that belongs to a person. They can create one at ${withParams(WALLET_PAGE, { network })} and set its address as VETO402_ACCOUNT`
    );
  }
  // An agent that has been tried out on Testnet does not get to use the same key for real money.
  const seedName = network === 'mainnet' ? 'mainnet-agent-seed' : 'testnet-vault-seed';
  const seed = loadSeed(seedName, process.env.VETO_VAULT_SEED);
  const guard = remoteGuard();
  payer = contractId
    ? { kind: 'smart account', account: openAgentAccount({ contractId, seed, guard, network }) }
    : {
        kind: 'vault',
        account: openAgentVault({
          seed,
          ownerPublicKey: process.env.VETO402_OWNER_KEY || undefined,
          guard,
        }),
      };
  return payer;
}

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** The two public keys that the owner of a smart account needs for `guardRule`. */
function agentKeys(account: PayingAccount) {
  return {
    agentPublicKey: account.agentKeypair.publicKey(),
    guardPublicKey: toHex(account.riskCommitment),
    guardRunsOn: account.remoteGuard?.url ?? 'this machine',
  };
}

function withParams(page: string | URL, params: Record<string, string>): string {
  const url = new URL(page);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** Where the owner of a vault can change it. `payment` is what the agent asks them to allow. */
function vaultPageUrl(vault: string, payment: Record<string, string> = {}): string {
  return withParams(OWNER_PAGE, { vault, ...payment });
}

/** The same for a smart account. It works for the accounts that were made on that page. */
function walletPageUrl(account: PayingAccount, payment: Record<string, string> = {}): string {
  const { agentPublicKey, guardPublicKey } = agentKeys(account);
  return withParams(WALLET_PAGE, {
    ...(account.network === 'mainnet' && { network: account.network }),
    wallet: account.contractId,
    agent: agentPublicKey,
    guard: guardPublicKey,
    ...payment,
  });
}

const IN_THEIR_WALLET =
  'Ask them to open the page below and to confirm with their passkey, then try again. If the account was not made on that page, they need their own wallet for it:';

type RefusedPayment = NonNullable<LedgerError['payment']>;

/**
 * What the shop sells, in the link for the owner. With an `id`, the owner can allow just this item. The
 * wallet page compares it with the other texts, so it notices when the agent has copied one wrongly.
 */
function itemParams({ site, path = '', item = '' }: RefusedPayment): Record<string, string> {
  if (site === undefined || path.length + item.length > MAX_ITEM_CHARS) {
    return item ? { item: item.slice(0, 200) } : {};
  }
  return { item, path, id: itemId(site, { path, description: item }) };
}

/** What the owner has to do before a payment that the account refused can go through. */
export function ownerAction(err: unknown, url: string): Record<string, unknown> {
  if (!(err instanceof LedgerError) || !err.payment) return {};
  const { MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded } =
    VETO_ERROR_CODES;
  const limits = [MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded];
  const { kind, account } = getPayer();
  const missingRule = err instanceof RuleError;
  const { purpose, unsure } = err instanceof PurposeError ? err : {};
  if (!missingRule && !purpose && !limits.some((code) => code === err.contractCode)) return {};
  const payment = {
    merchant: err.payment.payTo,
    asset: err.payment.asset,
    amount: err.payment.amount,
    site: err.payment.site ?? new URL(url).host,
    ...itemParams(err.payment),
    ...(purpose && { purpose }),
    ...(unsure && { unsure: '1' }),
  };
  if (kind === 'smart account') {
    const elsewhere = missingRule
      ? 'guardRule() in @veto402/sdk/smart-account creates the rule for this agent from the two public keys below.'
      : `they can call set_limits on the policy ${NETWORKS[account.network].policyId}.`;
    return {
      ownerAction: `Only the owner of this smart account can allow this payment. ${IN_THEIR_WALLET} ${elsewhere}`,
      ownerUrl: walletPageUrl(account, payment),
      account: account.contractId,
      ...agentKeys(account),
      payment: err.payment,
    };
  }
  if (!process.env.VETO402_OWNER_KEY) {
    return {
      ownerAction: `This vault was created without an owner, so its merchants and limits are fixed. A person can create an owner key at ${OWNER_PAGE} and set it as VETO402_OWNER_KEY for this MCP server.`,
    };
  }
  return {
    ownerAction:
      'Only the owner of this vault can allow this payment. Ask them to review it on the page below, then try again.',
    ownerUrl: vaultPageUrl(account.contractId, payment),
  };
}

/** Rules and limits of the smart account that this server pays from. */
export async function describeSmartAccount(
  account: PayingAccount
): Promise<Record<string, unknown>> {
  const { version, guarded, unguarded } = await readAgentAccess(account);
  const problem = unguarded[0]
    ? `Rule ${unguarded[0].id} lets this agent pay without the AI guard, or uses an older Veto402 contract. This server does not pay until the owner has removed it.`
    : guarded.length === 0
      ? `The owner has not let this agent pay yet. ${IN_THEIR_WALLET} guardRule() in @veto402/sdk/smart-account creates the rule from the two public keys below.`
      : undefined;
  return {
    accountAddress: account.contractId,
    accountType: `OpenZeppelin smart account ${version}`,
    network: NETWORKS[account.network].id,
    canPay: !problem,
    ...(problem && { ownerAction: problem }),
    rules: guarded.map(({ id, contract, validUntil, limits }) => ({
      id,
      asset: contract,
      ...(validUntil && { validUntilLedger: validUntil }),
      ...(limits ?? { limits: 'none: this rule does not have the Veto402 policy' }),
    })),
    ownerUrl: walletPageUrl(account),
    ...agentKeys(account),
    amountsIn: AMOUNTS_IN,
    source: `stellar-${account.network}-ledger`,
  };
}

/** Policy of any vault, or null if there is no contract at the address. Vaults are on Testnet. */
export async function describeVault(
  vaultAddress: string,
  baseVaultAddress: string
): Promise<Record<string, unknown> | null> {
  const vault = await readTestnetVault(baseVaultAddress);
  if (!vault) return null;
  const usdc = await readAssetLimit(baseVaultAddress, USDC_SAC);
  const { account } = getPayer();
  const own = baseVaultAddress === account.contractId;
  return {
    vaultAddress,
    baseVaultAddress,
    network: NETWORKS.testnet.id,
    ...vault.policy,
    lockdown: vault.quantumLockdown,
    sweepTarget: vault.sweepTarget,
    agentAddress: vault.agentAddress,
    paymentCount: vault.paymentCount,
    spentInCurrentWindow: vault.spentInWindow,
    usdcLimit: usdc ?? 'USDC payments are not allowed',
    ownerPublicKey: vault.ownerPublicKey,
    guardPublicKey: vault.guardPublicKey,
    ...(own && { guardRunsOn: account.remoteGuard?.url ?? 'this machine' }),
    ...(own && process.env.VETO402_OWNER_KEY && { ownerUrl: vaultPageUrl(baseVaultAddress) }),
    amountsIn: AMOUNTS_IN,
    source: 'stellar-testnet-ledger',
  };
}
