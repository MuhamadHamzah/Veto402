/**
 * Veto402 for OpenZeppelin smart accounts that already exist. The owner adds one rule to the
 * account. Its agent can then pay, but only together with the AI guard and within limits that the
 * account checks on-chain. Must stay free of Node-only imports, because owners sign in browsers.
 */
import {
  Account,
  Address,
  Operation,
  StrKey,
  scValToNative,
  scvSortedMap,
  xdr,
  type Keypair,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS } from './constants.js';
import { findMissingProof, submitGuardProof } from './enclave.js';
import {
  ACCOUNT_WASM_HASH,
  DEMO_MERCHANT,
  LedgerError,
  RetryableError,
  addr,
  currentLedger,
  dataKey,
  expiringEntries,
  extendLifetime,
  fromHex,
  fundWithFriendbot,
  i128,
  instanceKey,
  isCheap,
  readInstance,
  readSpendableXlm,
  readTestnetVault,
  readValues,
  server,
  simulateAndSign,
  simulateTx,
  spentInWindow,
  submitAndConfirm,
  submitRefused,
  submitUnread,
  toHex,
  withVaultLock,
  type SubmittedTx,
} from './ledger.js';
import { NETWORKS, assetName, type NetworkName } from './network.js';
import {
  AUTH_TTL_LEDGERS,
  agentKey,
  callDigest,
  deriveContractId,
  guardSignature,
  guardSigner,
  isEnclaveIdentity,
  newValidity,
  openGuard,
  paymentCall,
  paymentTtl,
  signatureOf,
  signedCallOp,
  vaultPaymentDigest,
  StorageError,
  type AccountCall,
  type AccountVersion,
  type AgentOrder,
  type GuardedCoSigner,
  type PayingAccount,
  type PaymentOptions,
  type RemoteGuard,
  type RuleSigner,
  type VaultPaymentTerms,
} from './payment.js';
import { readPurchases, writePurchases, type AllowedPurchases } from './purpose.js';

export {
  DEMO_MERCHANT,
  LedgerError,
  OPENZEPPELIN_TESTNET,
  RetryableError,
  TESTNET_POLICY_ID,
  TESTNET_VERIFIER_ID,
  TestnetError,
  USDC_SAC,
  XLM_SAC,
  buyUsdc,
  explorerTxUrl,
  fundWithFriendbot,
  quoteUsdc,
  readSpendableXlm,
  readTokenBalance,
  sendTestUsdc,
  submitTransfer,
  type SubmittedTx,
} from './ledger.js';
export { NETWORKS, networkById, type NetworkName, type StellarNetwork } from './network.js';
export {
  checkGuardProof,
  inspectGuard,
  readEnclaveGuard,
  readProvenUntil,
  readSettings,
  type EnclaveGuard,
  type GuardProgram,
  type GuardProof,
} from './enclave.js';
export { isEnclaveIdentity, type RuleSigner } from './payment.js';
export {
  MAX_ITEMS,
  MAX_PURPOSE_CHARS,
  allowedItem,
  cleanPurpose,
  itemId,
  readPurchases,
  writePurchases,
  type AllowedItem,
  type AllowedPurchases,
} from './purpose.js';

/** An OpenZeppelin account creates this rule for its owner. It allows everything. */
export const OWNER_RULE = 0;
/** The RPC server returns at most this many entries at once. */
const MAX_RULES = 200;
const MAX_RULE_NAME_BYTES = 20;
/** Longer than the 30 days that the account itself asks for, so that it has nothing to extend. */
const LIFETIME_DAYS = 60;
/** XLM that an account needs for network fees, in stroops. */
const MIN_FEE_BALANCE = 1_000_000n;

/** What the owner allows. Amounts are in the asset's smallest unit. */
export interface PaymentLimits extends AllowedPurchases {
  /** Addresses that may be paid. With 'any', the caps alone limit a loss if the AI is fooled. */
  merchants: string[] | 'any';
  perTxCap: string;
  dailyCap: string;
}

export interface AccountRule {
  id: number;
  name: string;
  /** The contract that the rule is about, or null for a rule that is not limited to one. */
  contract: string | null;
  signers: RuleSigner[];
  policies: string[];
  /** Last ledger in which the rule is valid. */
  validUntil?: number;
  /** Set by the Veto402 policy. Missing if the rule does not have it. */
  limits?: PaymentLimits & { spentInWindow: string };
}

