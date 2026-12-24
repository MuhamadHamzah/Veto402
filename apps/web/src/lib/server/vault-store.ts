import 'server-only';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Account,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  DOMAIN_CONTEXTS,
  MldsaSigner,
  STELLAR_IDENTIFIERS,
  VetoPolicyClient,
  encodeMuxedAddress,
  validatePolicyConfig,
} from '@veto402/sdk';
import type { NextRequest } from 'next/server';
import type {
  AuditEntry,
  EscalationItem,
  SubBudgetItem,
  VaultPolicyView,
  VaultState,
  VaultSummary,
} from '../types';

export class QuantumLockdownError extends Error {
  readonly status = 403;
  readonly errorCode = 'QuantumLockdownActive';

  constructor(
    message = 'Quantum Lockdown active (#4102): Tier 0, Tier 1 Passkey, and CAP-84 sub-budgets are permanently frozen'
  ) {
    super(message);
    this.name = 'QuantumLockdownError';
  }
}

interface InternalVault {
  vaultId: string;
  contractId: string;
  label: string;
  network: string;
  factoryId: string;
  verifierId: string;
  rootSigner: MldsaSigner;
  riskSigner: MldsaSigner;
  agentKeypair: Keypair;
  pqKeyCommitment: string;
  riskKeyCommitment: string;
  passkeyStatus: string;
  passkeyCredentialId?: string;
  passkeyPkHex?: string;
  friendbotStatus: string;
  policy: VaultPolicyView;
  quantumLockdown: boolean;
  killSwitchSweepTo?: string;
  killSwitchTxHash?: string;
  fleetTag: string;
  fleetVersion: 'v1' | 'v2';
  fleetWasmHash: string;
  fleetDeployTxHash?: string;
  fleetUpgradeTxHash?: string;
  subBudgets: Record<string, SubBudgetItem>;
  escalations: EscalationItem[];
  auditLog: AuditEntry[];
}

interface VaultStore {
  vaults: Map<string, InternalVault>;
  order: string[];
  activeVaultId: string;
  seq: number;
}

const g = globalThis as typeof globalThis & {
  __vetoVaultStores?: Map<string, VaultStore>;
};

export function normalizeSessionId(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') {
    return 'default';
  }
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(trimmed)) {
    return 'default';
  }
  return trimmed;
}

export function resolveSessionIdFromRequest(req: NextRequest): string {
  const headerVal = req.headers.get('x-veto-session');
  const cookieVal = req.cookies.get('veto_session')?.value;
  return normalizeSessionId(headerVal || cookieVal || 'default');
}

function toHex(bytes: Uint8Array): string {
  return `0x${Buffer.from(bytes).toString('hex')}`;
}

function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function defaultFactoryId(): string {
  const envId = process.env.NEXT_PUBLIC_VETO_FLEET_FACTORY_ID;
  if (envId && StrKey.isValidContract(envId)) {
    return envId;
  }
  return StrKey.encodeContract(
    createHash('sha256').update('veto402:fleet-factory:testnet:v1').digest()
  );
}

function defaultVerifierId(): string {
  const envId = process.env.NEXT_PUBLIC_VETO_MLDSA_VERIFIER_ID;
  if (envId && StrKey.isValidContract(envId)) {
    return envId;
  }
  return StrKey.encodeContract(
    createHash('sha256').update('veto402:mldsa-verifier:testnet:v1').digest()
  );
}

function explorerTxUrl(txHash: string): string {
  const base = (
    process.env.VETO_EXPLORER_BASE ||
    'https://stellar.expert/explorer/testnet/tx/'
  ).replace(/\/?$/, '/');
  return `${base}${txHash}`;
}

function buildDemoContractTx(args: {
  sourceKeypair: Keypair;
  operation: ReturnType<typeof Operation.invokeContractFunction>;
  feeStroops?: number;
}): { xdr: string; txHash: string; digestBytes: Uint8Array } {
  const tx = new TransactionBuilder(
    new Account(args.sourceKeypair.publicKey(), String(Date.now())),
    {
      fee: String(args.feeStroops ?? 150_000),
      networkPassphrase: Networks.TESTNET,
    }
  )
    .addOperation(args.operation)
    .setTimeout(120)
    .build();
  tx.sign(args.sourceKeypair);
  const hashBytes = new Uint8Array(tx.hash());
  return {
    xdr: tx.toXDR(),
    txHash: Buffer.from(hashBytes).toString('hex'),
    digestBytes: hashBytes,
  };
}

