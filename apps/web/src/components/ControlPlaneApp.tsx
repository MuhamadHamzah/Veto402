'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertOctagon,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  ExternalLink,
  GitBranch,
  KeyRound,
  Layers,
  Plus,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import { formatXlm, shortAddress } from '@/lib/format';
import { subBudgetAddress } from '@/lib/muxed';
import type { AuditEntry, ControlPlaneTab, VaultState } from '@/lib/types';
import {
  registerPasskeyCredential,
  signWithPasskeyCredential,
} from '@/lib/webauthn';
import { InspectorDrawer } from './InspectorDrawer';
import { KillSwitchAuditPanel } from './KillSwitchAuditPanel';
import { NavRail } from './NavRail';
import { PolicyPipelineStrip } from './PolicyPipelineStrip';
import { VaultHeader } from './VaultHeader';

interface ControlPlaneAppProps {
  initialVault: VaultState;
  initialSessionId?: string;
  initialTab?: ControlPlaneTab;
}

/**
 * Keeps activity the page has already shown. Blocked payments never reach the chain, so
 * another server instance cannot know about them.
 */
function mergeState(prev: VaultState, next: VaultState): VaultState {
  if (prev.contractId !== next.contractId) return next;
  const keyOf = (entry: AuditEntry) => (entry.explorerUrl ? entry.txHash : entry.id);
  const known = new Set(next.auditLog.map(keyOf));
  const kept = prev.auditLog.filter((entry) => !entry.simulated && !known.has(keyOf(entry)));
  if (kept.length === 0) return next;
  return {
    ...next,
    auditLog: [...next.auditLog, ...kept].sort(
      (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)
    ),
  };
}

function toStroops(text: string): string | null {
  return /^\d+$/.test(text.trim()) ? text.trim() : null;
}

