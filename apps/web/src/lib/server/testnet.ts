import 'server-only';
import { createECDH, createHash, randomBytes } from 'node:crypto';
import {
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
import {
  DOMAIN_CONTEXTS,
  buildAuthPayload,
  computeOzAuthDigest,
  type MldsaSigner,
} from '@veto402/sdk';
import type { VaultPolicyView } from '../types';

/** Native XLM Stellar Asset Contract on Testnet (Friendbot-funded, so no faucet or secret is needed). */
export const XLM_SAC = Asset.native().contractId(Networks.TESTNET);

/** Public Testnet account that receives demo payments (same merchant as the README proofs). */
export const DEMO_MERCHANT =
  process.env.NEXT_PUBLIC_VETO_DEMO_MERCHANT ||
  'GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US';

const FLEET_TAG = 'veto-vault';
const INCLUSION_FEE = '100000';
const AUTH_TTL_LEDGERS = 100;

const CONTRACT_ERRORS: Record<number, string> = {
  4102: 'QuantumLockdownActive',
  4105: 'MerchantNotAllowlisted',
  4106: 'PerTxCapExceeded',
  4107: 'DailyCapExceeded',
  4108: 'VelocityCooldownActive',
  4109: 'MissingRiskCoSignature',
};

/** Everything needed to operate one vault on Testnet. All keys are ephemeral, per-session demo keys. */
export interface LiveVault {
  contractId: string;
  salt: Uint8Array;
  factoryId: string;
  verifierId: string;
  agentKeypair: Keypair;
  rootSigner: MldsaSigner;
  riskSigner: MldsaSigner;
  passkeyPkHex?: string;
  policy: VaultPolicyView;
}

export interface SubmittedTx {
  txHash: string;
  xdr: string;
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

/** On by default. `VETO_LIVE_TESTNET=0` keeps every flow local (offline work and unit tests). */
export function liveTestnetEnabled(): boolean {
  return process.env.VETO_LIVE_TESTNET !== '0';
}

function server(): rpc.Server {
  return new rpc.Server(
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org'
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
      `Vault __check_auth rejected the call: ${CONTRACT_ERRORS[code] ?? 'VetoError'} (#${code})`,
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

async function contractExists(srv: rpc.Server, contractId: string): Promise<boolean> {
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    })
  );
  return (await srv.getLedgerEntries(key)).entries.length > 0;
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
  source: Keypair,
  contract: string,
  fn: string,
  args: xdr.ScVal[]
): Promise<unknown> {
  const tx = await buildTx(
    srv,
    source,
    Operation.invokeContractFunction({ contract, function: fn, args })
  );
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
  if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
    throw new TestnetError(`Stellar Testnet did not accept the transaction (${sent.status})`);
  }
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    const res = await srv.getTransaction(sent.hash);
    if (res.status === 'NOT_FOUND') continue;
    if (res.status !== expected) {
      throw new TestnetError(`Transaction ${sent.hash} finished as ${res.status}`);
    }
    return { txHash: sent.hash, xdr: signedXdr };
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

function passkeyBytes(vault: LiveVault): Uint8Array {
  const given = Buffer.from((vault.passkeyPkHex ?? '').replace(/^0x/, ''), 'hex');
  if (given.length === 65 && given[0] === 0x04) return new Uint8Array(given);
  // No WebAuthn credential yet: use a valid P-256 key derived from this session's agent key.
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(
    Buffer.from(
      sha256(Buffer.concat([Buffer.from('veto402:demo-passkey'), vault.agentKeypair.rawSecretKey()]))
    )
  );
  return new Uint8Array(ecdh.getPublicKey());
}

function policyScVal(policy: VaultPolicyView): xdr.ScVal {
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

/**
 * Makes sure the vault exists on Testnet. Funds the agent and the vault address with
 * Friendbot, then deploys through the public factory. Returns null if it already existed.
 */
export async function ensureVaultDeployed(vault: LiveVault): Promise<SubmittedTx | null> {
  const srv = server();
  if (await contractExists(srv, vault.contractId)) return null;

  const agent = vault.agentKeypair;
  await Promise.all([
    fundWithFriendbot(agent.publicKey()),
    fundWithFriendbot(vault.contractId),
  ]);

  const deployOp = Operation.invokeContractFunction({
    contract: vault.factoryId,
    function: 'deploy_and_init_vault',
    args: [
      addr(agent.publicKey()),
      xdr.ScVal.scvBytes(Buffer.from(vault.salt)),
      xdr.ScVal.scvString(FLEET_TAG),
      xdr.ScVal.scvBytes(Buffer.from(vault.rootSigner.getCommitment())),
      addr(agent.publicKey()),
      xdr.ScVal.scvBytes(Buffer.from(vault.riskSigner.getCommitment())),
      xdr.ScVal.scvBytes(Buffer.from(passkeyBytes(vault))),
      addr(vault.verifierId),
      policyScVal(vault.policy),
    ],
  });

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
  vault: LiveVault,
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
  vault: LiveVault,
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

/** Signs a digest only if VetoGuard returns SAFE; returns null otherwise. */
export type GuardedCoSigner = (digest: Uint8Array) => Promise<Uint8Array | null>;

/**
 * Builds and signs a vault payment. Simulation runs in "enforce" mode, so the vault's own
 * rules (allowlist, caps, cooldown, lockdown) are checked before anything is sent.
 * Returns null when the guard withheld its co-signature.
 */
export async function prepareVaultPayment(
  vault: LiveVault,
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
  vault: LiveVault,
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
  let sim = await srv.simulateTransaction(reference);
  // A payment made seconds ago can still be in cooldown, which would hide the real reason.
  for (let i = 0; i < 6 && rpc.Api.isSimulationError(sim); i += 1) {
    const err = toTestnetError(sim);
    if (err.contractCode !== 4108) throw err;
    await sleep(2000);
    sim = await srv.simulateTransaction(reference);
  }
  if (rpc.Api.isSimulationError(sim)) throw toTestnetError(sim);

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
  vault: LiveVault,
  sweepTo: string
): Promise<SubmittedTx & { sigData: Uint8Array }> {
  const srv = server();
  if (StrKey.isValidEd25519PublicKey(sweepTo)) {
    // A classic account must exist before it can receive XLM from the asset contract.
    await srv.getAccount(sweepTo).catch(() => fundWithFriendbot(sweepTo));
  }
  const digest = (await readContract(
    srv,
    vault.agentKeypair,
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