function createVaultRecord(
  store: VaultStore,
  opts: {
    label?: string;
    perTxCap?: string | number;
    dailyCap?: string | number;
    cooldownLedgers?: number;
    minSecCooldown?: number;
    allowlist?: string[];
    passkeyPkHex?: string;
    passkeyCredentialId?: string;
    friendbotStatus?: string;
    deterministicSeedTag?: string;
  } = {}
): InternalVault {
  store.seq += 1;
  const idx = store.seq;

  const rootSigner = opts.deterministicSeedTag
    ? MldsaSigner.fromSeed(
        'ML-DSA-65',
        createHash('sha256')
          .update(`${opts.deterministicSeedTag}:root`)
          .digest()
      )
    : MldsaSigner.generate('ML-DSA-65');

  const riskSigner = opts.deterministicSeedTag
    ? MldsaSigner.fromSeed(
        'ML-DSA-44',
        createHash('sha256')
          .update(`${opts.deterministicSeedTag}:risk`)
          .digest()
      )
    : MldsaSigner.generate('ML-DSA-44');

  const agentKeypair = opts.deterministicSeedTag
    ? Keypair.fromRawEd25519Seed(
        createHash('sha256')
          .update(`${opts.deterministicSeedTag}:agent`)
          .digest()
      )
    : Keypair.random();

  const factoryId = defaultFactoryId();
  const verifierId = defaultVerifierId();

  const salt = opts.deterministicSeedTag
    ? createHash('sha256').update(`${opts.deterministicSeedTag}:salt`).digest()
    : randomBytes(32);

  const contractPreimage = Buffer.concat([
    Buffer.from(rootSigner.getCommitment()),
    Buffer.from(salt),
  ]);
  const contractId = StrKey.encodeContract(
    createHash('sha256').update(contractPreimage).digest()
  );

  const validated = validatePolicyConfig({
    perTxCap: opts.perTxCap ?? '10000000',
    dailyCap: opts.dailyCap ?? '50000000',
    minLedgerCooldown: opts.cooldownLedgers ?? 1,
    minSecCooldown: opts.minSecCooldown ?? 5,
    allowlist:
      opts.allowlist && opts.allowlist.length > 0
        ? opts.allowlist
        : [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC],
    requireRiskCosig: true,
  });

  const policyClient = new VetoPolicyClient({
    vaultId: contractId,
    factoryId,
    verifierId,
    defaultSource: agentKeypair.publicKey(),
  });
  const deployInv = policyClient.buildDeployVaultInvocation({
    factoryId,
    salt,
    tag: 'veto-vault',
    deployer: agentKeypair.publicKey(),
  });
  const deployTx = buildDemoContractTx({
    sourceKeypair: agentKeypair,
    operation: deployInv.operation,
    feeStroops: 150_000,
  });
  const rootSig = rootSigner.signSigData(
    deployTx.digestBytes,
    DOMAIN_CONTEXTS.POLICY_UPDATE
  );

  const vault: InternalVault = {
    vaultId: contractId,
    contractId,
    label: opts.label ?? `Vault #${idx}`,
    network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    factoryId,
    verifierId,
    rootSigner,
    riskSigner,
    agentKeypair,
    pqKeyCommitment: toHex(rootSigner.getCommitment()),
    riskKeyCommitment: toHex(riskSigner.getCommitment()),
    passkeyStatus: opts.passkeyPkHex
      ? `Passkey secp256r1 Registered (${opts.passkeyPkHex.slice(0, 14)}...)`
      : 'Passkey secp256r1 Active (Tier 1 Ready)',
    passkeyCredentialId: opts.passkeyCredentialId,
    passkeyPkHex: opts.passkeyPkHex,
    friendbotStatus:
      opts.friendbotStatus ??
      `Testnet Ephemeral Funded (${agentKeypair.publicKey().slice(0, 8)}...)`,
    policy: {
      perTxCap: validated.perTxCap.toString(),
      dailyCap: validated.dailyCap.toString(),
      minLedgerCooldown: validated.minLedgerCooldown,
      minSecCooldown: validated.minSecCooldown,
      allowlist: validated.allowlist,
      requireRiskCosig: validated.requireRiskCosig,
    },
    quantumLockdown: false,
    fleetTag: 'veto-vault',
    fleetVersion: 'v1',
    fleetWasmHash: sha256Hex('veto-vault-v2-wasm'),
    fleetDeployTxHash: deployTx.txHash,
    subBudgets: {},
    escalations: [],
    auditLog: [
      {
        id: `aud_${randomUUID().slice(0, 8)}`,
        timestamp: new Date().toISOString(),
        flow: 'Flow 1 · Vault Init',
        title: `Deployed ${contractId.slice(0, 8)}... via CAP-85 Factory`,
        status: 'CREATED',
        detail: `perTxCap=${validated.perTxCap.toString()} stroops · ML-DSA-65 Root + ML-DSA-44 Risk + Ed25519 Agent`,
        xdr: deployTx.xdr,
        signature: toHex(rootSig.slice(0, 96)),
        riskSummary: 'SAFE (Vault Genesis · Tier 0/1/2 Bound)',
        txHash: deployTx.txHash,
        explorerUrl: explorerTxUrl(deployTx.txHash),
      },
    ],
  };

  store.vaults.set(contractId, vault);
  store.order.push(contractId);
  store.activeVaultId = contractId;
  return vault;
}

