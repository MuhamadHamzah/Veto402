import 'server-only';
import {
  XLM_SAC,
  deriveFleet,
  encodeMuxedAddress,
  readAgentHistory,
  readEscalations,
  readSubBudgets,
  readTestnetVault,
  type TestnetOperation,
} from '@veto402/sdk';
import { formatXlm, shortAddress } from '../format';
import type { AuditEntry } from '../types';
import { liveTestnetEnabled } from './testnet';
import { explorerTxUrl, type InternalVault } from './vault-store';

const MAX_AGE_MS = 4000;
const MAX_ESCALATIONS = 20;

type Description = Pick<AuditEntry, 'flow' | 'title' | 'status'>;

/** Plain-language description of a contract call, or null for internal setup steps. */
export function describeCall(
  vault: InternalVault,
  call: Pick<TestnetOperation, 'fn' | 'args' | 'contract' | 'successful'>
): Description | null {
  const [a, b, c, d] = call.args.map(String);
  if (call.fn === 'transfer') {
    if (call.contract !== XLM_SAC || a !== vault.contractId) return null;
    return call.successful
      ? { flow: 'Payment', title: `Paid ${formatXlm(c!)} to ${shortAddress(b!)}`, status: 'SETTLED' }
      : {
          flow: 'Payment',
          title: 'Vault rejected a payment on-chain',
          status: 'REJECTED',
        };
  }
  // Failed deploys are retried automatically, so they are noise in the log.
  if (!call.successful) return null;
  switch (call.fn) {
    case 'deploy_and_init_vault':
      return call.contract === vault.factoryId
        ? { flow: 'Vault', title: 'Vault created on Stellar Testnet', status: 'CREATED' }
        : { flow: 'Fleet', title: `Fleet "${c}": v1 vault deployed`, status: 'CREATED' };
    case 'upgrade_fleet':
      return { flow: 'Fleet', title: `Fleet "${b}" upgraded to v2`, status: 'UPGRADED' };
    case 'propose_escalation':
      return {
        flow: 'Escalation',
        title: `Asked a human to approve ${formatXlm(d!)}`,
        status: 'PROPOSED',
      };
    case 'approve_escalation':
      return { flow: 'Escalation', title: `Request #${a} approved and paid`, status: 'APPROVED' };
    case 'cancel_escalation':
      return { flow: 'Escalation', title: `Request #${a} rejected, nothing paid`, status: 'REJECTED' };
    case 'configure_sub_budget':
      return { flow: 'Sub-budget', title: `Sub-budget ${a} limited to ${formatXlm(d!)}`, status: 'CREATED' };
    case 'deposit_sub_budget':
      return { flow: 'Sub-budget', title: `Deposited ${formatXlm(d!)} into a sub-budget`, status: 'DEPOSITED' };
    case 'spend_sub_budget':
      return { flow: 'Sub-budget', title: `Sub-budget ${a} paid ${formatXlm(d!)}`, status: 'SPENT' };
    case 'trigger_kill_switch':
      return {
        flow: 'Kill switch',
        title: `Vault in permanent lockdown, funds swept to ${shortAddress(a!)}`,
        status: 'LOCKDOWN',
      };
    default:
      return null;
  }
}

function mergeHistory(vault: InternalVault, history: TestnetOperation[]): string[] {
  const known = new Set(vault.auditLog.map((entry) => entry.txHash));
  const subIds = new Set(Object.keys(vault.subBudgets));
  for (const op of history) {
    const described = describeCall(vault, op);
    if (!described) continue;
    if (op.fn === 'configure_sub_budget') subIds.add(String(op.args[0]));
    if (op.fn === 'trigger_kill_switch') vault.killSwitchTxHash = op.txHash;
    if (described.flow === 'Fleet') {
      const upgraded = op.fn === 'upgrade_fleet';
      const tag = String(op.args[upgraded ? 1 : 2]);
      const fleet = deriveFleet(vault, tag);
      vault.fleetTag = tag;
      vault.fleetFactoryId = fleet.factoryId;
      vault.fleetVaultIds = fleet.vaultIds;
      vault.fleetVersion = upgraded ? 'v2' : 'v1';
      if (upgraded) vault.fleetUpgradeTxHash = op.txHash;
      else {
        vault.fleetDeployTxHash = op.txHash;
        vault.fleetUpgradeTxHash = undefined;
      }
    }
    if (known.has(op.txHash)) continue;
    vault.auditLog.push({
      ...described,
      id: `tx_${op.txHash.slice(0, 12)}`,
      timestamp: op.createdAt,
      detail: `Read from Stellar Testnet · ${op.fn}`,
      xdr: op.xdr || 'Open the transaction on the explorer',
      signature: 'Included in the transaction envelope above',
      riskSummary: 'Not stored on-chain',
      txHash: op.txHash,
      explorerUrl: explorerTxUrl(op.txHash),
    });
  }
  // The local "waiting to deploy" placeholder is obsolete once the real deployment is listed.
  if (vault.auditLog.some((e) => e.flow === 'Vault' && !e.simulated)) {
    vault.auditLog = vault.auditLog.filter((e) => !(e.flow === 'Vault' && e.simulated));
  }
  vault.auditLog.sort((x, y) => Date.parse(x.timestamp) - Date.parse(y.timestamp));
  return [...subIds];
}

/**
 * Rebuilds a vault from the ledger. Server memory is only a cache: on serverless hosting any
 * instance may answer the next request, so the chain is the source of truth.
 */
export async function syncVault(vault: InternalVault): Promise<void> {
  if (!liveTestnetEnabled()) return;
  if (vault.syncedAt && Date.now() - vault.syncedAt < MAX_AGE_MS) return;

  const snapshot = await readTestnetVault(vault.contractId);
  if (!snapshot) return;
  vault.liveOnTestnet = true;
  vault.policy = snapshot.policy;
  vault.quantumLockdown = snapshot.quantumLockdown;
  vault.killSwitchSweepTo = snapshot.sweepTarget;
  vault.friendbotStatus = `Funded by Friendbot (${shortAddress(snapshot.agentAddress)})`;

  const newest = snapshot.nextEscalationId - 1;
  const escalationIds = Array.from(
    { length: Math.min(newest, MAX_ESCALATIONS) },
    (_, i) => newest - i
  );
  const [subBudgets, escalations] = await Promise.all([
    // History only adds detail, so a Horizon outage must not block the vault itself.
    readAgentHistory(snapshot.agentAddress)
      .catch(() => [])
      .then((history) => readSubBudgets(vault.contractId, mergeHistory(vault, history))),
    readEscalations(vault.contractId, escalationIds),
  ]);
  for (const sub of subBudgets) {
    vault.subBudgets[sub.subId] = {
      ...vault.subBudgets[sub.subId],
      subId: sub.subId,
      muxedAddress: encodeMuxedAddress(vault.contractId, BigInt(sub.subId)),
      cap: sub.cap,
      balance: (BigInt(sub.deposited) - BigInt(sub.spent)).toString(),
      spent: sub.spent,
    };
  }
  vault.escalations = escalations
    .sort((x, y) => Number(y.id) - Number(x.id))
    .map((item) => ({
      createdAt: new Date().toISOString(),
      ...vault.escalations.find((known) => known.txId === item.id),
      ...item,
      id: `esc_${item.id}`,
      txId: item.id,
    }));
  vault.syncedAt = Date.now();
}

/** For page loads and reads: show the last known state if Testnet is slow or unreachable. */
export async function trySyncVault(vault: InternalVault, timeoutMs = 4000): Promise<void> {
  await Promise.race([
    syncVault(vault).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
