import { createECDH, createHash, createPrivateKey, randomBytes, sign as ecSign } from 'node:crypto';
import {
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  rpc,
  scValToNative,
  scvSortedMap,
  xdr,
} from '@stellar/stellar-sdk';
import { DOMAIN_CONTEXTS, VETO_ERROR_CODES } from './constants.js';
import {
  DEMO_MERCHANT,
  TESTNET_FACTORY_ID,
  TESTNET_VERIFIER_ID,
  TESTNET_WASM_HASHES,
  TestnetError,
  XLM_SAC,
  addr,
  buildTx,
  contractExists,
  fundWithFriendbot,
  i128,
  policyScVal,
  readContract,
  readEntries,
  server,
  simulateAndSign,
  simulateTx,
  sleep,
  submitAndConfirm,
  toTestnetError,
  u64,
  type SubmittedTx,
  type TestnetVaultPolicy,
} from './ledger.js';
import { MldsaSigner, parseKeyCommitment } from './mldsa.js';
import {
  buildAuthPayload,
  computeOzAuthDigest,
  encodeMuxedAddress,
  validatePolicyConfig,
  type PolicyConfigInput,
} from './policy.js';

export {
  DEMO_MERCHANT,
  TESTNET_FACTORY_ID,
  TESTNET_VERIFIER_ID,
  TESTNET_WASM_HASHES,
  TestnetError,
  XLM_SAC,
  explorerTxUrl,
  parseTransferEnvelope,
  readAssetLimit,
  readConfirmedTransfer,
  readTestnetVault,
  readTokenBalance,
  submitAndConfirm,
  type SubmittedTx,
  type TestnetAssetLimit,
  type TestnetVaultPolicy,
  type TestnetVaultSnapshot,
  type TransferDetails,
} from './ledger.js';

const FLEET_TAG = 'veto-vault';
const FLEET_SIZE = 2;
const AUTH_TTL_LEDGERS = 100;
const LEDGER_SECONDS = 5;
const COOLDOWN = VETO_ERROR_CODES.VelocityCooldownActive;

/**
 * What an agent's machine holds: the agent key and the risk guard's key. They can pay within the
 * vault's rules, but cannot change those rules. See `openAgentVault`.
 */
export interface AgentVault {
  contractId: string;
  salt: Uint8Array;
  factoryId: string;
  verifierId: string;
  agentKeypair: Keypair;
  riskSigner: MldsaSigner;
  /** Commitment of the owner's ML-DSA key. The key itself is not here. */
  ownerCommitment: Uint8Array;
  /** Passkey that may approve payments over the limits. */
  passkeyPkHex?: string;
  /** Policy the vault is created with. The ledger has the current one. */
  policy: TestnetVaultPolicy;
}

/** A demo vault whose owner key is held in the same place as the agent's. Not for real use. */
export interface TestnetVault extends AgentVault {
  rootSigner: MldsaSigner;
}

function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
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
function devicePasskey(vault: AgentVault): Buffer | null {
  const given = Buffer.from((vault.passkeyPkHex ?? '').replace(/^0x/, ''), 'hex');
  return given.length === 65 && given[0] === 0x04 ? given : null;
}

export function usesDevicePasskey(vault: AgentVault): boolean {
  return devicePasskey(vault) !== null;
}

/** The passkey a new vault is created with. */
function initialPasskey(vault: AgentVault): Buffer {
  const device = devicePasskey(vault);
  if (device) return device;
  if ('rootSigner' in vault) return demoPasskey(vault as TestnetVault).publicKey;
  // Approvals have no limit, so the agent's machine must not be able to give them. Nobody keeps
  // the private half of this key, which turns approvals off.
  return createECDH('prime256v1').generateKeys();
}

function deployVaultOp(
  vault: AgentVault,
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
      xdr.ScVal.scvBytes(Buffer.from(vault.ownerCommitment)),
      agent,
      xdr.ScVal.scvBytes(Buffer.from(vault.riskSigner.getCommitment())),
      xdr.ScVal.scvBytes(initialPasskey(vault)),
      addr(vault.verifierId),
      policyScVal(vault.policy),
    ],
  });
}

/**
 * Makes sure the vault exists on Testnet. Funds the agent and the vault address with
 * Friendbot, then deploys through the public factory. Returns null if it already existed.
 */
export async function ensureVaultDeployed(vault: AgentVault): Promise<SubmittedTx | null> {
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
  vault: AgentVault,
  payTo: string,
  amount: string,
  asset: string,
  auth: xdr.SorobanAuthorizationEntry
): xdr.Operation {
  return Operation.invokeContractFunction({
    contract: asset,
    function: 'transfer',
    args: [addr(vault.contractId), addr(payTo), i128(amount)],
    auth: [auth],
  });
}

