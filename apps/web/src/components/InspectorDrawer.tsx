'use client';

import { X } from 'lucide-react';
import { TEST_IDS } from '@/lib/test-ids';
import type { AuditEntry } from '@/lib/types';

interface InspectorDrawerProps {
  open: boolean;
  entry: AuditEntry | null;
  onClose: () => void;
}

export function InspectorDrawer({ open, entry, onClose }: InspectorDrawerProps) {
  if (!open) {
    return null;
  }

  return (
    <aside
      data-testid={TEST_IDS.INSPECTOR_DRAWER}
      aria-label="Cryptographic Proof Inspector"
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-[#27272A] bg-[#121215] shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-[#27272A] px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-[#FAFAFA]">
            Cryptographic Inspector
          </h2>
          <p className="font-mono text-[11px] text-[#71717A]">
            {entry ? `${entry.flow} · ${entry.status}` : 'No event selected'}
          </p>
        </div>
        <button
          type="button"
          data-testid={TEST_IDS.INSPECTOR_CLOSE}
          aria-label="Close Inspector Drawer"
          onClick={onClose}
          className="rounded-md border border-[#27272A] bg-[#18181B] p-1.5 text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:text-[#FAFAFA]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        <div>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            VetoGuard Risk Verdict
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_RISK}
            className="rounded-md border border-[#27272A] bg-[#09090B] p-2.5 font-mono text-xs text-emerald-400 break-words"
          >
            {entry?.riskSummary || 'Awaiting transaction inspection'}
          </div>
        </div>

        <div>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Transaction Hash (SHA-256)
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_TXHASH}
            className="rounded-md border border-[#27272A] bg-[#09090B] p-2.5 font-mono text-xs tabular-nums text-[#FAFAFA] break-all"
          >
            {entry?.txHash || '—'}
          </div>
          {entry?.simulated ? (
            <p className="mt-1 text-[11px] text-amber-300">
              Simulated locally. This hash was not sent to Stellar Testnet.
            </p>
          ) : null}
        </div>

        <div>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Signature / CAP-87 Commitment
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_SIG}
            className="max-h-32 overflow-y-auto rounded-md border border-[#27272A] bg-[#09090B] p-2.5 font-mono text-[11px] text-violet-300 break-all"
          >
            {entry?.signature || '—'}
          </div>
        </div>

        <div>
          <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
            Stellar Transaction Envelope XDR
          </div>
          <pre
            data-testid={TEST_IDS.INSPECTOR_XDR}
            className="max-h-48 overflow-y-auto whitespace-pre-wrap break-all rounded-md border border-[#27272A] bg-[#09090B] p-2.5 font-mono text-[11px] text-[#A1A1AA]"
          >
            {entry?.xdr || '—'}
          </pre>
        </div>

        {entry?.explorerUrl ? (
          <a
            href={entry.explorerUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-full items-center justify-center rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2 font-mono text-xs font-medium text-sky-400 transition-colors hover:bg-sky-500/20"
          >
            View on Stellar Expert (Testnet) ↗
          </a>
        ) : null}
      </div>
    </aside>
  );
}