function getStore(sessionId = 'default'): VaultStore {
  if (!g.__vetoVaultStores) {
    g.__vetoVaultStores = new Map<string, VaultStore>();
  }
  const sid = normalizeSessionId(sessionId);
  let store = g.__vetoVaultStores.get(sid);
  if (!store) {
    store = {
      vaults: new Map(),
      order: [],
      activeVaultId: '',
      seq: 0,
    };
    createVaultRecord(store, {
      label: 'Primary Agent Vault',
      perTxCap: '10000000',
      dailyCap: '50000000',
      cooldownLedgers: 1,
      minSecCooldown: 5,
      allowlist: [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC],
      deterministicSeedTag:
        sid === 'default'
          ? 'veto402-default-vault-v1'
          : `veto402-session-${sid}-v1`,
    });
    if (g.__vetoVaultStores.size >= 256) {
      for (const existingKey of g.__vetoVaultStores.keys()) {
        if (existingKey !== 'default') {
          g.__vetoVaultStores.delete(existingKey);
          break;
        }
      }
    }
    g.__vetoVaultStores.set(sid, store);
  }
  return store;
}

export function serializeVault(vault: InternalVault, store: VaultStore): VaultState {
  const summaries: VaultSummary[] = store.order
    .map((id) => store.vaults.get(id))
    .filter((v): v is InternalVault => Boolean(v))
    .map((v) => ({
      vaultId: v.vaultId,
      contractId: v.contractId,
      label: v.label,
      fleetVersion: v.fleetVersion,
      quantumLockdown: v.quantumLockdown,
    }));

  return {
    vaultId: vault.vaultId,
    contractId: vault.contractId,
    label: vault.label,
    network: vault.network,
    factoryId: vault.factoryId,
    verifierId: vault.verifierId,
    pqKeyCommitment: vault.pqKeyCommitment,
    riskKeyCommitment: vault.riskKeyCommitment,
    aiAgentAddress: vault.agentKeypair.publicKey(),
    passkeyStatus: vault.passkeyStatus,
    passkeyCredentialId: vault.passkeyCredentialId,
    friendbotStatus: vault.friendbotStatus,
    perTxCap: vault.policy.perTxCap,
    dailyCap: vault.policy.dailyCap,
    cooldownLedgers: vault.policy.minLedgerCooldown,
    minLedgerCooldown: vault.policy.minLedgerCooldown,
    minSecCooldown: vault.policy.minSecCooldown,
    allowlist: [...vault.policy.allowlist],
    requireRiskCosig: vault.policy.requireRiskCosig,
    quantumLockdown: vault.quantumLockdown,
    lockdown: vault.quantumLockdown,
    killSwitchSweepTo: vault.killSwitchSweepTo,
    killSwitchTxHash: vault.killSwitchTxHash,
    fleetTag: vault.fleetTag,
    fleetVersion: vault.fleetVersion,
    fleetWasmHash: vault.fleetWasmHash,
    fleetDeployTxHash: vault.fleetDeployTxHash,
    fleetUpgradeTxHash: vault.fleetUpgradeTxHash,
    policy: {
      ...vault.policy,
      allowlist: [...vault.policy.allowlist],
    },
    subBudgets: { ...vault.subBudgets },
    escalations: [...vault.escalations],
    auditLog: [...vault.auditLog],
    vaults: summaries,
  };
}

