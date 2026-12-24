import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Fingerprint,
  GitBranch,
  Stack,
  Terminal,
} from '@phosphor-icons/react/dist/ssr';
import { SystemArchitectureExplainer } from './SystemArchitectureExplainer';
import { VetoMachine3D } from './VetoMachine3D';
import { CircuitBridge } from './CircuitBridge';
import { PipelineStageMachines } from './PipelineStageMachines';
import {
  AuroraText,
  FloatingHeader,
  ScrollProgressBar,
  ScrollReveal,
  SectionGlowTransition,
  ShinyText,
} from './LandingMotion';
import {
  CountUpTicker,
  KineticMarquee,
  LiveSdkTerminal,
  SpotlightCard,
} from './LandingInteractive';

const TESTNET_CONTRACTS = [
  {
    name: 'veto-vault',
    role: '3-Tier Quantum-Safe Smart Vault (CAP-84 / CAP-88)',
    id: 'CB3BY3GI2UBHTZDBMJSYK3LUZHX5BU6Q4QVKTCMSDDUHUNGA6PVSBZDL',
  },
  {
    name: 'veto-mldsa-verifier',
    role: 'CAP-87 33B Hash-Committed Verifier',
    id: 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC',
  },
  {
    name: 'veto-fleet-factory',
    role: 'CAP-85 ExternalRef One-Tx Fleet Factory',
    id: 'CAYCFB6FEERVPUH742HHABA4QGL3PBEKUHKEZTJHMDMA26QEOR3W5UBL',
  },
];

const TESTNET_TXS = [
  {
    label: 'Fleet Deploy (v1 vault)',
    hash: '33d958187263efa5fa00941a638de27d951cbe59e4b4d68949788174c1b58437',
    status: 'SUCCESS',
    tone: 'ok' as const,
  },
  {
    label: 'Approved x402 Payment (ML-DSA-44 co-sig)',
    hash: '6f6a83a3621c7c10932298b9a4c93fc40fbd50191c388a8a7254ab483759d8b8',
    status: 'SUCCESS',
    tone: 'ok' as const,
  },
  {
    label: 'Bypassed Rogue Tx Reject (On-Chain Soroban Reject)',
    hash: '9f0fcf3c4e1653e09397d5a29949f709478cff55ce94988f309bdf2b266c045f',
    status: 'FAILED',
    tone: 'err' as const,
  },
  {
    label: 'Sub-Budget Muxed (W... CAP-84)',
    hash: '86a0fc0e7d4ff401d57e0b3106a68c421cbed97c992283463e4b0c3b5d95f7ac',
    status: 'SUCCESS',
    tone: 'ok' as const,
  },
  {
    label: 'Fleet Upgrade (CAP-85 v1 → v2)',
    hash: '8812687ff5a13923cc7f7ed813e3634978e8bdf46f1ba3523317394561332eb5',
    status: 'SUCCESS',
    tone: 'pq' as const,
  },
  {
    label: 'Quantum Kill-Switch (veto402:killswitch:v1)',
    hash: 'c10f8ba62d901729e2721d1ae49d1a2296cdc2622f4f787862d93a6769751658',
    status: 'SUCCESS',
    tone: 'pq' as const,
  },
];

