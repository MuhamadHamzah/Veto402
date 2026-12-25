import { createECDH, createHash, createPrivateKey, randomBytes, sign as ecSign } from 'node:crypto';
import {
  Account,
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  XdrLargeInt,
  rpc,
  scValToNative,
  scvSortedMap,
  xdr,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS, STELLAR_IDENTIFIERS, VETO_ERROR_CODES } from './constants.js';
import { MldsaSigner } from './mldsa.js';
import {
  buildAuthPayload,
  computeOzAuthDigest,
  encodeMuxedAddress,
  validatePolicyConfig,
  type PolicyConfigInput,
} from './policy.js';

/** Vault policy with amounts as decimal strings in stroops (1 XLM = 10,000,000 stroops). */
export interface TestnetVaultPolicy {
  perTxCap: string;
  dailyCap: string;
  minLedgerCooldown: number;
  minSecCooldown: number;
  allowlist: string[];
  requireRiskCosig: boolean;
}

/** Native XLM Stellar Asset Contract on Testnet (Friendbot-funded, so no faucet or secret is needed). */
export const XLM_SAC = Asset.native().contractId(Networks.TESTNET);

/** Public Testnet account that receives demo payments (same merchant as the README proofs). */
export const DEMO_MERCHANT =
  process.env.NEXT_PUBLIC_VETO_DEMO_MERCHANT ||
  'GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US';

/** Public Veto402 contracts on Testnet. */
export const TESTNET_FACTORY_ID = 'CBGJO36HRMKWVLESLPEOVKO7GPBTUV7G3RFG6Z25S5QK2GWERSF4WG3D';
export const TESTNET_VERIFIER_ID = 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC';

/** SHA-256 of the contract code already uploaded to Testnet. */
export const TESTNET_WASM_HASHES = {
  VAULT_V1: '9d734b227b34f6cc86da504f8d56177ca5fb68780e163bd7304946cb8e8502af',
  VAULT_V2: '68cef78e44ccea36f37ff0ed1b4f7497181a08c85585f6d2bc40076c986a8bc9',
  FACTORY: '79b1a15f9ba1fc9349c68b12f0fd0502e3418abcf48804d0aa72408abe2cfa67',
} as const;

const FLEET_TAG = 'veto-vault';
const FLEET_SIZE = 2;
const INCLUSION_FEE = '100000';
const AUTH_TTL_LEDGERS = 100;
const COOLDOWN = VETO_ERROR_CODES.VelocityCooldownActive;

const ERROR_NAMES = new Map<number, string>(
  Object.entries(VETO_ERROR_CODES).map(([name, code]) => [code, name])
);

/** Everything needed to operate one vault on Testnet. All keys are ephemeral, per-session demo keys. */
export interface TestnetVault {
  contractId: string;
  salt: Uint8Array;
  factoryId: string;
  verifierId: string;
  agentKeypair: Keypair;
  rootSigner: MldsaSigner;
  riskSigner: MldsaSigner;
  passkeyPkHex?: string;
  policy: TestnetVaultPolicy;
}

export interface SubmittedTx {
  txHash: string;
  xdr: string;
  /** Contract return value, decoded to a native JS value. */
  result?: unknown;
}

export class TestnetError extends Error {
  /** Set when the vault contract itself refused the call; unset for network trouble. */
  readonly contractCode?: number;

  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'TestnetError';
    this.contractCode = contractCode;
  }
}

function server(): rpc.Server {
  return new rpc.Server(
    process.env.VETO_TESTNET_RPC ||
      process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ||
      STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

function i128(value: string | bigint): xdr.ScVal {
  return new XdrLargeInt('i128', BigInt(value)).toScVal();
}

function addr(value: string): xdr.ScVal {
  return Address.fromString(value).toScVal();
}

/**
 * The host reports any __check_auth refusal as Error(Auth, InvalidAction); the vault's own
 * error code is only visible in the diagnostic events.
 */
function toTestnetError(sim: rpc.Api.SimulateTransactionErrorResponse): TestnetError {
  const raw = sim.error;
  const codes = [...raw.matchAll(/Error\(Contract, #(\d+)\)/g)].map((m) => Number(m[1]));
  for (const { event } of sim.events) {
    for (const topic of event.body.v0.topics) {
      if (topic.type !== 'scvError') continue;
      const native = scValToNative(topic) as { type?: string; code?: number };
      if (native.type === 'contract' && native.code !== undefined) codes.push(native.code);
    }
  }
  const code = codes.find((c) => c >= 4001 && c <= 4205);
  if (code !== undefined) {
    return new TestnetError(
      `The vault contract rejected the call: ${ERROR_NAMES.get(code) ?? 'VetoError'} (#${code})`,
      code
    );
  }
  return new TestnetError(raw.split('\n')[0]!.slice(0, 240));
}

/** Address the factory will deploy to, derived offline from (deployer, salt). */
export function deriveVaultContractId(deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: Buffer.from(sha256(Networks.TESTNET)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployer).toScAddress(),
          salt: Buffer.from(salt),
        })
      ),
    })
  );
  return StrKey.encodeContract(Buffer.from(sha256(preimage.toXDR())));
}