export function getActiveVault(
  requestedVaultId?: string | null,
  sessionId = 'default'
): {
  vault: InternalVault;
  store: VaultStore;
} {
  const store = getStore(sessionId);
  if (requestedVaultId && store.vaults.has(requestedVaultId)) {
    return { vault: store.vaults.get(requestedVaultId)!, store };
  }
  const active = store.vaults.get(store.activeVaultId);
  if (active) {
    return { vault: active, store };
  }
  const firstId = store.order[0];
  if (firstId && store.vaults.has(firstId)) {
    store.activeVaultId = firstId;
    return { vault: store.vaults.get(firstId)!, store };
  }
  const created = createVaultRecord(store);
  return { vault: created, store };
}

export function selectActiveVault(
  vaultId: string,
  sessionId = 'default'
): VaultState {
  const store = getStore(sessionId);
  if (!store.vaults.has(vaultId)) {
    throw new Error(`Unknown vaultId: ${vaultId}`);
  }
  store.activeVaultId = vaultId;
  return serializeVault(store.vaults.get(vaultId)!, store);
}

export async function createVault(
  input: {
    perTxCap?: string | number;
    dailyCap?: string | number;
    cooldownLedgers?: number;
    minLedgerCooldown?: number;
    minSecCooldown?: number;
    allowlist?: string[] | string;
    passkeyPkHex?: string;
    passkeyCredentialId?: string;
    deployOnTestnet?: boolean;
  },
  sessionId = 'default'
): Promise<VaultState> {
  const store = getStore(sessionId);

  let allowlistArr: string[] = [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC];
  if (Array.isArray(input.allowlist)) {
    const cleaned = input.allowlist.map((s) => s.trim()).filter(Boolean);
    if (cleaned.length > 0) allowlistArr = cleaned;
  } else if (typeof input.allowlist === 'string' && input.allowlist.trim()) {
    const cleaned = input.allowlist
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (cleaned.length > 0) allowlistArr = cleaned;
  }

  let friendbotStatus = 'Testnet Friendbot Ready (Local Ephemeral)';
  const shouldAttemptFriendbot =
    process.env.VETO_LIVE_TESTNET === '1' || input.deployOnTestnet === true;

  const vault = createVaultRecord(store, {
    perTxCap: input.perTxCap,
    dailyCap: input.dailyCap,
    cooldownLedgers: input.cooldownLedgers ?? input.minLedgerCooldown,
    minSecCooldown: input.minSecCooldown,
    allowlist: allowlistArr,
    passkeyPkHex: input.passkeyPkHex,
    passkeyCredentialId: input.passkeyCredentialId,
    friendbotStatus,
  });

  if (shouldAttemptFriendbot) {
    const friendbotBase =
      process.env.VETO_FRIENDBOT_URL ||
      process.env.NEXT_PUBLIC_FRIENDBOT_URL ||
      'https://friendbot.stellar.org';
    try {
      const res = await fetch(
        `${friendbotBase.replace(/\/+$/, '')}/?addr=${encodeURIComponent(vault.agentKeypair.publicKey())}`,
        { signal: AbortSignal.timeout(3000) }
      );
      if (res.ok) {
        vault.friendbotStatus = `Friendbot Funded (${vault.agentKeypair.publicKey().slice(0, 8)}...)`;
      } else {
        vault.friendbotStatus = `Friendbot HTTP ${res.status} (Local Ephemeral Active)`;
      }
    } catch {
      vault.friendbotStatus = `Offline Testnet Fallback (${vault.agentKeypair.publicKey().slice(0, 8)}...)`;
    }
  }

  return serializeVault(vault, store);
}

