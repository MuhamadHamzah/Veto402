/**
 * Veto402 for OpenZeppelin smart accounts that already exist. The owner adds one rule to the
 * account. Its agent can then pay, but only together with the AI guard and within limits that the
 * account checks on-chain. Must stay free of Node-only imports, because owners sign in browsers.
 */
import {
  Address,
  Operation,
  StrKey,
  scvSortedMap,
  xdr,
  type Keypair,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS, STELLAR_IDENTIFIERS } from './constants.js';
import {
  DEMO_MERCHANT,
  OPENZEPPELIN_TESTNET,
  TESTNET_POLICY_ID,
  TESTNET_VERIFIER_ID,
  TestnetError,
  XLM_SAC,
  addr,
  assetName,
  dataKey,
  expiringEntries,
  extendLifetime,
  facilitatorFee,
  fromHex,
  fundWithFriendbot,
  i128,
  readInstance,
  readValues,
  server,
  simulateAndSign,
  simulateTx,
  spentInWindow,
  submitAndConfirm,
  submitRefused,
  toHex,
  type SubmittedTx,
} from './ledger.js';
import {
  AUTH_TTL_LEDGERS,
  agentKey,
  callDigest,
  deriveContractId,
  guardSignature,
  newValidity,
  openGuard,
  parsePublicKey,
  paymentCall,
  paymentTtl,
  signedCallOp,
  vaultPaymentDigest,
  type AccountCall,
  type AccountVersion,
  type GuardedCoSigner,
  type PayingAccount,
  type PaymentOptions,
  type RemoteGuard,
  type VaultPaymentTerms,
} from './payment.js';
import type { AuthSignerEntry } from './policy.js';

export {
  DEMO_MERCHANT,
  OPENZEPPELIN_TESTNET,
  TESTNET_POLICY_ID,
  TESTNET_VERIFIER_ID,
  TestnetError,
  USDC_SAC,
  XLM_SAC,
  explorerTxUrl,
  fundWithFriendbot,
  readTokenBalance,
  sendTestUsdc,
  type SubmittedTx,
} from './ledger.js';

/** An OpenZeppelin account creates this rule for its owner. It allows everything. */
export const OWNER_RULE = 0;
/** The RPC server returns at most this many entries at once. */
const MAX_RULES = 200;
const MAX_RULE_NAME_BYTES = 20;
/** Longer than the 30 days that the account itself asks for, so that it has nothing to extend. */
const LIFETIME_DAYS = 60;

/** What the owner allows. Amounts are in the asset's smallest unit. */
export interface PaymentLimits {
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
  signers: { address: string; key?: string }[];
  policies: string[];
  /** Last ledger in which the rule is valid. */
  validUntil?: number;
  /** Set by the Veto402 policy. Missing if the rule does not have it. */
  limits?: PaymentLimits & { spentInWindow: string };
}

export interface SmartAccountSnapshot {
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

const versions = new Map<string, AccountVersion>();

/** Version 0.8 signs something else than 0.7. It also added this rule type to the contract. */
async function readVersion(executable: xdr.ContractExecutable): Promise<AccountVersion> {
  if (executable.type !== 'contractExecutableWasm') {
    throw new TestnetError('The code of this account cannot be read');
  }
  const hash = toHex(executable.wasmHash.toXDR());
  let version = versions.get(hash);
  if (!version) {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: executable.wasmHash })
    );
    const code = (await server().getLedgerEntries(key)).entries[0]?.val;
    if (code?.type !== 'contractCode') {
      throw new TestnetError('The code of this account cannot be read');
    }
    const text = new TextDecoder('latin1').decode(code.contractCode.code);
    const isNew = text.includes('CreateContractExternalRef');
    version = isNew ? '0.8' : '0.7';
    versions.set(hash, version);
  }
  return version;
}

