'use client';

import { useState } from 'react';
import { AlertTriangle, ShieldAlert, Terminal } from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import type { AuditEntry, AuditStatus, VaultState } from '@/lib/types';

interface KillSwitchAuditPanelProps {
  vault: VaultState;
  sweepInput: string;
  onSweepInputChange: (val: string) => void;
  onConfirmKillSwitch: () => Promise<void>;
  onInspectRow: (entry: AuditEntry) => void;
  busy: boolean;
}

function statusPillClasses(status: AuditStatus): string {
  switch (status) {
    case 'SETTLED':
    case 'APPROVED':
    case 'CREATED':
    case 'UPGRADED':
    case 'DEPOSITED':
    case 'SPENT':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400';
    case 'BLOCKED':
    case 'REJECTED':
    case 'LOCKDOWN':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-400';
    case 'PROPOSED':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-400';
  }
}

export function KillSwitchAuditPanel({
  vault,
  sweepInput,
  onSweepInputChange,
  onConfirmKillSwitch,
  onInspectRow,
  busy,
}: KillSwitchAuditPanelProps) {
  const [armed, setArmed] = useState(false);

  const handleConfirm = async () => {
    await onConfirmKillSwitch();
    setArmed(false);
  };

  return (
    <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-[360px]">
      {/* Persistent Flow 5: Quantum Kill-Switch Emergency Bar */}
      <section className="rounded-[14px] border border-[#ff453a]/35 bg-[#0b0b0c] p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[#ff453a]" />
            <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[#ff453a]">
              Tier 2 Quantum Kill-Switch
            </h2>
          </div>
          {vault.quantumLockdown ? (
            <span
              data-testid={TEST_IDS.KILLSWITCH_ACTIVE_BADGE}
              className="rounded-full border border-[#ff453a]/40 bg-[#ff453a]/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#ff453a]"
            >
              QUANTUM LOCKDOWN
            </span>
          ) : (
            <span className="font-mono text-[10px] text-[rgba(235,235,245,0.45)]">
              ML-DSA-65
            </span>
          )}
        </div>

        <p className="mt-1.5 text-[11px] text-[#A1A1AA]">
          Signs <code className="font-mono text-violet-300">veto402:killswitch:v1</code> to freeze all classical Ed25519 &amp; Passkey signers and sweep funds.
        </p>

        <div className="mt-3 space-y-2">
          <label className="block">
            <span className="text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
              PQ Sweep Destination (G... / C...)
            </span>
            <input
              type="text"
              data-testid={TEST_IDS.KILLSWITCH_SWEEP_INPUT}
              value={sweepInput}
              onChange={(e) => onSweepInputChange(e.target.value)}
              placeholder="G... or C... destination"
              className="mt-1 w-full rounded border border-[#27272A] bg-[#09090B] px-2.5 py-1.5 font-mono text-[11px] text-[#FAFAFA] focus:border-rose-500/50 focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid={TEST_IDS.KILLSWITCH_TRIGGER_BTN}
              disabled={busy}
              onClick={() => setArmed(true)}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/25 disabled:opacity-50"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Trigger Kill-Switch
            </button>

            {armed || vault.quantumLockdown ? (
              <button
                type="button"
                data-testid={TEST_IDS.KILLSWITCH_CONFIRM_BTN}
                disabled={busy || vault.quantumLockdown}
                onClick={handleConfirm}
                className="inline-flex flex-1 items-center justify-center rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-50"
              >
                Confirm Lockdown
              </button>
            ) : null}
          </div>

          {vault.killSwitchTxHash ? (
            <div className="rounded border border-rose-500/25 bg-[#09090B] p-2">
              <div className="text-[10px] uppercase tracking-wider text-[#71717A]">
                Kill-Switch TX Hash
              </div>
              <div
                data-testid={TEST_IDS.KILLSWITCH_TXHASH}
                className="mt-0.5 break-all font-mono text-[11px] tabular-nums text-rose-300"
              >
                {vault.killSwitchTxHash}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* Persistent Real-Time Audit Log */}
      <section
        data-testid={TEST_IDS.AUDIT_LOG}
        aria-label="Real-time Firewall Audit Log"
        className="flex flex-1 flex-col rounded-[14px] border border-[rgba(255,255,255,0.09)] bg-[#0b0b0c] p-3.5"
      >
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#30d158]" />
            <Terminal className="h-3.5 w-3.5 text-[rgba(235,235,245,0.62)]" />
            <h2 className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-white">
              Terminal Audit Log
            </h2>
          </div>
          <span className="font-mono text-[10px] tabular-nums text-[rgba(235,235,245,0.45)]">
            live · {vault.auditLog.length} events
          </span>
        </div>

        <div className="max-h-[460px] space-y-2 overflow-y-auto pr-1">
          {vault.auditLog.map((entry) => (
            <button
              key={entry.id}
              type="button"
              data-testid={TEST_IDS.AUDIT_ROW}
              aria-label={`Inspect audit entry ${entry.id}`}
              onClick={() => onInspectRow(entry)}
              className="w-full rounded-md border border-[#27272A] bg-[#09090B] p-2.5 text-left transition-colors hover:border-[#3F3F46] hover:bg-[#18181B]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-[10px] text-[#71717A]">
                  {entry.flow}
                </span>
                <span
                  data-testid={TEST_IDS.AUDIT_STATUS_PILL}
                  className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${statusPillClasses(entry.status)}`}
                >
                  {entry.status}
                </span>
              </div>
              <div className="mt-1 text-xs font-medium text-[#FAFAFA]">
                {entry.title}
              </div>
              <div className="mt-0.5 truncate font-mono text-[10px] text-[#71717A]">
                {entry.detail}
              </div>
            </button>
          ))}
        </div>
      </section>
    </aside>
  );
}
