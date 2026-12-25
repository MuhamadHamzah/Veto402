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
  STELLAR_IDENTIFIERS,
  TESTNET_FACTORY_ID,
  TESTNET_VERIFIER_ID,
  TESTNET_WASM_HASHES,
  VetoPolicyClient,
  encodeMuxedAddress,
  openTestnetVault,
  usesDevicePasskey,
  type TestnetVault,
} from '@veto402/sdk';
import type { NextRequest, NextResponse } from 'next/server';
import { formatXlm, shortAddress } from '../format';
import { DEMO_MERCHANT, liveTestnetEnabled } from './testnet';
import type {
  AuditEntry,
  EscalationItem,
  SubBudgetItem,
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

export interface InternalVault extends TestnetVault {
  vaultId: string;
  liveOnTestnet: boolean;
  /** When the state below was last rebuilt from the ledger. */
  syncedAt?: number;
  /** How to recreate a user-made vault; unset for the session's default vault. */
  spec?: VaultSpec;
  label: string;
  network: string;
  pqKeyCommitment: string;
  riskKeyCommitment: string;
  passkeyStatus: string;
  passkeyCredentialId?: string;
  friendbotStatus: string;
  quantumLockdown: boolean;
  killSwitchSweepTo?: string;
  killSwitchTxHash?: string;
  fleetTag: string;
  fleetVersion: 'v1' | 'v2';
  fleetWasmHash: string;
  fleetFactoryId?: string;
  fleetVaultIds?: string[];
  fleetDeployTxHash?: string;
  fleetUpgradeTxHash?: string;
  subBudgets: Record<string, SubBudgetItem>;
  escalations: EscalationItem[];
  auditLog: AuditEntry[];
}

/** Compact recipe for a user-made vault. The keys are derived from the session and `n`. */
interface VaultSpec {
  /** Random part of the key seed. */
  n: string;
  /** Number shown in the vault's label. */
  i: number;
  p: string;
  d: string;
  l: number;
  s: number;
  /** Allowlist, omitted when it is the default one. */
  a?: string[];
  /** Device passkey: public key and credential id, base64url. */
  k?: string;
  c?: string;
}

const VAULTS_COOKIE = 'veto_vaults';
/** Browsers cap a cookie at 4 KB, which fits about this many vaults. */
const MAX_REMEMBERED_VAULTS = 8;

export interface VaultStore {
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
  const sessionId = normalizeSessionId(headerVal || cookieVal || 'default');
  restoreVaults(sessionId, req.cookies.get(VAULTS_COOKIE)?.value);
  return sessionId;
}

/**
 * Recreates the vaults this browser made earlier. Their funds and rules live on-chain; the
 * cookie only remembers which vaults to look for, so another server can pick them up.
 */
export function restoreVaults(sessionId: string, cookie?: string): void {
  if (!cookie || sessionId === 'default') return;
  let saved: { sid?: string; active?: string; vaults?: VaultSpec[] };
  try {
    saved = JSON.parse(Buffer.from(cookie, 'base64url').toString('utf8'));
  } catch {
    return;
  }
  if (saved.sid !== sessionId || !Array.isArray(saved.vaults)) return;
  const store = getStore(sessionId);
  let active = store.order[0]!;
  for (const spec of saved.vaults.slice(0, MAX_REMEMBERED_VAULTS)) {
    let vault = [...store.vaults.values()].find((v) => v.spec?.n === spec.n);
    try {
      vault ??= createVaultRecord(store, vaultSeed(sessionId, spec.n), spec);
    } catch {
      continue; // A damaged entry must not lock the visitor out of the other vaults.
    }
    if (spec.n === saved.active) active = vault.contractId;
  }
  store.activeVaultId = active;
}

/** Stores the session's vault list in the browser. */
export function rememberVaults(
  req: NextRequest,
  res: NextResponse,
  sessionId: string
): NextResponse {
  if (sessionId === 'default') return res;
  const store = getStore(sessionId);
  const specs = store.order.flatMap((id) => store.vaults.get(id)?.spec ?? []);
  const value = Buffer.from(
    JSON.stringify({
      sid: sessionId,
      active: store.vaults.get(store.activeVaultId)?.spec?.n,
      vaults: specs.slice(-MAX_REMEMBERED_VAULTS),
    })
  ).toString('base64url');
  res.cookies.set(VAULTS_COOKIE, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: req.nextUrl.protocol === 'https:',
    maxAge: 30 * 24 * 60 * 60,
  });
  return res;
}

