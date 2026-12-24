'use client';

import { useEffect, useState } from 'react';

interface StageMachineSpec {
  id: string;
  num: string;
  layer: string;
  title: string;
  subtitle: string;
  metric: string;
  accent: string;
  topA: string;
  topB: string;
  kind: 'server' | 'chip' | 'relay' | 'vault';
}

const STAGE_MACHINES: StageMachineSpec[] = [
  {
    id: 'ingest',
    num: '[01]',
    layer: 'STEP 01 · INGEST',
    title: 'Agent x402 Router',
    subtitle: 'Parses HTTP 402 PAYMENT-REQUIRED & hashes intent.',
    metric: 'Tier 0 Ed25519',
    accent: '#38bdf8',
    topA: '#1d3c5f',
    topB: '#0f1f33',
    kind: 'server',
  },
  {
    id: 'guard',
    num: '[02]',
    layer: 'LAYER 01 · AI GATE',
    title: 'VetoGuard-ONNX',
    subtitle: 'INT8 Cross-Transformer scores intent vs payload.',
    metric: '8.35 ms · 99.44%',
    accent: '#30d158',
    topA: '#123322',
    topB: '#0b1a12',
    kind: 'chip',
  },
  {
    id: 'rail',
    num: '[03]',
    layer: 'LAYER 02 · RAIL',
    title: 'Hybrid Auth Engine',
    subtitle: 'Bundles Ed25519 + 33B ML-DSA-44 co-signature.',
    metric: 'CAP-87 · 2-Step Sim',
    accent: '#ff9f0a',
    topA: '#3d280c',
    topB: '#1c1206',
    kind: 'relay',
  },
  {
    id: 'vault',
    num: '[04]',
    layer: 'LAYER 03 · P30 VAULT',
    title: 'Soroban __check_auth',
    subtitle: 'Verifies caps, cooldown & native FIPS 204 proof.',
    metric: 'Finality ~5s · P30',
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
      className="h-[104px] w-full overflow-visible"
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
        {spec.kind === 'server' && (
          <>
            <polygon
              points="90,12 132,34 90,56 48,34"
              fill="#112238"
              stroke={spec.accent}
              strokeOpacity={active ? 0.9 : 0.45}
              strokeWidth="1.1"
            />
            {[0, 1, 2].map((i) => (
              <circle
                key={i}
                cx={52 + i * 10}
                cy={72 + i * 5}
                r="2"
                fill={i === 0 ? spec.accent : '#30d158'}
                opacity={active ? 1 : 0.45}
              />
            ))}
            <line x1="100" y1="84" x2="132" y2="68" stroke={spec.accent} strokeOpacity="0.5" strokeWidth="1.5" />
            <line x1="100" y1="90" x2="124" y2="78" stroke={spec.accent} strokeOpacity="0.35" strokeWidth="1.5" />
          </>
        )}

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
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {STAGE_MACHINES.map((spec, idx) => {
        const active = idx === activeIdx;
        return (
          <a
            key={spec.id}
            href="#architecture-walkthrough"
            onMouseEnter={() => setActiveIdx(idx)}
            className="group relative flex flex-col overflow-hidden rounded-[14px] border bg-[#070709] p-4 transition-all duration-300"
            style={{
              borderColor: active ? `${spec.accent}66` : 'rgba(255,255,255,0.09)',
            }}
          >
            {/* Top connector socket receiving the curved circuit line from CircuitBridge */}
            <div
              className="pointer-events-none absolute top-0 left-1/2 hidden h-3 w-[2px] -translate-x-1/2 lg:block"
              style={{
                background: `linear-gradient(180deg, ${spec.accent} 0%, transparent 100%)`,
              }}
            />

            <div className="flex items-center justify-between font-mono text-[10px] tracking-[0.1em]">
              <span style={{ color: spec.accent }}>{spec.layer}</span>
              <span className="text-[rgba(235,235,245,0.42)]">{spec.num}</span>
            </div>

            <div className="my-2">
              <MiniMachineSvg spec={spec} active={active} />
            </div>

            <div className="mt-auto">
              <div className="text-sm font-semibold text-white">{spec.title}</div>
              <p className="mt-1 text-[12px] leading-relaxed text-[rgba(235,235,245,0.58)]">
                {spec.subtitle}
              </p>
              <div
                className="mt-3 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px]"
                style={{
                  borderColor: `${spec.accent}44`,
                  backgroundColor: `${spec.accent}14`,
                  color: spec.accent,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: spec.accent }}
                />
                {spec.metric}
              </div>
            </div>
          </a>
        );
      })}
    </div>
  );
}