async function fundWithFriendbot(address: string): Promise<void> {
  const base = (
    process.env.VETO_FRIENDBOT_URL ||
    process.env.NEXT_PUBLIC_FRIENDBOT_URL ||
    'https://friendbot.stellar.org'
  ).replace(/\/+$/, '');
  let last = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(1000 * attempt);
    const res = await fetch(`${base}/?addr=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) return;
    last = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
    if (/already/i.test(last)) return;
  }
  throw new TestnetError(`Friendbot could not fund ${address.slice(0, 8)}...: ${last}`);
}

function dataKey(contractId: string, key: xdr.ScVal): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    })
  );
}

function instanceKey(contractId: string): xdr.LedgerKey {
  return dataKey(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
}

async function contractExists(srv: rpc.Server, contractId: string): Promise<boolean> {
  return (await srv.getLedgerEntries(instanceKey(contractId))).entries.length > 0;
}

async function buildTx(srv: rpc.Server, source: Keypair, op: xdr.Operation) {
  return new TransactionBuilder(await srv.getAccount(source.publicKey()), {
    fee: INCLUSION_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
}

async function simulateAndSign(
  srv: rpc.Server,
  source: Keypair,
  op: xdr.Operation,
  enforceAuth = false
) {
  const tx = await buildTx(srv, source, op);
  const sim = enforceAuth
    ? await srv.simulateTransaction(tx, undefined, 'enforce')
    : await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toTestnetError(sim);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(source);
  return prepared;
}

async function readContract(
  srv: rpc.Server,
  contract: string,
  fn: string,
  args: xdr.ScVal[] = []
): Promise<unknown> {
  // Reads are only simulated, so any well-formed source account will do.
  const tx = new TransactionBuilder(new Account(DEMO_MERCHANT, '0'), {
    fee: INCLUSION_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(60)
    .build();
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toTestnetError(sim);
  return scValToNative(sim.result!.retval);
}

/** Sends a signed envelope and waits until a ledger includes it. Never reports an unconfirmed hash. */
export async function submitAndConfirm(
  signedXdr: string,
  expected: 'SUCCESS' | 'FAILED' = 'SUCCESS'
): Promise<SubmittedTx> {
  const srv = server();
  const tx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  const sent = await srv.sendTransaction(tx);
  // DUPLICATE is refused too: a merchant must not accept one payment twice.
  if (sent.status !== 'PENDING') {
    throw new TestnetError(`Stellar Testnet did not accept the transaction (${sent.status})`);
  }
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    const res = await srv.getTransaction(sent.hash);
    if (res.status === 'NOT_FOUND') continue;
    if (res.status !== expected) {
      throw new TestnetError(`Transaction ${sent.hash} finished as ${res.status}`);
    }
    return {
      txHash: sent.hash,
      xdr: signedXdr,
      result:
        'returnValue' in res && res.returnValue ? scValToNative(res.returnValue) : undefined,
    };
  }
  throw new TestnetError(`Transaction ${sent.hash} was not confirmed within 30 seconds`);
}

const locks = new Map<string, Promise<unknown>>();

/** Serializes work per vault: one source account can only have one Soroban tx in flight. */
export async function withVaultLock<T>(contractId: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(contractId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  locks.set(contractId, next);
  try {
    return await next;
  } finally {
    if (locks.get(contractId) === next) locks.delete(contractId);
  }
}

function demoPasskey(vault: TestnetVault) {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(
    Buffer.from(
      sha256(Buffer.concat([Buffer.from('veto402:demo-passkey'), vault.agentKeypair.rawSecretKey()]))
    )
  );
  return { publicKey: ecdh.getPublicKey(), privateKey: ecdh.getPrivateKey() };
}

/** The registered WebAuthn key, or null when this vault uses its built-in demo approval key. */
function devicePasskey(vault: TestnetVault): Buffer | null {
  const given = Buffer.from((vault.passkeyPkHex ?? '').replace(/^0x/, ''), 'hex');
  return given.length === 65 && given[0] === 0x04 ? given : null;
}

export function usesDevicePasskey(vault: TestnetVault): boolean {
  return devicePasskey(vault) !== null;
}

function policyScVal(policy: TestnetVaultPolicy): xdr.ScVal {
  const entry = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return scvSortedMap([
    entry('allowlist', xdr.ScVal.scvVec(policy.allowlist.map(addr))),
    entry('daily_cap', i128(policy.dailyCap)),
    entry('min_ledger_cooldown', xdr.ScVal.scvU32(policy.minLedgerCooldown)),
    entry('min_sec_cooldown', xdr.ScVal.scvU64(BigInt(policy.minSecCooldown))),
    entry('per_tx_cap', i128(policy.perTxCap)),
    entry('require_risk_cosig', xdr.ScVal.scvBool(policy.requireRiskCosig)),
  ]);
}

function deployVaultOp(
  vault: TestnetVault,
  factoryId: string,
  tag: string,
  salt: Uint8Array
): xdr.Operation {
  const agent = addr(vault.agentKeypair.publicKey());
  return Operation.invokeContractFunction({
    contract: factoryId,
    function: 'deploy_and_init_vault',
    args: [
      agent,
      xdr.ScVal.scvBytes(Buffer.from(salt)),
      xdr.ScVal.scvString(tag),
      xdr.ScVal.scvBytes(Buffer.from(vault.rootSigner.getCommitment())),
      agent,
      xdr.ScVal.scvBytes(Buffer.from(vault.riskSigner.getCommitment())),
      xdr.ScVal.scvBytes(devicePasskey(vault) ?? demoPasskey(vault).publicKey),
      addr(vault.verifierId),
      policyScVal(vault.policy),
    ],
  });
}

/**
 * Makes sure the vault exists on Testnet. Funds the agent and the vault address with
 * Friendbot, then deploys through the public factory. Returns null if it already existed.
 */
export async function ensureVaultDeployed(vault: TestnetVault): Promise<SubmittedTx | null> {
  const srv = server();
  if (await contractExists(srv, vault.contractId)) return null;

  const agent = vault.agentKeypair;
  await Promise.all([
    fundWithFriendbot(agent.publicKey()),
    fundWithFriendbot(vault.contractId),
  ]);

  const deployOp = deployVaultOp(vault, vault.factoryId, FLEET_TAG, vault.salt);

  // The factory writes each vault to the next shared index, so two visitors deploying in the
  // same ledger collide and one fails. Simulating again picks up the new index.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const tx = await simulateAndSign(srv, agent, deployOp);
      return await submitAndConfirm(tx.toXDR());
    } catch (err) {
      await sleep(500 + Math.random() * 3000);
      // Another server instance may have deployed this same session vault meanwhile.
      if (await contractExists(srv, vault.contractId)) return null;
      if (attempt >= 4) throw err;
    }
  }
}

function transferOp(
  vault: TestnetVault,
  payTo: string,
  amount: string,
  auth: xdr.SorobanAuthorizationEntry
): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: XLM_SAC,
    function: 'transfer',
    args: [addr(vault.contractId), addr(payTo), i128(amount)],
    auth: [auth],
  });
}

/** Builds the vault's authorization for one transfer. `riskSigData` null means "no AI co-signature". */
async function prepareAuthorization(
  srv: rpc.Server,
  vault: TestnetVault,
  payTo: string,
  amount: string
) {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(XLM_SAC).toScAddress(),
        functionName: 'transfer',
        args: [addr(vault.contractId), addr(payTo), i128(amount)],
      })
    ),
    subInvocations: [],
  });
  const nonceBytes = randomBytes(8);
  nonceBytes[0]! &= 0x7f;
  const nonce = xdr.Int64.fromString(nonceBytes.readBigInt64BE().toString());
  const signatureExpirationLedger = (await srv.getLatestLedger()).sequence + AUTH_TTL_LEDGERS;
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: Buffer.from(sha256(Networks.TESTNET)),
      nonce,
      signatureExpirationLedger,
      invocation,
    })
  );
  const contextRuleIds = [0];
  const digest = computeOzAuthDigest({
    account: vault.contractId,
    signaturePayload: sha256(preimage.toXDR()),
    contextRuleIds,
  });

  const toEntry = (riskSigData: Uint8Array | null): xdr.SorobanAuthorizationEntry => {
    const payload = buildAuthPayload({
      digest,
      contextRuleIds,
      signers: [
        {
          kind: 'Delegated' as const,
          address: vault.agentKeypair.publicKey(),
          sigData: new Uint8Array(vault.agentKeypair.sign(Buffer.from(digest))),
        },
        ...(riskSigData
          ? [
              {
                kind: 'External' as const,
                address: vault.verifierId,
                verifierAddress: vault.verifierId,
                keyData: vault.riskSigner.getCommitment(),
                sigData: riskSigData,
              },
            ]
          : []),
      ],
    });
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(vault.contractId).toScAddress(),
          nonce,
          signatureExpirationLedger,
          signature: xdr.ScVal.fromXDR(payload.xdr, 'base64'),
        })
      ),
      rootInvocation: invocation,
    });
  };
  return { digest, toEntry };
}

/** Retries while the vault's own cooldown is running; every other refusal is final. */
async function waitOutCooldown<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      const cooling = err instanceof TestnetError && err.contractCode === COOLDOWN;
      if (!cooling || attempt >= 6) throw err;
      await sleep(2000);
    }
  }
}

/** Signs a digest only if VetoGuard returns SAFE; returns null otherwise. */
export type GuardedCoSigner = (digest: Uint8Array) => Promise<Uint8Array | null>;

/**
 * Builds and signs a vault payment. Simulation runs in "enforce" mode, so the vault's own
 * rules (allowlist, caps, cooldown, lockdown) are checked before anything is sent.
 * Returns null when the guard withheld its co-signature.
 */
export async function prepareVaultPayment(
  vault: TestnetVault,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner
): Promise<{ xdr: string } | null> {
  const srv = server();
  const { digest, toEntry } = await prepareAuthorization(srv, vault, payTo, amount);
  const riskSigData = await coSign(digest);
  if (!riskSigData) return null;
  const tx = await simulateAndSign(
    srv,
    vault.agentKeypair,
    transferOp(vault, payTo, amount, toEntry(riskSigData)),
    true
  );
  return { xdr: tx.toXDR() };
}

/**
 * Sends the same payment without the AI co-signature and confirms that the vault rejects it
 * on-chain. The co-signed copy is only simulated, to obtain the ledger footprint.
 */
export async function submitBypassAttempt(
  vault: TestnetVault,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner
): Promise<SubmittedTx> {
  const srv = server();
  const { digest, toEntry } = await prepareAuthorization(srv, vault, payTo, amount);
  const riskSigData = await coSign(digest);
  if (!riskSigData) throw new TestnetError('VetoGuard did not co-sign the reference payment');

  const reference = await buildTx(
    srv,
    vault.agentKeypair,
    transferOp(vault, payTo, amount, toEntry(riskSigData))
  );
  // A payment made seconds ago can still be in cooldown, which would hide the real reason.
  const sim = await waitOutCooldown(async () => {
    const res = await srv.simulateTransaction(reference);
    if (rpc.Api.isSimulationError(res)) throw toTestnetError(res);
    return res;
  });

  const raw = await buildTx(
    srv,
    vault.agentKeypair,
    transferOp(vault, payTo, amount, toEntry(null))
  );
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(vault.agentKeypair);
  return submitAndConfirm(tx.toXDR(), 'FAILED');
}

/** Freezes the vault with its ML-DSA-65 root key and sweeps its XLM to `sweepTo`. */
export async function submitKillSwitch(
  vault: TestnetVault,
  sweepTo: string
): Promise<SubmittedTx & { sigData: Uint8Array }> {
  const srv = server();
  if (StrKey.isValidEd25519PublicKey(sweepTo)) {
    // A classic account must exist before it can receive XLM from the asset contract.
    await srv.getAccount(sweepTo).catch(() => fundWithFriendbot(sweepTo));
  }
  const digest = (await readContract(
    srv,
    vault.contractId,
    'get_kill_switch_digest',
    [addr(sweepTo), addr(XLM_SAC)]
  )) as Uint8Array;
  const sigData = vault.rootSigner.signSigData(
    new Uint8Array(digest),
    DOMAIN_CONTEXTS.KILLSWITCH
  );
  const tx = await simulateAndSign(
    srv,
    vault.agentKeypair,
    Operation.invokeContractFunction({
      contract: vault.contractId,
      function: 'trigger_kill_switch',
      args: [addr(sweepTo), addr(XLM_SAC), xdr.ScVal.scvBytes(Buffer.from(sigData))],
    })
  );
  return { ...(await submitAndConfirm(tx.toXDR())), sigData };
}

/**
 * Derives a vault (address and all keys) from one seed. Nothing is sent to the network:
 * the same seed always gives the same vault, so any process holding it can resume.
 */
export function openTestnetVault(opts: {
  seed: string;
  policy?: Partial<PolicyConfigInput>;
  passkeyPkHex?: string;
  factoryId?: string;
  verifierId?: string;
}): TestnetVault {
  const derive = (purpose: string) => sha256(`${opts.seed}:${purpose}`);
  const agentKeypair = Keypair.fromRawEd25519Seed(Buffer.from(derive('agent')));
  const factoryId = opts.factoryId ?? TESTNET_FACTORY_ID;
  // A vault keeps the contract code it was created with, so a new factory means a new address.
  const salt = derive(`salt:${factoryId}`);
  const policy = validatePolicyConfig({
    perTxCap: '10000000',
    dailyCap: '50000000',
    minLedgerCooldown: 1,
    minSecCooldown: 5,
    allowlist: [DEMO_MERCHANT],
    requireRiskCosig: true,
    ...opts.policy,
  });
  return {
    contractId: deriveVaultContractId(agentKeypair.publicKey(), salt),
    salt,
    factoryId,
    verifierId: opts.verifierId ?? TESTNET_VERIFIER_ID,
    agentKeypair,
    rootSigner: MldsaSigner.fromSeed('ML-DSA-65', derive('root')),
    riskSigner: MldsaSigner.fromSeed('ML-DSA-44', derive('risk')),
    passkeyPkHex: opts.passkeyPkHex,
    policy: {
      ...policy,
      perTxCap: policy.perTxCap.toString(),
      dailyCap: policy.dailyCap.toString(),
    },
  };
}

export function explorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

// ---------------------------------------------------------------------------
// Reading vault state from the ledger
// ---------------------------------------------------------------------------

export interface TestnetVaultSnapshot {
  contractId: string;
  policy: TestnetVaultPolicy;
  quantumLockdown: boolean;
  sweepTarget?: string;
  agentAddress: string;
  paymentCount: number;
  spentInWindow: string;
  nextEscalationId: number;
}

export interface TestnetSubBudget {
  subId: string;
  cap: string;
  deposited: string;
  spent: string;
  active: boolean;
}

export interface TestnetEscalation {
  id: string;
  asset: string;
  merchant: string;
  amount: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

/** Reads a vault straight from the ledger. Returns null if no contract exists at the address. */
export async function readTestnetVault(contractId: string): Promise<TestnetVaultSnapshot | null> {
  const { entries } = await server().getLedgerEntries(instanceKey(contractId));
  const entry = entries[0]?.val;
  if (!entry) return null;
  const value = entry.type === 'contractData' ? entry.contractData.val : undefined;
  const storage = new Map<string, any>();
  if (value?.type === 'scvContractInstance') {
    for (const { key, val } of value.instance.storage ?? []) {
      const name: unknown = scValToNative(key);
      if (Array.isArray(name)) storage.set(String(name[0]), scValToNative(val));
    }
  }
  const state = storage.get('State');
  const policy = storage.get('Policy');
  if (!state || !policy) {
    throw new TestnetError(`${contractId} exists on Testnet but is not a Veto402 vault`);
  }
  return {
    contractId,
    policy: {
      perTxCap: String(policy.per_tx_cap),
      dailyCap: String(policy.daily_cap),
      minLedgerCooldown: Number(policy.min_ledger_cooldown),
      minSecCooldown: Number(policy.min_sec_cooldown),
      allowlist: policy.allowlist.map(String),
      requireRiskCosig: Boolean(policy.require_risk_cosig),
    },
    quantumLockdown: Boolean(state.quantum_lockdown),
    sweepTarget: state.sweep_target ? String(state.sweep_target) : undefined,
    agentAddress: String(state.ai_agent_key),
    paymentCount: Number(storage.get('TxCount') ?? 0),
    spentInWindow: String(state.window_spent),
    nextEscalationId: Number(storage.get('NextEscalationId') ?? 1),
  };
}

async function readEntries(contractId: string, keys: xdr.ScVal[]): Promise<any[]> {
  if (keys.length === 0) return [];
  const { entries } = await server().getLedgerEntries(
    ...keys.map((key) => dataKey(contractId, key))
  );
  return entries.flatMap(({ val }) =>
    val.type === 'contractData' ? [scValToNative(val.contractData.val)] : []
  );
}

const u64 = (value: string | number | bigint) => xdr.ScVal.scvU64(BigInt(value));

export async function readSubBudgets(
  contractId: string,
  subIds: string[]
): Promise<TestnetSubBudget[]> {
  const rows = await readEntries(
    contractId,
    subIds.map((id) =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('SubBudget'),
        scvSortedMap([
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('account'), val: addr(contractId) }),
          new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('sub_id'), val: u64(id) }),
        ]),
      ])
    )
  );
  return rows.map((row) => ({
    subId: String(row.sub_id),
    cap: String(row.cap),
    deposited: String(row.deposited),
    spent: String(row.spent),
    active: Boolean(row.active),
  }));
}

export async function readEscalations(
  contractId: string,
  ids: number[]
): Promise<TestnetEscalation[]> {
  const rows = await readEntries(
    contractId,
    ids.map((id) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Escalation'), u64(id)]))
  );
  return rows.map((row) => ({
    id: String(row.id),
    asset: String(row.asset),
    merchant: String(row.merchant),
    amount: String(row.amount),
    reason: String(row.reason),
    status: (['PENDING', 'APPROVED', 'APPROVED', 'REJECTED'] as const)[Number(row.status)]!,
  }));
}

export interface TestnetOperation {
  txHash: string;
  createdAt: string;
  successful: boolean;
  /** Contract address called, or empty when the operation created a contract. */
  contract: string;
  fn: string;
  args: unknown[];
  xdr: string;
}

/** The agent account's contract calls, oldest first, from the public Horizon API. */
export async function readAgentHistory(agentAddress: string): Promise<TestnetOperation[]> {
  const base = (
    process.env.NEXT_PUBLIC_HORIZON_URL || 'https://horizon-testnet.stellar.org'
  ).replace(/\/+$/, '');
  const res = await fetch(
    `${base}/accounts/${agentAddress}/operations?include_failed=true&join=transactions&order=desc&limit=100`,
    { signal: AbortSignal.timeout(8000) }
  );
  if (res.status === 404) return [];
  if (!res.ok) throw new TestnetError(`Horizon returned HTTP ${res.status}`);
  const body = (await res.json()) as { _embedded: { records: any[] } };
  return body._embedded.records
    .filter((r) => r.type === 'invoke_host_function' && Array.isArray(r.parameters))
    .map((r) => {
      const values = r.parameters.map((p: { value: string }) =>
        scValToNative(xdr.ScVal.fromXDR(p.value, 'base64'))
      );
      const invoked = String(r.function).endsWith('InvokeContract');
      return {
        txHash: String(r.transaction_hash),
        createdAt: String(r.created_at),
        successful: Boolean(r.transaction_successful),
        contract: invoked ? String(values[0]) : '',
        fn: invoked ? String(values[1]) : 'create_contract',
        args: invoked ? values.slice(2) : values,
        xdr: String(r.transaction?.envelope_xdr ?? ''),
      };
    })
    .reverse();
}

export async function isConfirmedOnTestnet(txHash: string): Promise<boolean> {
  return (await server().getTransaction(txHash)).status === 'SUCCESS';
}

export interface TransferDetails {
  txHash: string;
  asset: string;
  from: string;
  to: string;
  amount: bigint;
}

/** Decodes a signed envelope if it is exactly one token `transfer` call; otherwise null. */
export function parseTransferEnvelope(signedXdr: string): TransferDetails | null {
  const tx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op?.type !== 'invokeHostFunction') return null;
  if (op.func.type !== 'hostFunctionTypeInvokeContract') return null;
  const call = op.func.invokeContract;
  if (call.functionName.toString() !== 'transfer' || call.args.length !== 3) return null;
  const [from, to, amount] = call.args.map((arg) => scValToNative(arg));
  if (typeof amount !== 'bigint') return null;
  return {
    txHash: Buffer.from(tx.hash()).toString('hex'),
    asset: Address.fromScAddress(call.contractAddress).toString(),
    from: String(from),
    to: String(to),
    amount,
  };
}

// ---------------------------------------------------------------------------
// Human approval (Tier 1 passkey)
// ---------------------------------------------------------------------------

async function invoke(
  vault: TestnetVault,
  contract: string,
  fn: string,
  args: xdr.ScVal[]
): Promise<SubmittedTx> {
  const tx = await simulateAndSign(
    server(),
    vault.agentKeypair,
    Operation.invokeContractFunction({ contract, function: fn, args })
  );
  return submitAndConfirm(tx.toXDR());
}

/** Records an over-limit payment request on-chain. Returns the request id with the transaction. */
export async function submitEscalation(
  vault: TestnetVault,
  request: { merchant: string; amount: string; reason: string }
): Promise<SubmittedTx & { id: string }> {
  const tx = await invoke(vault, vault.contractId, 'propose_escalation', [
    addr(vault.agentKeypair.publicKey()),
    addr(XLM_SAC),
    addr(request.merchant),
    i128(request.amount),
    xdr.ScVal.scvString(request.reason),
    xdr.ScVal.scvU32(0),
  ]);
  return { ...tx, id: String(tx.result) };
}

export async function getEscalationDigest(vault: TestnetVault, id: string): Promise<Uint8Array> {
  return (await readContract(server(), vault.contractId, 'get_escalation_digest', [
    u64(id),
  ])) as Uint8Array;
}

export interface PasskeyAssertion {
  /** ASN.1 DER (WebAuthn) or raw 64-byte ECDSA signature. */
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: string;
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** Soroban accepts only raw r||s signatures with a low s value. */
function toRawLowS(signature: Uint8Array): Buffer {
  let r: Buffer;
  let s: Buffer;
  const bytes = Buffer.from(signature);
  if (bytes.length === 64) {
    r = bytes.subarray(0, 32);
    s = bytes.subarray(32);
  } else {
    const rLen = bytes[3]!;
    r = bytes.subarray(4, 4 + rLen);
    s = bytes.subarray(6 + rLen, 6 + rLen + bytes[5 + rLen]!);
  }
  const toInt = (b: Buffer) => BigInt(`0x${b.toString('hex') || '0'}`);
  const sInt = toInt(s);
  const lowS = sInt > P256_ORDER / 2n ? P256_ORDER - sInt : sInt;
  const pad = (n: bigint) => n.toString(16).padStart(64, '0');
  return Buffer.from(pad(toInt(r)) + pad(lowS), 'hex');
}

function signWithDemoPasskey(vault: TestnetVault, digest: Uint8Array): PasskeyAssertion {
  const { publicKey, privateKey } = demoPasskey(vault);
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: publicKey.subarray(1, 33).toString('base64url'),
      y: publicKey.subarray(33).toString('base64url'),
      d: Buffer.from(privateKey.toString('hex').padStart(64, '0'), 'hex').toString('base64url'),
    },
  });
  const clientDataJson = JSON.stringify({
    type: 'webauthn.get',
    challenge: Buffer.from(digest).toString('base64url'),
    origin: 'veto402:demo-passkey',
  });
  // 32-byte rpId hash, flags (user present + verified), 4-byte counter.
  const authenticatorData = Buffer.concat([
    sha256('veto402:demo-passkey'),
    Buffer.from([0x05, 0, 0, 0, 0]),
  ]);
  const signature = ecSign(
    'sha256',
    Buffer.concat([authenticatorData, sha256(clientDataJson)]),
    { key, dsaEncoding: 'ieee-p1363' }
  );
  return { signature, authenticatorData, clientDataJson };
}

/**
 * Approves and pays an escalated request. The vault itself verifies two signatures: the person's
 * passkey, and the risk guard's ML-DSA-44 key, because a passkey alone is not quantum-safe.
 * Vaults created without a device passkey are approved with their built-in demo key.
 */
export async function submitEscalationApproval(
  vault: TestnetVault,
  id: string,
  assertion?: PasskeyAssertion
): Promise<SubmittedTx> {
  if (usesDevicePasskey(vault) && !assertion) {
    throw new TestnetError('This vault needs a signature from the passkey it was created with');
  }
  const digest = new Uint8Array(await getEscalationDigest(vault, id));
  const signed = usesDevicePasskey(vault) ? assertion! : signWithDemoPasskey(vault, digest);
  const riskSigData = vault.riskSigner.signSigData(digest, DOMAIN_CONTEXTS.RISK_OK);
  const entry = (key: string, bytes: Uint8Array) =>
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol(key),
      val: xdr.ScVal.scvBytes(Buffer.from(bytes)),
    });
  const sigData = scvSortedMap([
    entry('authenticator_data', signed.authenticatorData),
    entry('client_data', Buffer.from(signed.clientDataJson, 'utf8')),
    entry('signature', toRawLowS(signed.signature)),
  ]);
  return invoke(vault, vault.contractId, 'approve_escalation', [
    u64(id),
    xdr.ScVal.scvBytes(Buffer.from(sigData.toXDR())),
    xdr.ScVal.scvBytes(Buffer.from(riskSigData)),
  ]);
}

export async function submitEscalationRejection(
  vault: TestnetVault,
  id: string
): Promise<SubmittedTx> {
  return invoke(vault, vault.contractId, 'cancel_escalation', [
    u64(id),
    addr(vault.agentKeypair.publicKey()),
  ]);
}

// ---------------------------------------------------------------------------
// Sub-budgets (CAP-84)
// ---------------------------------------------------------------------------

/** Creates or resizes a sub-budget. Authorized by the vault's ML-DSA-65 root key. */
export async function submitSubBudgetConfig(
  vault: TestnetVault,
  subId: string,
  cap: string
): Promise<SubmittedTx> {
  const args = [
    u64(subId),
    addr(vault.agentKeypair.publicKey()),
    addr(XLM_SAC),
    i128(cap),
    xdr.ScVal.scvBool(true),
  ];
  const digest = (await readContract(
    server(),
    vault.contractId,
    'get_sub_budget_config_digest',
    args
  )) as Uint8Array;
  const sigData = vault.rootSigner.signSigData(
    new Uint8Array(digest),
    DOMAIN_CONTEXTS.POLICY_UPDATE
  );
  return invoke(vault, vault.contractId, 'configure_sub_budget', [
    ...args,
    xdr.ScVal.scvBytes(Buffer.from(sigData)),
  ]);
}

export async function submitSubBudgetDeposit(
  vault: TestnetVault,
  subId: string,
  amount: string
): Promise<SubmittedTx> {
  return invoke(vault, vault.contractId, 'deposit_sub_budget', [
    addr(vault.agentKeypair.publicKey()),
    addr(encodeMuxedAddress(vault.contractId, BigInt(subId))),
    addr(XLM_SAC),
    i128(amount),
  ]);
}

/** Spends from one sub-budget. Returns null when the guard withheld its co-signature. */
export async function submitSubBudgetSpend(
  vault: TestnetVault,
  subId: string,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner
): Promise<SubmittedTx | null> {
  const args = [u64(subId), addr(XLM_SAC), addr(payTo), i128(amount)];
  const digest = (await readContract(
    server(),
    vault.contractId,
    'get_sub_budget_spend_digest',
    args
  )) as Uint8Array;
  const sigData = await coSign(new Uint8Array(digest));
  if (!sigData) return null;
  return waitOutCooldown(() =>
    invoke(vault, vault.contractId, 'spend_sub_budget', [
      ...args,
      xdr.ScVal.scvBytes(Buffer.from(sigData)),
    ])
  );
}

// ---------------------------------------------------------------------------
// Fleet upgrades (CAP-85)
// ---------------------------------------------------------------------------

export interface TestnetFleet {
  factoryId: string;
  vaultIds: string[];
}

/** Addresses of the fleet this vault's agent owns under `tag`, derived offline. */
export function deriveFleet(vault: TestnetVault, tag: string): TestnetFleet {
  const agent = vault.agentKeypair.publicKey();
  return {
    factoryId: deriveVaultContractId(agent, fleetSalt(tag, 'factory')),
    vaultIds: Array.from({ length: FLEET_SIZE }, (_, i) =>
      deriveVaultContractId(agent, fleetSalt(tag, `vault-${i}`))
    ),
  };
}

function fleetSalt(tag: string, part: string): Uint8Array {
  return sha256(`veto402:fleet:${tag}:${part}`);
}

/**
 * Deploys a personal factory plus two v1 vaults that share its executable tag. The public
 * factory can only be upgraded by its own admin, so each fleet gets a factory it controls.
 * Steps that are already on-chain are skipped, so an interrupted call can be repeated.
 */
export async function submitFleetDeploy(vault: TestnetVault, tag: string): Promise<SubmittedTx> {
  const srv = server();
  const agent = addr(vault.agentKeypair.publicKey());
  const fleet = deriveFleet(vault, tag);
  if (!(await contractExists(srv, fleet.factoryId))) {
    const create = await simulateAndSign(
      srv,
      vault.agentKeypair,
      Operation.createCustomContract({
        address: Address.fromString(vault.agentKeypair.publicKey()),
        wasmHash: Buffer.from(TESTNET_WASM_HASHES.FACTORY, 'hex'),
        salt: Buffer.from(fleetSalt(tag, 'factory')),
      })
    );
    await submitAndConfirm(create.toXDR());
  }
  try {
    await invoke(vault, fleet.factoryId, 'init', [
      agent,
      xdr.ScVal.scvString(tag),
      xdr.ScVal.scvBytes(Buffer.from(TESTNET_WASM_HASHES.VAULT_V1, 'hex')),
    ]);
  } catch (err) {
    const done =
      err instanceof TestnetError &&
      err.contractCode === VETO_ERROR_CODES.FactoryAlreadyInitialized;
    if (!done) throw err;
  }
  let last: SubmittedTx | undefined;
  for (const [i, vaultId] of fleet.vaultIds.entries()) {
    if (await contractExists(srv, vaultId)) continue;
    const tx = await simulateAndSign(
      srv,
      vault.agentKeypair,
      deployVaultOp(vault, fleet.factoryId, tag, fleetSalt(tag, `vault-${i}`))
    );
    last = await submitAndConfirm(tx.toXDR());
  }
  if (!last) {
    throw new TestnetError(`A fleet named "${tag}" already exists. Pick another name.`);
  }
  return last;
}

/** Version reported by each vault of the fleet, read from the contracts themselves. */
export async function readFleetVersions(vault: TestnetVault, tag: string): Promise<number[]> {
  const srv = server();
  return Promise.all(
    deriveFleet(vault, tag).vaultIds.map(async (id) =>
      Number(await readContract(srv, id, 'version'))
    )
  );
}

/** Moves every vault of the fleet to new contract code in one transaction. */
export async function submitFleetUpgrade(
  vault: TestnetVault,
  tag: string,
  wasmHash: string
): Promise<SubmittedTx> {
  const srv = server();
  const fleet = deriveFleet(vault, tag);
  if (!(await contractExists(srv, fleet.factoryId))) {
    throw new TestnetError(`No fleet named "${tag}" exists yet. Deploy it first.`);
  }
  const hash = Buffer.from(wasmHash, 'hex');
  const code = await srv.getLedgerEntries(
    xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))
  );
  if (code.entries.length === 0) {
    // Pointing a fleet at missing code would make every vault in it unusable.
    throw new TestnetError(`No contract code with hash ${wasmHash.slice(0, 12)}... is on Testnet`);
  }
  return invoke(vault, fleet.factoryId, 'upgrade_fleet', [
    addr(vault.agentKeypair.publicKey()),
    xdr.ScVal.scvString(tag),
    xdr.ScVal.scvBytes(hash),
  ]);
}
