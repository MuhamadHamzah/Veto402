'use client';

import { ArrowRight, Cpu, Lock, ShieldCheck } from 'lucide-react';
import { formatXlm } from '@/lib/format';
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
    <div className="space-y-3 max-lg:order-last">
      {/* Deterministic Policy Summary (strictly invariant across Fleet Upgrade and Tier 1 Escalation) */}
      <section
        data-testid={TEST_IDS.POLICY_SUMMARY}
        aria-label="Tier 0 Vault Policy Summary"
        className="grid grid-cols-2 gap-3 rounded-[6px] border border-line bg-panel p-3.5 sm:grid-cols-4"
      >
        <div>
          <div className="text-xs text-muted">
            Limit per payment
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-silver">
            {formatXlm(vault.policy.perTxCap)}
            <span className="block text-[10px] font-normal text-muted">
              {vault.policy.perTxCap} stroops
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-muted">
            Limit per 24 hours
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-silver">
            {formatXlm(vault.policy.dailyCap)}
            <span className="block text-[10px] font-normal text-muted">
              {vault.policy.dailyCap} stroops
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-muted">
            Pause between payments
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-silver">
            {vault.policy.minSecCooldown} seconds
            <span className="block text-[10px] font-normal text-muted">
              and {vault.policy.minLedgerCooldown} ledger
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-muted">
            Allowed to receive
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-silver">
            {vault.policy.allowlist.length} {vault.policy.allowlist.length === 1 ? 'address' : 'addresses'}
            <span className="block text-[10px] font-normal text-muted">AI co-signature required</span>
          </div>
        </div>
      </section>

      {/* Clickable 3-Layer Security Pipeline Timeline */}
      <button
        type="button"
        data-testid={TEST_IDS.PIPELINE_TIMELINE}
        onClick={onInspectLatest}
        className="w-full rounded-[6px] border border-line bg-panel p-3 text-left transition-colors hover:border-[#3F3F46] hover:bg-[#18181B]"
      >
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-xs text-muted">
            Every payment passes three checks
          </span>
          <span className="shrink-0 font-mono text-[10px] text-violet-400">
            Latest proof →
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex items-center gap-2 rounded border border-line bg-canvas px-2.5 py-2">
            <Lock className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-silver">
                1. The agent asks to pay
              </div>
              <div className="truncate font-mono text-[10px] text-muted">
                Ed25519 signature
              </div>
            </div>
            <ArrowRight className="ml-auto hidden h-3.5 w-3.5 text-[#52525B] sm:block" />
          </div>

          <div className="flex items-center gap-2 rounded border border-line bg-canvas px-2.5 py-2">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-violet-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-silver">
                2. AI guard co-signs
              </div>
              <div className="truncate font-mono text-[10px] text-muted">
                ML-DSA-44, quantum-safe
              </div>
            </div>
            <ArrowRight className="ml-auto hidden h-3.5 w-3.5 text-[#52525B] sm:block" />
          </div>

          <div className="flex items-center gap-2 rounded border border-line bg-canvas px-2.5 py-2">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-silver">
                3. The vault checks its rules
              </div>
              <div className="truncate font-mono text-[10px] text-muted">
                Soroban __check_auth
              </div>
            </div>
          </div>
        </div>
      </button>
    </div>
  );
}