/** Reads the rules of an OpenZeppelin smart account. Returns null if there is no contract. */
export async function readSmartAccount(contractId: string): Promise<SmartAccountSnapshot | null> {
  const instance = await readInstance(contractId);
  if (!instance) return null;
  const nextId: unknown = instance.storage.get('NextId');
  if (typeof nextId !== 'number') {
    throw new TestnetError(`${contractId} is not an OpenZeppelin smart account`);
  }
  if (nextId > MAX_RULES) {
    throw new TestnetError(`${contractId} has had more than ${MAX_RULES} rules, too many to check`);
  }
  const own = (name: string, id: number) =>
    dataKey(contractId, xdr.ScVal.scvVec([symbol(name), u32(id)]));
  const ruleIds = Array.from({ length: nextId }, (_, id) => id);
  const [version, entries] = await Promise.all([
    readVersion(instance.executable),
    readValues(ruleIds.map((id) => own('ContextRuleData', id))),
  ]);
  const active = ruleIds
    .map((id) => ({ id, entry: entries[id] }))
    .filter(({ entry }) => entry && (entry.valid_until ?? Infinity) >= instance.latestLedger);

  const load = async (name: string, field: string): Promise<Map<number, any>> => {
    const ids = [...new Set(active.flatMap(({ entry }) => entry[field] as number[]))];
    const values = await readValues(ids.map((id) => own(name, id)));
    return new Map(ids.map((id, i) => [id, values[i]]));
  };
  const [signers, policies, limits] = await Promise.all([
    load('SignerData', 'signer_ids'),
    load('PolicyData', 'policy_ids'),
    readValues(
      active.map(({ id }) =>
        dataKey(TESTNET_POLICY_ID, xdr.ScVal.scvVec([symbol('Rule'), addr(contractId), u32(id)]))
      )
    ),
  ]);

  return {
    contractId,
    version,
    rules: active.map(({ id, entry }, i) => {
      const state = limits[i];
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
            merchants: state.limits.allowlist?.map(String) ?? 'any',
            perTxCap: String(state.limits.per_tx_cap),
            dailyCap: String(state.limits.daily_cap),
            spentInWindow: spentInWindow(state),
          },
        }),
      };
    }),
  };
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
  const isGuarded = ({ signers, policies }: AccountRule) =>
    signers.some(({ address, key }) => address === TESTNET_VERIFIER_ID && key === guardPublicKey) &&
    // Every signer has to sign if a rule has no policy, or if it has ours. Any other policy may be
    // satisfied with the agent's signature alone.
    (policies.length === 0 || policies.includes(TESTNET_POLICY_ID));
  const forAgent = account.rules.filter(({ signers }) =>
    signers.some(({ address, key }) => address === agentPublicKey || key === agentHex)
  );
  return {
    guarded: forAgent.filter(isGuarded),
    unguarded: forAgent.filter((rule) => !isGuarded(rule)),
  };
}

/** G... address of the agent that `rule` is for, or undefined if it lists no Ed25519 key. */
export function ruleAgent({ signers }: AccountRule): string | undefined {
  const verifier = OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID;
  const key = signers.find(({ address }) => address === verifier)?.key;
  return key && StrKey.encodeEd25519PublicKey(fromHex(key));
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
}): PayingAccount {
  if (!StrKey.isValidContract(opts.contractId)) {
    throw new Error(`Invalid smart account address "${opts.contractId}": expected C...`);
  }
  return {
    contractId: opts.contractId,
    verifierId: TESTNET_VERIFIER_ID,
    agentKeypair: agentKey(opts.seed),
    ...openGuard(opts.seed, opts.guard),
  };
}

/** What an owner has to know about an agent to let it pay. */
export interface AgentKeys {
  /** G... address of the agent's key. */
  agentPublicKey: string;
  /** Commitment (hex) of the guard's ML-DSA-44 key. */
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
  const snapshot = await readSmartAccount(account.contractId);
  if (!snapshot) {
    throw new TestnetError(`There is no contract at ${account.contractId} on Stellar Testnet`);
  }
  const { guarded, unguarded } = checkAgentAccess(
    snapshot,
    account.agentKeypair.publicKey(),
    toHex(account.riskCommitment)
  );
  return { version: snapshot.version, guarded, unguarded };
}

type Access = Awaited<ReturnType<typeof readAgentAccess>>;

/** The owner has to change the rules of the account before its agent can pay. */
export class RuleError extends TestnetError {}

function ruleFor({ guarded, unguarded }: Access, asset: string): AccountRule {
  if (unguarded[0]) {
    throw new RuleError(
      `Rule ${unguarded[0].id} of this account lets the agent pay without the AI guard. Its owner has to remove that rule first`
    );
  }
  const rule = guarded.find(({ contract }) => contract === asset);
  if (!rule) throw new RuleError(`The owner has not let the agent pay in ${assetName(asset)} yet`);
  return rule;
}

