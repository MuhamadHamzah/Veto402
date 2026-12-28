'use client';

import { useEffect, useState } from 'react';
import { Wire } from './CircuitBridge';

interface StageMachineSpec {
  id: string;
  layer: string;
  title: string;
  tech: string;
  subtitle: string;
  accent: string;
  topA: string;
  topB: string;
  kind: 'chip' | 'relay' | 'vault';
}

const STAGE_MACHINES: StageMachineSpec[] = [
  {
    id: 'guard',
    layer: 'Layer 1',
    title: 'AI gate',
    tech: 'VetoGuard-ONNX',
    subtitle:
      'A local model compares what the agent intended with what the request asks for. If they differ, it withholds its co-signature.',
    accent: '#30d158',
    topA: '#123322',
    topB: '#0b1a12',
    kind: 'chip',
  },
  {
    id: 'rail',
    layer: 'Layer 2',
    title: 'Payment rail',
    tech: 'x402 v2 / MPP',
    subtitle:
      "Bundles the agent's Ed25519 signature and the ML-DSA-44 co-signature into one payment authorization.",
    accent: '#38bdf8',
    topA: '#1d3c5f',
    topB: '#0f1f33',
    kind: 'relay',
  },
  {
    id: 'vault',
    layer: 'Layer 3',
    title: 'Vault',
    tech: 'Soroban __check_auth',
    subtitle:
      'Checks the co-signature, allowlist, caps and cooldown on-chain. If anything is missing, the ledger rejects the payment.',
    accent: '#a78bfa',
    topA: '#2a1d4f',
    topB: '#140f24',
    kind: 'vault',
  },
];