export interface SmartAccountSnapshot {
  network: NetworkName;
  contractId: string;
  version: AccountVersion;
  /** Rules that have not expired. */
  rules: AccountRule[];
}

const u32 = (value: number) => xdr.ScVal.scvU32(value);
const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
const optional = (value: xdr.ScVal | null) => value ?? xdr.ScVal.scvVoid();
const struct = (fields: Record<string, xdr.ScVal>) =>
  scvSortedMap(
    Object.entries(fields).map(([key, val]) => new xdr.ScMapEntry({ key: symbol(key), val }))
  );

const accountKey = (account: string, name: string, id: number) =>
  dataKey(account, xdr.ScVal.scvVec([symbol(name), u32(id)]));
const policyKey = (account: string, ruleId: number, network: NetworkName) =>
  dataKey(
    NETWORKS[network].policyId,
    xdr.ScVal.scvVec([symbol('Rule'), addr(account), u32(ruleId)])
  );

const versions = new Map<string, AccountVersion>();

/** Version 0.8 signs something else than 0.7. It also added this rule type to the contract. */
async function readVersion(
  executable: xdr.ContractExecutable,
  network: NetworkName
): Promise<AccountVersion> {
  if (executable.type !== 'contractExecutableWasm') {
    throw new LedgerError('The code of this account cannot be read');
  }
  const hash = toHex(executable.wasmHash.toXDR());
  let version = versions.get(hash);
  if (!version) {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: executable.wasmHash })
    );
    const code = (await server(network).getLedgerEntries(key)).entries[0]?.val;
    if (code?.type !== 'contractCode') {
      throw new LedgerError('The code of this account cannot be read');
    }
    const text = new TextDecoder('latin1').decode(code.contractCode.code);
    const isNew = text.includes('CreateContractExternalRef');
    version = isNew ? '0.8' : '0.7';
    versions.set(hash, version);
  }
  return version;
}

/** The rules with these numbers, without those that do not exist or have expired. */
async function loadRules(
  contractId: string,
  ruleIds: number[],
  network: NetworkName
): Promise<AccountRule[]> {
  const [entries, latestLedger] = await Promise.all([
    readValues(
      ruleIds.map((id) => accountKey(contractId, 'ContextRuleData', id)),
      network
    ),
    currentLedger(network),
  ]);
  const active = ruleIds
    .map((id, i) => ({ id, entry: entries[i] }))
    .filter(({ entry }) => entry && (entry.valid_until ?? Infinity) >= latestLedger);

  const load = async (name: string, field: string): Promise<Map<number, any>> => {
    const ids = [...new Set(active.flatMap(({ entry }) => entry[field] as number[]))];
    const values = await readValues(
      ids.map((id) => accountKey(contractId, name, id)),
      network
    );
    return new Map(ids.map((id, i) => [id, values[i]]));
  };
  const [signers, policies, limits] = await Promise.all([
    load('SignerData', 'signer_ids'),
    load('PolicyData', 'policy_ids'),
    readValues(
      active.map(({ id }) => policyKey(contractId, id, network)),
      network
    ),
  ]);

  return active.map(({ id, entry }, i) => {
    const state = limits[i];
    const merchants = state?.limits.allowlist?.map(String) ?? 'any';
    const [type, contract] = entry.context_type as [string, unknown];
    return {
      id,
      name: String(entry.name),
      contract: type === 'CallContract' ? String(contract) : null,
      signers: entry.signer_ids.map((signerId: number) => {
        const [, address, key] = signers.get(signerId).signer;
        return { address: String(address), ...(key && { key: toHex(key) }) };
      }),
      policies: entry.policy_ids.map((policyId: number) => String(policies.get(policyId).policy)),
      ...(entry.valid_until && { validUntil: Number(entry.valid_until) }),
      ...(state && {
        limits: {
          merchants,
          perTxCap: String(state.limits.per_tx_cap),
          dailyCap: String(state.limits.daily_cap),
          ...(state.limits.purpose != null && readPurchases(String(state.limits.purpose), merchants)),
          spentInWindow: spentInWindow(state),
        },
      }),
    };
  });
}