function vaultSeed(sessionId: string, nonce: string): string {
  return `veto402-vault-${sessionId}-${nonce}`;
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
  return TESTNET_FACTORY_ID;
}

function defaultVerifierId(): string {
  const envId = process.env.NEXT_PUBLIC_VETO_MLDSA_VERIFIER_ID;
  if (envId && StrKey.isValidContract(envId)) {
    return envId;
  }
  return TESTNET_VERIFIER_ID;
}

export function explorerTxUrl(txHash: string): string {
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

function defaultAllowlist(): string[] {
  return [STELLAR_IDENTIFIERS.TESTNET_USDC_SAC, DEMO_MERCHANT];
}

function createVaultRecord(
  store: VaultStore,
  seed: string,
  spec?: VaultSpec
): InternalVault {
  store.seq = Math.max(store.seq + 1, spec?.i ?? 0);
  const factoryId = defaultFactoryId();
  const verifierId = defaultVerifierId();
  const keys = openTestnetVault({
    seed,
    factoryId,
    verifierId,
    passkeyPkHex: spec?.k ? Buffer.from(spec.k, 'base64url').toString('hex') : undefined,
    policy: {
      allowlist: spec?.a ?? defaultAllowlist(),
      ...(spec && {
        perTxCap: spec.p,
        dailyCap: spec.d,
        minLedgerCooldown: spec.l,
        minSecCooldown: spec.s,
      }),
    },
  });
  const { contractId, salt, agentKeypair, rootSigner, riskSigner } = keys;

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
    ...keys,
    vaultId: contractId,
    liveOnTestnet: false,
    spec,
    label: spec ? `Vault #${spec.i}` : 'Primary Agent Vault',
    network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    pqKeyCommitment: toHex(rootSigner.getCommitment()),
    riskKeyCommitment: toHex(riskSigner.getCommitment()),
    passkeyStatus: usesDevicePasskey(keys)
      ? 'Device passkey registered'
      : 'Demo approval key (no device passkey)',
    passkeyCredentialId: spec?.c,
    friendbotStatus: liveTestnetEnabled()
      ? 'Waiting for Testnet Friendbot'
      : 'Local simulation (Testnet disabled)',
    quantumLockdown: false,
    fleetTag: 'veto-vault',
    fleetVersion: 'v1',
    fleetWasmHash: TESTNET_WASM_HASHES.VAULT_V2,
    subBudgets: {},
    escalations: [],
    auditLog: [
      {
        id: `aud_${randomUUID().slice(0, 8)}`,
        timestamp: new Date().toISOString(),
        flow: 'Vault',
        title: liveTestnetEnabled() ? 'Vault is being created' : 'Vault created (simulated)',
        status: 'CREATED',
        detail: `Up to ${formatXlm(keys.policy.perTxCap)} per payment · ${formatXlm(keys.policy.dailyCap)} per day`,
        xdr: deployTx.xdr,
        signature: toHex(rootSig.slice(0, 96)),
        riskSummary: 'SAFE (Vault Genesis · Tier 0/1/2 Bound)',
        txHash: deployTx.txHash,
        simulated: true,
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
    createVaultRecord(
      store,
      sid === 'default' ? 'veto402-default-vault-v1' : `veto402-session-${sid}-v1`
    );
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
    liveOnTestnet: vault.liveOnTestnet,
    fleetTag: vault.fleetTag,
    fleetVersion: vault.fleetVersion,
    fleetWasmHash: vault.fleetWasmHash,
    fleetFactoryId: vault.fleetFactoryId,
    fleetVaultIds: vault.fleetVaultIds,
    devicePasskey: usesDevicePasskey(vault),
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
  // Never answer for a different vault than the one asked about.
  const id = requestedVaultId || store.activeVaultId;
  const vault = store.vaults.get(id);
  if (!vault) throw new Error(`Unknown vault: ${id}. It does not belong to this session.`);
  return { vault, store };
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
  },
  sessionId = 'default'
): Promise<VaultState> {
  const store = getStore(sessionId);

  let allowlistArr: string[] = defaultAllowlist();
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

  const passkey = Buffer.from((input.passkeyPkHex ?? '').replace(/^0x/, ''), 'hex');
  const nonce = randomBytes(12).toString('base64url');
  const vault = createVaultRecord(store, vaultSeed(normalizeSessionId(sessionId), nonce), {
    n: nonce,
    i: store.seq + 1,
    p: String(input.perTxCap ?? '10000000'),
    d: String(input.dailyCap ?? '50000000'),
    l: input.cooldownLedgers ?? input.minLedgerCooldown ?? 1,
    s: input.minSecCooldown ?? 5,
    a: allowlistArr.join() === defaultAllowlist().join() ? undefined : allowlistArr,
    k: passkey.length === 65 ? passkey.toString('base64url') : undefined,
    c: input.passkeyCredentialId,
  });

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
    flow: 'Escalation',
    title: `Asked a human to approve ${formatXlm(overCapAmount)}`,
    status: 'PROPOSED',
    detail: `Above the ${formatXlm(vault.policy.perTxCap)} limit per payment, so it needs a passkey`,
    xdr: tx.xdr,
    signature: 'Pending Tier 1 WebAuthn secp256r1 assertion',
    riskSummary: 'TIER_1_ESCALATION_PENDING',
    txHash: tx.txHash,
    simulated: true,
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
      flow: 'Escalation',
      title: `Request #${target.txId} rejected, nothing paid`,
      status: 'REJECTED',
      detail: `${formatXlm(target.amount)} was not paid`,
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
    flow: 'Escalation',
    title: `Request #${target.txId} approved and paid`,
    status: 'APPROVED',
    detail: `Paid ${formatXlm(target.amount)} once. The limit per payment stays ${formatXlm(vault.policy.perTxCap)}`,
    xdr: tx.xdr,
    signature: target.signature,
    riskSummary: 'TIER_1_PASSKEY_VERIFIED',
    txHash: tx.txHash,
    simulated: true,
  });

  return { escalation: target, state: serializeVault(vault, store) };
}