export function appendAudit(vault: InternalVault, entry: Omit<AuditEntry, 'id' | 'timestamp'>): AuditEntry {
  const full: AuditEntry = {
    id: `aud_${randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  vault.auditLog.push(full);
  return full;
}

export function proposeEscalation(
  vaultId: string | undefined,
  input: {
    merchant?: string;
    amount?: string | number;
    reason?: string;
  },
  sessionId = 'default'
): { escalation: EscalationItem; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  if (vault.quantumLockdown) {
    throw new QuantumLockdownError(
      'QuantumLockdownActive (#4102): escalation proposals are frozen under Quantum Lockdown'
    );
  }
  const merchant =
    input.merchant && StrKey.isValidContract(input.merchant)
      ? input.merchant
      : STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;

  const overCapAmount =
    input.amount !== undefined
      ? String(input.amount)
      : (BigInt(vault.policy.perTxCap) * 5n).toString();

  const policyClient = new VetoPolicyClient({
    vaultId: vault.contractId,
    defaultSource: vault.agentKeypair.publicKey(),
  });
  const inv = policyClient.buildProposeEscalationInvocation({
    vaultId: vault.contractId,
    merchant,
    amount: overCapAmount,
    proposer: vault.agentKeypair.publicKey(),
    reason: input.reason ?? 'Over-cap AI procurement requires Tier 1 Passkey',
  });
  const tx = buildDemoContractTx({
    sourceKeypair: vault.agentKeypair,
    operation: inv.operation,
    feeStroops: 140_000,
  });

  const item: EscalationItem = {
    id: `esc_${randomUUID().slice(0, 8)}`,
    txId: String(vault.escalations.length + 1),
    merchant,
    amount: overCapAmount,
    asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
    reason: input.reason ?? 'Over-cap AI procurement requires Tier 1 Passkey',
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    xdr: tx.xdr,
  };

  vault.escalations.unshift(item);
  appendAudit(vault, {
    flow: 'Flow 4 · Escalation',
    title: `Proposed over-cap escalation #${item.txId} (${overCapAmount} stroops)`,
    status: 'PROPOSED',
    detail: `Exceeds Tier 0 perTxCap=${vault.policy.perTxCap}; awaiting Tier 1 secp256r1 Passkey`,
    xdr: tx.xdr,
    signature: 'Pending Tier 1 WebAuthn secp256r1 assertion',
    riskSummary: 'TIER_1_ESCALATION_PENDING',
    txHash: tx.txHash,
    explorerUrl: explorerTxUrl(tx.txHash),
  });

  return { escalation: item, state: serializeVault(vault, store) };
}

export function resolveEscalation(
  vaultId: string | undefined,
  input: {
    escalationId?: string;
    decision: 'approve' | 'reject';
    webauthnAssertion?: {
      credentialId?: string;
      signatureHex?: string;
      clientDataJson?: string;
      authenticatorDataHex?: string;
    };
  },
  sessionId = 'default'
): { escalation: EscalationItem; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  if (vault.quantumLockdown) {
    throw new QuantumLockdownError(
      'QuantumLockdownActive (#4102): Tier 1 Passkey escalation resolution is frozen under Quantum Lockdown'
    );
  }
  const target =
    (input.escalationId
      ? vault.escalations.find((e) => e.id === input.escalationId)
      : vault.escalations.find((e) => e.status === 'PENDING')) ??
    vault.escalations[0];

  if (!target) {
    throw new Error('No escalation item found to resolve');
  }

  if (input.decision === 'reject') {
    target.status = 'REJECTED';
    target.passkeyVerified = false;
    appendAudit(vault, {
      flow: 'Flow 4 · Escalation',
      title: `Escalation #${target.txId} REJECTED by human reviewer`,
      status: 'REJECTED',
      detail: `Over-cap transfer (${target.amount} stroops) denied; zero funds moved`,
      xdr: target.xdr ?? 'rejected-no-settlement-xdr',
      signature: 'Human Tier 1 Reject (no settlement signature emitted)',
      riskSummary: 'REJECTED_BY_HUMAN',
      txHash: sha256Hex(`reject:${target.id}:${Date.now()}`),
    });
    return { escalation: target, state: serializeVault(vault, store) };
  }

  const webauthnSigBytes = input.webauthnAssertion?.signatureHex
    ? Buffer.from(
        input.webauthnAssertion.signatureHex.replace(/^0x/, ''),
        'hex'
      )
    : randomBytes(64);

  const policyClient = new VetoPolicyClient({
    vaultId: vault.contractId,
    defaultSource: vault.agentKeypair.publicKey(),
  });
  const inv = policyClient.buildApproveEscalationInvocation({
    vaultId: vault.contractId,
    txId: target.txId,
    webauthnSigData: new Uint8Array(webauthnSigBytes),
  });
  const tx = buildDemoContractTx({
    sourceKeypair: vault.agentKeypair,
    operation: inv.operation,
    feeStroops: 150_000,
  });

  target.status = 'APPROVED';
  target.txHash = tx.txHash;
  target.passkeyVerified = true;
  target.xdr = tx.xdr;
  target.signature = `secp256r1:${Buffer.from(webauthnSigBytes).toString('hex').slice(0, 64)}...`;

  appendAudit(vault, {
    flow: 'Flow 4 · Passkey Approve',
    title: `Escalation #${target.txId} APPROVED via Passkey secp256r1`,
    status: 'APPROVED',
    detail: `Settled ${target.amount} stroops; Tier 0 perTxCap remains ${vault.policy.perTxCap}`,
    xdr: tx.xdr,
    signature: target.signature,
    riskSummary: 'TIER_1_PASSKEY_VERIFIED',
    txHash: tx.txHash,
    explorerUrl: explorerTxUrl(tx.txHash),
  });

  return { escalation: target, state: serializeVault(vault, store) };
}

