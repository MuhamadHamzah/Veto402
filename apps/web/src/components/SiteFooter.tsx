import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';
import { DOCS } from '@/lib/links';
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
              Wallets for agents run on Stellar Mainnet and Testnet, vaults only on Testnet, with free
              money. We audited our contracts ourselves, but nobody outside has yet, so on Mainnet keep the
              amounts small. The agent&apos;s payments are protected against quantum computers as SDF&apos;s{' '}
              <code className="font-mono text-[rgba(235,235,245,0.82)]">stellar-post-quantum</code>{' '}
              skill advises. Stellar&apos;s own transaction signatures are not yet.
            </p>
          </div>

          {/* Navigation */}
          <div className="md:col-span-2">
            <div className="text-xs font-semibold text-white">
              Navigate
            </div>
            <ul className="mt-3 space-y-2.5 text-[13px] text-muted">
              <li>
                <a href={DOCS} className="transition-colors hover:text-white">
                  Documentation
                </a>
              </li>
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
                  Trick our AI
                </Link>
              </li>
              <li>
                <Link href="/wallet" className="transition-colors hover:text-white">
                  Wallet
                </Link>
              </li>
              <li>
                <Link href="/guard" className="transition-colors hover:text-white">
                  Check our guard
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
          <span className="font-mono">Veto402 · Open source, MIT License</span>
          <span className="font-mono">Runs locally without any key</span>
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
