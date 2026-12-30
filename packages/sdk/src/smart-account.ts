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
  scvSortedMap,
  xdr,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS, STELLAR_IDENTIFIERS } from './constants.js';
import { findMissingProof, submitGuardProof } from './enclave.js';
import {
  ACCOUNT_WASM_HASH,
  DEMO_MERCHANT,
  LedgerError,
  addr,
  dataKey,
  expiringEntries,
  extendLifetime,
  facilitatorFee,
  fromHex,
  fundWithFriendbot,
  i128,
  readInstance,
  readSpendableXlm,
  readValues,
  server,
  simulateAndSign,
  simulateTx,
  sleep,
  spentInWindow,
  submitAndConfirm,
  submitRefused,
  toHex,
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
export { isEnclaveIdentity } from './payment.js';

/** An OpenZeppelin account creates this rule for its owner. It allows everything. */
export const OWNER_RULE = 0;
/** The RPC server returns at most this many entries at once. */
const MAX_RULES = 200;
const MAX_RULE_NAME_BYTES = 20;
/** Longer than the 30 days that the account itself asks for, so that it has nothing to extend. */
const LIFETIME_DAYS = 60;
/** XLM that an account needs for network fees, in stroops. */
const MIN_FEE_BALANCE = 1_000_000n;

/** Longest sentence that says what an agent may buy. */
export const MAX_PURPOSE_CHARS = 200;
// The AI reads English. Accents are fine, because it ignores them.
const PURPOSE_RE = /^(?=.*[a-z]{2})[\x20-\x7e\u00c0-\u024f]+$/i;
/**
 * The AI sees what a sentence is about, not what it forbids: it would sign bets for "anything except
 * gambling". So words that take something away are refused. "Weather data, nothing else" is fine.
 */
const EXCEPTIONS = [
  /\b(?:not|never|none|nor|neither|cannot|without|unless|besides|avoid\w*)\b/i,
  /\bno\b(?!-| other\b| more than\b)|\bnothing\b(?! (?:else|more|but)\b)/i,
  /\b\w+n't\b|\b(?:do|does|is|are|ca|wo|should|must)nt\b/i,
  /\bexcept(?:ing|ed|ions?)?\b|\bexcl(?:ud\w*|usions?)?\b|\b(?:any|every|all)\w* but\b/i,
  /\b(?:other|rather) than\b|\binstead of\b|\b(?:apart|aside) from\b/i,
  /\bstop (?:buying|paying|spending)\b|^(?:ban|deny|disallow|forbid|ignore|prohibit|refuse|reject)\b/i,
  /\b(?:is|are|be) (?:banned|blocked|denied|disallowed|forbidden|prohibited)\b/i,
];

/** What the owner allows. Amounts are in the asset's smallest unit. */
export interface PaymentLimits {
  /** Addresses that may be paid. With 'any', the caps alone limit a loss if the AI is fooled. */
  merchants: string[] | 'any';
  perTxCap: string;
  dailyCap: string;
  /**
   * What the agent may buy, in the owner's own words, for example "Weather data for Jakarta". The AI
   * guard reads it from the ledger and does not sign other purchases. Without it, any purchase is fine.
   */
  purpose?: string;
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
  const [version, entries] = await Promise.all([
    readVersion(instance.executable, network),
    readValues(
      ruleIds.map((id) => accountKey(contractId, 'ContextRuleData', id)),
      network
    ),
  ]);
  const active = ruleIds
    .map((id) => ({ id, entry: entries[id] }))
    .filter(({ entry }) => entry && (entry.valid_until ?? Infinity) >= instance.latestLedger);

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

  return {
    network,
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
            ...(state.limits.purpose != null && { purpose: String(state.limits.purpose) }),
            spentInWindow: spentInWindow(state),
          },
        }),
      };
    }),
  };
}

/** Whether this is a Veto402 vault. A new one takes some seconds to reach every RPC server. */
async function isVault(contractId: string, network: NetworkName): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt > 0) await sleep(1000);
    const instance = await readInstance(contractId, network);
    if (instance) return instance.storage.has('State');
  }
  return false;
}