/** Reads the rules of an OpenZeppelin smart account. Returns null if there is no contract. */
export async function readSmartAccount(
  contractId: string,
  network: NetworkName = 'testnet'
): Promise<SmartAccountSnapshot | null> {
  const instance = await readInstance(contractId, network);
  if (!instance) return null;
  const nextId: unknown = instance.storage.get('NextId');
  if (typeof nextId !== 'number') {
    throw new LedgerError(`${contractId} is not an OpenZeppelin smart account`);
  }
  if (nextId > MAX_RULES) {
    throw new LedgerError(`${contractId} has had more than ${MAX_RULES} rules, too many to check`);
  }
  const ruleIds = Array.from({ length: nextId }, (_, id) => id);
  const [version, rules] = await Promise.all([
    readVersion(instance.executable, network),
    loadRules(contractId, ruleIds, network),
  ]);
  return { network, contractId, version, rules };
}

/**
 * The rule that a payment names, or null if the account has no such rule. Without `ruleId`, the account
 * is a vault. It has one rule, and no limits here, because it knows no sentence. Throws if the limits
 * cannot be read: the ledger archives what nobody uses for a month, and a sentence that is only archived
 * still counts.
 */
export async function readRule(
  account: string,
  ruleId: number | undefined,
  network: NetworkName = 'testnet'
): Promise<AccountRule | null> {
  if (ruleId === undefined) {
    const vault = network === 'testnet' ? await readTestnetVault(account) : null;
    if (!vault) return null;
    const { agentAddress, verifierId, guardPublicKey } = vault;
    const signers = [{ address: agentAddress }, { address: verifierId, key: guardPublicKey }];
    return { id: 0, name: 'Vault', contract: null, signers, policies: [] };
  }
  const [rule] = await loadRules(account, [ruleId], network);
  if (rule && !rule.limits && rule.policies.length > 0) {
    throw new LedgerError(`The limits of rule ${ruleId} of this account cannot be read`);
  }
  return rule ?? null;
}

/** What an agent may do on an account. */
export interface AgentAccess {
  /** Rules under which the agent pays, but only together with the AI guard. */
  guarded: AccountRule[];
  /** Rules under which the agent does not need the guard. One of these makes it pointless. */
  unguarded: AccountRule[];
}

export function checkAgentAccess(
  account: SmartAccountSnapshot,
  agentPublicKey: string,
  guardPublicKey: string
): AgentAccess {
  const agentHex = toHex(StrKey.decodeEd25519PublicKey(agentPublicKey));
  const { guardVerifierId, enclaveVerifierId, policyId } = NETWORKS[account.network];
  const verifier = isEnclaveIdentity(guardPublicKey) ? enclaveVerifierId : guardVerifierId;
  // Every signer has to sign if a rule has no policy, or if it has ours. Any other policy may be
  // satisfied with the agent's signature alone.
  const needs = ({ signers, policies }: AccountRule, isGuard: (signer: RuleSigner) => boolean) =>
    signers.some(isGuard) && (policies.length === 0 || policies.includes(policyId));
  const isGuarded = (rule: AccountRule) =>
    needs(rule, ({ address, key }) => address === verifier && key === guardPublicKey);
  // This one waits for another guard in an enclave, for example one that the owner had before. The
  // agent's machine cannot hold its key, so the rule does no harm.
  const isOther = (rule: AccountRule) => needs(rule, ({ address }) => address === enclaveVerifierId);
  const forAgent = account.rules.filter(({ signers }) =>
    signers.some(({ address, key }) => address === agentPublicKey || key === agentHex)
  );
  return {
    guarded: forAgent.filter(isGuarded),
    unguarded: forAgent.filter((rule) => !isGuarded(rule) && !isOther(rule)),
  };
}

/** G... address of the agent that `rule` is for, or undefined if it lists no Ed25519 key. */
export function ruleAgent({ signers }: AccountRule): string | undefined {
  const verifiers = Object.values(NETWORKS).map(({ ed25519VerifierId }) => ed25519VerifierId);
  const key = signers.find(({ address }) => verifiers.includes(address))?.key;
  return key && StrKey.encodeEd25519PublicKey(fromHex(key));
}

/** Key commitment of the guard that `rule` names, or its identity if it runs in an enclave. */
export function ruleGuard({ signers }: AccountRule): string | undefined {
  const verifiers = Object.values(NETWORKS).flatMap((network) => [
    network.guardVerifierId,
    network.enclaveVerifierId,
  ]);
  return signers.find(({ address }) => verifiers.includes(address))?.key;
}

/** Whether `rule` allows this payment now. A rule without our policy sets no limits. */
export function ruleAllows(
  { contract, limits }: AccountRule,
  payment: { payTo: string; amount: string; asset: string }
): boolean {
  if (contract !== payment.asset) return false;
  if (!limits) return true;
  const { merchants, perTxCap, dailyCap } = limits;
  const amount = BigInt(payment.amount);
  return (
    (merchants === 'any' || merchants.includes(payment.payTo)) &&
    amount <= BigInt(perTxCap) &&
    amount + BigInt(limits.spentInWindow) <= BigInt(dailyCap)
  );
}