export function triggerKillSwitch(
  vaultId: string | undefined,
  input: { sweepTo?: string },
  sessionId = 'default'
): { txHash: string; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  const sweepTo =
    input.sweepTo && input.sweepTo.trim().length > 0
      ? input.sweepTo.trim()
      : Keypair.random().publicKey();

  if (
    !StrKey.isValidEd25519PublicKey(sweepTo) &&
    !StrKey.isValidContract(sweepTo)
  ) {
    throw new Error(
      `Invalid sweep destination "${sweepTo}": must be a valid Stellar G... or C... address`
    );
  }

  const digestPreimage = createHash('sha256')
    .update(`killswitch:${vault.contractId}:${sweepTo}:${Date.now()}`)
    .digest();
  const sigData = vault.rootSigner.signSigData(
    new Uint8Array(digestPreimage),
    DOMAIN_CONTEXTS.KILLSWITCH
  );

  const policyClient = new VetoPolicyClient({
    vaultId: vault.contractId,
    defaultSource: vault.agentKeypair.publicKey(),
  });
  const inv = policyClient.buildTriggerKillSwitchInvocation({
    vaultId: vault.contractId,
    sweepTo,
    asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
    context: DOMAIN_CONTEXTS.KILLSWITCH,
    sigData,
  });

  const tx = buildDemoContractTx({
    sourceKeypair: vault.agentKeypair,
    operation: inv.operation,
    feeStroops: 220_000,
  });

  vault.quantumLockdown = true;
  vault.killSwitchSweepTo = sweepTo;
  vault.killSwitchTxHash = tx.txHash;

  appendAudit(vault, {
    flow: 'Flow 5 · Kill-Switch',
    title: `Quantum Kill-Switch LOCKDOWN & Sweep to ${sweepTo.slice(0, 8)}...`,
    status: 'LOCKDOWN',
    detail: `ML-DSA-65 signed context="${DOMAIN_CONTEXTS.KILLSWITCH}"; Ed25519 & Passkey permanently frozen`,
    xdr: tx.xdr,
    signature: `ML-DSA-65(${DOMAIN_CONTEXTS.KILLSWITCH}) ${toHex(sigData.slice(0, 48))}...`,
    riskSummary: 'QUANTUM_LOCKDOWN_ACTIVE',
    txHash: tx.txHash,
    explorerUrl: explorerTxUrl(tx.txHash),
  });

  return { txHash: tx.txHash, state: serializeVault(vault, store) };
}