function agentSignature(account: PayingAccount, rule: AccountRule, digest: Uint8Array) {
  const keyData = account.agentKeypair.rawPublicKey();
  const key = toHex(keyData);
  const verifier = rule.signers.find((signer) => signer.key === key)?.address;
  if (!verifier) throw new TestnetError('The rule has to list the agent as an Ed25519 key');
  return externalSignature(verifier, keyData, account.agentKeypair.sign(digest));
}

function externalSignature(
  verifier: string,
  keyData: Uint8Array,
  sigData: Uint8Array
): AuthSignerEntry {
  return { kind: 'External', address: verifier, verifierAddress: verifier, keyData, sigData };
}

async function newTerms(
  account: PayingAccount,
  rule: AccountRule,
  accountVersion: AccountVersion,
  payment: { payTo: string; amount: string; asset: string },
  ttlLedgers: number
): Promise<VaultPaymentTerms> {
  return {
    vault: account.contractId,
    ...payment,
    contextRuleId: rule.id,
    accountVersion,
    ...(await newValidity(ttlLedgers)),
  };
}

/** Free Testnet XLM for network fees. */
async function ensureFunded(address: string): Promise<void> {
  await server()
    .getAccount(address)
    .catch(() => fundWithFriendbot(address));
}

/**
 * Builds and signs a payment from a smart account. Simulation runs in "enforce" mode, so the
 * account's rules are checked before anything is sent. Returns null when the guard withheld its
 * co-signature.
 */
export async function prepareAccountPayment(
  account: PayingAccount,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner,
  opts: PaymentOptions = {}
): Promise<{ xdr: string } | null> {
  const asset = opts.asset ?? XLM_SAC;
  // Getting XLM for the fees takes seconds. It starts even if the owner has yet to allow the agent.
  const funded = ensureFunded(account.agentKeypair.publicKey());
  funded.catch(() => undefined); // Only a payment that gets as far as `await funded` needs it.
  const access = await readAgentAccess(account);
  const rule = ruleFor(access, asset);
  await funded;

  const sign = async () => {
    const ttl = paymentTtl(opts.maxTimeoutSeconds);
    const terms = await newTerms(account, rule, access.version, { payTo, amount, asset }, ttl);
    const digest = vaultPaymentDigest(terms);
    const riskSigData = await coSign(digest, terms);
    if (!riskSigData) return null;
    const signers = [
      agentSignature(account, rule, digest),
      guardSignature(account, riskSigData),
    ];
    return simulateTx(server(), account.agentKeypair, signedCallOp(paymentCall(terms), signers), true);
  };

  let tx = await sign();
  if (!tx) return null;
  if (facilitatorFee(tx) > STELLAR_IDENTIFIERS.DEFAULT_X402_MAX_FEE_STROOPS) {
    // The account renews its storage when less than 29 days are left, and the payment has to pay
    // for that. Facilitators and merchants refuse such a fee, so the agent renews it first.
    await extendLifetime(account.agentKeypair, expiringEntries(tx), LIFETIME_DAYS);
    tx = await sign();
    if (!tx) return null;
  }
  if (!opts.feesSponsored) tx.sign(account.agentKeypair);
  return { xdr: tx.toXDR() };
}

/**
 * Tries to steal XLM with every key that the agent's machine can use, as if both the agent and the
 * AI guard had been fooled. An account without Veto402 really loses the money. With it, the refusal
 * is sent to the ledger and `errorCode` is the policy's own reason. `source` pays the network fee.
 */
export async function submitAccountTheft(
  account: PayingAccount,
  thief: string,
  amount: string,
  source: Keypair = account.agentKeypair
): Promise<SubmittedTx & { errorCode?: number }> {
  const { version, guarded, unguarded } = await readAgentAccess(account);
  const rule = [...unguarded, ...guarded].find(({ contract }) => contract === XLM_SAC);
  if (!rule) throw new TestnetError('The agent may not use this account at all');
  await ensureFunded(source.publicKey());
  const transfer = async (payTo: string, units: string) => {
    const payment = { payTo, amount: units, asset: XLM_SAC };
    const terms = await newTerms(account, rule, version, payment, AUTH_TTL_LEDGERS);
    const digest = vaultPaymentDigest(terms);
    const signers = [agentSignature(account, rule, digest)];
    if (guarded.includes(rule) && account.riskSigner) {
      const sigData = account.riskSigner.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);
      signers.push(guardSignature(account, sigData));
    }
    return signedCallOp(paymentCall(terms), signers);
  };

  const theft = await transfer(thief, amount);
  try {
    const tx = await simulateTx(server(), source, theft, true);
    tx.sign(source);
    return await submitAndConfirm(tx.toXDR());
  } catch (err) {
    if (!(err instanceof TestnetError) || !err.contractCode) throw err;
    const merchants = rule.limits?.merchants;
    const merchant = (Array.isArray(merchants) && merchants[0]) || DEMO_MERCHANT;
    const allowed = await transfer(merchant, '1');
    return { ...(await submitRefused(source, theft, allowed)), errorCode: err.contractCode };
  }
}