// ---------------------------------------------------------------------------
// The agent's side
// ---------------------------------------------------------------------------

/**
 * Opens an existing smart account on the agent's machine. The keys come from `seed`. They can do
 * nothing until the owner adds the rule from `guardRule`.
 */
export function openAgentAccount(opts: {
  contractId: string;
  seed: string;
  guard?: RemoteGuard;
  /** Where the account is. Default: Testnet. */
  network?: NetworkName;
}): PayingAccount {
  const network = opts.network ?? 'testnet';
  if (!StrKey.isValidContract(opts.contractId)) {
    throw new Error(`Invalid smart account address "${opts.contractId}": expected C...`);
  }
  return {
    network,
    contractId: opts.contractId,
    agentKeypair: agentKey(opts.seed),
    ...openGuard(opts.seed, opts.guard, network),
  };
}

/** What an owner has to know about an agent to let it pay. */
export interface AgentKeys {
  /** G... address of the agent's key. */
  agentPublicKey: string;
  /** Commitment (hex) of the guard's ML-DSA-44 key, or the identity of a guard in an enclave. */
  guardPublicKey: string;
}

/** Public keys of the agent that `openAgentAccount` opens with the same seed and guard. */
export function agentKeys(opts: { seed: string; guard?: RemoteGuard }): AgentKeys {
  return {
    agentPublicKey: agentKey(opts.seed).publicKey(),
    guardPublicKey: toHex(openGuard(opts.seed, opts.guard).riskCommitment),
  };
}

/** Reads what the agent and guard of `account` may do right now. */
export async function readAgentAccess(account: PayingAccount) {
  const snapshot = await readSmartAccount(account.contractId, account.network);
  if (!snapshot) throw noContract(account.contractId, account.network);
  const { guarded, unguarded } = checkAgentAccess(
    snapshot,
    account.agentKeypair.publicKey(),
    toHex(account.riskCommitment)
  );
  return { version: snapshot.version, guarded, unguarded };
}

const noContract = (address: string, network: NetworkName) =>
  new LedgerError(`There is no contract at ${address} on ${NETWORKS[network].title}`);

type Access = Awaited<ReturnType<typeof readAgentAccess>>;

/** The owner has to change the rules of the account before its agent can pay. */
export class RuleError extends LedgerError {}

/**
 * The payment is in order, but the owner allows the agent to buy something else. If the AI is `unsure`,
 * the purchase may fit after all, and the owner has to decide.
 */
export class PurposeError extends LedgerError {
  constructor(
    readonly purpose: string,
    readonly unsure = false
  ) {
    super(
      unsure
        ? `The AI guard cannot tell whether this purchase fits "${purpose}", so the owner has to decide`
        : `The owner lets this agent pay only for "${purpose}", and this purchase does not fit`
    );
  }
}

function ruleFor({ guarded, unguarded }: Access, asset: string): AccountRule {
  if (unguarded[0]) {
    throw new RuleError(
      `Rule ${unguarded[0].id} of this account lets the agent pay without the AI guard, or uses an older Veto402 contract. Its owner has to remove that rule first`
    );
  }
  const rules = guarded.filter(({ contract }) => contract === asset);
  const rule = rules.find(({ policies, limits }) => limits || policies.length === 0);
  if (rule) return rule;
  throw new RuleError(
    rules[0]
      ? `The limits of rule ${rules[0].id} cannot be read. The owner has to allow the agent again`
      : `The owner has not let the agent pay in ${assetName(asset)} yet`
  );
}

function agentSignature(account: PayingAccount, rule: AccountRule, digest: Uint8Array) {
  const key = toHex(account.agentKeypair.rawPublicKey());
  const signer = rule.signers.find((signer) => signer.key === key);
  if (!signer) throw new LedgerError('The rule has to list the agent as an Ed25519 key');
  return signatureOf(signer, account.agentKeypair.sign(digest));
}

async function newTerms(
  account: PayingAccount,
  rule: AccountRule,
  accountVersion: AccountVersion,
  payment: { payTo: string; amount: string; asset: string },
  ttlLedgers: number
): Promise<VaultPaymentTerms> {
  return {
    network: account.network,
    vault: account.contractId,
    ...payment,
    contextRuleId: rule.id,
    accountVersion,
    ...(await newValidity(ttlLedgers, account.network)),
  };
}