function MiniMachineSvg({
  spec,
  active,
}: {
  spec: StageMachineSpec;
  active: boolean;
}) {
  const gradId = `mm-top-${spec.id}`;
  return (
    <svg
      viewBox="0 0 180 120"
      className="-mx-[21px] h-[84px] w-[126px] overflow-visible sm:mx-0 sm:row-span-2 sm:h-[104px] sm:w-full"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={spec.topA} />
          <stop offset="100%" stopColor={spec.topB} />
        </linearGradient>
      </defs>

      {/* Subtle glow disc under mini machine */}
      <ellipse
        cx="90"
        cy="98"
        rx="54"
        ry="13"
        fill={spec.accent}
        fillOpacity={active ? 0.14 : 0.04}
        className="transition-opacity duration-500"
      />

      {/* Base isometric block common silhouette */}
      <g
        style={{
          transform: active ? 'translateY(-3px)' : 'translateY(0px)',
          transition: 'transform 380ms cubic-bezier(.32,.72,0,1)',
        }}
      >
        {/* Left face */}
        <polygon
          points="36,54 90,82 90,104 36,76"
          fill="#101319"
          stroke={spec.accent}
          strokeOpacity={active ? 0.85 : 0.35}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Right face */}
        <polygon
          points="144,54 90,82 90,104 144,76"
          fill="#0a0c10"
          stroke={spec.accent}
          strokeOpacity={active ? 0.6 : 0.25}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        {/* Top face */}
        <polygon
          points="90,26 144,54 90,82 36,54"
          fill={`url(#${gradId})`}
          stroke={spec.accent}
          strokeOpacity={active ? 0.95 : 0.45}
          strokeWidth="1.35"
          strokeLinejoin="round"
        />

        {/* Machine-specific top artwork */}
        {spec.kind === 'chip' && (
          <>
            <g transform="translate(90, 54) scale(1, 0.5) rotate(45)">
              {Array.from({ length: 9 }, (_, i) => {
                const col = i % 3;
                const row = Math.floor(i / 3);
                return (
                  <rect
                    key={i}
                    x={-22 + col * 16}
                    y={-22 + row * 16}
                    width={12}
                    height={12}
                    rx={2}
                    fill={spec.accent}
                    fillOpacity={active ? (i % 2 === 0 ? 0.65 : 0.3) : 0.16}
                    stroke={spec.accent}
                    strokeOpacity={active ? 0.95 : 0.4}
                    strokeWidth="1"
                  />
                );
              })}
            </g>
            {[0, 1, 2, 3].map((i) => (
              <line
                key={i}
                x1={46 + i * 11}
                y1={70 + i * 5.5}
                x2={46 + i * 11}
                y2={80 + i * 5.5}
                stroke={spec.accent}
                strokeOpacity={active ? 0.85 : 0.35}
                strokeWidth="2"
                strokeLinecap="round"
              />
            ))}
          </>
        )}

        {spec.kind === 'relay' && (
          <>
            <ellipse
              cx="90"
              cy="54"
              rx="28"
              ry="13"
              fill="none"
              stroke={spec.accent}
              strokeOpacity={active ? 0.9 : 0.4}
              strokeWidth="1.3"
              strokeDasharray="6 5"
              className={active ? 'veto-ring-spin' : undefined}
            />
            <polygon
              points="90,42 104,54 90,66 76,54"
              fill={spec.accent}
              fillOpacity={active ? 0.35 : 0.14}
              stroke={spec.accent}
              strokeWidth="1.2"
            />
            <circle cx="90" cy="54" r="3.2" fill={spec.accent} />
            <line x1="100" y1="86" x2="134" y2="69" stroke={spec.accent} strokeOpacity="0.6" strokeWidth="1.6" />
          </>
        )}

        {spec.kind === 'vault' && (
          <>
            <polygon
              points="90,34 128,54 90,74 52,54"
              fill="none"
              stroke={spec.accent}
              strokeOpacity={active ? 0.65 : 0.3}
              strokeWidth="1"
            />
            <g transform="translate(63, 79) skewY(27)">
              <circle cx="0" cy="0" r="8.5" fill="#0d0a1a" stroke={spec.accent} strokeWidth="1.2" />
              <circle
                cx="0"
                cy="0"
                r="5.5"
                fill="none"
                stroke="#ddd6fe"
                strokeWidth="1.3"
                strokeDasharray="5 4"
                className={active ? 'veto-ring-spin' : undefined}
              />
              <circle cx="0" cy="0" r="2" fill={spec.accent} />
            </g>
            {[0, 1, 2].map((i) => (
              <line
                key={i}
                x1={104 + i * 12}
                y1={86 - i * 6}
                x2={104 + i * 12}
                y2={94 - i * 6}
                stroke={spec.accent}
                strokeOpacity={active ? 0.75 : 0.35}
                strokeWidth="2"
                strokeLinecap="round"
              />
            ))}
          </>
        )}
      </g>
    </svg>
  );
}

export function PipelineStageMachines() {
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setActiveIdx((i) => (i + 1) % STAGE_MACHINES.length);
    }, 2200);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {STAGE_MACHINES.map((spec, idx) => {
        const active = idx === activeIdx;
        return (
          <a
            key={spec.id}
            href="#architecture-walkthrough"
            onMouseEnter={() => setActiveIdx(idx)}
            className="veto-panel relative grid grid-cols-[84px_1fr] items-center gap-x-5 gap-y-3 p-5 transition-colors duration-300 sm:grid-cols-[150px_1fr] lg:flex lg:flex-col lg:items-stretch lg:gap-4 lg:p-6"
            style={{ borderColor: active ? `${spec.accent}80` : undefined }}
          >
            {/* The first line comes from the decision card, on tablets at the right */}
            <Wire
              gap={idx ? '1rem' : '2rem'}
              from={STAGE_MACHINES[idx - 1]?.accent}
              color={spec.accent}
              className={idx ? 'left-1/2' : 'left-1/2 md:left-[75.8%]'}
            />
            <MiniMachineSvg spec={spec} active={active} />
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="veto-display text-xl text-white">{spec.title}</h3>
                <span className="shrink-0 text-xs font-medium" style={{ color: spec.accent }}>
                  {spec.layer}
                </span>
              </div>
              <div className="mt-1 font-mono text-xs text-muted">{spec.tech}</div>
            </div>
            <p className="col-span-2 text-sm leading-relaxed text-muted sm:col-span-1 lg:-mt-1">
              {spec.subtitle}
            </p>
          </a>
        );
      })}
    </div>
  );
}