// ---------------------------------------------------------------------------
// The owner's side
// ---------------------------------------------------------------------------

/** Who may change an account. `Keypair` works as well, see `PasskeyOwner` for a passkey. */
export interface AccountOwner {
  /** Pays the network fees. It needs no rights on the account. */
  payer: Keypair;
  /** The contract that checks the owner's signature, and the key that it checks it with. */
  verifier: string;
  keyData: Uint8Array;
  sign(digest: Uint8Array): Uint8Array | Promise<Uint8Array>;
}

/** An Ed25519 owner pays the fees with the same key. */
function asOwner(owner: Keypair | AccountOwner): AccountOwner {
  if ('payer' in owner) return owner;
  return {
    payer: owner,
    verifier: OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID,
    keyData: owner.rawPublicKey(),
    sign: (digest) => owner.sign(digest),
  };
}

/** Installation parameters of the Veto402 policy. */
export function limitsScVal(limits: PaymentLimits): xdr.ScVal {
  const { merchants } = limits;
  return struct({
    allowlist: optional(merchants === 'any' ? null : xdr.ScVal.scvVec(merchants.map(addr))),
    daily_cap: i128(limits.dailyCap),
    per_tx_cap: i128(limits.perTxCap),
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
  }
): GuardRule {
  const agent = StrKey.decodeEd25519PublicKey(opts.agentPublicKey);
  const guard = parsePublicKey(opts.guardPublicKey, 'guard', '01');
  const name = opts.name ?? 'Veto402 agent';
  if (new TextEncoder().encode(name).length > MAX_RULE_NAME_BYTES) {
    throw new Error(
      `"${name}" is too long. A name has at most ${MAX_RULE_NAME_BYTES} letters, and an emoji or a letter like é counts for more than one`
    );
  }
  return {
    contextType: { tag: 'CallContract', values: [opts.asset ?? XLM_SAC] },
    name,
    signers: [
      { tag: 'External', values: [OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID, agent] },
      { tag: 'External', values: [TESTNET_VERIFIER_ID, guard] },
    ],
    policies: new Map([[TESTNET_POLICY_ID, limitsScVal(opts.limits)]]),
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
  const instance = await readInstance(account);
  if (!instance) throw new TestnetError(`There is no contract at ${account} on Stellar Testnet`);
  const call: AccountCall = {
    account,
    contract,
    function: fn,
    args,
    contextRuleId: OWNER_RULE,
    accountVersion: await readVersion(instance.executable),
    ...(await newValidity(AUTH_TTL_LEDGERS)),
  };
  const signer = asOwner(owner);
  const sigData = await signer.sign(callDigest(call));
  const signature = externalSignature(signer.verifier, signer.keyData, sigData);
  const tx = await simulateTx(server(), signer.payer, signedCallOp(call, [signature]), true);
  tx.sign(signer.payer);
  return submitAndConfirm(tx.toXDR());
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
  return submitOwnerCall(owner, account, TESTNET_POLICY_ID, 'set_limits', args);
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
 * Creates an unmodified OpenZeppelin smart account on Testnet, at the address that
 * `deriveContractId` gives for `salt` and whoever pays the fees.
 */
export async function createSmartAccount(
  owner: Keypair | AccountOwner,
  salt: Uint8Array
): Promise<SubmittedTx & { contractId: string }> {
  const { payer, verifier, keyData } = asOwner(owner);
  const tx = await simulateAndSign(
    server(),
    payer,
    Operation.createCustomContract({
      address: Address.fromString(payer.publicKey()),
      wasmHash: fromHex(OPENZEPPELIN_TESTNET.ACCOUNT_WASM_HASH),
      salt,
      constructorArgs: [
        xdr.ScVal.scvVec([externalSigner([verifier, keyData])]),
        xdr.ScVal.scvMap([]),
      ],
    })
  );
  const confirmed = await submitAndConfirm(tx.toXDR());
  return { ...confirmed, contractId: deriveContractId(payer.publicKey(), salt) };
}