/** Makes sure that an account can pay network fees. Only Testnet gives it free XLM for them. */
async function ensureFunded(address: string, network: NetworkName): Promise<void> {
  const xlm = await readSpendableXlm(address, network);
  if (network === 'testnet') {
    if (xlm === null) await fundWithFriendbot(address);
  } else if (BigInt(xlm ?? 0) < MIN_FEE_BALANCE) {
    throw new LedgerError(
      `Nothing was paid, because ${address} has no XLM for the network fee on ${NETWORKS[network].title}. Send it 2 XLM`
    );
  }
}

/**
 * Keeps the storage that a payment uses live. The code of the contracts belongs to everyone who uses
 * them, and on Mainnet it costs more to renew than an agent should ever spend by itself.
 */
async function renewStorage(
  { network, agentKeypair: agent }: PayingAccount,
  entries: xdr.LedgerKey[]
): Promise<void> {
  const renewable =
    network === 'testnet' ? entries : entries.filter(({ type }) => type === 'contractData');
  await ensureFunded(agent.publicKey(), network);
  await extendLifetime(server(network), agent, renewable, LIFETIME_DAYS);
}

/**
 * Builds and signs a payment from a smart account whose guard runs on this machine. Simulation runs in
 * "enforce" mode, so the account's rules are checked before anything is sent. Returns null when the
 * guard withheld its co-signature.
 */
export async function prepareAccountPayment(
  account: PayingAccount,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner,
  opts: PaymentOptions = {}
): Promise<{ xdr: string } | null> {
  const { network, agentKeypair: agent } = account;
  const asset = opts.asset ?? NETWORKS[network].xlm;
  const srv = server(network);
  // Whoever sponsors the fee sends the payment from an account of their own, so the agent's need not
  // exist. Otherwise it needs XLM. Getting some on Testnet takes seconds, so that starts right away.
  const funded = opts.feesSponsored ? undefined : ensureFunded(agent.publicKey(), network);
  funded?.catch(() => undefined); // Only a payment that gets as far as `await funded` needs it.
  const access = await readAgentAccess(account);
  const rule = ruleFor(access, asset);
  await funded;

  const sign = async () => {
    const ttl = paymentTtl(opts.maxTimeoutSeconds);
    const terms = await newTerms(account, rule, access.version, { payTo, amount, asset }, ttl);
    const digest = vaultPaymentDigest(terms);
    const riskSigData = await coSign(digest, rule.limits);
    if (!riskSigData) return null;
    const signers = [
      agentSignature(account, rule, digest),
      guardSignature(account, riskSigData),
    ];
    const nobody = new Account(opts.source ?? agent.publicKey(), '0');
    const source = opts.feesSponsored ? nobody : agent;
    return simulateTx(srv, source, signedCallOp(paymentCall(terms), signers), true);
  };

  let tx = await sign();
  if (!tx) return null;
  if (!isCheap(tx)) {
    // The account renews its storage when less than 29 days are left, and the payment has to pay
    // for that. Facilitators and merchants refuse such a fee, so the agent renews it first.
    await renewStorage(account, expiringEntries(tx));
    tx = await sign();
    if (!tx) return null;
  }
  if (!opts.feesSponsored) tx.sign(agent);
  return { xdr: tx.toXDR() };
}

/**
 * Signs a payment as the agent and lets a guard on another machine do the rest: `send` gives it the
 * order. The guard keeps its own signature and buys by itself.
 */
export async function orderAccountPayment<T>(
  account: PayingAccount,
  payment: { payTo: string; amount: string; asset: string },
  send: (order: AgentOrder) => Promise<T>,
  maxTimeoutSeconds?: number
): Promise<T> {
  const { network, contractId, agentKeypair: agent } = account;
  const [{ version }, rule] = await withVaultLock(contractId, async () => {
    const access = await readAgentAccess(account);
    const rule = ruleFor(access, payment.asset);
    const proof = await findMissingProof(account);
    if (proof) {
      await ensureFunded(agent.publicKey(), network);
      await submitGuardProof(agent, proof, network);
    }
    return [access, rule] as const;
  });
  const order = async () => {
    const terms = await newTerms(account, rule, version, payment, paymentTtl(maxTimeoutSeconds));
    const { sigData } = agentSignature(account, rule, vaultPaymentDigest(terms));
    return send({ terms, agentSignature: toHex(sigData!) });
  };
  try {
    return await order();
  } catch (err) {
    if (!(err instanceof StorageError)) throw err;
    await withVaultLock(contractId, () => renewStorage(account, err.entries));
    return order();
  }
}