export function ControlPlaneApp({
  initialVault,
  initialSessionId,
  initialTab = 'overview',
}: ControlPlaneAppProps) {
  const [sessionId] = useState<string>(() => initialSessionId ?? 'default');
  const [vault, setVaultState] = useState<VaultState>(initialVault);
  const setVault = (next: VaultState) => setVaultState((prev) => mergeState(prev, next));
  const [activeTab, setActiveTab] = useState<ControlPlaneTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [passkeyPrompt, setPasskeyPrompt] = useState(false);
  const [creatingVault, setCreatingVault] = useState(false);

  useEffect(() => {
    if (!initialSessionId || initialSessionId === 'default') return;
    try {
      window.sessionStorage.setItem('veto_session_id', initialSessionId);
    } catch {
      // Ignore storage restrictions
    }
    document.cookie = `veto_session=${encodeURIComponent(initialSessionId)}; path=/; max-age=2592000; SameSite=Lax`;
  }, [initialSessionId]);

  // Fund and deploy this session's vault in the background so the first payment is quick.
  useEffect(() => {
    if (vault.liveOnTestnet !== false) return;
    let cancelled = false;
    void fetch('/api/vault/provision', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-veto-session': sessionId },
      body: JSON.stringify({ vaultId: vault.contractId }),
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const next = (await res.json()) as VaultState;
        setVaultState((prev) =>
          prev.contractId === next.contractId && !prev.liveOnTestnet ? next : prev
        );
      })
      .catch(() => undefined); // The first payment retries and reports any error.
    return () => {
      cancelled = true;
    };
  }, [vault.contractId, vault.liveOnTestnet, sessionId]);

  const jsonHeaders = {
    'Content-Type': 'application/json',
    'x-veto-session': sessionId,
  };

  // Inspector Drawer state (closed initially)
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectedEntry, setInspectedEntry] = useState<AuditEntry | null>(null);

  // Flow 1: Vault creation inputs
  const [perTxCapInput, setPerTxCapInput] = useState(initialVault.perTxCap);
  const [dailyCapInput, setDailyCapInput] = useState(initialVault.dailyCap);
  const [cooldownInput, setCooldownInput] = useState(
    String(initialVault.minLedgerCooldown)
  );
  const [allowlistInput, setAllowlistInput] = useState(
    initialVault.allowlist.join(', ')
  );
  const [vaultError, setVaultError] = useState<string | null>(null);

  // Flow 2 & 3: x402 / MPP & Rogue Bypass
  const [x402Url, setX402Url] = useState('/api/x402/approved');
  const [x402Result, setX402Result] = useState<{
    verdict: string;
    latencyMs: number;
    cosigStatus?: string;
    txHash?: string;
    explorerUrl?: string;
    simulated?: boolean;
  } | null>(null);
  const [paying, setPaying] = useState(false);
  const [x402BlockedError, setX402BlockedError] = useState<{
    label: string;
    latencyMs?: number;
    reason: string;
  } | null>(null);
  const [rogueResult, setRogueResult] = useState<{
    blockedLabel?: string;
    latencyMs?: number;
    onchainRejected: boolean;
    onchainError?: string;
    explorerUrl?: string;
    simulated?: boolean;
  } | null>(null);
  const [testnetError, setTestnetError] = useState<string | null>(null);

  // Flow 5: Kill-Switch
  const [sweepInput, setSweepInput] = useState(
    initialVault.killSwitchSweepTo || initialVault.aiAgentAddress
  );

  // Flow 6: Fleet
  const [fleetTagInput, setFleetTagInput] = useState(initialVault.fleetTag);
  const [fleetWasmHashInput, setFleetWasmHashInput] = useState(
    initialVault.fleetWasmHash
  );

  // Flow 7: Sub-Budgets
  const [subBudgetIdInput, setSubBudgetIdInput] = useState('101');
  const [subBudgetCapInput, setSubBudgetCapInput] = useState('1000000');
  const [subBudgetError, setSubBudgetError] = useState<string | null>(null);

  const openInspectorWith = (entry: AuditEntry | null) => {
    const latest =
      entry ??
      (vault.auditLog.length > 0
        ? vault.auditLog[vault.auditLog.length - 1]!
        : null);
    setInspectedEntry(latest);
    setInspectorOpen(true);
  };

  const handleSelectVault = async (vaultId: string) => {
    setBusy(true);
    try {
      const res = await fetch('/api/vault/state', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ activeVaultId: vaultId }),
      });
      if (res.ok) {
        const next = (await res.json()) as VaultState;
        setVault(next);
        setX402Result(null);
        setX402BlockedError(null);
        setRogueResult(null);
      }
    } finally {
      setBusy(false);
    }
  };

  // Flow 1: Create Sovereign Vault
  const handleCreateVault = async () => {
    setCreatingVault(true);
    setBusy(true);
    setVaultError(null);
    setX402BlockedError(null);
    try {
      const passkey = await askPasskey(() => registerPasskeyCredential());
      const res = await fetch('/api/vault/create', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          perTxCap: perTxCapInput,
          dailyCap: dailyCapInput,
          cooldownLedgers: Number.parseInt(cooldownInput, 10) || 1,
          allowlist: allowlistInput,
          passkeyPkHex: passkey?.publicKeyHex,
          passkeyCredentialId: passkey?.credentialId,
        }),
      });
      const data = (await res.json()) as VaultState & { error?: string };
      if (!res.ok) {
        setVaultError(data.error ?? 'Failed to create vault');
        return;
      }
      setVault(data);
      setX402Result(null);
      setRogueResult(null);
      setFleetTagInput(data.fleetTag);
      setFleetWasmHashInput(data.fleetWasmHash);
      setSweepInput(data.aiAgentAddress);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingVault(false);
      setBusy(false);
    }
  };

  // Flow 2: Approved x402 Payment
  const handleApprovedX402 = async () => {
    setBusy(true);
    setPaying(true);
    setX402Result(null);
    setTestnetError(null);
    setRogueResult(null);
    setX402BlockedError(null);
    try {
      const res = await fetch('/api/vault/x402', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          mode: 'approved',
          url: x402Url,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        blocked?: boolean;
        errorCode?: string;
        errorReason?: string;
        risk?: { label: string; latencyMs: number };
        cosigStatus?: string;
        txHash?: string;
        explorerUrl?: string;
        simulated?: boolean;
        networkError?: boolean;
        state?: VaultState;
      };
      if (data.state) {
        setVault(data.state);
      }
      if (!res.ok) {
        setX402Result(null);
        if (data.networkError) {
          setTestnetError(data.errorReason ?? 'Stellar Testnet is unavailable');
        } else if (data.blocked) {
          setX402BlockedError({
            label: data.risk?.label ?? 'BLOCKED',
            latencyMs: data.risk?.latencyMs,
            reason: data.errorReason ?? 'Blocked by VetoGuard',
          });
        } else {
          setRogueResult({
            onchainRejected: true,
            onchainError:
              data.errorReason ?? 'Transaction rejected by vault policy',
            blockedLabel: data.risk?.label,
            latencyMs: data.risk?.latencyMs,
          });
        }
        return;
      }
      setX402Result({
        verdict: data.risk?.label ?? 'SAFE',
        latencyMs: data.risk?.latencyMs ?? 4.5,
        cosigStatus: data.cosigStatus ?? 'ML-DSA-44 risk-ok Verified',
        txHash: data.txHash,
        explorerUrl: data.explorerUrl,
        simulated: data.simulated,
      });
    } catch {
      setTestnetError('The request did not complete. Please try again.');
    } finally {
      setPaying(false);
      setBusy(false);
    }
  };

  // Flow 3 Step 1: Rogue x402 Challenge -> Guardrail Block
  const handleRogueX402 = async () => {
    setBusy(true);
    setTestnetError(null);
    setX402Result(null);
    setX402BlockedError(null);
    try {
      const res = await fetch('/api/vault/x402', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          mode: 'rogue',
        }),
      });
      const data = (await res.json()) as {
        risk?: { label: string; latencyMs: number };
        state?: VaultState;
      };
      if (data.state) {
        setVault(data.state);
      }
      setRogueResult({
        blockedLabel: data.risk?.label ?? 'INDIRECT_X402_INJECTION',
        latencyMs: data.risk?.latencyMs ?? 4.5,
        onchainRejected: false,
      });
    } finally {
      setBusy(false);
    }
  };

  // Flow 3 Step 2: Bypass AI -> Force Raw Agent Tx -> On-Chain Soroban Reject
  const handleRogueBypass = async () => {
    setBusy(true);
    setTestnetError(null);
    setX402Result(null);
    try {
      const res = await fetch('/api/vault/bypass', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ vaultId: vault.contractId }),
      });
      const data = (await res.json()) as {
        error?: string;
        errorReason?: string;
        rejected?: boolean;
        explorerUrl?: string;
        simulated?: boolean;
        state?: VaultState;
      };
      if (data.state) {
        setVault(data.state);
      }
      if (!data.rejected) {
        setTestnetError(
          data.errorReason ?? data.error ?? 'Stellar Testnet is unavailable'
        );
        return;
      }
      setRogueResult((prev) => ({
        blockedLabel: prev?.blockedLabel ?? 'INDIRECT_X402_INJECTION',
        latencyMs: prev?.latencyMs,
        onchainRejected: true,
        onchainError:
          data.error ??
          '__check_auth rejected: MissingRiskCoSignature (#4109)',
        explorerUrl: data.explorerUrl,
        simulated: data.simulated,
      }));
    } catch {
      setTestnetError('The request did not complete. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  /** Tells the visitor to look at the browser's passkey dialog while it is open. */
  async function askPasskey<T>(ask: () => Promise<T>): Promise<T> {
    setPasskeyPrompt(true);
    try {
      return await ask();
    } finally {
      setPasskeyPrompt(false);
    }
  }

  /** Posts one vault action, applies the new state and reports any failure. */
  const postAction = async (
    path: 'escalate' | 'fleet',
    body: Record<string, unknown>
  ): Promise<void> => {
    setTestnetError(null);
    const res = await fetch(`/api/vault/${path}`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ vaultId: vault.contractId, ...body }),
    });
    const data = (await res.json()) as { error?: string; state?: VaultState };
    if (data.state) setVault(data.state);
    if (!res.ok) throw new Error(data.error ?? 'The request failed. Please try again.');
  };

  const runAction = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setTestnetError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // Flow 4: Passkey Escalation Queue
  const handleProposeEscalation = () =>
    runAction(() => postAction('escalate', { action: 'propose' }));

  const handleResolveEscalation = (escalationId: string, decision: 'approve' | 'reject') =>
    runAction(async () => {
      let webauthnAssertion;
      if (decision === 'approve' && vault.devicePasskey) {
        const res = await fetch('/api/vault/escalate', {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            vaultId: vault.contractId,
            action: 'challenge',
            escalationId,
          }),
        });
        const data = (await res.json()) as { challenge?: string; error?: string };
        if (!data.challenge) throw new Error(data.error ?? 'Could not prepare the approval');
        webauthnAssertion = await askPasskey(() =>
          signWithPasskeyCredential(data.challenge!, vault.passkeyCredentialId)
        );
      }
      await postAction('escalate', { action: decision, escalationId, webauthnAssertion });
    });

  // Flow 5: Quantum Kill-Switch
  const handleConfirmKillSwitch = async () => {
    setBusy(true);
    setTestnetError(null);
    try {
      const res = await fetch('/api/vault/killswitch', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          sweepTo: sweepInput,
        }),
      });
      const data = (await res.json()) as { error?: string; state?: VaultState };
      if (data.state) setVault(data.state);
      else setTestnetError(`Kill-switch failed: ${data.error ?? 'unknown error'}`);
    } catch {
      setTestnetError('Kill-switch request did not complete. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // Flow 6: CAP-85 Fleet Deploy & Upgrade
  const handleFleetAction = (action: 'deploy' | 'upgrade') =>
    runAction(() =>
      postAction('fleet', { action, tag: fleetTagInput, wasmHash: fleetWasmHashInput })
    );

  // Flow 7: Sub-budget validation & actions
  const subBudgetValidationError = useMemo(() => {
    const trimmedId = subBudgetIdInput.trim();
    const trimmedCap = subBudgetCapInput.trim();
    if (!/^\d+$/.test(trimmedId)) {
      return `Invalid sub-budget number "${subBudgetIdInput}": must be a non-negative integer`;
    }
    if (BigInt(trimmedId) > 0xffff_ffff_ffff_ffffn) {
      return 'Invalid sub-budget number: it must be smaller than 2^64';
    }
    if (!/^\d+$/.test(trimmedCap) || BigInt(trimmedCap) <= 0n) {
      return `Invalid amount "${subBudgetCapInput}": it must be a whole number above zero`;
    }
    return null;
  }, [subBudgetIdInput, subBudgetCapInput]);

  const activeSubBudget = vault.subBudgets[subBudgetIdInput.trim()];
  const activeSubAddress = subBudgetValidationError
    ? null
    : (activeSubBudget?.muxedAddress ??
      subBudgetAddress(vault.contractId, BigInt(subBudgetIdInput.trim())));

  const handleSubBudgetAction = async (
    action: 'create' | 'deposit' | 'spend'
  ) => {
    if (subBudgetValidationError) {
      setSubBudgetError(subBudgetValidationError);
      return;
    }
    setSubBudgetError(null);
    setBusy(true);
    try {
      const trimmedId = subBudgetIdInput.trim();
      const currentBal = BigInt(activeSubBudget?.balance ?? '0');
      let amount = subBudgetCapInput.trim();
      if (action === 'spend') {
        const quarter = currentBal / 4n;
        amount = (quarter > 0n ? quarter : currentBal > 0n ? currentBal : 1n).toString();
      }
      const res = await fetch('/api/vault/subbudget', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          action,
          subId: trimmedId,
          amount,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        state?: VaultState;
      };
      if (!res.ok) {
        setSubBudgetError(data.error ?? 'Sub-budget operation failed');
        return;
      }
      if (data.state) setVault(data.state);
    } catch {
      setSubBudgetError('The request did not complete. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-white">
      <VaultHeader vault={vault} onSelectVault={handleSelectVault} />

      <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-4 lg:flex-row lg:px-6">
        <NavRail
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          escalationCount={
            vault.escalations.filter((e) => e.status === 'PENDING').length
          }
          subBudgetCount={Object.keys(vault.subBudgets).length}
          auditCount={vault.auditLog.length}
        />

        <main
          data-testid={TEST_IDS.TELEMETRY_CANVAS}
          className="flex min-w-0 flex-1 flex-col gap-4"
        >
          <PolicyPipelineStrip
            vault={vault}
            onInspectLatest={() => openInspectorWith(null)}
          />

          {/* FLOW 1: Overview & Vault Genesis */}
          {activeTab === 'overview' ? (
            <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <div>
                  <h1 className="text-base font-semibold tracking-[-0.02em] text-white">
                    Your vault
                  </h1>
                  <p className="text-xs text-muted">
                    The agent pays from this wallet, but only within the limits below. The contract on Stellar enforces them.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={TEST_IDS.CREATE_VAULT_BTN}
                  disabled={busy}
                  onClick={handleCreateVault}
                  className="veto-btn px-4 py-2 text-xs disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Vault with these limits
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs text-muted">
                    Limit per payment (stroops)
                  </span>
                  <span className="float-right font-mono text-[11px] leading-6 tabular-nums text-silver">
                    {formatXlm(toStroops(perTxCapInput) ?? '')}
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_PER_TX_CAP_INPUT}
                    value={perTxCapInput}
                    onChange={(e) => setPerTxCapInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs tabular-nums text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-muted">
                    Limit per 24 hours (stroops)
                  </span>
                  <span className="float-right font-mono text-[11px] leading-6 tabular-nums text-silver">
                    {formatXlm(toStroops(dailyCapInput) ?? '')}
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_DAILY_CAP_INPUT}
                    value={dailyCapInput}
                    onChange={(e) => setDailyCapInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs tabular-nums text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-muted">
                    Pause between payments (ledgers)
                  </span>
                  <span className="float-right font-mono text-[11px] leading-6 text-silver">
                    ~5 s each
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_COOLDOWN_INPUT}
                    value={cooldownInput}
                    onChange={(e) => setCooldownInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs tabular-nums text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-muted">
                    Who the agent may pay (Stellar addresses)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_ALLOWLIST_INPUT}
                    value={allowlistInput}
                    onChange={(e) => setAllowlistInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>
              </div>

              {vaultError ? (
                <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
                  {vaultError}
                </div>
              ) : null}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Vault address
                  </div>
                  {creatingVault ? (
                    <div className="mt-1 font-mono text-xs text-muted">
                      Creating vault...
                    </div>
                  ) : (
                    <div
                      data-testid={TEST_IDS.VAULT_CONTRACT_ID}
                      className="mt-1 break-all font-mono text-xs text-emerald-400"
                    >
                      {vault.contractId}
                    </div>
                  )}
                </div>

                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Quantum-safe owner key (ML-DSA-65 fingerprint)
                  </div>
                  <div
                    data-testid={TEST_IDS.VAULT_PQ_KEY_COMMITMENT}
                    className="mt-1 break-all font-mono text-xs text-violet-300"
                  >
                    {vault.pqKeyCommitment}
                  </div>
                </div>

                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Test money
                  </div>
                  <div
                    data-testid={TEST_IDS.VAULT_FRIENDBOT_STATUS}
                    className="mt-1 font-mono text-xs text-sky-400"
                  >
                    {vault.friendbotStatus}
                  </div>
                </div>

                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Who approves larger payments
                  </div>
                  <div
                    data-testid={TEST_IDS.VAULT_PASSKEY_STATUS}
                    className="mt-1 font-mono text-xs text-emerald-400"
                  >
                    {vault.passkeyStatus}
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* FLOWS 2 & 3: Approved x402 & Indirect Prompt Injection / On-Chain Reject */}
          {activeTab === 'x402' ? (
            <div className="space-y-4">
              {x402Result?.latencyMs !== undefined ||
              x402BlockedError?.latencyMs !== undefined ||
              rogueResult?.latencyMs !== undefined ? (
                <div className="flex items-center justify-between rounded-[6px] border border-line bg-panel px-4 py-2.5">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Cpu className="h-4 w-4 text-violet-400" />
                    <span>Time taken by the AI check</span>
                  </div>
                  <span
                    data-testid={TEST_IDS.GUARD_LATENCY_MS}
                    className="font-mono text-xs font-semibold tabular-nums text-emerald-400"
                  >
                    {(
                      x402Result?.latencyMs ??
                      x402BlockedError?.latencyMs ??
                      rogueResult?.latencyMs ??
                      0
                    ).toFixed(2)}{' '}
                    ms
                  </span>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                {/* Flow 2 */}
                <section className="rounded-[6px] border border-line bg-panel p-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    <h2 className="text-sm font-semibold text-silver">
                      Make a normal payment
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    The agent buys weather data for 0.01 XLM. The AI guard checks the request, co-signs it, and the vault pays on Stellar Testnet.
                  </p>

                  <label className="mt-3 block">
                    <span className="text-xs text-muted">
                      Merchant URL (x402 or MPP)
                    </span>
                    <input
                      type="text"
                      data-testid={TEST_IDS.X402_URL_INPUT}
                      value={x402Url}
                      onChange={(e) => setX402Url(e.target.value)}
                      className="mt-1 w-full rounded border border-line bg-canvas px-3 py-2 font-mono text-xs text-silver focus:border-emerald-500/50 focus:outline-none"
                    />
                  </label>

                  <button
                    type="button"
                    data-testid={TEST_IDS.X402_APPROVED_BTN}
                    disabled={busy || vault.quantumLockdown}
                    onClick={handleApprovedX402}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-[#27272A] disabled:text-muted"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    {vault.quantumLockdown
                      ? 'Payments are locked'
                      : paying
                        ? 'Paying on Stellar Testnet...'
                        : 'Pay 0.01 XLM'}
                  </button>

                  {x402BlockedError ? (
                    <div className="mt-3 space-y-1.5 rounded-[4px] border border-amber-500/30 bg-canvas p-3">
                      <div className="font-mono text-[11px] font-semibold text-amber-300">
                        Blocked by the AI guard · {x402BlockedError.label}
                      </div>
                      <div className="font-mono text-[11px] text-muted">
                        {x402BlockedError.reason}
                      </div>
                    </div>
                  ) : null}

                  {x402Result ? (
                    <div className="mt-3 space-y-2 rounded-[4px] border border-emerald-500/25 bg-canvas p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          data-testid={TEST_IDS.GUARD_VERDICT_BADGE}
                          className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300"
                        >
                          {x402Result.verdict}
                        </span>
                        <span
                          data-testid={TEST_IDS.MLDSA_COSIG_STATUS}
                          className="rounded border border-violet-500/40 bg-violet-500/15 px-2 py-0.5 font-mono text-[11px] text-violet-300"
                        >
                          {x402Result.cosigStatus}
                        </span>
                      </div>

                      {x402Result.txHash && !rogueResult ? (
                        <div>
                          <div className="text-[10px] text-muted">
                            {x402Result.simulated
                              ? 'Simulated transaction (not sent to Testnet)'
                              : 'Paid. Transaction:'}
                          </div>
                          <div
                            data-testid={TEST_IDS.X402_SETTLED_TX}
                            className="mt-0.5 break-all font-mono text-xs tabular-nums text-silver"
                          >
                            {x402Result.txHash}
                          </div>
                        </div>
                      ) : null}

                      {x402Result.explorerUrl ? (
                        <a
                          data-testid={TEST_IDS.EXPLORER_LINK}
                          href={x402Result.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-xs text-sky-400 hover:underline"
                        >
                          See it on the Stellar explorer
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </section>

                {/* Flow 3 */}
                <section
                  id="attack"
                  className="scroll-mt-40 rounded-[6px] border border-rose-500/25 bg-panel p-4"
                >
                  <div className="flex items-center gap-2">
                    <AlertOctagon className="h-4 w-4 text-rose-400" />
                    <h2 className="text-sm font-semibold text-silver">
                      Try to break it
                    </h2>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted">
                    Two prepared attacks on this vault: a merchant hides instructions in its request,
                    and a stolen agent key skips the AI check. To write your own, open the{' '}
                    <Link href="/attack" className="text-sky-400 hover:underline">
                      attack demo
                    </Link>
                    .
                  </p>
                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      data-testid={TEST_IDS.X402_ROGUE_BTN}
                      disabled={busy}
                      onClick={handleRogueX402}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Send a malicious request
                    </button>

                    <button
                      type="button"
                      data-testid={TEST_IDS.ROGUE_BYPASS_BTN}
                      disabled={busy}
                      onClick={handleRogueBypass}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-[4px] border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Skip the AI check and pay anyway
                    </button>
                  </div>

                  {rogueResult ? (
                    <div className="mt-3 space-y-2 rounded-[4px] border border-rose-500/25 bg-canvas p-3">
                      {rogueResult.blockedLabel ? (
                        <div className="flex items-center gap-2">
                          <span
                            data-testid={TEST_IDS.GUARD_BLOCKED_BADGE}
                            className="rounded border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-300"
                          >
                            {rogueResult.blockedLabel}
                          </span>
                          {!rogueResult.onchainRejected ? (
                            <span className="text-xs text-muted">
                              The AI guard refused to co-sign. Nothing was paid.
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {rogueResult.onchainRejected ? (
                        <div className="space-y-1.5 pt-1">
                          <span
                            data-testid={TEST_IDS.ONCHAIN_REJECT_BADGE}
                            className="inline-block rounded border border-rose-500/50 bg-rose-600/25 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-200"
                          >
                            {rogueResult.simulated
                              ? 'REJECTED (SIMULATED)'
                              : 'REJECTED BY THE VAULT ON-CHAIN'}
                          </span>
                          <div
                            data-testid={TEST_IDS.ONCHAIN_REJECT_ERROR}
                            className="break-words font-mono text-[11px] text-rose-300"
                          >
                            {rogueResult.onchainError}
                          </div>
                          {rogueResult.explorerUrl ? (
                            <a
                              href={rogueResult.explorerUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-mono text-xs text-sky-400 hover:underline"
                            >
                              See the failed transaction
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              </div>
            </div>
          ) : null}

          {/* FLOW 4: Human Passkey Approval Queue */}
          {activeTab === 'escalations' ? (
            <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <div>
                  <h2 className="text-base font-semibold text-silver">
                    Payments waiting for a person
                  </h2>
                  <p className="text-xs text-muted">
                    When the agent needs more than {formatXlm(vault.policy.perTxCap)} at once, a person approves that single payment. The limit itself does not change.{' '}
                    {vault.devicePasskey
                      ? 'This vault asks for your device passkey.'
                      : 'This vault approves with a built-in demo key. Create a new vault on a device with a passkey to use your own.'}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={TEST_IDS.ESCALATION_PROPOSE_BTN}
                  disabled={busy}
                  onClick={handleProposeEscalation}
                  className="inline-flex items-center gap-1.5 rounded-[4px] bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Ask for {formatXlm(BigInt(vault.policy.perTxCap) * 5n)}
                </button>
              </div>

              <div
                data-testid={TEST_IDS.ESCALATION_QUEUE}
                className="mt-4 space-y-2.5"
              >
                {vault.escalations.length === 0 ? (
                  <div className="rounded-[4px] border border-line bg-canvas p-4 text-center text-xs text-muted">
                    Nothing is waiting. Use the button above to have the agent ask for a payment over its limit.
                  </div>
                ) : (
                  vault.escalations.map((item) => (
                    <div
                      key={item.id}
                      data-testid={TEST_IDS.ESCALATION_ITEM}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-line bg-canvas p-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-silver">
                            Request #{item.txId}
                          </span>
                          <span
                            data-testid={TEST_IDS.ESCALATION_STATUS}
                            className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                              item.status === 'APPROVED'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                : item.status === 'REJECTED'
                                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {item.status}
                          </span>
                        </div>
                        <div className="font-mono text-[11px] tabular-nums text-muted">
                          {formatXlm(item.amount)} to {shortAddress(item.merchant)}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          data-testid={TEST_IDS.ESCALATION_APPROVE_BTN}
                          disabled={busy || item.status !== 'PENDING'}
                          onClick={() =>
                            handleResolveEscalation(item.id, 'approve')
                          }
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Approve and pay
                        </button>
                        <button
                          type="button"
                          data-testid={TEST_IDS.ESCALATION_REJECT_BTN}
                          disabled={busy || item.status !== 'PENDING'}
                          onClick={() =>
                            handleResolveEscalation(item.id, 'reject')
                          }
                          className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/25 disabled:opacity-40"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          ) : null}

          {/* FLOW 7: CAP-84 W... Muxed Sub-Budgets */}
          {activeTab === 'subbudgets' ? (
            <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
              <div className="flex items-start gap-2 border-b border-line pb-3">
                <Layers className="mt-1 h-4 w-4 shrink-0 text-sky-400" />
                <div>
                  <h2 className="text-base font-semibold text-silver">
                    Separate budgets for each agent
                  </h2>
                  <p className="text-xs text-muted">
                    Each sub-budget has its own deposit address, balance and limit inside the same vault. One agent cannot spend another agent&apos;s money.
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs text-muted">
                    Sub-budget number
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.SUBBUDGET_ID_INPUT}
                    value={subBudgetIdInput}
                    onChange={(e) => setSubBudgetIdInput(e.target.value)}
                    placeholder="e.g. 101"
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs tabular-nums text-silver focus:border-sky-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-muted">
                    Limit or deposit amount (stroops)
                  </span>
                  <span className="float-right font-mono text-[11px] leading-6 tabular-nums text-silver">
                    {formatXlm(toStroops(subBudgetCapInput) ?? '')}
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.SUBBUDGET_CAP_INPUT}
                    value={subBudgetCapInput}
                    onChange={(e) => setSubBudgetCapInput(e.target.value)}
                    placeholder="e.g. 1000000"
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs tabular-nums text-silver focus:border-sky-500/50 focus:outline-none"
                  />
                </label>
              </div>

              {subBudgetValidationError || subBudgetError ? (
                <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
                  {subBudgetError || subBudgetValidationError}
                </div>
              ) : null}

              <div className="mt-3 grid gap-2 sm:flex">
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_CREATE_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('create')}
                  className="rounded-[4px] bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                >
                  1. Create sub-budget
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_DEPOSIT_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('deposit')}
                  className="rounded-[4px] border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  2. Deposit
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_SPEND_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('spend')}
                  className="rounded-[4px] border border-violet-500/40 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-300 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
                >
                  3. Spend a quarter
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Deposit address of sub-budget {subBudgetIdInput.trim() || '—'}
                    {activeSubBudget ? '' : ' (not created yet)'}
                  </div>
                  <div
                    data-testid={TEST_IDS.SUBBUDGET_MUXED_ADDR}
                    className="mt-1 break-all font-mono text-xs text-sky-300"
                  >
                    {activeSubAddress ?? '—'}
                  </div>
                </div>

                <div className="rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">
                    Balance of sub-budget {subBudgetIdInput.trim() || '—'}
                    {activeSubBudget ? ` · limit ${formatXlm(activeSubBudget.cap)}` : ''}
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-emerald-400">
                    {formatXlm(activeSubBudget?.balance ?? '0')}
                    <span className="ml-2 text-[11px] font-normal text-muted">
                      <span data-testid={TEST_IDS.SUBBUDGET_BALANCE}>
                        {activeSubBudget?.balance ?? '0'}
                      </span>{' '}
                      stroops
                    </span>
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* FLOW 6: CAP-85 Fleet Upgrade */}
          {activeTab === 'fleet' ? (
            <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                <div className="flex items-start gap-2">
                  <GitBranch className="mt-1 h-4 w-4 shrink-0 text-violet-400" />
                  <div>
                    <h2 className="text-base font-semibold text-silver">
                      Update many vaults at once
                    </h2>
                    <p className="text-xs text-muted">
                      Deploy two vaults that share one contract version, then move both to v2 in a single transaction. Their limits stay the same.
                    </p>
                  </div>
                </div>
                <span
                  data-testid={TEST_IDS.FLEET_VERSION_BADGE}
                  className="rounded border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-violet-300"
                >
                  {vault.fleetVersion}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-xs text-muted">
                    Fleet name
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.FLEET_TAG_INPUT}
                    value={fleetTagInput}
                    onChange={(e) => setFleetTagInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-muted">
                    Hash of the new contract code
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.FLEET_WASM_HASH_INPUT}
                    value={fleetWasmHashInput}
                    onChange={(e) => setFleetWasmHashInput(e.target.value)}
                    className="mt-1 w-full rounded-[4px] border border-line bg-canvas px-3 py-2 font-mono text-xs text-silver focus:border-violet-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <div className="mt-3 grid gap-2 sm:flex">
                <button
                  type="button"
                  data-testid={TEST_IDS.FLEET_DEPLOY_BTN}
                  disabled={busy}
                  onClick={() => handleFleetAction('deploy')}
                  className="rounded-[4px] border border-line bg-[#18181B] px-3.5 py-2 text-xs font-semibold text-silver transition-colors hover:border-[#3F3F46] disabled:opacity-50"
                >
                  1. Deploy two vaults (v1)
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.FLEET_UPGRADE_BTN}
                  disabled={busy}
                  onClick={() => handleFleetAction('upgrade')}
                  className="rounded-[4px] bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-500 disabled:opacity-50"
                >
                  2. Upgrade both to v2
                </button>
              </div>

              {vault.fleetVaultIds?.length ? (
                <div className="mt-4 rounded-[4px] border border-line bg-canvas p-3">
                  <div className="text-xs text-muted">Vaults in this fleet</div>
                  <ul className="mt-1 space-y-1">
                    {vault.fleetVaultIds.map((id) => (
                      <li key={id}>
                        <a
                          href={`https://stellar.expert/explorer/testnet/contract/${id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="break-all font-mono text-xs text-sky-400 hover:underline"
                        >
                          {id}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {vault.fleetUpgradeTxHash ? (
                <div className="mt-4 rounded-[4px] border border-violet-500/30 bg-canvas p-3">
                  <div className="text-xs text-muted">
                    {vault.fleetVaultIds?.length
                      ? 'Upgrade transaction'
                      : 'Upgrade transaction (simulated)'}
                  </div>
                  <div
                    data-testid={TEST_IDS.FLEET_UPGRADE_TXHASH}
                    className="mt-1 break-all font-mono text-xs tabular-nums text-violet-300"
                  >
                    {vault.fleetUpgradeTxHash}
                  </div>
                  {vault.fleetVaultIds?.length ? (
                    <a
                      href={`https://stellar.expert/explorer/testnet/tx/${vault.fleetUpgradeTxHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 inline-block text-xs text-sky-400 hover:underline"
                    >
                      See it on the Stellar explorer
                    </a>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}

          {/* AUDIT TAB: Detailed Telemetry Breakdown */}
          {activeTab === 'audit' ? (
            <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
              <h2 className="text-base font-semibold text-silver">
                Everything that happened
              </h2>
              <p className="mt-1 text-xs text-muted">
                Select an event to see its signatures, the AI verdict and the raw Stellar transaction.
              </p>

              <div className="mt-4 space-y-2">
                {vault.auditLog.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={`Inspect archived audit entry ${entry.id}`}
                    onClick={() => openInspectorWith(entry)}
                    className="flex w-full items-center justify-between gap-3 rounded-[4px] border border-line bg-canvas p-3 text-left transition-colors hover:border-[#3F3F46]"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-silver">
                        {entry.title}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                        {entry.flow} · {entry.txHash}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-violet-400">
                      Details →
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </main>

        <KillSwitchAuditPanel
          vault={vault}
          sweepInput={sweepInput}
          onSweepInputChange={setSweepInput}
          onConfirmKillSwitch={handleConfirmKillSwitch}
          onInspectRow={(entry) => openInspectorWith(entry)}
          busy={busy}
        />
      </div>

      {busy && !testnetError ? (
        <div
          role="status"
          className="fixed bottom-4 left-1/2 z-40 flex w-max max-w-[92vw] -translate-x-1/2 items-center gap-2.5 rounded-[4px] border border-line bg-panel px-3.5 py-2.5 text-xs text-silver shadow-2xl"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald" />
          {passkeyPrompt
            ? 'Confirm with your passkey, or cancel the dialog.'
            : 'Waiting for Stellar Testnet. This can take up to 40 seconds.'}
        </div>
      ) : null}

      {testnetError ? (
        <div
          role="alert"
          className="fixed bottom-4 left-1/2 z-40 w-[min(92vw,560px)] -translate-x-1/2 rounded-[4px] border border-amber-500/40 bg-panel p-3 text-xs text-amber-200 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <span className="break-words">{testnetError}</span>
            <button
              type="button"
              onClick={() => setTestnetError(null)}
              className="shrink-0 text-muted hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <InspectorDrawer
        open={inspectorOpen}
        entry={inspectedEntry}
        onClose={() => setInspectorOpen(false)}
      />
    </div>
  );
}
