/** The account that this server pays from: a vault of its own, or a smart account that exists. */
import {
  STELLAR_IDENTIFIERS,
  RuleError,
  TESTNET_POLICY_ID,
  TestnetError,
  USDC_SAC,
  VETO_ERROR_CODES,
  openAgentAccount,
  openAgentVault,
  readAgentAccess,
  readAssetLimit,
  readTestnetVault,
  type AgentVault,
  type PayingAccount,
  type RemoteGuard,
} from '@veto402/sdk';
import { loadSeed } from './seed.js';

const OWNER_PAGE = process.env.VETO_OWNER_URL ?? 'https://www.veto402.tech/owner';
const AMOUNTS_IN = 'stroops (1 XLM or 1 USDC = 10000000)';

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
  const seed = loadSeed('testnet-vault-seed', process.env.VETO_VAULT_SEED);
  const guard = remoteGuard();
  const contractId = process.env.VETO402_ACCOUNT;
  payer = contractId
    ? { kind: 'smart account', account: openAgentAccount({ contractId, seed, guard }) }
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

function ownerPageUrl(vault: string, params: Record<string, string> = {}): string {
  const url = new URL(OWNER_PAGE);
  url.searchParams.set('vault', vault);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** What the owner has to do before a payment that the account refused can go through. */
export function ownerAction(err: unknown, site: string): Record<string, unknown> {
  if (!(err instanceof TestnetError) || !err.payment) return {};
  const { MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded } =
    VETO_ERROR_CODES;
  const limits = [MerchantNotAllowlisted, AssetNotAllowed, PerTxCapExceeded, DailyCapExceeded];
  const { kind, account } = getPayer();
  const missingRule = err instanceof RuleError;
  if (!missingRule && !limits.some((code) => code === err.contractCode)) return {};
  if (kind === 'smart account') {
    return {
      ownerAction: missingRule
        ? 'Only the owner of this smart account can change this, in their wallet. guardRule() in @veto402/sdk/smart-account creates the rule for this agent from the two public keys below.'
        : `Only the owner of this smart account can allow this payment. In their wallet, they can call set_limits on the policy ${TESTNET_POLICY_ID}.`,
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
    ownerUrl: ownerPageUrl(account.contractId, {
      merchant: err.payment.payTo,
      asset: err.payment.asset,
      amount: err.payment.amount,
      site: new URL(site).host,
    }),
  };
}

/** Rules and limits of the smart account that this server pays from. */
export async function describeSmartAccount(
  account: PayingAccount
): Promise<Record<string, unknown>> {
  const { version, guarded, unguarded } = await readAgentAccess(account);
  const problem = unguarded[0]
    ? `Rule ${unguarded[0].id} lets this agent pay without the AI guard. This server does not pay until the owner has removed it.`
    : guarded.length === 0
      ? 'The owner has not added a rule for this agent yet. guardRule() in @veto402/sdk/smart-account creates it from the two public keys below.'
      : undefined;
  return {
    accountAddress: account.contractId,
    accountType: `OpenZeppelin smart account ${version}`,
    network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    canPay: !problem,
    ...(problem && { ownerAction: problem }),
    rules: guarded.map(({ id, contract, validUntil, limits }) => ({
      id,
      asset: contract,
      ...(validUntil && { validUntilLedger: validUntil }),
      ...(limits ?? { limits: 'none: this rule does not have the Veto402 policy' }),
    })),
    ...agentKeys(account),
    amountsIn: AMOUNTS_IN,
    source: 'stellar-testnet-ledger',
  };
}

/** Policy of any vault, or null if there is no contract at the address. */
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
    network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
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
    ...(own && process.env.VETO402_OWNER_KEY && { ownerUrl: ownerPageUrl(baseVaultAddress) }),
    amountsIn: AMOUNTS_IN,
    source: 'stellar-testnet-ledger',
  };
}