// ---------------------------------------------------------------------------
// What a thief on the agent's machine can do
// ---------------------------------------------------------------------------

export interface TheftOptions {
  /** Contract address of what to take. Default: XLM. */
  asset?: string;
  /** Leaves out the guard's signature, like somebody who has copied only the agent's key. */
  agentKeyOnly?: boolean;
}

/** A payment signed with every key that this machine has, whatever the AI guard says. */
async function signTheft(
  account: PayingAccount,
  payTo: string,
  amount: string,
  { asset = NETWORKS[account.network].xlm, agentKeyOnly = false }: TheftOptions
) {
  const { version, guarded, unguarded } = await readAgentAccess(account);
  const rule = [...unguarded, ...guarded].find(({ contract }) => contract === asset);
  if (!rule) throw new LedgerError('The agent may not use this account at all');
  const signer = guarded.includes(rule) ? account.riskSigner : undefined;
  const transfer = async (payTo: string, amount: string, withGuard: boolean) => {
    const terms = await newTerms(account, rule, version, { payTo, amount, asset }, AUTH_TTL_LEDGERS);
    const digest = vaultPaymentDigest(terms);
    const signers = [agentSignature(account, rule, digest)];
    if (signer && withGuard) {
      signers.push(guardSignature(account, signer.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK)));
    }
    return signedCallOp(paymentCall(terms), signers);
  };
  return { rule, signer, transfer, theft: await transfer(payTo, amount, !agentKeyOnly) };
}

/** What a payment without the guard's signature reads until the contracts refuse it. */
async function readUntilRefusal(
  account: string,
  { id, signers, policies, contract }: AccountRule,
  network: NetworkName
): Promise<xdr.LedgerKey[]> {
  const contracts = [account, contract!, ...signers.map(({ address }) => address), ...policies];
  const known = [...contracts.map(instanceKey), accountKey(account, 'ContextRuleData', id)];
  const { entries } = await server(network).getLedgerEntries(...known);
  const further = entries.flatMap(({ val }): xdr.LedgerKey[] => {
    if (val.type !== 'contractData') return [];
    const value = val.contractData.val;
    if (value.type !== 'scvContractInstance') {
      const rule = scValToNative(value) as { signer_ids: number[]; policy_ids: number[] };
      return [
        ...rule.signer_ids.map((signerId) => accountKey(account, 'SignerData', signerId)),
        ...rule.policy_ids.map((policyId) => accountKey(account, 'PolicyData', policyId)),
      ];
    }
    const { executable } = value.instance;
    // The contract of a Stellar asset has no code.
    if (executable.type !== 'contractExecutableWasm') return [];
    const { wasmHash: hash } = executable;
    return [xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))];
  });
  return [...known, ...further];
}

/**
 * Tries to take money with every key on the agent's machine, as if both the agent and an AI guard on
 * this machine had been fooled. An account without Veto402 really loses the money. With it, the refusal
 * is sent to the ledger and `errorCode` is the policy's own reason. `source` pays the network fee.
 */
export async function submitAccountTheft(
  account: PayingAccount,
  thief: string,
  amount: string,
  source: Keypair = account.agentKeypair,
  opts: TheftOptions = {}
): Promise<SubmittedTx & { errorCode?: number }> {
  const { network, contractId } = account;
  const srv = server(network);
  const { theft, rule, signer, transfer } = await signTheft(account, thief, amount, opts);
  await ensureFunded(source.publicKey(), network);
  try {
    const tx = await simulateTx(srv, source, theft, true);
    tx.sign(source);
    return await submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
  } catch (err) {
    if (!(err instanceof LedgerError) || !err.contractCode) throw err;
    const merchants = rule.limits?.merchants;
    const merchant = (Array.isArray(merchants) && merchants[0]) || DEMO_MERCHANT;
    const refused = signer
      ? await submitRefused(srv, source, theft, await transfer(merchant, '1', true))
      : await submitUnread(srv, source, theft, await readUntilRefusal(contractId, rule, network));
    return { ...refused, errorCode: err.contractCode };
  }
}

/**
 * Asks the account what it would do with such a theft. Returns the code of its refusal, or undefined if
 * it would pay. Nothing is sent, so this costs nothing.
 */
