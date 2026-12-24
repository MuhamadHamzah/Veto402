'use client';

import { ArrowRight, Cpu, Lock, ShieldCheck } from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import type { VaultState } from '@/lib/types';

interface PolicyPipelineStripProps {
  vault: VaultState;
  onInspectLatest: () => void;
}

export function PolicyPipelineStrip({
  vault,
  onInspectLatest,
}: PolicyPipelineStripProps) {
  return (
    <div className="space-y-3">
      {/* Deterministic Policy Summary (strictly invariant across Fleet Upgrade and Tier 1 Escalation) */}
      <section
        data-testid={TEST_IDS.POLICY_SUMMARY}
        aria-label="Tier 0 Vault Policy Summary"
        className="grid grid-cols-2 gap-3 rounded-[14px] border border-[rgba(255,255,255,0.09)] bg-[#0b0b0c] p-3.5 sm:grid-cols-4"
      >
        <div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Per-Tx Cap (Tier 0)
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#FAFAFA]">
            {vault.policy.perTxCap} stroops
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Daily Cap (24h)
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#FAFAFA]">
            {vault.policy.dailyCap} stroops
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            CAP-88 Cooldown
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-[#FAFAFA]">
            {vault.policy.minLedgerCooldown}L / {vault.policy.minSecCooldown}s
          </div>
        </div>
        <div>
          <div className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Co-Sig &amp; Allowlist
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-violet-400">
            ML-DSA-44 · {vault.policy.allowlist.length} allowlisted
          </div>
        </div>
      </section>

      {/* Clickable 3-Layer Security Pipeline Timeline */}
      <button
        type="button"
        data-testid={TEST_IDS.PIPELINE_TIMELINE}
        onClick={onInspectLatest}
        className="w-full rounded-lg border border-[#27272A] bg-[#121215] p-3 text-left transition-colors hover:border-[#3F3F46] hover:bg-[#18181B]"
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-[#A1A1AA]">
            3-Layer Cryptographic Firewall Pipeline
          </span>
          <span className="font-mono text-[10px] text-violet-400">
            Click to inspect latest XDR &amp; proofs →
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex items-center gap-2 rounded border border-[#27272A] bg-[#09090B] px-2.5 py-2">
            <Lock className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#FAFAFA]">
                1. Ed25519 Agent Intent
              </div>
              <div className="truncate font-mono text-[10px] text-[#71717A]">
                Tier 0 Key + Caps
              </div>
            </div>
            <ArrowRight className="ml-auto hidden h-3.5 w-3.5 text-[#52525B] sm:block" />
          </div>

          <div className="flex items-center gap-2 rounded border border-[#27272A] bg-[#09090B] px-2.5 py-2">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-violet-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#FAFAFA]">
                2. VetoGuard-ONNX + ML-DSA-44
              </div>
              <div className="truncate font-mono text-[10px] text-[#71717A]">
                veto402:risk-ok:v1
              </div>
            </div>
            <ArrowRight className="ml-auto hidden h-3.5 w-3.5 text-[#52525B] sm:block" />
          </div>

          <div className="flex items-center gap-2 rounded border border-[#27272A] bg-[#09090B] px-2.5 py-2">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#FAFAFA]">
                3. Soroban __check_auth
              </div>
              <div className="truncate font-mono text-[10px] text-[#71717A]">
                CAP-87 + Tier 1/2 Veto
              </div>
            </div>
          </div>
        </div>
      </button>
    </div>
  );
}
