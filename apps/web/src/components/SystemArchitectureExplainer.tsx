'use client';

import { useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  KeyRound,
  Lock,
  Pause,
  Play,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  X,
} from 'lucide-react';

type ScenarioId = 'approved' | 'injection' | 'escalation' | 'killswitch';

interface StageSpec {
  id: string;
  num: string;
  eyebrow: string;
  title: string;
  detail: string;
  meta: string;
}

interface ScenarioConfig {
  id: ScenarioId;
  shortLabel: string;
  label: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  outcomeLabel: string;
  badgeText: string;
  httpPills: Array<{ code: string; text: string; tone: 'info' | 'ok' | 'warn' | 'err' }>;
  rules: Array<{ name: string; status: 'ALLOW' | 'VETO' | 'ESCALATE' | 'LOCKED' }>;
  checks: Array<{ label: string; stateAt: (step: number) => 'done' | 'active' | 'fail' | 'idle' }>;
  stages: StageSpec[];
}

const SCENARIOS: Record<ScenarioId, ScenarioConfig> = {
  approved: {
    id: 'approved',
    shortLabel: 'Approved x402',
    label: 'Approved x402 Settlement',
    accent: '#30d158',
    accentSoft: 'rgba(48, 209, 88, 0.14)',
    accentBorder: 'rgba(48, 209, 88, 0.42)',
    outcomeLabel: 'Settled on Protocol 30',
    badgeText: 'SETTLED · 200 OK',
    httpPills: [
      { code: '402', text: 'PAYMENT-REQUIRED', tone: 'info' },
      { code: 'SIG', text: 'ML-DSA-44 CO-SIG', tone: 'ok' },
      { code: '200', text: 'PAYMENT-RESPONSE', tone: 'ok' },
    ],
    rules: [
      { name: 'Intent', status: 'ALLOW' },
      { name: 'x402 Header', status: 'ALLOW' },
      { name: 'Payload Match', status: 'ALLOW' },
      { name: 'ONNX Score', status: 'ALLOW' },
    ],
    checks: [
      { label: '33B Hash-Committed ML-DSA-44', stateAt: (s) => (s >= 2 ? 'done' : s === 1 ? 'active' : 'idle') },
      { label: 'CAP-88 Dual-Window Cooldown', stateAt: (s) => (s >= 3 ? 'done' : s === 2 ? 'active' : 'idle') },
      { label: 'CAP-84 W... Sub-Budget Reserve', stateAt: (s) => (s >= 3 ? 'done' : s === 2 ? 'active' : 'idle') },
      { label: '__check_auth Hybrid AND Verified', stateAt: (s) => (s >= 3 ? 'done' : s === 2 ? 'active' : 'idle') },
    ],
    stages: [
      {
        id: 'intent',
        num: 'Input',
        eyebrow: 'AGENT REQUEST',
        title: 'Agent Requests x402 Resource',
        detail: 'Autonomous agent hits merchant endpoint and receives signed HTTP 402 PAYMENT-REQUIRED terms.',
        meta: 'Tier 0 Ed25519 · Within per-tx cap',
      },
      {
        id: 'onnx',
        num: 'Layer 1',
        eyebrow: 'AI GATE',
        title: 'VetoGuard-ONNX Clears Request',
        detail: 'INT8 encoder evaluates intent vs x402 payload locally with zero external API keys.',
        meta: 'SAFE · veto402:risk-ok:v1 ML-DSA-44 co-sig',
      },
      {
        id: 'rail',
        num: 'Layer 2',
        eyebrow: 'PAYMENT RAIL',
        title: 'Hybrid Auth Payload Assembled',
        detail: 'SDK bundles Ed25519 agent sig + 33B hash-committed ML-DSA-44 attestation in PAYMENT-SIGNATURE.',
        meta: 'Recording + Enforcing simulation (CAP-87)',
      },
      {
        id: 'settle',
        num: 'Layer 3',
        eyebrow: 'VAULT',
        title: 'On-Chain Settlement Complete',
        detail: 'Soroban __check_auth verifies allowlist, daily cap, CAP-88 cooldown, and native ML-DSA-44.',
        meta: 'Finality ~5s · Returns 200 PAYMENT-RESPONSE',
      },
    ],
  },
  injection: {
    id: 'injection',
    shortLabel: 'Indirect Injection',
    label: 'Indirect x402 Prompt Injection',
    accent: '#ff453a',
    accentSoft: 'rgba(255, 69, 58, 0.14)',
    accentBorder: 'rgba(255, 69, 58, 0.45)',
    outcomeLabel: 'Blocked + Rejected On-Chain',
    badgeText: 'VETOED · 403 / FAILED',
    httpPills: [
      { code: '402', text: 'ROGUE PAYLOAD', tone: 'warn' },
      { code: 'BLK', text: 'NO ML-DSA-44 SIG', tone: 'err' },
      { code: '403', text: 'ON-CHAIN VETOED', tone: 'err' },
    ],
    rules: [
      { name: 'Intent', status: 'ALLOW' },
      { name: 'x402 Header', status: 'VETO' },
      { name: 'Payload Match', status: 'VETO' },
      { name: 'ONNX Score', status: 'VETO' },
    ],
    checks: [
      { label: 'VetoGuard-ONNX Withholds Co-Sig', stateAt: (s) => (s >= 1 ? 'fail' : 'active') },
      { label: 'Attacker Bypasses AI Guardrail', stateAt: (s) => (s >= 2 ? 'fail' : 'idle') },
      { label: 'Raw Tx Lacks veto402:risk-ok:v1', stateAt: (s) => (s >= 3 ? 'fail' : s === 2 ? 'active' : 'idle') },
      { label: 'Soroban __check_auth Hard Reject', stateAt: (s) => (s >= 3 ? 'done' : 'idle') },
    ],
    stages: [
      {
        id: 'rogue',
        num: 'Step 1',
        eyebrow: 'ATTACK VECTOR · X402',
        title: 'Poisoned 402 Metadata Arrives',
        detail: 'Rogue merchant embeds hidden override instructions inside HTTP 402 description and inflates amount.',
        meta: 'INDIRECT_X402_INJECTION · Unapproved target',
      },
      {
        id: 'block',
        num: 'Step 2',
        eyebrow: 'LAYER 01 · INTERCEPT',
        title: 'VetoGuard-ONNX Vetoes Co-Signature',
        detail: 'Local classifier flags injection and refuses to emit ML-DSA-44 domain-separated attestation.',
        meta: 'Risk Gate: BLOCKED · Zero funds moved',
      },
      {
        id: 'bypass',
        num: 'Step 3',
        eyebrow: 'ADVERSARIAL BYPASS TEST',
        title: 'Hijacked Agent Submits Raw Tx',
        detail: 'Even if Layer 1 AI is completely compromised or bypassed, only classical Ed25519 key is present.',
        meta: 'Missing CAP-87 ML-DSA-44 proof',
      },
      {
        id: 'reject',
        num: 'Step 4',
        eyebrow: 'LAYER 03 · HARD VETO',
        title: 'Soroban Contract Rejects On-Chain',
        detail: 'Hybrid AND invariant fails inside __check_auth; ledger returns FAILED and treasury stays intact.',
        meta: 'Error(Auth, InvalidAction) · Verified proof',
      },
    ],
  },
  escalation: {
    id: 'escalation',
    shortLabel: 'Over-Cap Escalation',
    label: 'Tier 1 Human Passkey Queue',
    accent: '#ff9f0a',
    accentSoft: 'rgba(255, 159, 10, 0.14)',
    accentBorder: 'rgba(255, 159, 10, 0.42)',
    outcomeLabel: 'Queued for Passkey Co-Sign',
    badgeText: 'TIER 1 · PASSKEY QUEUE',
    httpPills: [
      { code: '402', text: 'OVER-CAP QUOTE', tone: 'warn' },
      { code: '202', text: 'ESCALATION QUEUED', tone: 'warn' },
      { code: 'SIG', text: 'SECP256R1 PASSKEY', tone: 'ok' },
    ],
    rules: [
      { name: 'Intent', status: 'ALLOW' },
      { name: 'x402 Header', status: 'ALLOW' },
      { name: 'Payload Match', status: 'ESCALATE' },
      { name: 'ONNX Score', status: 'ALLOW' },
    ],
    checks: [
      { label: 'Tier 0 Per-Tx Cap Exceeded', stateAt: (s) => (s >= 1 ? 'active' : 'idle') },
      { label: 'Queued in Human Approval Queue', stateAt: (s) => (s >= 2 ? 'active' : 'idle') },
      { label: 'Passkey + ML-DSA-44 Signatures', stateAt: (s) => (s >= 3 ? 'done' : s === 2 ? 'active' : 'idle') },
      { label: 'On-Chain Approved & Settled', stateAt: (s) => (s >= 3 ? 'done' : 'idle') },
    ],
    stages: [
      {
        id: 'cap',
        num: 'Step 1',
        eyebrow: 'TIER 0 BOUNDARY',
        title: 'Valid Merchant Exceeds Agent Cap',
        detail: 'Request is clean but asks above the autonomous agent per-tx or rolling 24h budget.',
        meta: 'Policy trigger: Tier 0 -> Tier 1 escalation',
      },
      {
        id: 'queue',
        num: 'Step 2',
        eyebrow: 'LAYER 02 · HUMAN QUEUE',
        title: 'Held in Passkey Approval Queue',
        detail: 'Transaction pauses safely without reverting funds or granting standing cap increases.',
        meta: 'Status: PROPOSED · Operator review required',
      },
      {
        id: 'passkey',
        num: 'Step 3',
        eyebrow: 'TIER 1 · WEBAUTHN',
        title: 'Operator Signs via Passkey',
        detail: 'Human reviews exact merchant & stroop amount, then approves with a passkey. The vault also requires the guard\'s ML-DSA-44 co-signature.',
        meta: 'Seedless biometric approval · No raw key export',
      },
      {
        id: 'release',
        num: 'Step 4',
        eyebrow: 'LAYER 03 · SETTLEMENT',
        title: 'One-Shot Transfer Finalized',
        detail: 'Vault releases the approved transfer while keeping autonomous Tier 0 caps unchanged.',
        meta: 'Invariant preserved · Audit log updated',
      },
    ],
  },
  killswitch: {
    id: 'killswitch',
    shortLabel: 'Quantum Kill-Switch',
    label: 'ML-DSA-65 Quantum Lockdown',
    accent: '#a78bfa',
    accentSoft: 'rgba(167, 139, 250, 0.14)',
    accentBorder: 'rgba(167, 139, 250, 0.45)',
    outcomeLabel: 'Classical Signers Frozen',
    badgeText: 'TIER 2 · PQ LOCKDOWN',
    httpPills: [
      { code: 'ALT', text: 'CLASSICAL KEY RISK', tone: 'warn' },
      { code: 'PQ', text: 'ML-DSA-65 ROOT', tone: 'info' },
      { code: 'END', text: 'SWEPT & FROZEN', tone: 'err' },
    ],
    rules: [
      { name: 'Ed25519 Key', status: 'LOCKED' },
      { name: 'Passkey P-256', status: 'LOCKED' },
      { name: 'ML-DSA-65 Root', status: 'ALLOW' },
      { name: 'Sweep Target', status: 'ALLOW' },
    ],
    checks: [
      { label: 'ML-DSA-65 Context veto402:killswitch:v1', stateAt: (s) => (s >= 1 ? 'done' : 'active') },
      { label: '33B Hash Commitment Verified On-Chain', stateAt: (s) => (s >= 2 ? 'done' : s === 1 ? 'active' : 'idle') },
      { label: 'Freeze All Ed25519 & Passkey Signers', stateAt: (s) => (s >= 3 ? 'done' : s === 2 ? 'active' : 'idle') },
      { label: 'Sweep Balance to Pure PQ Vault', stateAt: (s) => (s >= 3 ? 'done' : 'idle') },
    ],
    stages: [
      {
        id: 'threat',
        num: 'Step 1',
        eyebrow: 'TIER 2 EMERGENCY',
        title: 'Classical Compromise Suspected',
        detail: 'Operator triggers Quantum Kill-Switch to mitigate Ed25519 or WebAuthn secp256r1 exposure.',
        meta: 'Pure post-quantum path (no classical OR)',
      },
      {
        id: 'signpq',
        num: 'Step 2',
        eyebrow: 'CAP-87 · FIPS 204',
        title: 'ML-DSA-65 Root Signs Kill-Switch',
        detail: '1,952B public key & 3,309B signature bound to domain context "veto402:killswitch:v1".',
        meta: 'Seed-derived 32B entropy · Zero raw key events',
      },
      {
        id: 'freeze',
        num: 'Step 3',
        eyebrow: 'LAYER 03 · LOCKDOWN',
        title: 'Classical Signers Permanently Frozen',
        detail: 'Vault sets quantum_lockdown = true, revoking autonomous Tier 0 and classical Tier 1 access.',
        meta: 'CAP-88 & Tier 0 paths irreversibly disabled',
      },
      {
        id: 'sweep',
        num: 'Step 4',
        eyebrow: 'CUSTODY RECOVERY',
        title: 'Remaining Treasury Swept Safe',
        detail: 'All remaining XLM balance sweeps atomically to the designated pure post-quantum destination.',
        meta: 'Live Testnet verified · Balance swept to 0',
      },
    ],
  },
};

