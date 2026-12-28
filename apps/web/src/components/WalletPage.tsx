import { SiteHeader } from './LandingMotion';
import { SiteFooter } from './SiteFooter';
import { WalletApp } from './wallet/WalletApp';

export function WalletPage() {
  return (
    <div className="min-h-screen overflow-x-clip bg-canvas text-silver">
      <SiteHeader />
      <main className="mx-auto max-w-[1100px] px-4 pb-28 sm:px-6">
        <div className="pt-28 pb-8 sm:pt-32">
          <h1 className="veto-display text-[clamp(2rem,4.4vw,3.6rem)] leading-[1.04]">
            <span className="veto-silver-text">Give your AI agent</span>{' '}
            <span className="veto-emerald-text">an allowance</span>
          </h1>
          <p className="mt-4 max-w-[64ch] text-base leading-relaxed text-muted">
            Create a wallet with your fingerprint, and write in one sentence what your agent may buy. An
            AI guard signs only payments that fit it. The wallet refuses all others, unknown shops and
            everything over your limits.
          </p>
        </div>
        <WalletApp />
      </main>
      <SiteFooter />
    </div>
  );
}