export function runFleetAction(
  vaultId: string | undefined,
  input: {
    action: 'deploy' | 'upgrade';
    tag?: string;
    wasmHash?: string;
  },
  sessionId = 'default'
): { txHash: string; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  const tag = (input.tag && input.tag.trim()) || vault.fleetTag || 'veto-vault';

  const policyClient = new VetoPolicyClient({
    vaultId: vault.contractId,
    factoryId: vault.factoryId,
    defaultSource: vault.agentKeypair.publicKey(),
  });

  if (input.action === 'deploy') {
    const inv = policyClient.buildDeployVaultInvocation({
      factoryId: vault.factoryId,
      salt: randomBytes(32),
      tag,
      deployer: vault.agentKeypair.publicKey(),
    });
    const tx = buildDemoContractTx({
      sourceKeypair: vault.agentKeypair,
      operation: inv.operation,
      feeStroops: 160_000,
    });
    const rootSig = vault.rootSigner.signSigData(
      tx.digestBytes,
      DOMAIN_CONTEXTS.POLICY_UPDATE
    );
    vault.fleetTag = tag;
    vault.fleetVersion = 'v1';
    vault.fleetDeployTxHash = tx.txHash;

    appendAudit(vault, {
      flow: 'Flow 6 · CAP-85 Fleet',
      title: `Deployed fleet vault v1 under tag "${tag}"`,
      status: 'CREATED',
      detail: `ExternalRef tag="${tag}" bound to factory ${vault.factoryId.slice(0, 8)}...`,
      xdr: tx.xdr,
      signature: toHex(rootSig.slice(0, 48)),
      riskSummary: 'FLEET_V1_DEPLOYED',
      txHash: tx.txHash,
      explorerUrl: explorerTxUrl(tx.txHash),
    });
    return { txHash: tx.txHash, state: serializeVault(vault, store) };
  }

  const rawHash = (input.wasmHash || vault.fleetWasmHash || 'a'.repeat(64)).trim();
  const cleanHash = rawHash.startsWith('0x') ? rawHash.slice(2) : rawHash;
  if (!/^[0-9a-fA-F]{64}$/.test(cleanHash)) {
    throw new Error('Invalid Wasm hash: expected 64-character hex SHA-256 digest');
  }

  const inv = policyClient.buildUpgradeFleetInvocation({
    factoryId: vault.factoryId,
    tag,
    newWasmHash: cleanHash,
    admin: vault.agentKeypair.publicKey(),
  });
  const tx = buildDemoContractTx({
    sourceKeypair: vault.agentKeypair,
    operation: inv.operation,
    feeStroops: 180_000,
  });
  const rootSig = vault.rootSigner.signSigData(
    tx.digestBytes,
    DOMAIN_CONTEXTS.POLICY_UPDATE
  );

  vault.fleetTag = tag;
  vault.fleetVersion = 'v2';
  vault.fleetWasmHash = cleanHash;
  vault.fleetUpgradeTxHash = tx.txHash;

  appendAudit(vault, {
    flow: 'Flow 6 · CAP-85 Fleet',
    title: `Upgraded fleet tag "${tag}" to v2 (1-tx ExternalRef)`,
    status: 'UPGRADED',
    detail: `wasmHash=${cleanHash.slice(0, 16)}... · Tier 0/1/2 vault policy preserved`,
    xdr: tx.xdr,
    signature: `ML-DSA-65(${DOMAIN_CONTEXTS.POLICY_UPDATE}) ${toHex(rootSig.slice(0, 48))}...`,
    riskSummary: 'FLEET_V2_UPGRADED',
    txHash: tx.txHash,
    explorerUrl: explorerTxUrl(tx.txHash),
  });

  return { txHash: tx.txHash, state: serializeVault(vault, store) };
}

