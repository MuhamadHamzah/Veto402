import Link from 'next/link';
import { ViewTransition } from 'react';
import { ArrowRight } from 'lucide-react';
import { CopyButton } from '@/components/CopyButton';
import { Footer } from '@/components/Footer';
import { Hero } from '@/components/home/Hero';
import { PaymentCheck } from '@/components/doc/PaymentCheck';
import { Proofs } from '@/components/doc/Proofs';
import { Rosette } from '@/components/Rosette';
import { SITE } from '@/lib/links';
import { SECTIONS } from '@/lib/pages';

const STARTS = [
  { you: 'I have no wallet yet', do: 'Create one with your fingerprint', href: '/guides/wallet' },
  { you: 'I have an OpenZeppelin wallet', do: 'Add one rule to it', href: '/guides/existing-wallet' },
  { you: 'I use Claude, Codex or VS Code', do: 'Connect it with one command', href: '/guides/connect-agent' },
  { you: 'I write my own agent', do: 'Pay from TypeScript', href: '/guides/typescript' },
];

export default function HomePage() {
  return (
    <ViewTransition enter="arrive" exit="leave" default="none">
      <main id="content" className="relative z-10">
        <Hero />

        <section className="mx-auto max-w-[1328px] px-5 py-20 sm:px-6 sm:py-28">
          <h2 className="display reveal text-[1.9rem] leading-tight text-white sm:text-[2.5rem]">Where do you start?</h2>
          <ul className="reveal mt-8 border-t border-line sm:mt-12">
            {STARTS.map(({ you, do: action, href }) => (
              <li key={href}>
                <Link
                  href={href}
                  className="group grid items-center gap-x-8 gap-y-1 border-b border-line py-6 transition-[padding,background-color] duration-300 ease-settle hover:bg-panel sm:grid-cols-[1fr_1fr_auto] sm:py-7 sm:hover:px-7"
                >
                  <span className="display text-xl text-white sm:text-2xl">{you}</span>
                  <span className="text-[1.05rem] text-muted transition-colors group-hover:text-silver">{action}</span>
                  <ArrowRight className="hidden h-6 w-6 text-muted transition-colors group-hover:text-emerald sm:block" />
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="mx-auto max-w-[1100px] px-5 py-16 sm:px-6 sm:py-24">
          <h2 className="display reveal text-[1.9rem] leading-tight text-white sm:text-[2.5rem]">
            Try to get a wrong payment through
          </h2>
          <p className="reveal mb-8 mt-4 max-w-[640px] text-[1.08rem] leading-relaxed sm:mb-10">
            Two parties have to agree to every payment: an AI that reads the offer, and a contract that no AI can talk
            into anything.
          </p>
          <PaymentCheck />
        </section>

        <section className="mx-auto max-w-[1100px] px-5 py-16 sm:px-6 sm:py-24">
          <h2 className="display reveal text-[1.9rem] leading-tight text-white sm:text-[2.5rem]">
            It runs on Stellar Mainnet, with real money
          </h2>
          <p className="reveal mb-8 mt-4 max-w-[640px] text-[1.08rem] leading-relaxed sm:mb-10">
            An agent bought something for 0.01 USDC in a shop that is not ours. What it was not allowed to do, the
            ledger refused.
          </p>
          <Proofs network="mainnet" />
          <Link
            href="/trust/proofs"
            className="mt-6 inline-flex items-center gap-2 font-medium text-white hover:text-emerald"
          >
            All proofs, also on Testnet
            <ArrowRight className="h-4 w-4" />
          </Link>
        </section>

        <section className="mx-auto max-w-[1328px] px-5 py-16 sm:px-6 sm:py-24">
          <h2 className="display reveal text-[1.9rem] leading-tight text-white sm:text-[2.5rem]">All pages</h2>
          <div className="mt-10 grid gap-x-10 gap-y-14 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {SECTIONS.map((section) => (
              <div key={section.title} className="reveal">
                <Rosette petals={section.petals} className="turning h-20 w-20 text-silver/60" />
                <h3 className="display mt-5 text-lg text-white">{section.title}</h3>
                <ul className="mt-3 space-y-2">
                  {section.pages.map(({ slug, title, short }) => (
                    <li key={slug}>
                      <Link href={`/${slug}`} className="leading-snug text-muted transition-colors hover:text-white">
                        {short ?? title}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-[1100px] px-5 py-16 sm:px-6 sm:py-24">
          <div className="cut reveal grid items-center gap-8 bg-panel px-6 py-10 sm:px-12 sm:py-14 grid-cols-[minmax(0,1fr)] md:grid-cols-[1.1fr_1fr]">
            <div>
              <h2 className="display text-[1.7rem] leading-tight text-white sm:text-[2.1rem]">Your agent can read this too</h2>
              <p className="mt-4 leading-relaxed">
                Give it this address, and it finds every page as plain text. Or add <code className="font-mono text-[0.9em] text-white">.md</code>{' '}
                to the address of any page.
              </p>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-line-strong bg-canvas py-2 pl-4 pr-2">
              <code className="min-w-0 flex-1 font-mono text-[13px] text-silver sm:text-[14px]">
                {SITE.replace('https://', '')}/<wbr />
                llms.txt
              </code>
              <CopyButton
                compact
                label="Copy the address"
                text={`${SITE}/llms.txt`}
                className="h-10 w-10 shrink-0 rounded text-muted hover:text-white"
              />
            </div>
          </div>
        </section>

        <Footer />
      </main>
    </ViewTransition>
  );
}
