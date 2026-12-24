'use client';

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import {
  CheckCircle,
  Cpu,
  Fingerprint,
  GitBranch,
  Key,
  Lightning,
  LockKey,
  ShieldCheck,
  Stack,
} from '@phosphor-icons/react';

export function SpotlightCard({
  children,
  className = '',
  glowColor = 'rgba(48, 209, 88, 0.18)',
}: {
  children: ReactNode;
  className?: string;
  glowColor?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0, active: false });

  const handleMove = (e: MouseEvent<HTMLDivElement>) => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top, active: true });
  };

  return (
    <div
      ref={ref}
      onMouseMove={handleMove}
      onMouseLeave={() => setPos((p) => ({ ...p, active: false }))}
      className={`group relative overflow-hidden rounded-[18px] border border-white/[0.08] bg-[#0a0a0e]/90 transition-all duration-300 hover:border-white/[0.18] ${className}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: pos.active ? 1 : 0,
          background: `radial-gradient(360px circle at ${pos.x}px ${pos.y}px, ${glowColor}, transparent 68%)`,
        }}
      />
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}

const MARQUEE_ROW_1 = [
  { label: 'CAP-87 · 33B ML-DSA-44/65', color: '#a78bfa', Icon: Fingerprint },
  { label: 'ONNX INT8 · 8.35 ms p50', color: '#30d158', Icon: Cpu },
  { label: 'CAP-84 · W... Muxed Sub-Budgets', color: '#ff9f0a', Icon: Stack },
  { label: 'CAP-85 · One-Tx Fleet Upgrade', color: '#38bdf8', Icon: GitBranch },
  { label: 'CAP-88 · Dual-Window Cooldown', color: '#30d158', Icon: ShieldCheck },
  { label: 'Zero External API Keys', color: '#38bdf8', Icon: Key },
];

const MARQUEE_ROW_2 = [
  { label: '99.44% Held-Out Accuracy', color: '#30d158', Icon: CheckCircle },
  { label: 'FIPS 204 Native Soroban Verify', color: '#a78bfa', Icon: LockKey },
  { label: 'HTTP 402 · x402 / MPP Ready', color: '#38bdf8', Icon: Lightning },
  { label: '5.77 MB Local Model Footprint', color: '#ff9f0a', Icon: Cpu },
  { label: 'Hybrid AND · __check_auth', color: '#30d158', Icon: ShieldCheck },
  { label: 'Quantum Kill-Switch (Tier 2)', color: '#a78bfa', Icon: Fingerprint },
];

function MarqueePill({
  label,
  color,
  Icon,
}: {
  label: string;
  color: string;
  Icon: typeof Cpu;
}) {
  return (
    <div className="mx-2 flex shrink-0 items-center gap-2.5 rounded-full border border-white/[0.08] bg-[#0c0d12]/90 px-4 py-2 font-mono text-[11px] text-[rgba(235,235,245,0.82)] backdrop-blur-sm transition-colors hover:border-white/20 hover:text-white">
      <Icon size={15} weight="duotone" style={{ color }} />
      <span>{label}</span>
    </div>
  );
}

export function KineticMarquee() {
  return (
    <div className="veto-marquee-mask relative mx-auto w-full max-w-[1280px] space-y-3 overflow-hidden py-4">
      <div className="veto-marquee-track-left">
        {[...MARQUEE_ROW_1, ...MARQUEE_ROW_1].map((item, idx) => (
          <MarqueePill key={`r1-${idx}`} {...item} />
        ))}
      </div>
      <div className="veto-marquee-track-right">
        {[...MARQUEE_ROW_2, ...MARQUEE_ROW_2].map((item, idx) => (
          <MarqueePill key={`r2-${idx}`} {...item} />
        ))}
      </div>
    </div>
  );
}

export function CountUpTicker({
  target,
  decimals = 0,
  suffix = '',
  className = '',
}: {
  target: number;
  decimals?: number;
  suffix?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState(target);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setValue(target);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setInView(true);
          } else if (entry.boundingClientRect.top > 0) {
            setInView(false);
            setValue(0);
          }
        });
      },
      { threshold: 0.25 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);

  useEffect(() => {
    if (!inView) return;
    let raf = 0;
    const duration = 900;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(target * eased);
      if (t < 1) raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [inView, target]);

  return (
    <span ref={ref} className={`tabular-nums ${className}`}>
      {value.toFixed(decimals)}
      {suffix}
    </span>
  );
}

type TerminalStep =
  | { kind: 'cmd'; text: string }
  | { kind: 'out'; text: string; tone: 'muted' | 'ok' | 'pq' | 'info' | 'white' };

const TERMINAL_STEPS: TerminalStep[] = [
  { kind: 'cmd', text: 'npm install @veto402/sdk' },
  { kind: 'out', text: 'added packages in 2.4s', tone: 'muted' },
  { kind: 'out', text: '✓ @veto402/sdk@0.1.0 installed (ML-DSA · CAP-84/85 · ONNX)', tone: 'ok' },
  { kind: 'cmd', text: 'npx veto402-mcp' },
  { kind: 'out', text: '[veto402-mcp] Starting stdio server (zero-secret mode)...', tone: 'muted' },
  { kind: 'out', text: '✓ VetoGuard-ONNX INT8 loaded (5.77 MB · 0 API keys)', tone: 'ok' },
  { kind: 'out', text: '✓ ML-DSA-44/65 signer ready (33B CAP-87 commitment)', tone: 'pq' },
  { kind: 'out', text: '✓ Tools: veto402_get_policy · veto402_check_risk · veto402_pay_x402', tone: 'info' },
];

export function LiveSdkTerminal() {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [charIdx, setCharIdx] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setStepIdx(TERMINAL_STEPS.length);
      setCharIdx(0);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setActive(true);
          } else if (entry.boundingClientRect.top > 0) {
            setActive(false);
            setStepIdx(0);
            setCharIdx(0);
          }
        });
      },
      { threshold: 0.3 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active || stepIdx >= TERMINAL_STEPS.length) return;
    const current = TERMINAL_STEPS[stepIdx];
    if (!current) return;
    if (current.kind === 'cmd') {
      if (charIdx < current.text.length) {
        const t = window.setTimeout(() => setCharIdx((n) => n + 1), 36);
        return () => window.clearTimeout(t);
      }
      const t = window.setTimeout(() => {
        setStepIdx((n) => n + 1);
        setCharIdx(0);
      }, 280);
      return () => window.clearTimeout(t);
    }
    const t = window.setTimeout(() => {
      setStepIdx((n) => n + 1);
      setCharIdx(0);
    }, 240);
    return () => window.clearTimeout(t);
  }, [active, stepIdx, charIdx]);

  const toneClass = (tone: 'muted' | 'ok' | 'pq' | 'info' | 'white') => {
    switch (tone) {
      case 'ok':
        return 'text-[#30d158]';
      case 'pq':
        return 'text-[#c4b5fd]';
      case 'info':
        return 'text-[#38bdf8]';
      case 'white':
        return 'text-white font-semibold';
      default:
        return 'text-[rgba(235,235,245,0.6)]';
    }
  };

  return (
    <div
      ref={ref}
      className="mt-4 overflow-hidden rounded-[12px] border border-white/[0.08] bg-[#040407]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.02] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-[#ff5f56]/80" />
          <span className="h-2 w-2 rounded-full bg-[#ffbd2e]/80" />
          <span className="h-2 w-2 rounded-full bg-[#27c93f]/80" />
        </div>
        <span className="font-mono text-[10px] text-[rgba(235,235,245,0.42)]">
          veto402 — zsh
        </span>
      </div>
      <div className="min-h-[188px] space-y-1.5 p-3.5 font-mono text-[11px] leading-relaxed">
        {TERMINAL_STEPS.map((step, idx) => {
          if (idx > stepIdx) return null;
          const isCurrent = idx === stepIdx;
          if (step.kind === 'cmd') {
            const text = isCurrent ? step.text.slice(0, charIdx) : step.text;
            return (
              <div key={idx} className={`text-white ${idx > 0 ? 'pt-2' : ''}`}>
                <span className="mr-2 text-[#30d158]">$</span>
                <span>{text}</span>
                {isCurrent && (
                  <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[#30d158] align-middle" />
                )}
              </div>
            );
          }
          return (
            <div key={idx} className={`${toneClass(step.tone)} transition-all duration-300`}>
              {step.text}
            </div>
          );
        })}
        {stepIdx >= TERMINAL_STEPS.length && (
          <div className="pt-1 text-white">
            <span className="mr-2 text-[#30d158]">$</span>
            <span className="inline-block h-3.5 w-1.5 animate-pulse bg-[#30d158] align-middle" />
          </div>
        )}
      </div>
    </div>
  );
}
