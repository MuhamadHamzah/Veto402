'use client';

/** Pieces that the interactive pages share. */
import { useState, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';

export const inputClass =
  'mt-1 w-full rounded border border-line bg-canvas px-2.5 py-2 font-mono text-xs text-silver focus:border-emerald/60 focus:outline-none';
export const quietButton =
  'rounded-[4px] border border-line px-3 py-2 text-xs text-silver transition-colors hover:border-white/30 hover:text-white disabled:opacity-50';
export const linkClass = 'text-[#38bdf8] hover:underline';

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[6px] border border-line bg-panel p-4 sm:p-5">
      <h2 className="text-[15px] font-semibold text-white">{title}</h2>
      <div className="mt-3 space-y-3 text-[13px] leading-relaxed text-muted">{children}</div>
    </section>
  );
}

export function TxLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex items-center gap-1 ${linkClass}`}
    >
      {children}
      <ArrowUpRight className="h-3.5 w-3.5" />
    </a>
  );
}

export function CopyButton({ text, children }: { text: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  return (
    <button type="button" className={quietButton} onClick={() => void copy()}>
      {copied ? 'Copied' : children}
    </button>
  );
}

/** What a person typed as the limits of an agent, in units of the asset. */
export interface LimitText {
  perTx: string;
  daily: string;
}

export function LimitFields({
  asset,
  value,
  onChange,
}: {
  asset: string;
  value: LimitText;
  onChange: (value: LimitText) => void;
}) {
  return (
    <>
      <label className="block text-xs">
        {asset} per payment
        <input
          className={inputClass}
          inputMode="decimal"
          value={value.perTx}
          onChange={(e) => onChange({ ...value, perTx: e.target.value })}
        />
      </label>
      <label className="block text-xs">
        {asset} per 24 hours
        <input
          className={inputClass}
          inputMode="decimal"
          value={value.daily}
          onChange={(e) => onChange({ ...value, daily: e.target.value })}
        />
      </label>
    </>
  );
}