export function parseSweepDestination(raw?: string): string {
  const sweepTo = raw?.trim() || Keypair.random().publicKey();

  if (
    !StrKey.isValidEd25519PublicKey(sweepTo) &&
    !StrKey.isValidContract(sweepTo)
  ) {
    throw new Error(
      `Invalid sweep destination "${sweepTo}": must be a valid Stellar G... or C... address`
    );
  }
  return sweepTo;
}

export function triggerKillSwitch(
  vaultId: string | undefined,
  input: { sweepTo?: string },
  sessionId = 'default'
): { txHash: string; state: VaultState } {
  const { vault, store } = getActiveVault(vaultId, sessionId);
  const sweepTo = parseSweepDestination(input.sweepTo);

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
    flow: 'Kill switch',
    title: `Vault in permanent lockdown, funds swept to ${shortAddress(sweepTo)}`,
    status: 'LOCKDOWN',
    detail: `ML-DSA-65 signed context="${DOMAIN_CONTEXTS.KILLSWITCH}"; Ed25519 & Passkey permanently frozen`,
    xdr: tx.xdr,
    signature: `ML-DSA-65(${DOMAIN_CONTEXTS.KILLSWITCH}) ${toHex(sigData.slice(0, 48))}...`,
    riskSummary: 'QUANTUM_LOCKDOWN_ACTIVE',
    txHash: tx.txHash,
    simulated: true,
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
      flow: 'Fleet',
      title: `Fleet "${tag}": v1 vault deployed`,
      status: 'CREATED',
      detail: `ExternalRef tag="${tag}" bound to factory ${vault.factoryId.slice(0, 8)}...`,
      xdr: tx.xdr,
      signature: toHex(rootSig.slice(0, 48)),
      riskSummary: 'FLEET_V1_DEPLOYED',
      txHash: tx.txHash,
      simulated: true,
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
    flow: 'Fleet',
    title: `Fleet "${tag}" upgraded to v2`,
    status: 'UPGRADED',
    detail: `wasmHash=${cleanHash.slice(0, 16)}... · Tier 0/1/2 vault policy preserved`,
    xdr: tx.xdr,
    signature: `ML-DSA-65(${DOMAIN_CONTEXTS.POLICY_UPDATE}) ${toHex(rootSig.slice(0, 48))}...`,
    riskSummary: 'FLEET_V2_UPGRADED',
    txHash: tx.txHash,
    simulated: true,
  });

  return { txHash: tx.txHash, state: serializeVault(vault, store) };
}