export async function askAboutTheft(
  account: PayingAccount,
  thief: string,
  amount: string,
  opts: TheftOptions = {}
): Promise<number | undefined> {
  const { network, agentKeypair } = account;
  const { theft } = await signTheft(account, thief, amount, opts);
  try {
    await simulateTx(server(network), new Account(agentKeypair.publicKey(), '0'), theft, true);
    return undefined;
  } catch (err) {
    if (err instanceof LedgerError && err.contractCode) return err.contractCode;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// The owner's side
// ---------------------------------------------------------------------------

/**
 * Who may change an account, and on which network it is. A `Keypair` works as well, but only on
 * Testnet, see `keypairOwner`. For a passkey, see `PasskeyOwner`.
 */
export interface AccountOwner {
  /** Default: Testnet. */
  network?: NetworkName;
  /** Pays the network fees. It needs no rights on the account. */
  payer: Keypair;
  /** The contract that checks the owner's signature, and the key that it checks it with. */
  verifier: string;
  keyData: Uint8Array;
  sign(digest: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

/** An owner with an ordinary Stellar key, which pays the network fees as well. */
export function keypairOwner(
  keypair: Keypair,
  network: NetworkName = 'testnet'
): Required<AccountOwner> {
  return {
    network,
    payer: keypair,
    verifier: NETWORKS[network].ed25519VerifierId,
    keyData: keypair.rawPublicKey(),
    sign: (digest) => keypair.sign(digest),
  };
}

const asOwner = (owner: Keypair | AccountOwner) =>
  'payer' in owner ? owner : keypairOwner(owner);

/** Installation parameters of the Veto402 policy. */
export function limitsScVal(limits: PaymentLimits): xdr.ScVal {
  const { merchants } = limits;
  const purchases = writePurchases(limits, merchants);
  return struct({
    allowlist: optional(merchants === 'any' ? null : xdr.ScVal.scvVec(merchants.map(addr))),
    daily_cap: i128(limits.dailyCap),
    per_tx_cap: i128(limits.perTxCap),
    purpose: optional(purchases === undefined ? null : xdr.ScVal.scvString(purchases)),
  });
}

/** One rule for `add_context_rule`, in the form that Smart Account Kit's `kit.rules.add` takes. */
export interface GuardRule {
  contextType: { tag: 'CallContract'; values: [string] };
  name: string;
  signers: { tag: 'External'; values: [string, Uint8Array] }[];
  policies: Map<string, xdr.ScVal>;
}

/**
 * The rule that lets an agent pay from an OpenZeppelin smart account under Veto402: in one asset,
 * within `limits`, and only if the AI guard signs too. The agent's machine shows both public keys.
 */
export function guardRule(
  opts: AgentKeys & {
    limits: PaymentLimits;
    /** Contract address of the asset. Default: XLM. */
    asset?: string;
    /** Shown to the owner. At most 20 bytes. */
    name?: string;
    /** Where the account is. Default: Testnet. */
    network?: NetworkName;
  }
): GuardRule {
  const contracts = NETWORKS[opts.network ?? 'testnet'];
  const agent = StrKey.decodeEd25519PublicKey(opts.agentPublicKey);
  const guard = guardSigner(opts.guardPublicKey, opts.network ?? 'testnet');
  if (toHex(guard.riskCommitment) === toHex(agent)) {
    throw new Error('This is the key of the agent. The guard needs one of its own');
  }
  const name = opts.name ?? 'Veto402 agent';
  if (new TextEncoder().encode(name).length > MAX_RULE_NAME_BYTES) {
    throw new Error(
      `"${name}" is too long. A name has at most ${MAX_RULE_NAME_BYTES} letters, and an emoji or a letter like é counts for more than one`
    );
  }
  return {
    contextType: { tag: 'CallContract', values: [opts.asset ?? contracts.xlm] },
    name,
    signers: [
      { tag: 'External', values: [contracts.ed25519VerifierId, agent] },
      { tag: 'External', values: [guard.verifierId, guard.riskCommitment] },
    ],
    policies: new Map([[contracts.policyId, limitsScVal(opts.limits)]]),
  };
}

type RuleInput = Omit<GuardRule, 'policies'> & { policies?: GuardRule['policies'] };

function externalSigner([verifier, key]: [string, Uint8Array]): xdr.ScVal {
  return xdr.ScVal.scvVec([symbol('External'), addr(verifier), xdr.ScVal.scvBytes(key)]);
}

/** Sends a call to `contract` that the account's owner authorizes. */
export async function submitOwnerCall(
  owner: Keypair | AccountOwner,
  account: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[]
): Promise<SubmittedTx> {
  const signer = asOwner(owner);
  const network = signer.network ?? 'testnet';
  const instance = await readInstance(account, network);
  if (!instance) throw noContract(account, network);
  const call: AccountCall = {
    network,
    account,
    contract,
    function: fn,
    args,
    contextRuleId: OWNER_RULE,
    accountVersion: await readVersion(instance.executable, network),
    ...(await newValidity(AUTH_TTL_LEDGERS, network)),
  };
  const sigData = await signer.sign(callDigest(call));
  const signature = signatureOf({ address: signer.verifier, key: toHex(signer.keyData) }, sigData);
  const operation = signedCallOp(call, [signature]);
  const send = async () => {
    const tx = await simulateTx(server(network), signer.payer, operation, true);
    tx.sign(signer.payer);
    return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
  };
  try {
    return await send();
  } catch (err) {
    // It did nothing, for example because an agent renewed the storage at the same moment. The ledger
    // takes the owner's signature only once, so the call cannot happen twice either.
    if (!(err instanceof RetryableError)) throw err;
    return send();
  }
}

/** Sends money from the account. The owner's rule has no limits. */
export function submitOwnerPayment(
  owner: Keypair | AccountOwner,
  account: string,
  payment: { payTo: string; amount: string; asset: string }
): Promise<SubmittedTx> {
  const args = [addr(account), addr(payment.payTo), i128(payment.amount)];
  return submitOwnerCall(owner, account, payment.asset, 'transfer', args);
}

/** Adds a rule to the owner's account. Returns the transaction and the id of the new rule. */
export async function submitAddRule(
  owner: Keypair | AccountOwner,
  account: string,
  rule: RuleInput
): Promise<SubmittedTx & { ruleId: number }> {
  const policies = [...(rule.policies ?? [])].map(
    ([policy, params]) => new xdr.ScMapEntry({ key: addr(policy), val: params })
  );
  const tx = await submitOwnerCall(owner, account, account, 'add_context_rule', [
    xdr.ScVal.scvVec([symbol(rule.contextType.tag), addr(rule.contextType.values[0])]),
    xdr.ScVal.scvString(rule.name),
    xdr.ScVal.scvVoid(),
    xdr.ScVal.scvVec(rule.signers.map(({ values }) => externalSigner(values))),
    scvSortedMap(policies),
  ]);
  return { ...tx, ruleId: (tx.result as { id: number }).id };
}

/** Replaces the limits of a rule that has the Veto402 policy. What was spent today still counts. */
export function submitSetLimits(
  owner: Keypair | AccountOwner,
  account: string,
  ruleId: number,
  limits: PaymentLimits
): Promise<SubmittedTx> {
  const args = [addr(account), u32(ruleId), limitsScVal(limits)];
  const { policyId } = NETWORKS[asOwner(owner).network ?? 'testnet'];
  return submitOwnerCall(owner, account, policyId, 'set_limits', args);
}

/** Removes a rule. An agent that has no other rule cannot pay any more. */
export async function submitRemoveRule(
  owner: Keypair | AccountOwner,
  account: string,
  ruleId: number
): Promise<SubmittedTx> {
  if (ruleId === OWNER_RULE) throw new Error('Without this rule, nobody could use the account');
  return submitOwnerCall(owner, account, account, 'remove_context_rule', [u32(ruleId)]);
}

/**
 * Creates an unmodified OpenZeppelin smart account, at the address that `deriveContractId` gives for
 * `salt` and whoever pays the fees.
 */
export async function createSmartAccount(
  owner: Keypair | AccountOwner,
  salt: Uint8Array
): Promise<SubmittedTx & { contractId: string }> {
  const { network = 'testnet', payer, verifier, keyData } = asOwner(owner);
  const tx = await simulateAndSign(
    server(network),
    payer,
    Operation.createCustomContract({
      address: Address.fromString(payer.publicKey()),
      wasmHash: fromHex(ACCOUNT_WASM_HASH),
      salt,
      constructorArgs: [
        xdr.ScVal.scvVec([externalSigner([verifier, keyData])]),
        xdr.ScVal.scvMap([]),
      ],
    })
  );
  const confirmed = await submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
  return { ...confirmed, contractId: deriveContractId(payer.publicKey(), salt, network) };
}