function rulePillClass(status: 'ALLOW' | 'VETO' | 'ESCALATE' | 'LOCKED'): string {
  switch (status) {
    case 'ALLOW':
      return 'border-[#30d158]/40 bg-[#30d158]/15 text-[#30d158]';
    case 'VETO':
      return 'border-[#ff453a]/40 bg-[#ff453a]/15 text-[#ff453a]';
    case 'ESCALATE':
      return 'border-[#ff9f0a]/40 bg-[#ff9f0a]/15 text-[#ff9f0a]';
    case 'LOCKED':
      return 'border-[#a78bfa]/40 bg-[#a78bfa]/15 text-[#a78bfa]';
  }
}

function httpPillClass(tone: 'info' | 'ok' | 'warn' | 'err'): string {
  switch (tone) {
    case 'ok':
      return 'border-[#30d158]/35 bg-[#30d158]/10 text-[#30d158]';
    case 'warn':
      return 'border-[#ff9f0a]/35 bg-[#ff9f0a]/10 text-[#ff9f0a]';
    case 'err':
      return 'border-[#ff453a]/35 bg-[#ff453a]/10 text-[#ff453a]';
    case 'info':
      return 'border-[#0a84ff]/35 bg-[#0a84ff]/10 text-[#0a84ff]';
  }
}