export function LandingPage() {
  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#000000] text-white">
      <ScrollProgressBar />
      <FloatingHeader />

      {/* Page 1: Unified Hero + Circuit Bridge + 4 Stage Machines (seamless, zero divider line) */}
      <section className="relative overflow-hidden bg-[#000000] pt-24 sm:pt-28">
        {/* Ambient top spotlight directly on obsidian canvas */}
        <div
          aria-hidden="true"
          className="veto-spotlight-drift pointer-events-none absolute left-1/2 top-24 h-[420px] w-[960px] max-w-[140%] -translate-x-1/2 rounded-full blur-[96px]"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(48,209,88,0.12) 0%, rgba(56,189,248,0.08) 42%, rgba(167,139,250,0.08) 68%, transparent 80%)',
          }}
        />
        <div
          aria-hidden="true"
          className="veto-dot-masked pointer-events-none absolute inset-x-0 top-0 h-[560px] opacity-35"
        />

        <div className="relative mx-auto grid max-w-[1280px] grid-cols-1 items-center gap-8 px-4 pt-4 pb-0 sm:px-6 lg:grid-cols-12 lg:gap-6 lg:pt-6 lg:pb-0">
          {/* Left Column: Badge + Headline + Description */}
          <div className="veto-hero-enter order-1 lg:col-span-4 lg:text-left">
            <div className="inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-[rgba(167,139,250,0.28)] bg-[rgba(167,139,250,0.08)] px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.08em]">
              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#30d158]" />
              <ShinyText>Stellar Full Orbit · P28 &amp; P30</ShinyText>
            </div>
            <h1 className="mt-4 text-4xl font-bold leading-[1.05] tracking-[-0.03em] text-white sm:text-5xl lg:text-[44px] xl:text-[48px]">
              Give AI agents a wallet.{' '}
              <AuroraText className="inline">
                Keep the quantum-safe veto.
              </AuroraText>
            </h1>
            <p className="mt-4 text-[14px] leading-relaxed text-[rgba(235,235,245,0.64)] sm:text-[15px]">
              3-layer agentic payment firewall for autonomous{' '}
              <code className="font-mono text-[13px] text-white">x402</code> and{' '}
              <code className="font-mono text-[13px] text-white">MPP</code> on Stellar.
              Local INT8 ONNX guardrail + 33B FIPS 204{' '}
              <code className="font-mono text-[13px] text-[#c4b5fd]">ML-DSA</code> inside
              Soroban{' '}
              <code className="font-mono text-[13px] text-white">__check_auth</code>.
            </p>
          </div>

          {/* Center Column: 3D Colored Veto402 Machine (no gray card background) */}
          <div
            className="veto-hero-enter relative order-2 lg:col-span-4"
            style={{ animationDelay: '120ms' }}
          >
            <VetoMachine3D />
          </div>

          {/* Right Column: CTAs + Compact Telemetry */}
          <div
            className="veto-hero-enter order-3 flex flex-col gap-5 lg:col-span-4 lg:items-start lg:pl-4"
            style={{ animationDelay: '220ms' }}
          >
            <div className="w-full space-y-2.5 rounded-[16px] border border-white/[0.08] bg-[#09090c]/75 p-4 shadow-[0_20px_50px_rgba(0,0,0,0.45)] backdrop-blur-md">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[#30d158]">
                /// Verified Runtime Telemetry
              </div>
              <div className="flex items-baseline justify-between border-b border-white/[0.06] pb-2">
                <span className="font-mono text-[11px] text-[rgba(235,235,245,0.58)]">
                  Held-Out Accuracy
                </span>
                <span className="font-mono text-sm font-bold tabular-nums text-[#30d158]">
                  99.44%
                </span>
              </div>
              <div className="flex items-baseline justify-between border-b border-white/[0.06] pb-2">
                <span className="font-mono text-[11px] text-[rgba(235,235,245,0.58)]">
                  CPU Inference p50
                </span>
                <span className="font-mono text-sm font-bold tabular-nums text-[#38bdf8]">
                  8.35 ms
                </span>
              </div>
              <div className="flex items-baseline justify-between">
                <span className="font-mono text-[11px] text-[rgba(235,235,245,0.58)]">
                  Post-Quantum Root
                </span>
                <span className="font-mono text-sm font-bold text-[#c4b5fd]">
                  ML-DSA-44/65
                </span>
              </div>
            </div>

            <div className="flex w-full flex-col gap-2.5 sm:flex-row lg:flex-col">
              <Link
                href="/app"
                className="inline-flex items-center justify-center gap-2 rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition-all duration-200 hover:scale-[1.015] hover:bg-neutral-100 hover:shadow-[0_0_24px_rgba(255,255,255,0.2)]"
              >
                Launch Control Plane
                <ArrowRight size={16} weight="bold" />
              </Link>
              <a
                href="#architecture"
                className="inline-flex items-center justify-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.04] px-5 py-2.5 text-sm font-medium text-white backdrop-blur-sm transition-all duration-200 hover:border-white/30 hover:bg-white/[0.08]"
              >
                See How It Guards
              </a>
            </div>

            <a
              href="#proofs"
              className="inline-flex items-center gap-1.5 font-mono text-xs text-[rgba(235,235,245,0.6)] transition-colors hover:text-white"
            >
              6 Verified Testnet TXs
              <ArrowUpRight size={14} weight="duotone" />
            </a>
          </div>
        </div>

        {/* Continuous vertical stem connecting bottom of centered 3D machine straight into the green origin node */}
        <div
          className="relative mx-auto -mt-6 hidden h-10 w-[2px] lg:block"
          aria-hidden="true"
          style={{
            background:
              'linear-gradient(180deg, rgba(48,209,88,0.45) 0%, rgba(48,209,88,0.95) 100%)',
          }}
        />

        {/* Connecting Branching Circuit Lines (Centered Machine -> 4 Stage Machines) */}
        <CircuitBridge />

        {/* 4 Mini 3D Hardware Machines integrated directly inside Page 1 — zero divider line */}
        <div className="relative mx-auto max-w-[1160px] px-4 pt-0 pb-10 sm:px-6">
          <PipelineStageMachines />
        </div>
      </section>

      {/* Seamless Borderless Glow Transition + Dual-Row Kinetic Marquee */}
      <SectionGlowTransition accent="emerald" />
      <KineticMarquee />

      {/* Band 2: How Veto402 guards every autonomous x402 payment */}
      <section
        id="architecture"
        className="relative scroll-mt-24 bg-gradient-to-b from-[#000000] via-[#07080b] to-[#000000]"
      >
        <div className="mx-auto max-w-[1160px] px-4 py-10 sm:px-6 lg:py-16">
          <ScrollReveal>
            <div className="mx-auto max-w-3xl text-center">
              <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em]">
                <ShinyText>/// Signal Received · 3-Layer Defense-in-Depth</ShinyText>
              </div>
              <h2 className="mt-3 text-3xl font-bold tracking-[-0.03em] text-white sm:text-4xl lg:text-[42px]">
                How Veto402 guards every{' '}
                <AuroraText className="inline">
                  autonomous x402 payment.
                </AuroraText>
              </h2>
              <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-[rgba(235,235,245,0.62)] sm:text-[15px]">
                Every payment flows through three independent verification layers. Even if
                an attacker tricks or bypasses the AI agent, the Soroban smart vault
                deterministically rejects any transaction missing a valid quantum-safe
                co-signature.
              </p>
            </div>
          </ScrollReveal>

          {/* Verified KPI Strip with resetting scroll-triggered CountUpTicker */}
          <ScrollReveal delay={100}>
            <div className="mt-10 grid grid-cols-2 divide-y divide-white/[0.07] overflow-hidden rounded-[16px] border border-white/[0.08] bg-[#07070a]/85 shadow-[0_24px_60px_rgba(0,0,0,0.45)] backdrop-blur-md sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              <div className="p-5 transition-colors hover:bg-white/[0.02]">
                <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-[rgba(235,235,245,0.45)]">
                  External Key Commit
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold text-white sm:text-3xl">
                  <CountUpTicker target={33} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">bytes</span>
                </div>
                <div className="mt-1 text-[11px] text-[rgba(235,235,245,0.52)]">
                  Solves OZ 256B limit (3013)
                </div>
              </div>
              <div className="p-5 transition-colors hover:bg-white/[0.02]">
                <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-[rgba(235,235,245,0.45)]">
                  Local Guard Size
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold text-white sm:text-3xl">
                  <CountUpTicker target={5.77} decimals={2} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">MB</span>
                </div>
                <div className="mt-1 text-[11px] text-[rgba(235,235,245,0.52)]">
                  INT8 ONNX · Zero API keys
                </div>
              </div>
              <div className="p-5 transition-colors hover:bg-white/[0.02]">
                <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-[rgba(235,235,245,0.45)]">
                  CPU Inference p50
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold text-[#30d158] sm:text-3xl">
                  <CountUpTicker target={8.35} decimals={2} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">ms</span>
                </div>
                <div className="mt-1 text-[11px] text-[rgba(235,235,245,0.52)]">
                  p95 11.00 ms (&lt; 20 ms gate)
                </div>
              </div>
              <div className="p-5 transition-colors hover:bg-white/[0.02]">
                <div className="font-mono text-[10px] uppercase tracking-[0.1em] text-[rgba(235,235,245,0.45)]">
                  Testnet Proof TXs
                </div>
                <div className="mt-1.5 font-mono text-2xl font-bold text-white sm:text-3xl">
                  <CountUpTicker target={6} />
                  <span className="ml-1 text-sm font-normal text-[rgba(235,235,245,0.45)]">/ 6</span>
                </div>
                <div className="mt-1 text-[11px] text-[rgba(235,235,245,0.52)]">
                  CAP-84 / 85 / 87 / 88 live
                </div>
              </div>
            </div>
          </ScrollReveal>

          <ScrollReveal delay={180}>
            <div id="architecture-walkthrough" className="mt-8 scroll-mt-24">
              <SystemArchitectureExplainer />
            </div>
          </ScrollReveal>
        </div>
      </section>

      <SectionGlowTransition accent="blue" />

      {/* Band 3: Asymmetric Bento Grid — Protocol Primitives */}
      <section id="primitives" className="relative scroll-mt-24 bg-[#000000]">
        <div className="mx-auto max-w-[1160px] px-4 py-10 sm:px-6 lg:py-16">
          <ScrollReveal>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[#30d158]">
              /// The &apos;26 Mixtape · Protocol Primitives
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-[-0.025em] text-white sm:text-4xl">
              Built directly on Stellar&apos;s newest{' '}
              <span className="text-[rgba(235,235,245,0.48)]">on-chain invariants.</span>
            </h2>
          </ScrollReveal>

          {/* Row 1: 2fr + 1fr */}
          <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ScrollReveal delay={80} className="lg:col-span-2">
              <SpotlightCard glowColor="rgba(167, 139, 250, 0.18)" className="h-full p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-white">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#a78bfa]/12 text-[#c4b5fd] ring-1 ring-[#a78bfa]/25">
                      <Fingerprint size={16} weight="duotone" />
                    </span>
                    Veto&#123;ML-DSA Verifier&#125;
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[#a78bfa]">
                    CAP-87 · FIPS 204
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[rgba(235,235,245,0.62)]">
                  OpenZeppelin <code className="font-mono text-white">stellar-accounts</code> v0.8.0
                  limits external signer keys to 256 bytes (<code className="font-mono text-white">KeyDataTooLarge = 3013</code>),
                  blocking raw ML-DSA-44/65/87 keys (1,312–2,592 bytes). Veto402 stores a 33-byte
                  hash commitment and verifies full signatures natively on-chain.
                </p>
                <pre className="mt-4 overflow-x-auto rounded-[12px] border border-white/[0.06] bg-[#040406] p-3.5 font-mono text-[11px] leading-relaxed text-[rgba(235,235,245,0.85)]">
{`// keyData (33 bytes <= 256B OZ limit)
// [ 1B alg_id (44|65|87) || 32B sha256(public_key) ]
env.crypto().ml_dsa_65_verify(
    &public_key,             // 1,952 bytes
    &auth_digest.into(),     // 32B AuthDigestPreimage hash
    &signature,              // 3,309 bytes
    b"veto402:killswitch:v1" // CAP-87 domain separation
);`}
                </pre>
              </SpotlightCard>
            </ScrollReveal>

            <ScrollReveal delay={160}>
              <SpotlightCard glowColor="rgba(56, 189, 248, 0.18)" className="h-full p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-white">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#38bdf8]/12 text-[#7dd3fc] ring-1 ring-[#38bdf8]/25">
                      <GitBranch size={16} weight="duotone" />
                    </span>
                    CAP-85 Fleet Factory
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[rgba(235,235,245,0.62)]">
                  Every vault deploys from a shared <code className="font-mono text-white">ExternalRef</code> tag.
                  One transaction upgrades the entire fleet from v1 to v2 while preserving sub-budget state.
                </p>
                <div className="mt-4 space-y-2 border-t border-white/[0.07] pt-3 font-mono text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">VAULT_1</span>
                    <span className="text-[#30d158]">version() === 2</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">VAULT_2</span>
                    <span className="text-[#30d158]">version() === 2</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[rgba(235,235,245,0.45)]">CAP-88 Guard</span>
                    <span className="text-white">Ledger + Sec window</span>
                  </div>
                </div>
              </SpotlightCard>
            </ScrollReveal>
          </div>

          {/* Row 2: 1fr + 2fr */}
          <div id="sdk" className="mt-4 grid scroll-mt-24 grid-cols-1 gap-4 lg:grid-cols-3">
            <ScrollReveal delay={100}>
              <SpotlightCard glowColor="rgba(255, 159, 10, 0.18)" className="h-full p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-white">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#ff9f0a]/12 text-[#ffb340] ring-1 ring-[#ff9f0a]/25">
                      <Stack size={16} weight="duotone" />
                    </span>
                    CAP-84 W... Sub-Budgets
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[rgba(235,235,245,0.62)]">
                  Give every autonomous agent its own SEP-23 <code className="font-mono text-white">W...</code>{' '}
                  muxed contract deposit address on a single omnibus vault with isolated reservation accounting.
                </p>
                <div className="mt-4 rounded-[12px] border border-white/[0.06] bg-[#040406] p-3 font-mono text-[10px] text-[rgba(235,235,245,0.72)]">
                  <div>encodeMuxedAddress(vaultId, 101n)</div>
                  <div className="mt-1 text-[#ff9f0a]">→ W... · cap 1,000,000 stroops</div>
                </div>
              </SpotlightCard>
            </ScrollReveal>

            <ScrollReveal delay={180} className="lg:col-span-2">
              <SpotlightCard glowColor="rgba(48, 209, 88, 0.18)" className="h-full p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-white">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#30d158]/12 text-[#30d158] ring-1 ring-[#30d158]/25">
                      <Terminal size={16} weight="duotone" />
                    </span>
                    @veto402/sdk + veto402-mcp
                  </span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-[rgba(235,235,245,0.45)]">
                    Zero-Secret Local Startup
                  </span>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[rgba(235,235,245,0.62)]">
                  Reusable TypeScript SDK (<code className="font-mono text-white">MldsaSigner</code>,{' '}
                  <code className="font-mono text-white">VetoPolicyClient</code>,{' '}
                  <code className="font-mono text-white">VetoGuardClient</code>,{' '}
                  <code className="font-mono text-white">VetoX402Client</code>) plus a stdio MCP server exposing{' '}
                  <code className="font-mono text-white">veto402_get_policy</code>,{' '}
                  <code className="font-mono text-white">veto402_check_risk</code>, and{' '}
                  <code className="font-mono text-white">veto402_pay_x402</code>.
                </p>
                <LiveSdkTerminal />
              </SpotlightCard>
            </ScrollReveal>
          </div>
        </div>
      </section>

      <SectionGlowTransition accent="violet" />

      {/* Band 4: Live Stellar Testnet Proofs */}
      <section
        id="proofs"
        className="relative scroll-mt-24 bg-gradient-to-b from-[#000000] via-[#07080c] to-[#000000]"
      >
        <div className="mx-auto max-w-[1160px] px-4 py-10 sm:px-6 lg:py-16">
          <ScrollReveal>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-[#38bdf8]">
              /// Verifiable On-Chain Evidence
            </div>
            <h2 className="mt-2 text-3xl font-bold tracking-[-0.025em] text-white sm:text-4xl">
              Live on Stellar Testnet.{' '}
              <span className="text-[rgba(235,235,245,0.48)]">Inspect every hash.</span>
            </h2>
          </ScrollReveal>

          <div className="mt-8 grid grid-cols-1 gap-3 md:grid-cols-3">
            {TESTNET_CONTRACTS.map((c, idx) => (
              <ScrollReveal key={c.id} delay={idx * 70}>
                <SpotlightCard
                  glowColor="rgba(167, 139, 250, 0.16)"
                  className="h-full transition-transform duration-300 hover:-translate-y-0.5"
                >
                  <a
                    href={`https://stellar.expert/explorer/testnet/contract/${c.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="block h-full p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-white">{c.name}</span>
                      <ArrowUpRight
                        size={15}
                        weight="duotone"
                        className="text-[rgba(235,235,245,0.45)] transition-colors group-hover:text-white"
                      />
                    </div>
                    <div className="mt-1 text-[11px] text-[rgba(235,235,245,0.52)]">{c.role}</div>
                    <div className="mt-3 truncate font-mono text-[11px] text-[#a78bfa]">{c.id}</div>
                  </a>
                </SpotlightCard>
              </ScrollReveal>
            ))}
          </div>

          <ScrollReveal delay={160}>
            <div className="mt-6 overflow-x-auto rounded-[16px] border border-white/[0.08] bg-[#060609]/90 backdrop-blur-sm">
              <table className="w-full min-w-[640px] border-collapse text-left font-mono text-[11px]">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[10px] uppercase tracking-[0.08em] text-[rgba(235,235,245,0.45)]">
                    <th className="px-4 py-3 font-medium">Proof Scenario</th>
                    <th className="px-4 py-3 font-medium">Transaction Hash</th>
                    <th className="px-4 py-3 font-medium">On-Chain Status</th>
                    <th className="px-4 py-3 text-right font-medium">Explorer</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.05]">
                  {TESTNET_TXS.map((tx) => (
                    <tr key={tx.hash} className="transition-colors hover:bg-white/[0.025]">
                      <td className="px-4 py-3 text-white">{tx.label}</td>
                      <td className="px-4 py-3 tabular-nums text-[rgba(235,235,245,0.62)]">
                        {tx.hash.slice(0, 14)}...{tx.hash.slice(-10)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            tx.tone === 'ok'
                              ? 'border-[#30d158]/35 bg-[#30d158]/10 text-[#30d158]'
                              : tx.tone === 'err'
                                ? 'border-[#ff453a]/35 bg-[#ff453a]/10 text-[#ff453a]'
                                : 'border-[#a78bfa]/35 bg-[#a78bfa]/10 text-[#a78bfa]'
                          }`}
                        >
                          {tx.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <a
                          href={`https://stellar.expert/explorer/testnet/tx/${tx.hash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[#38bdf8] hover:underline"
                        >
                          Inspect
                          <ArrowUpRight size={13} weight="duotone" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ScrollReveal>
        </div>
      </section>

      {/* Band 5: Modern Minimalist Footer with Giant Gradient-Masked Wordmark (zero hard top border) */}
      <footer className="relative overflow-hidden bg-[#000000] pt-16 sm:pt-20">
        {/* Ambient upward glow replacing harsh divider line */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-0 h-[260px] w-[820px] max-w-[125%] -translate-x-1/2 rounded-full opacity-50 blur-[90px]"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(48,209,88,0.16) 0%, rgba(167,139,250,0.08) 55%, transparent 78%)',
          }}
        />

        <div className="relative mx-auto max-w-[1160px] px-4 sm:px-6">
          <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
            {/* Brand column */}
            <div className="md:col-span-5">
              <Link href="/" className="inline-flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/logo-veto-clean.png"
                  alt="Veto402 logo"
                  className="h-9 w-9 object-contain drop-shadow-[0_0_16px_rgba(48,209,88,0.3)]"
                />
                <div>
                  <div className="font-mono text-sm font-semibold tracking-[-0.02em] text-white">
                    Veto402
                  </div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#30d158]">
                    Quantum-Safe Payment Firewall
                  </div>
                </div>
              </Link>
              <p className="mt-4 max-w-md text-xs leading-relaxed text-[rgba(235,235,245,0.55)]">
                Stellar Testnet and local zero-secret demonstration built for Protocol 28 &amp; 30
                evaluation. Aligns with SDF&apos;s official{' '}
                <code className="font-mono text-[rgba(235,235,245,0.82)]">stellar-post-quantum</code>{' '}
                skill: hybrid AND enforcement on Tier 0, pure ML-DSA-65/87 on Tier 2. Network-level{' '}
                <code className="font-mono text-[rgba(235,235,245,0.82)]">feePayer</code> envelopes
                remain Ed25519 until Stellar Stage 2 (Q1 2027). Not audited for mainnet custody.
              </p>
            </div>

            {/* Navigation */}
            <div className="md:col-span-2">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[rgba(235,235,245,0.42)]">
                Navigate
              </div>
              <ul className="mt-3 space-y-2.5 text-xs text-[rgba(235,235,245,0.68)]">
                <li>
                  <a href="#architecture" className="transition-colors hover:text-white">
                    Architecture
                  </a>
                </li>
                <li>
                  <a href="#primitives" className="transition-colors hover:text-white">
                    Primitives
                  </a>
                </li>
                <li>
                  <a href="#proofs" className="transition-colors hover:text-white">
                    Testnet Proofs
                  </a>
                </li>
                <li>
                  <a href="#sdk" className="transition-colors hover:text-white">
                    SDK &amp; MCP
                  </a>
                </li>
              </ul>
            </div>

            {/* Standards */}
            <div className="md:col-span-2">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-[rgba(235,235,245,0.42)]">
                Standards
              </div>
              <ul className="mt-3 space-y-2.5 font-mono text-[11px] text-[rgba(235,235,245,0.62)]">
                <li>CAP-84 · Muxed W...</li>
                <li>CAP-85 · Fleet Upgrade</li>
                <li>CAP-87 · FIPS 204</li>
                <li>CAP-88 · Cooldown</li>
              </ul>
            </div>

            {/* Action */}
            <div className="flex flex-col items-start md:col-span-3 md:items-end">
              <Link
                href="/app"
                className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-xs font-semibold text-black transition-all duration-200 hover:scale-[1.02] hover:bg-neutral-100 hover:shadow-[0_0_24px_rgba(255,255,255,0.22)]"
              >
                Open Control Plane
                <ArrowRight size={14} weight="bold" />
              </Link>
              <div className="mt-3 font-mono text-[10px] text-[rgba(235,235,245,0.42)]">
                Stellar Hacks: Full Orbit 2026
              </div>
            </div>
          </div>

          <div className="mt-10 flex flex-col items-center justify-between gap-2 pb-2 text-[11px] text-[rgba(235,235,245,0.38)] sm:flex-row">
            <span className="font-mono">Veto402 · Open Evaluation Build</span>
            <span className="font-mono">Zero-Secret Local Mode · P28 &amp; P30 Ready</span>
          </div>
        </div>

        {/* Oversized gradient-masked wordmark (Aceternity Footer With Big Text) */}
        <div
          aria-hidden="true"
          className="pointer-events-none relative mt-2 flex select-none justify-center overflow-hidden"
        >
          <div
            className="bg-gradient-to-b from-white/[0.14] via-white/[0.04] to-transparent bg-clip-text font-sans text-[clamp(4.5rem,18vw,14rem)] font-black leading-[0.82] tracking-[-0.05em] text-transparent"
          >
            VETO402
          </div>
        </div>
      </footer>
    </div>
  );
}