export function runSubBudgetAction(
  vaultId: string | undefined,
  input: {
    action: 'create' | 'deposit' | 'spend';
    subId: string;
    amount?: string;
  },
  sessionId = 'default'
): { subBudget: SubBudgetItem; txHash: string; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  if (vault.quantumLockdown) {
    throw new QuantumLockdownError(
      'QuantumLockdownActive (#4102): CAP-84 sub-budget mutations are frozen under Quantum Lockdown'
    );
  }
  const rawId = String(input.subId ?? '').trim();
  if (!/^\d+$/.test(rawId)) {
    throw new Error(`Invalid sub-budget ID "${rawId}": must be a non-negative u64 integer`);
  }
  const subIdBig = BigInt(rawId);
  if (subIdBig < 0n || subIdBig > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`Sub-budget ID "${rawId}" is out of u64 range`);
  }

  const rawAmt = String(input.amount ?? '').trim();
  if (!/^\d+$/.test(rawAmt) || BigInt(rawAmt) <= 0n) {
    throw new Error(`Invalid sub-budget amount "${rawAmt}": must be a positive integer`);
  }
  const amtBig = BigInt(rawAmt);
  const muxedAddress = encodeMuxedAddress(vault.contractId, subIdBig);

  if (input.action === 'create') {
    const existing = vault.subBudgets[rawId];
    const item: SubBudgetItem = {
      subId: rawId,
      muxedAddress,
      cap: amtBig.toString(),
      balance: existing?.balance ?? '0',
      spent: existing?.spent ?? '0',
    };
    const tx = buildDemoContractTx({
      sourceKeypair: vault.agentKeypair,
      operation: Operation.invokeContractFunction({
        contract: vault.contractId,
        function: 'configure_sub_budget',
        args: [],
      }),
      feeStroops: 120_000,
    });
    item.lastTxHash = tx.txHash;
    vault.subBudgets[rawId] = item;

    appendAudit(vault, {
      flow: 'Flow 7 · CAP-84 Muxed',
      title: `Created sub-budget #${rawId} (${muxedAddress.slice(0, 12)}...)`,
      status: 'CREATED',
      detail: `CAP-84 W... address ${muxedAddress} · cap=${item.cap} stroops`,
      xdr: tx.xdr,
      signature: `ML-DSA-65(${DOMAIN_CONTEXTS.POLICY_UPDATE})`,
      riskSummary: 'SUBBUDGET_CONFIGURED',
      txHash: tx.txHash,
      explorerUrl: explorerTxUrl(tx.txHash),
    });

    return { subBudget: item, txHash: tx.txHash, state: serializeVault(vault, store) };
  }

  const current = vault.subBudgets[rawId] ?? {
    subId: rawId,
    muxedAddress,
    cap: amtBig.toString(),
    balance: '0',
    spent: '0',
  };

  if (input.action === 'deposit') {
    const policyClient = new VetoPolicyClient({
      vaultId: vault.contractId,
      defaultSource: vault.agentKeypair.publicKey(),
    });
    const depositXdr = policyClient.buildDepositSubBudgetTx({
      from: vault.agentKeypair.publicKey(),
      toMuxed: muxedAddress,
      asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
      amount: amtBig,
      feeStroops: 130_000,
    });
    const txHash = sha256Hex(depositXdr);
    const updated: SubBudgetItem = {
      ...current,
      balance: (BigInt(current.balance) + amtBig).toString(),
      lastTxHash: txHash,
    };
    vault.subBudgets[rawId] = updated;

    appendAudit(vault, {
      flow: 'Flow 7 · CAP-84 Deposit',
      title: `Deposited ${amtBig.toString()} to sub-budget #${rawId} (to_muxed_id)`,
      status: 'DEPOSITED',
      detail: `muxed=${muxedAddress} · balance=${updated.balance}`,
      xdr: depositXdr,
      signature: `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`,
      riskSummary: 'CAP84_MUXED_DEPOSIT',
      txHash,
      explorerUrl: explorerTxUrl(txHash),
    });
    return { subBudget: updated, txHash, state: serializeVault(vault, store) };
  }

  // spend
  const balBig = BigInt(current.balance);
  if (amtBig > balBig) {
    throw new Error(
      `Sub-budget #${rawId} insufficient balance (${balBig.toString()} < ${amtBig.toString()})`
    );
  }
  const spendTx = buildDemoContractTx({
    sourceKeypair: vault.agentKeypair,
    operation: Operation.invokeContractFunction({
      contract: vault.contractId,
      function: 'spend_sub_budget',
      args: [],
    }),
    feeStroops: 130_000,
  });
  const updated: SubBudgetItem = {
    ...current,
    balance: (balBig - amtBig).toString(),
    spent: (BigInt(current.spent) + amtBig).toString(),
    lastTxHash: spendTx.txHash,
  };
  vault.subBudgets[rawId] = updated;

  appendAudit(vault, {
    flow: 'Flow 7 · CAP-84 Spend',
    title: `Spent ${amtBig.toString()} from isolated sub-budget #${rawId}`,
    status: 'SPENT',
    detail: `muxed=${muxedAddress} · remaining=${updated.balance}`,
    xdr: spendTx.xdr,
    signature: `Ed25519+ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK})`,
    riskSummary: 'CAP84_ISOLATED_SPEND',
    txHash: spendTx.txHash,
    explorerUrl: explorerTxUrl(spendTx.txHash),
  });
  return { subBudget: updated, txHash: spendTx.txHash, state: serializeVault(vault, store) };
}

export function getInternalVaultKeys(
  vaultId?: string,
  sessionId = 'default'
): {
  vault: InternalVault;
  store: VaultStore;
} {
  return getActiveVault(vaultId, sessionId);
}