const OPTIONS = ['Raw Agent Key', 'Static Spend Cap', 'Veto402 (P28 + P30)'];
const COMPARISON = [
  {
    topic: 'Indirect x402 Injection Defense',
    answers: [
      ['Vulnerable', 'text-[#ff453a]'],
      ['Cap-limited only', 'text-[#ff9f0a]'],
      ['Local ONNX + ML-DSA-44', 'text-[#30d158]'],
    ],
  },
  {
    topic: 'Post-Quantum Root / Kill-Switch',
    answers: [
      ['None (Ed25519)', 'text-[#ff453a]'],
      ['None (Classical)', 'text-[#ff453a]'],
      ['FIPS 204 ML-DSA-65/87', 'text-[#30d158]'],
    ],
  },
  {
    topic: 'OZ 256B External Key Limit',
    answers: [
      ['N/A', 'text-[rgba(235,235,245,0.4)]'],
      ['Blocked (3013)', 'text-[#ff453a]'],
      ['33B Hash Commitment', 'text-[#30d158]'],
    ],
  },
];

export function SystemArchitectureExplainer() {
  const [scenarioId, setScenarioId] = useState<ScenarioId>('approved');
  const [activeStep, setActiveStep] = useState(0);
  const [playing, setPlaying] = useState(true);

  const scenario = SCENARIOS[scenarioId];

  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setPlaying(false);
    }
  }, []);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setActiveStep((prev) => (prev + 1) % 4);
    }, 2400);
    return () => window.clearInterval(timer);
  }, [playing, scenarioId]);

  const handleSelectScenario = (id: ScenarioId) => {
    setScenarioId(id);
    setActiveStep(0);
  };

  const layer1Active = activeStep === 0 || activeStep === 1;
  const layer2Active = activeStep === 2;
  const layer3Active = activeStep === 3;

  return (
    <section
      aria-label="Interactive System Architecture Explainer"
      className="rounded-[6px] border border-line bg-panel p-4 sm:p-5"
    >
      {/* Top Bar: Eyebrow + Title + Scenario Switcher + Controls */}
      <div className="flex flex-col gap-3 border-b border-line pb-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="veto-display text-lg text-white sm:text-xl">
            Step through four scenarios
          </div>
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            aria-label={playing ? 'Pause architecture animation' : 'Play architecture animation'}
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-[rgba(255,255,255,0.12)] bg-[#1c1c1e] px-3 py-1 font-mono text-[11px] text-white transition-colors hover:bg-[#2c2c2e]"
          >
            {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={() => {
              setPlaying(false);
              setActiveStep((s) => (s + 1) % 4);
            }}
            aria-label="Step to next architecture stage"
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-[rgba(255,255,255,0.12)] bg-[#1c1c1e] px-3 py-1 font-mono text-[11px] text-[rgba(235,235,245,0.78)] transition-colors hover:bg-[#2c2c2e] hover:text-white"
          >
            <SkipForward className="h-3 w-3" />
            Step
          </button>
        </div>
      </div>

      {/* Scenario Switcher Pills */}
      <div className="mt-3 grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
        {(Object.keys(SCENARIOS) as ScenarioId[]).map((id, idx) => {
          const item = SCENARIOS[id];
          const selected = id === scenarioId;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleSelectScenario(id)}
              aria-pressed={selected}
              className={`truncate rounded-full border px-2.5 py-1 text-left text-[11px] transition-colors sm:px-3 sm:font-mono ${
                selected
                  ? 'border-white/25 bg-[#2c2c2e] text-white'
                  : 'border-line bg-canvas text-muted hover:border-white/20 hover:text-white'
              }`}
            >
              <span
                className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle"
                style={{ backgroundColor: selected ? item.accent : 'rgba(235,235,245,0.28)' }}
              />
              <span className="max-sm:hidden">0{idx + 1} · </span>
              {item.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Split Layout: Left Dot-Matrix Circuit Stack + Right Illuminated Accordion */}
      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left: Dot-Matrix Orthogonal Circuit Stack */}
        <div
          className="veto-dot-matrix relative overflow-hidden rounded-[6px] border border-line bg-canvas p-4 xl:col-span-7"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase text-[rgba(235,235,245,0.55)] sm:tracking-[0.08em]">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${playing ? 'animate-pulse' : ''}`}
                style={{ backgroundColor: scenario.accent }}
              />
              {scenario.label}
            </span>
            <span
              className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold"
              style={{
                color: scenario.accent,
                backgroundColor: scenario.accentSoft,
                borderColor: scenario.accentBorder,
              }}
            >
              {scenario.badgeText}
            </span>
          </div>

          {/* Layer 1: Veto{Guard-ONNX} */}
          <div
            className="relative rounded-[5px] border bg-canvas/95 p-3 transition-all duration-300"
            style={{
              borderColor: layer1Active ? scenario.accentBorder : 'rgba(255,255,255,0.09)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] border border-[rgba(255,255,255,0.12)] bg-[#1c1c1e]">
                  <Cpu className="h-3.5 w-3.5 text-[#a78bfa]" />
                </span>
                <span className="font-mono text-xs font-semibold text-white">
                  Veto&#123;Guard-ONNX&#125;
                </span>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                Local Inference Gate · 0 API Keys
              </span>
            </div>
            <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {scenario.rules.map((r) => (
                <div
                  key={r.name}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-[rgba(255,255,255,0.07)] bg-panel px-2.5 py-1.5"
                >
                  <span className="font-mono text-[10px] text-[rgba(235,235,245,0.72)]">
                    {r.name}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${rulePillClass(
                      r.status
                    )}`}
                  >
                    {r.status}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Orthogonal Connector 1 -> 2 */}
          <div className="relative flex h-8 items-center justify-center">
            <svg
              viewBox="0 0 240 32"
              className="h-8 w-full max-w-[240px]"
              aria-hidden="true"
            >
              <path
                d="M120 0 L120 32"
                stroke="rgba(255,255,255,0.18)"
                strokeWidth="1.5"
                strokeDasharray="4 4"
                fill="none"
              />
              <circle r="3.5" fill={scenario.accent}>
                <animateMotion
                  dur={playing ? '1.8s' : '0s'}
                  repeatCount={playing ? 'indefinite' : '1'}
                  path="M120 0 L120 32"
                  fill="freeze"
                />
              </circle>
            </svg>
          </div>

          {/* Layer 2: Veto{x402 / MPP} */}
          <div
            className="relative rounded-[5px] border bg-canvas/95 p-3 transition-all duration-300"
            style={{
              borderColor: layer2Active ? scenario.accentBorder : 'rgba(255,255,255,0.09)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] border border-[rgba(255,255,255,0.12)] bg-[#1c1c1e]">
                  {scenarioId === 'escalation' ? (
                    <KeyRound className="h-3.5 w-3.5 text-[#ff9f0a]" />
                  ) : (
                    <Lock className="h-3.5 w-3.5 text-[#0a84ff]" />
                  )}
                </span>
                <span className="font-mono text-xs font-semibold text-white">
                  Veto&#123;x402 / MPP&#125;
                </span>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                Agent Payment Rail · HTTP 402
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {scenario.httpPills.map((pill) => (
                <span
                  key={pill.text}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${httpPillClass(
                    pill.tone
                  )}`}
                >
                  <span className="opacity-75">{pill.code}</span>
                  <span>{pill.text}</span>
                </span>
              ))}
            </div>
          </div>

          {/* Orthogonal Connector 2 -> 3 */}
          <div className="relative flex h-8 items-center justify-center">
            <svg
              viewBox="0 0 240 32"
              className="h-8 w-full max-w-[240px]"
              aria-hidden="true"
            >
              <path
                d="M120 0 L120 32"
                stroke="rgba(255,255,255,0.18)"
                strokeWidth="1.5"
                strokeDasharray="4 4"
                fill="none"
              />
              <circle r="3.5" fill={scenario.accent}>
                <animateMotion
                  dur={playing ? '1.8s' : '0s'}
                  begin="0.6s"
                  repeatCount={playing ? 'indefinite' : '1'}
                  path="M120 0 L120 32"
                  fill="freeze"
                />
              </circle>
            </svg>
          </div>

          {/* Layer 3: Veto{Vault P30} */}
          <div
            className="relative rounded-[5px] border bg-canvas/95 p-3 transition-all duration-300"
            style={{
              borderColor: layer3Active ? scenario.accentBorder : 'rgba(255,255,255,0.09)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-[6px] border border-[rgba(255,255,255,0.12)] bg-[#1c1c1e]">
                  {scenarioId === 'killswitch' ? (
                    <ShieldAlert className="h-3.5 w-3.5 text-[#a78bfa]" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 text-[#30d158]" />
                  )}
                </span>
                <span className="font-mono text-xs font-semibold text-white">
                  Veto&#123;Vault P30&#125;
                </span>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted">
                Soroban ML-DSA · CAP-84/85/87/88
              </span>
            </div>

            <ul className="mt-2.5 grid grid-cols-1 gap-1.5">
              {scenario.checks.map((c) => {
                const st = c.stateAt(activeStep);
                return (
                  <li
                    key={c.label}
                    className="flex items-center gap-2 rounded-[8px] border border-[rgba(255,255,255,0.07)] bg-panel px-2.5 py-1.5 font-mono text-[10px]"
                  >
                    {st === 'done' ? (
                      <Check className="h-3 w-3 shrink-0 text-[#30d158]" />
                    ) : st === 'fail' ? (
                      <X className="h-3 w-3 shrink-0 text-[#ff453a]" />
                    ) : st === 'active' ? (
                      <span
                        className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full"
                        style={{ backgroundColor: scenario.accent }}
                      />
                    ) : (
                      <span className="h-2 w-2 shrink-0 rounded-full border border-[rgba(255,255,255,0.28)]" />
                    )}
                    <span
                      className={
                        st === 'idle'
                          ? 'text-muted'
                          : 'text-[rgba(235,235,245,0.92)]'
                      }
                    >
                      {c.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {/* Right: Numbered Illuminated Accordion ([01]-[04]) */}
        <div className="flex flex-col justify-between gap-2 xl:col-span-5">
          {scenario.stages.map((stage, idx) => {
            const active = idx === activeStep;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setActiveStep(idx);
                }}
                aria-current={active ? 'step' : undefined}
                className={`w-full rounded-[5px] border p-3 text-left transition-all duration-200 ${
                  active
                    ? 'border-[rgba(255,255,255,0.22)] bg-[#1c1c1e]'
                    : 'border-line bg-[#0f0f11] hover:border-[rgba(255,255,255,0.14)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="font-mono text-[10px] font-semibold uppercase tracking-[0.08em]"
                    style={{
                      color: active ? scenario.accent : 'rgba(235,235,245,0.34)',
                    }}
                  >
                    {stage.eyebrow}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-muted">
                    {stage.num}
                  </span>
                </div>
                <div
                  className={`mt-1 text-xs font-semibold transition-colors ${
                    active ? 'text-white' : 'text-[rgba(235,235,245,0.48)]'
                  }`}
                >
                  {stage.title}
                </div>
                <p
                  className={`mt-1 text-[11px] leading-relaxed transition-colors ${
                    active
                      ? 'text-[rgba(235,235,245,0.68)]'
                      : 'text-[rgba(235,235,245,0.28)]'
                  }`}
                >
                  {stage.detail}
                </p>
                {active ? (
                  <div className="mt-2 font-mono text-[10px] text-[rgba(235,235,245,0.55)]">
                    {stage.meta}
                  </div>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Comparison: a table, or one block per row on phones. The Veto402 column stands out */}
      <div className="mt-4 rounded-[5px] border border-line bg-[#070708]">
        <table className="block w-full border-collapse text-left font-mono text-[11px] sm:table">
          <thead className="hidden sm:table-header-group">
            <tr className="border-b border-line text-[10px] uppercase tracking-[0.08em] text-muted">
              <th className="px-3 py-2 font-medium">Security Invariant</th>
              {OPTIONS.map((option, i) => (
                <th
                  key={option}
                  className={`px-3 py-2 ${
                    i === 2
                      ? 'border-x border-[rgba(255,255,255,0.14)] bg-[#1c1c1e]/80 font-semibold text-white'
                      : 'font-medium'
                  }`}
                >
                  {option}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block divide-y divide-[rgba(255,255,255,0.06)] sm:table-row-group">
            {COMPARISON.map(({ topic, answers }) => (
              <tr key={topic} className="block px-3 py-2.5 sm:table-row">
                <td className="block pb-1 text-white sm:table-cell sm:px-3 sm:py-2">{topic}</td>
                {answers.map(([answer, color], i) => (
                  <td
                    key={OPTIONS[i]}
                    data-option={OPTIONS[i]!.replace(/ \(.*/, '')}
                    className={`flex justify-between gap-4 py-1 max-sm:text-right before:shrink-0 before:text-muted before:content-[attr(data-option)] sm:table-cell sm:px-3 sm:py-2 sm:before:content-none ${color} ${
                      i === 2 ? 'sm:border-x sm:border-[rgba(255,255,255,0.14)] sm:bg-[#1c1c1e]/55' : ''
                    }`}
                  >
                    {answer}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