/** Builds the vault's authorization for one transfer. `riskSigData` null means "no AI co-signature". */
async function prepareAuthorization(
  srv: rpc.Server,
  vault: AgentVault,
  payTo: string,
  amount: string,
  asset: string,
  ttlLedgers: number
) {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(asset).toScAddress(),
        functionName: 'transfer',
        args: [addr(vault.contractId), addr(payTo), i128(amount)],
      })
    ),
    subInvocations: [],
  });
  const nonceBytes = randomBytes(8);
  nonceBytes[0]! &= 0x7f;
  const nonce = xdr.Int64.fromString(nonceBytes.readBigInt64BE().toString());
  const signatureExpirationLedger = (await srv.getLatestLedger()).sequence + ttlLedgers;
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
  vault: AgentVault,
  payTo: string,
  amount: string,
  coSign: GuardedCoSigner,
  opts: {
    asset?: string;
    maxTimeoutSeconds?: number;
    /** The merchant's facilitator sends the payment and pays the network fee. */
    feesSponsored?: boolean;
  } = {}
): Promise<{ xdr: string } | null> {
  const srv = server();
  const asset = opts.asset ?? XLM_SAC;
  // An x402 facilitator refuses a signature that outlives the merchant's own time limit.
  const ttl = Math.min(
    Math.max(2, Math.floor((opts.maxTimeoutSeconds ?? 60) / LEDGER_SECONDS)),
    AUTH_TTL_LEDGERS
  );
  const { digest, toEntry } = await prepareAuthorization(srv, vault, payTo, amount, asset, ttl);
  const riskSigData = await coSign(digest);
  if (!riskSigData) return null;
  const sign = async () => {
    const tx = await simulateTx(
      srv,
      vault.agentKeypair,
      transferOp(vault, payTo, amount, asset, toEntry(riskSigData)),
      true
    );
    // A facilitator needs only the vault's authorization and refuses a signed envelope. Without
    // a facilitator, the merchant broadcasts this very transaction, and the agent pays the fee.
    if (!opts.feesSponsored) tx.sign(vault.agentKeypair);
    return tx.toXDR();
  };
  try {
    return { xdr: await sign() };
  } catch (err) {
    // With sub-budgets, the vault counts new deposits only after somebody has them measured.
    const reserved =
      err instanceof TestnetError && err.contractCode === VETO_ERROR_CODES.SubBudgetCapExceeded;
    if (!reserved) throw err;
    const available = await readContract(srv, vault.contractId, 'refresh_available', [addr(asset)]);
    if (BigInt(available as bigint) < BigInt(amount)) throw err;
    await invoke(vault, vault.contractId, 'refresh_available', [addr(asset)]);
    return { xdr: await sign() };
  }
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
  const { digest, toEntry } = await prepareAuthorization(
    srv,
    vault,
    payTo,
    amount,
    XLM_SAC,
    AUTH_TTL_LEDGERS
  );
  const riskSigData = await coSign(digest);
  if (!riskSigData) throw new TestnetError('VetoGuard did not co-sign the reference payment');

  const reference = await buildTx(
    srv,
    vault.agentKeypair,
    transferOp(vault, payTo, amount, XLM_SAC, toEntry(riskSigData))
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
    transferOp(vault, payTo, amount, XLM_SAC, toEntry(null))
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

interface OpenVaultOptions {
  seed: string;
  policy?: Partial<PolicyConfigInput>;
  passkeyPkHex?: string;
  factoryId?: string;
  verifierId?: string;
}

function deriveAgentSide(opts: OpenVaultOptions, saltSuffix = '') {
  const derive = (purpose: string) => sha256(`${opts.seed}:${purpose}`);
  const agentKeypair = Keypair.fromRawEd25519Seed(Buffer.from(derive('agent')));
  const factoryId = opts.factoryId ?? TESTNET_FACTORY_ID;
  // A vault keeps the contract code it was created with, so a new factory means a new address.
  const salt = derive(`salt:${factoryId}${saltSuffix}`);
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
    riskSigner: MldsaSigner.fromSeed('ML-DSA-44', derive('risk')),
    passkeyPkHex: opts.passkeyPkHex,
    policy: {
      ...policy,
      perTxCap: policy.perTxCap.toString(),
      dailyCap: policy.dailyCap.toString(),
    },
  };
}

/**
 * Derives a demo vault (address and all keys, including the owner's) from one seed. Nothing is
 * sent to the network: the vault is created by `ensureVaultDeployed` or its first payment.
 * Whoever has the seed controls everything, so use `openAgentVault` on an agent's machine.
 */
export function openTestnetVault(opts: OpenVaultOptions): TestnetVault {
  const rootSigner = MldsaSigner.fromSeed('ML-DSA-65', sha256(`${opts.seed}:root`));
  return { ...deriveAgentSide(opts), rootSigner, ownerCommitment: rootSigner.getCommitment() };
}

/**
 * Opens an agent's vault without its owner key. `ownerPublicKey` comes from `VaultOwner`, which
 * runs somewhere else, for example in the owner's browser. The vault address depends on it.
 *
 * Without `ownerPublicKey` the vault gets an owner key that nobody keeps: its merchants and
 * limits can then never change.
 */
export function openAgentVault(opts: OpenVaultOptions & { ownerPublicKey?: string }): AgentVault {
  if (!opts.ownerPublicKey) {
    return {
      ...deriveAgentSide(opts, ':no-owner'),
      ownerCommitment: MldsaSigner.generate('ML-DSA-65').getCommitment(),
    };
  }
  const hex = opts.ownerPublicKey.trim().toLowerCase().replace(/^0x/, '');
  if (!/^0[23][0-9a-f]{64}$/.test(hex)) {
    throw new Error(
      'Invalid owner public key: expected 66 hexadecimal characters that start with 02 or 03'
    );
  }
  const ownerCommitment = new Uint8Array(Buffer.from(hex, 'hex'));
  parseKeyCommitment(ownerCommitment);
  return { ...deriveAgentSide(opts, `:owner:${hex}`), ownerCommitment };
}

// ---------------------------------------------------------------------------
// Reading vault state from the ledger
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Human approval (Tier 1 passkey)
// ---------------------------------------------------------------------------

async function invoke(
  vault: AgentVault,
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
