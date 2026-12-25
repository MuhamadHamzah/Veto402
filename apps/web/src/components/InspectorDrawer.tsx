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
      className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-line bg-panel shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-silver">
            Cryptographic Inspector
          </h2>
          <p className="font-mono text-[11px] text-muted">
            {entry ? `${entry.flow} · ${entry.status}` : 'No event selected'}
          </p>
        </div>
        <button
          type="button"
          data-testid={TEST_IDS.INSPECTOR_CLOSE}
          aria-label="Close Inspector Drawer"
          onClick={onClose}
          className="rounded-[4px] border border-line bg-[#18181B] p-1.5 text-muted transition-colors hover:border-[#3F3F46] hover:text-silver"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        <div>
          <div className="mb-1 text-xs text-muted">
            What the AI guard decided
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_RISK}
            className="rounded-[4px] border border-line bg-canvas p-2.5 font-mono text-xs text-emerald-400 break-words"
          >
            {entry?.riskSummary || 'Select an event first'}
          </div>
        </div>

        <div>
          <div className="mb-1 text-xs text-muted">
            Transaction hash
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_TXHASH}
            className="rounded-[4px] border border-line bg-canvas p-2.5 font-mono text-xs tabular-nums text-silver break-all"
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
          <div className="mb-1 text-xs text-muted">
            Signature
          </div>
          <div
            data-testid={TEST_IDS.INSPECTOR_SIG}
            className="max-h-32 overflow-y-auto rounded-[4px] border border-line bg-canvas p-2.5 font-mono text-[11px] text-violet-300 break-all"
          >
            {entry?.signature || '—'}
          </div>
        </div>

        <div>
          <div className="mb-1 text-xs text-muted">
            Raw Stellar transaction (XDR)
          </div>
          <pre
            data-testid={TEST_IDS.INSPECTOR_XDR}
            className="max-h-48 overflow-y-auto whitespace-pre-wrap break-all rounded-[4px] border border-line bg-canvas p-2.5 font-mono text-[11px] text-muted"
          >
            {entry?.xdr || '—'}
          </pre>
        </div>

        {entry?.explorerUrl ? (
          <a
            href={entry.explorerUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-full items-center justify-center rounded-[4px] border border-sky-500/30 bg-sky-500/10 px-3 py-2 font-mono text-xs font-medium text-sky-400 transition-colors hover:bg-sky-500/20"
          >
            See it on the Stellar explorer ↗
          </a>
        ) : null}
      </div>
    </aside>
  );
}
