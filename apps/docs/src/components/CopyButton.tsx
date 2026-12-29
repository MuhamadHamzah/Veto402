'use client';

import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface Props {
  /** The text, or a function that finds it when it is needed. */
  text: string | (() => string);
  label: string;
  /** Shows only the icon. The label is then for screen readers. */
  compact?: boolean;
  className?: string;
}

export function CopyButton({ text, label, compact, className = '' }: Props) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = () =>
    navigator.clipboard.writeText(typeof text === 'string' ? text : text()).then(
      () => setCopied(true),
      () => undefined
    );

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={compact ? (copied ? 'Copied' : label) : undefined}
      className={`inline-flex items-center justify-center gap-2 transition-colors ${className}`}
    >
      {copied ? <Check className="h-4 w-4 text-emerald" /> : <Copy className="h-4 w-4" />}
      {!compact && <span aria-live="polite">{copied ? 'Copied' : label}</span>}
    </button>
  );
}