export function parseSubBudgetInput(input: { subId: string; amount?: string }): {
  subId: string;
  amount: string;
} {
  const subId = String(input.subId ?? '').trim();
  if (!/^\d+$/.test(subId)) {
    throw new Error(`Invalid sub-budget ID "${subId}": must be a non-negative u64 integer`);
  }
  if (BigInt(subId) > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`Sub-budget ID "${subId}" is out of u64 range`);
  }
  const amount = String(input.amount ?? '').trim();
  if (!/^\d+$/.test(amount) || BigInt(amount) <= 0n) {
    throw new Error(`Invalid sub-budget amount "${amount}": must be a positive integer`);
  }
  return { subId: BigInt(subId).toString(), amount: BigInt(amount).toString() };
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
  const { subId: rawId, amount } = parseSubBudgetInput(input);
  const subIdBig = BigInt(rawId);
  const amtBig = BigInt(amount);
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
      flow: 'Sub-budget',
      title: `Sub-budget ${rawId} limited to ${formatXlm(item.cap)}`,
      status: 'CREATED',
      detail: `CAP-84 W... address ${muxedAddress} · cap=${item.cap} stroops`,
      xdr: tx.xdr,
      signature: `ML-DSA-65(${DOMAIN_CONTEXTS.POLICY_UPDATE})`,
      riskSummary: 'SUBBUDGET_CONFIGURED',
      txHash: tx.txHash,
      simulated: true,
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
      flow: 'Sub-budget',
      title: `Deposited ${formatXlm(amtBig)} into sub-budget ${rawId}`,
      status: 'DEPOSITED',
      detail: `muxed=${muxedAddress} · balance=${updated.balance}`,
      xdr: depositXdr,
      signature: `Ed25519(${vault.agentKeypair.publicKey().slice(0, 8)}...)`,
      riskSummary: 'CAP84_MUXED_DEPOSIT',
      txHash,
      simulated: true,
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
    flow: 'Sub-budget',
    title: `Sub-budget ${rawId} paid ${formatXlm(amtBig)}`,
    status: 'SPENT',
    detail: `muxed=${muxedAddress} · remaining=${updated.balance}`,
    xdr: spendTx.xdr,
    signature: `Ed25519+ML-DSA-44(${DOMAIN_CONTEXTS.RISK_OK})`,
    riskSummary: 'CAP84_ISOLATED_SPEND',
    txHash: spendTx.txHash,
    simulated: true,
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
