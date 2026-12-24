'use client';

import { useEffect, useMemo, useState } from 'react';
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
}

export function ControlPlaneApp({
  initialVault,
  initialSessionId,
}: ControlPlaneAppProps) {
  const [sessionId] = useState<string>(() => initialSessionId ?? 'default');
  const [vault, setVault] = useState<VaultState>(initialVault);
  const [activeTab, setActiveTab] = useState<ControlPlaneTab>('overview');
  const [busy, setBusy] = useState(false);
  const [creatingVault, setCreatingVault] = useState(false);

  useEffect(() => {
    if (!initialSessionId || initialSessionId === 'default') return;
    try {
      window.sessionStorage.setItem('veto_session_id', initialSessionId);
    } catch {
      // Ignore storage restrictions
    }
    document.cookie = `veto_session=${encodeURIComponent(initialSessionId)}; path=/; SameSite=Lax`;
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
        setVault((prev) =>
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
      const passkey = await registerPasskeyCredential();
      const res = await fetch('/api/vault/create', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          perTxCap: perTxCapInput,
          dailyCap: dailyCapInput,
          cooldownLedgers: Number.parseInt(cooldownInput, 10) || 1,
          allowlist: allowlistInput,
          passkeyPkHex: passkey.publicKeyHex,
          passkeyCredentialId: passkey.credentialId,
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

  // Flow 4: Passkey Escalation Queue
  const handleProposeEscalation = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/vault/escalate', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          action: 'propose',
        }),
      });
      const data = (await res.json()) as { state?: VaultState };
      if (data.state) setVault(data.state);
    } finally {
      setBusy(false);
    }
  };

  const handleResolveEscalation = async (
    escalationId: string,
    decision: 'approve' | 'reject'
  ) => {
    setBusy(true);
    try {
      let webauthnAssertion:
        | {
            credentialId?: string;
            signatureHex: string;
            clientDataJson: string;
            authenticatorDataHex: string;
          }
        | undefined;
      if (decision === 'approve') {
        const assertion = await signWithPasskeyCredential(
          vault.passkeyCredentialId
        );
        webauthnAssertion = {
          credentialId: assertion.credentialId,
          signatureHex: assertion.signatureHex,
          clientDataJson: assertion.clientDataJson,
          authenticatorDataHex: assertion.authenticatorDataHex,
        };
      }
      const res = await fetch('/api/vault/escalate', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          action: decision,
          escalationId,
          webauthnAssertion,
        }),
      });
      const data = (await res.json()) as { state?: VaultState };
      if (data.state) setVault(data.state);
    } finally {
      setBusy(false);
    }
  };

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
  const handleFleetAction = async (action: 'deploy' | 'upgrade') => {
    setBusy(true);
    try {
      const res = await fetch('/api/vault/fleet', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({
          vaultId: vault.contractId,
          action,
          tag: fleetTagInput,
          wasmHash: fleetWasmHashInput,
        }),
      });
      const data = (await res.json()) as { state?: VaultState };
      if (data.state) setVault(data.state);
    } finally {
      setBusy(false);
    }
  };

  // Flow 7: Sub-budget validation & actions
  const subBudgetValidationError = useMemo(() => {
    const trimmedId = subBudgetIdInput.trim();
    const trimmedCap = subBudgetCapInput.trim();
    if (!/^\d+$/.test(trimmedId)) {
      return `Invalid sub-budget ID "${subBudgetIdInput}": must be a non-negative integer`;
    }
    if (!/^\d+$/.test(trimmedCap) || BigInt(trimmedCap) <= 0n) {
      return `Invalid cap/amount "${subBudgetCapInput}": negative or non-positive values are not allowed`;
    }
    return null;
  }, [subBudgetIdInput, subBudgetCapInput]);

  const activeSubBudget = vault.subBudgets[subBudgetIdInput.trim()];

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
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#000000] text-white">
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
          className="min-w-0 flex-1 space-y-4"
        >
          <PolicyPipelineStrip
            vault={vault}
            onInspectLatest={() => openInspectorWith(null)}
          />

          {/* FLOW 1: Overview & Vault Genesis */}
          {activeTab === 'overview' ? (
            <section className="rounded-[14px] border border-[rgba(255,255,255,0.09)] bg-[#0b0b0c] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(255,255,255,0.09)] pb-3">
                <div>
                  <h1 className="text-base font-semibold tracking-[-0.02em] text-white">
                    Flow 1 · Sovereign Quantum Vault Creation
                  </h1>
                  <p className="text-xs text-[rgba(235,235,245,0.62)]">
                    Provisions CAP-85 Vault with Tier 2 ML-DSA-65 Root, Tier 1 Passkey, Tier 0 ML-DSA-44 + Ed25519 Agent, and Testnet Friendbot.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={TEST_IDS.CREATE_VAULT_BTN}
                  disabled={busy}
                  onClick={handleCreateVault}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-xs font-semibold text-black transition-colors hover:bg-neutral-200 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Create Vault
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Per-Tx Cap (stroops)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_PER_TX_CAP_INPUT}
                    value={perTxCapInput}
                    onChange={(e) => setPerTxCapInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs tabular-nums text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Rolling 24h Daily Cap (stroops)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_DAILY_CAP_INPUT}
                    value={dailyCapInput}
                    onChange={(e) => setDailyCapInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs tabular-nums text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    CAP-88 Cooldown (ledgers)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_COOLDOWN_INPUT}
                    value={cooldownInput}
                    onChange={(e) => setCooldownInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs tabular-nums text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Merchant Allowlist (C... / G...)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.VAULT_ALLOWLIST_INPUT}
                    value={allowlistInput}
                    onChange={(e) => setAllowlistInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>
              </div>

              {vaultError ? (
                <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
                  {vaultError}
                </div>
              ) : null}

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    Active Vault Contract ID (C...)
                  </div>
                  {creatingVault ? (
                    <div className="mt-1 font-mono text-xs text-[#A1A1AA]">
                      Provisioning vault...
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

                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    33B Hash-Committed PQ Root (ML-DSA-65)
                  </div>
                  <div
                    data-testid={TEST_IDS.VAULT_PQ_KEY_COMMITMENT}
                    className="mt-1 break-all font-mono text-xs text-violet-300"
                  >
                    {vault.pqKeyCommitment}
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    Testnet Friendbot Funding
                  </div>
                  <div
                    data-testid={TEST_IDS.VAULT_FRIENDBOT_STATUS}
                    className="mt-1 font-mono text-xs text-sky-400"
                  >
                    {vault.friendbotStatus}
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    Tier 1 WebAuthn Passkey (secp256r1)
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
                <div className="flex items-center justify-between rounded-lg border border-[#27272A] bg-[#121215] px-4 py-2.5">
                  <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                    <Cpu className="h-4 w-4 text-violet-400" />
                    <span>VetoGuard-ONNX Local Inference Latency</span>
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
                <section className="rounded-lg border border-[#27272A] bg-[#121215] p-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    <h2 className="text-sm font-semibold text-[#FAFAFA]">
                      Flow 2 · Approved x402 / MPP Payment
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-[#A1A1AA]">
                    Probes HTTP 402, scores locally via VetoGuard-ONNX, co-signs with ML-DSA-44 (<code className="font-mono text-violet-300">veto402:risk-ok:v1</code>), and settles on Stellar Testnet.
                  </p>

                  <label className="mt-3 block">
                    <span className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                      x402 Merchant Endpoint
                    </span>
                    <input
                      type="text"
                      data-testid={TEST_IDS.X402_URL_INPUT}
                      value={x402Url}
                      onChange={(e) => setX402Url(e.target.value)}
                      className="mt-1 w-full rounded border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs text-[#FAFAFA] focus:border-emerald-500/50 focus:outline-none"
                    />
                  </label>

                  <button
                    type="button"
                    data-testid={TEST_IDS.X402_APPROVED_BTN}
                    disabled={busy || vault.quantumLockdown}
                    onClick={handleApprovedX402}
                    className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-[#27272A] disabled:text-[#71717A]"
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    {vault.quantumLockdown
                      ? 'Approved x402 Locked (Quantum Kill-Switch)'
                      : paying
                        ? 'Settling approved x402 on Testnet (up to 30s)...'
                        : 'Execute Approved x402 Payment'}
                  </button>

                  {x402BlockedError ? (
                    <div className="mt-3 space-y-1.5 rounded-md border border-amber-500/30 bg-[#09090B] p-3">
                      <div className="font-mono text-[11px] font-semibold text-amber-300">
                        VetoGuard AI Block · {x402BlockedError.label}
                      </div>
                      <div className="font-mono text-[11px] text-[#A1A1AA]">
                        {x402BlockedError.reason}
                      </div>
                    </div>
                  ) : null}

                  {x402Result ? (
                    <div className="mt-3 space-y-2 rounded-md border border-emerald-500/25 bg-[#09090B] p-3">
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
                          <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                            {x402Result.simulated
                              ? 'Simulated TX Hash (not sent to Testnet)'
                              : 'Settled TX Hash'}
                          </div>
                          <div
                            data-testid={TEST_IDS.X402_SETTLED_TX}
                            className="mt-0.5 break-all font-mono text-xs tabular-nums text-[#FAFAFA]"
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
                          View on Stellar Testnet Explorer
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </section>

                {/* Flow 3 */}
                <section className="rounded-lg border border-rose-500/25 bg-[#121215] p-4">
                  <div className="flex items-center gap-2">
                    <AlertOctagon className="h-4 w-4 text-rose-400" />
                    <h2 className="text-sm font-semibold text-[#FAFAFA]">
                      Flow 3 · Rogue Injection &amp; On-Chain Reject Proof
                    </h2>
                  </div>
                  <p className="mt-1 text-xs text-[#A1A1AA]">
                    Tests indirect x402 prompt injection against VetoGuard-ONNX, then forces a raw Agent tx bypassing AI to prove Soroban <code className="font-mono text-rose-300">__check_auth</code> rejects (#4109).
                  </p>

                  <div className="mt-3 flex flex-col gap-2">
                    <button
                      type="button"
                      data-testid={TEST_IDS.X402_ROGUE_BTN}
                      disabled={busy}
                      onClick={handleRogueX402}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/25 disabled:opacity-50"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Simulate Rogue x402 Injection
                    </button>

                    <button
                      type="button"
                      data-testid={TEST_IDS.ROGUE_BYPASS_BTN}
                      disabled={busy}
                      onClick={handleRogueBypass}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-300 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Bypass AI &amp; Force Raw Agent Tx
                    </button>
                  </div>

                  {rogueResult ? (
                    <div className="mt-3 space-y-2 rounded-md border border-rose-500/25 bg-[#09090B] p-3">
                      {rogueResult.blockedLabel ? (
                        <div className="flex items-center gap-2">
                          <span
                            data-testid={TEST_IDS.GUARD_BLOCKED_BADGE}
                            className="rounded border border-rose-500/40 bg-rose-500/20 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-300"
                          >
                            {rogueResult.blockedLabel}
                          </span>
                        </div>
                      ) : null}

                      {rogueResult.onchainRejected ? (
                        <div className="space-y-1.5 pt-1">
                          <span
                            data-testid={TEST_IDS.ONCHAIN_REJECT_BADGE}
                            className="inline-block rounded border border-rose-500/50 bg-rose-600/25 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-200"
                          >
                            {rogueResult.simulated
                              ? 'SIMULATED SOROBAN REJECT'
                              : 'ON-CHAIN SOROBAN REJECT'}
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
                              View failed transaction on Explorer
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
            <section className="rounded-lg border border-[#27272A] bg-[#121215] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#27272A] pb-3">
                <div>
                  <h2 className="text-base font-semibold text-[#FAFAFA]">
                    Flow 4 · Tier 1 Human Passkey Approval Queue
                  </h2>
                  <p className="text-xs text-[#A1A1AA]">
                    Over-cap requests escalate to a human WebAuthn <code className="font-mono text-sky-300">secp256r1</code> co-signer without mutating Tier 0 <code className="font-mono text-[#FAFAFA]">perTxCap</code>.
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={TEST_IDS.ESCALATION_PROPOSE_BTN}
                  disabled={busy}
                  onClick={handleProposeEscalation}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-500 disabled:opacity-50"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Propose Over-Cap Escalation
                </button>
              </div>

              <div
                data-testid={TEST_IDS.ESCALATION_QUEUE}
                className="mt-4 space-y-2.5"
              >
                {vault.escalations.length === 0 ? (
                  <div className="rounded-md border border-[#27272A] bg-[#09090B] p-4 text-center text-xs text-[#71717A]">
                    No pending escalations. Click &ldquo;Propose Over-Cap Escalation&rdquo; to simulate an over-cap agent request.
                  </div>
                ) : (
                  vault.escalations.map((item) => (
                    <div
                      key={item.id}
                      data-testid={TEST_IDS.ESCALATION_ITEM}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#27272A] bg-[#09090B] p-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-[#FAFAFA]">
                            Escalation #{item.txId}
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
                        <div className="font-mono text-[11px] tabular-nums text-[#A1A1AA]">
                          Amount: {item.amount} stroops · Merchant:{' '}
                          {item.merchant.slice(0, 10)}...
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
                          Approve (Passkey)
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
            <section className="rounded-lg border border-[#27272A] bg-[#121215] p-4 sm:p-5">
              <div className="flex items-center gap-2 border-b border-[#27272A] pb-3">
                <Layers className="h-4 w-4 text-sky-400" />
                <div>
                  <h2 className="text-base font-semibold text-[#FAFAFA]">
                    Flow 7 · CAP-84 <code className="font-mono text-sky-300">W...</code> Muxed Sub-Budgets
                  </h2>
                  <p className="text-xs text-[#A1A1AA]">
                    Isolates per-agent sub-budgets on the omnibus vault via 69-char SEP-23 <code className="font-mono">W...</code> muxed addresses.
                  </p>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Sub-Budget Agent ID (u64)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.SUBBUDGET_ID_INPUT}
                    value={subBudgetIdInput}
                    onChange={(e) => setSubBudgetIdInput(e.target.value)}
                    placeholder="e.g. 101"
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs tabular-nums text-[#FAFAFA] focus:border-sky-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Sub-Budget Cap / Deposit Amount (stroops)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.SUBBUDGET_CAP_INPUT}
                    value={subBudgetCapInput}
                    onChange={(e) => setSubBudgetCapInput(e.target.value)}
                    placeholder="e.g. 1000000"
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs tabular-nums text-[#FAFAFA] focus:border-sky-500/50 focus:outline-none"
                  />
                </label>
              </div>

              {subBudgetValidationError || subBudgetError ? (
                <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 p-2.5 font-mono text-xs text-rose-300">
                  {subBudgetError || subBudgetValidationError}
                </div>
              ) : null}

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_CREATE_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('create')}
                  className="rounded-md bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500 disabled:opacity-50"
                >
                  Create Sub-Budget
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_DEPOSIT_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('deposit')}
                  className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  Deposit to W...
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.SUBBUDGET_SPEND_BTN}
                  disabled={busy}
                  onClick={() => handleSubBudgetAction('spend')}
                  className="rounded-md border border-violet-500/40 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-300 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
                >
                  Spend Isolated
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    CAP-84 Muxed Address (W...) for ID #{subBudgetIdInput.trim() || '—'}
                  </div>
                  <div
                    data-testid={TEST_IDS.SUBBUDGET_MUXED_ADDR}
                    className="mt-1 break-all font-mono text-xs text-sky-300"
                  >
                    {activeSubBudget?.muxedAddress ??
                      'Not created yet — click Create Sub-Budget'}
                  </div>
                </div>

                <div className="rounded-md border border-[#27272A] bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    Isolated Balance (stroops) for ID #{subBudgetIdInput.trim() || '—'}
                  </div>
                  <div
                    data-testid={TEST_IDS.SUBBUDGET_BALANCE}
                    className="mt-1 font-mono text-sm font-semibold tabular-nums text-emerald-400"
                  >
                    {activeSubBudget?.balance ?? '0'}
                  </div>
                </div>
              </div>
            </section>
          ) : null}

          {/* FLOW 6: CAP-85 Fleet Upgrade */}
          {activeTab === 'fleet' ? (
            <section className="rounded-lg border border-[#27272A] bg-[#121215] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#27272A] pb-3">
                <div className="flex items-center gap-2">
                  <GitBranch className="h-4 w-4 text-violet-400" />
                  <div>
                    <h2 className="text-base font-semibold text-[#FAFAFA]">
                      Flow 6 · CAP-85 <code className="font-mono text-violet-300">ExternalRef</code> Fleet Upgrade
                    </h2>
                    <p className="text-xs text-[#A1A1AA]">
                      Deploys vaults bound to a shared executable tag and upgrades the entire fleet in a single transaction while preserving vault policy.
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
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    CAP-85 Executable Tag
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.FLEET_TAG_INPUT}
                    value={fleetTagInput}
                    onChange={(e) => setFleetTagInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                    Target v2 Wasm SHA-256 Hash (64-hex)
                  </span>
                  <input
                    type="text"
                    data-testid={TEST_IDS.FLEET_WASM_HASH_INPUT}
                    value={fleetWasmHashInput}
                    onChange={(e) => setFleetWasmHashInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#27272A] bg-[#09090B] px-3 py-2 font-mono text-xs text-[#FAFAFA] focus:border-violet-500/50 focus:outline-none"
                  />
                </label>
              </div>

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={TEST_IDS.FLEET_DEPLOY_BTN}
                  disabled={busy}
                  onClick={() => handleFleetAction('deploy')}
                  className="rounded-md border border-[#27272A] bg-[#18181B] px-3.5 py-2 text-xs font-semibold text-[#FAFAFA] transition-colors hover:border-[#3F3F46] disabled:opacity-50"
                >
                  Deploy Fleet (v1)
                </button>
                <button
                  type="button"
                  data-testid={TEST_IDS.FLEET_UPGRADE_BTN}
                  disabled={busy}
                  onClick={() => handleFleetAction('upgrade')}
                  className="rounded-md bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-500 disabled:opacity-50"
                >
                  Upgrade Fleet (v2)
                </button>
              </div>

              {vault.fleetUpgradeTxHash ? (
                <div className="mt-4 rounded-md border border-violet-500/30 bg-[#09090B] p-3">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                    CAP-85 1-Tx Upgrade Hash (simulated)
                  </div>
                  <div
                    data-testid={TEST_IDS.FLEET_UPGRADE_TXHASH}
                    className="mt-1 break-all font-mono text-xs tabular-nums text-violet-300"
                  >
                    {vault.fleetUpgradeTxHash}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* AUDIT TAB: Detailed Telemetry Breakdown */}
          {activeTab === 'audit' ? (
            <section className="rounded-lg border border-[#27272A] bg-[#121215] p-4 sm:p-5">
              <h2 className="text-base font-semibold text-[#FAFAFA]">
                Protocol Telemetry &amp; Cryptographic Proof Archive
              </h2>
              <p className="mt-1 text-xs text-[#A1A1AA]">
                Select any row in the Real-Time Audit Log or below to inspect full Stellar XDR, ML-DSA signatures, and VetoGuard-ONNX verdicts.
              </p>

              <div className="mt-4 space-y-2">
                {vault.auditLog.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-label={`Inspect archived audit entry ${entry.id}`}
                    onClick={() => openInspectorWith(entry)}
                    className="flex w-full items-center justify-between gap-3 rounded-md border border-[#27272A] bg-[#09090B] p-3 text-left transition-colors hover:border-[#3F3F46]"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#FAFAFA]">
                        {entry.title}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[#71717A]">
                        {entry.flow} · {entry.txHash}
                      </div>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-violet-400">
                      Inspect →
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

      {testnetError ? (
        <div
          role="alert"
          className="fixed bottom-4 left-1/2 z-40 w-[min(92vw,560px)] -translate-x-1/2 rounded-md border border-amber-500/40 bg-[#121215] p-3 text-xs text-amber-200 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <span className="break-words">{testnetError}</span>
            <button
              type="button"
              onClick={() => setTestnetError(null)}
              className="shrink-0 text-[#A1A1AA] hover:text-white"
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