/**
 * What the owner lets the agent buy under this rule, read from the ledger. Undefined means that any
 * purchase is fine. Throws if the limits cannot be read, because the ledger archives what nobody uses
 * for a month, and a sentence that is only archived still counts.
 */
export async function readPurpose(
  account: string,
  ruleId: number,
  network: NetworkName = 'testnet'
): Promise<string | undefined> {
  const keys = [
    accountKey(account, 'ContextRuleData', ruleId),
    policyKey(account, ruleId, network),
  ];
  const [rule, state] = await readValues(keys, network);
  // An empty sentence allows nothing, because no purchase fits it.
  if (state) return state.limits.purpose == null ? undefined : String(state.limits.purpose);
  // Neither a rule without a policy nor a vault can have a sentence.
  if (rule?.policy_ids.length === 0 || (await isVault(account, network))) return undefined;
  throw new LedgerError(`The limits of rule ${ruleId} of this account cannot be read`);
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
  const isGuarded = ({ signers, policies }: AccountRule) =>
    signers.some(({ address, key }) => address === verifier && key === guardPublicKey) &&
    // Every signer has to sign if a rule has no policy, or if it has ours. Any other policy may be
    // satisfied with the agent's signature alone.
    (policies.length === 0 || policies.includes(policyId));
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

/** The payment is in order, but the owner allows the agent to buy something else. */
export class PurposeError extends LedgerError {
  constructor(readonly purpose: string) {
    super(`The owner lets this agent pay only for "${purpose}", and this purchase does not fit`);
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
  const keyData = account.agentKeypair.rawPublicKey();
  const key = toHex(keyData);
  const verifier = rule.signers.find((signer) => signer.key === key)?.address;
  if (!verifier) throw new LedgerError('The rule has to list the agent as an Ed25519 key');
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
 * What the agent may renew. The code of the contracts belongs to everyone who uses them, and on
 * Mainnet it costs more to renew than an agent should ever spend by itself.
 */
function renewableEntries(tx: Transaction, network: NetworkName): xdr.LedgerKey[] {
  const entries = expiringEntries(tx);
  return network === 'testnet' ? entries : entries.filter(({ type }) => type === 'contractData');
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
  const proof = await findMissingProof(account);
  if (proof) {
    await ensureFunded(agent.publicKey(), network);
    await submitGuardProof(agent, proof, network);
  }

  const sign = async () => {
    const ttl = paymentTtl(opts.maxTimeoutSeconds);
    const terms = await newTerms(account, rule, access.version, { payTo, amount, asset }, ttl);
    const digest = vaultPaymentDigest(terms);
    const riskSigData = await coSign(digest, terms, rule.limits?.purpose);
    if (!riskSigData) return null;
    const signers = [
      agentSignature(account, rule, digest),
      guardSignature(account, riskSigData),
    ];
    const source = opts.feesSponsored ? new Account(agent.publicKey(), '0') : agent;
    return simulateTx(srv, source, signedCallOp(paymentCall(terms), signers), true);
  };

  let tx = await sign();
  if (!tx) return null;
  if (facilitatorFee(tx) > STELLAR_IDENTIFIERS.DEFAULT_X402_MAX_FEE_STROOPS) {
    // The account renews its storage when less than 29 days are left, and the payment has to pay
    // for that. Facilitators and merchants refuse such a fee, so the agent renews it first.
    await ensureFunded(agent.publicKey(), network);
    await extendLifetime(srv, agent, renewableEntries(tx, network), LIFETIME_DAYS);
    tx = await sign();
    if (!tx) return null;
  }
  if (!opts.feesSponsored) tx.sign(agent);
  return { xdr: tx.toXDR() };
}

function onlyOperation(transactionXdr: string): xdr.Operation {
  const envelope = xdr.TransactionEnvelope.fromXDR(transactionXdr, 'base64');
  if (envelope.type !== 'envelopeTypeTx') throw new LedgerError('This is not a payment');
  return envelope.v1.tx.operations[0]!;
}

/**
 * Tries to take money with every key that the agent's machine can use, as if both the agent and the
 * AI guard had been fooled. With `agentKeyOnly` it leaves out the guard's signature, like someone who
 * has copied the agent's key. An account without Veto402 really loses the money. With it, the refusal
 * is sent to the ledger and `errorCode` is the policy's own reason. `source` pays the network fee. If
 * the guard runs on another machine, `allowed` has to be a payment that it signed, as XDR. It is not
 * sent, but shows the network what the refused one reads.
 */
export async function submitAccountTheft(
  account: PayingAccount,
  thief: string,
  amount: string,
  source: Keypair = account.agentKeypair,
  {
    agentKeyOnly = false,
    asset = NETWORKS[account.network].xlm,
    allowed,
  }: { agentKeyOnly?: boolean; asset?: string; allowed?: string } = {}
): Promise<SubmittedTx & { errorCode?: number }> {
  const { network } = account;
  const srv = server(network);
  const { version, guarded, unguarded } = await readAgentAccess(account);
  const rule = [...unguarded, ...guarded].find(({ contract }) => contract === asset);
  if (!rule) throw new LedgerError('The agent may not use this account at all');
  await ensureFunded(source.publicKey(), network);
  const transfer = async (payTo: string, units: string, withGuard: boolean) => {
    const payment = { payTo, amount: units, asset };
    const terms = await newTerms(account, rule, version, payment, AUTH_TTL_LEDGERS);
    const digest = vaultPaymentDigest(terms);
    const signers = [agentSignature(account, rule, digest)];
    if (withGuard && guarded.includes(rule) && account.riskSigner) {
      const sigData = account.riskSigner.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);
      signers.push(guardSignature(account, sigData));
    }
    return signedCallOp(paymentCall(terms), signers);
  };

  const theft = await transfer(thief, amount, !agentKeyOnly);
  try {
    const tx = await simulateTx(srv, source, theft, true);
    tx.sign(source);
    return await submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
  } catch (err) {
    if (!(err instanceof LedgerError) || !err.contractCode) throw err;
    const merchants = rule.limits?.merchants;
    const merchant = (Array.isArray(merchants) && merchants[0]) || DEMO_MERCHANT;
    const similar = allowed ? onlyOperation(allowed) : await transfer(merchant, '1', true);
    return { ...(await submitRefused(srv, source, theft, similar)), errorCode: err.contractCode };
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

/** The owner's sentence as the AI guard can read it. Throws if it cannot. */
export function cleanPurpose(text: string): string {
  const purpose = text
    .normalize('NFC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  if (purpose.length > MAX_PURPOSE_CHARS) {
    throw new Error(`Describe the purchases in at most ${MAX_PURPOSE_CHARS} characters`);
  }
  if (!PURPOSE_RE.test(purpose)) {
    throw new Error('Describe in English what the agent may buy, for example "Weather data"');
  }
  const exception = EXCEPTIONS.map((words) => words.exec(purpose)?.[0]).find(Boolean);
  if (exception) {
    throw new Error(`Describe only what the agent may buy. The AI does not understand "${exception}"`);
  }
  return purpose;
}

/** Installation parameters of the Veto402 policy. */
export function limitsScVal(limits: PaymentLimits): xdr.ScVal {
  const { merchants, purpose } = limits;
  return struct({
    allowlist: optional(merchants === 'any' ? null : xdr.ScVal.scvVec(merchants.map(addr))),
    daily_cap: i128(limits.dailyCap),
    per_tx_cap: i128(limits.perTxCap),
    // An empty sentence is an error. Only leaving it out means that any purchase is fine.
    purpose: optional(purpose === undefined ? null : xdr.ScVal.scvString(cleanPurpose(purpose))),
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
  const signature = externalSignature(signer.verifier, signer.keyData, sigData);
  const operation = signedCallOp(call, [signature]);
  const tx = await simulateTx(server(network), signer.payer, operation, true);
  tx.sign(signer.payer);
  return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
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
