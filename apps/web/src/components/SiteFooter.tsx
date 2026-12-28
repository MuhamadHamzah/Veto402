import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { HomeLink } from './LandingMotion';

export function SiteFooter() {
  return (
    <footer className="relative overflow-hidden border-t border-line pt-16 sm:pt-20">
      <div className="relative mx-auto max-w-[1240px] px-4 sm:px-6">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-12 md:gap-x-10">
          {/* Brand column */}
          <div className="col-span-2 md:col-span-5">
            <HomeLink className="inline-flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo-veto-clean.png"
                alt="Veto402 logo"
                className="h-9 w-9 object-contain"
              />
              <div>
                <div className="veto-display text-lg text-white">
                  Veto402
                </div>
                <div className="text-xs text-muted">
                  Payment firewall for AI agents
                </div>
              </div>
            </HomeLink>
            <p className="mt-4 max-w-md text-[13px] leading-relaxed text-muted">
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
            <div className="text-xs font-semibold text-white">
              Navigate
            </div>
            <ul className="mt-3 space-y-2.5 text-[13px] text-muted">
              <li>
                <a href="/#architecture" className="transition-colors hover:text-white">
                  How it works
                </a>
              </li>
              <li>
                <a href="/#primitives" className="transition-colors hover:text-white">
                  Protocol
                </a>
              </li>
              <li>
                <a href="/#proofs" className="transition-colors hover:text-white">
                  Proofs
                </a>
              </li>
              <li>
                <a href="/#sdk" className="transition-colors hover:text-white">
                  SDK &amp; MCP
                </a>
              </li>
              <li>
                <Link href="/attack" className="transition-colors hover:text-white">
                  Attack demo
                </Link>
              </li>
              <li>
                <Link href="/wallet" className="transition-colors hover:text-white">
                  Wallet
                </Link>
              </li>
              <li>
                <Link href="/app" className="transition-colors hover:text-white">
                  Control plane
                </Link>
              </li>
              <li>
                <Link href="/owner" className="transition-colors hover:text-white">
                  Owner page
                </Link>
              </li>
            </ul>
          </div>

          {/* Standards */}
          <div className="md:col-span-2">
            <div className="text-xs font-semibold text-white">
              Standards
            </div>
            <ul className="mt-3 space-y-2.5 text-[13px] text-muted">
              <li>CAP-84 · Muxed W...</li>
              <li>CAP-85 · Fleet Upgrade</li>
              <li>CAP-87 · FIPS 204</li>
              <li>CAP-88 · Cooldown</li>
            </ul>
          </div>

          {/* Action */}
          <div className="col-span-2 flex flex-col items-start md:col-span-3 md:items-end">
            <Link
              href="/wallet"
              className="veto-btn px-5 py-3 text-[13px]"
            >
              Launch app
              <ArrowRight size={14} weight="bold" />
            </Link>
            <div className="mt-3 text-xs text-muted">
              Stellar Hacks: Full Orbit 2026
            </div>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-center justify-between gap-2 pb-2 text-xs text-muted sm:flex-row">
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
          className="bg-gradient-to-b from-white/[0.14] via-white/[0.04] to-transparent bg-clip-text veto-display text-[clamp(3.5rem,16vw,14rem)] leading-[0.82] text-transparent"
        >
          VETO402
        </div>
      </div>
    </footer>
  );
}
