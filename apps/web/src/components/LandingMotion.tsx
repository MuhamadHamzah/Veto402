'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, Copy } from 'lucide-react';
import { DOCS } from '@/lib/links';

export function ScrollProgressBar() {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const doc = document.documentElement;
      const max = doc.scrollHeight - window.innerHeight;
      const pct = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
      setProgress(pct);
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[2px] bg-transparent"
    >
      <div
        className="h-full origin-left will-change-transform"
        style={{
          transform: `scaleX(${progress})`,
          background: '#30d158',
        }}
      />
    </div>
  );
}

// Same order as the sections on the page
const NAV_LINKS = [
  { id: 'purpose', label: 'Your rule' },
  { id: 'architecture', label: 'How it works' },
  { id: 'wallets', label: 'Your wallet' },
  { id: 'primitives', label: 'Protocol' },
  { id: 'sdk', label: 'SDK & MCP' },
  { id: 'proofs', label: 'Proofs' },
] as const;

/**
 * Links to a section lead there like any other link, but the address stays as it was. Within a page
 * that has loaded they scroll smoothly. A section that is not there yet stays in the address, so that
 * the page can go to it later.
 */
function useSectionLinks() {
  useEffect(() => {
    const cleanAddress = () => {
      const { hash, pathname, search } = window.location;
      if (document.getElementById(hash.slice(1))) window.history.replaceState(null, '', pathname + search);
    };
    const onLoad = () => {
      cleanAddress();
      document.documentElement.dataset.loaded = '';
    };
    if (document.readyState === 'complete') onLoad();
    window.addEventListener('load', onLoad);
    window.addEventListener('hashchange', cleanAddress);
    return () => {
      window.removeEventListener('load', onLoad);
      window.removeEventListener('hashchange', cleanAddress);
    };
  }, []);
}

/** Leads to the landing page. On that page itself Next.js would do nothing, so it scrolls to the top. */
export function HomeLink({ className, children }: { className: string; children: ReactNode }) {
  return (
    <Link
      href="/"
      className={className}
      onClick={() => {
        if (window.location.pathname === '/') window.scrollTo({ top: 0 });
      }}
    >
      {children}
    </Link>
  );
}

export function SiteHeader() {
  const [scrolled, setScrolled] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  useSectionLinks();

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      setScrolled(window.scrollY > 12);
      const line = window.innerHeight * 0.4;
      const passed = NAV_LINKS.filter(({ id }) => {
        const el = document.getElementById(id);
        return el !== null && el.getBoundingClientRect().top <= line;
      });
      setActiveId(passed.at(-1)?.id ?? null);
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-40 border-b transition-colors duration-300 ${
        scrolled ? 'border-line bg-canvas/85 backdrop-blur-xl' : 'border-transparent'
      }`}
    >
      <div className="mx-auto flex h-16 max-w-[1240px] items-center justify-between gap-4 px-4 sm:px-6">
        <HomeLink className="flex shrink-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-veto-clean.png" alt="" className="h-7 w-7 object-contain" />
          <span className="veto-display text-[17px] text-white">Veto402</span>
        </HomeLink>

        <nav aria-label="Sections" className="hidden h-full items-center gap-1 min-[880px]:flex">
          {NAV_LINKS.map((item) => {
            const active = activeId === item.id;
            return (
              <a
                key={item.id}
                href={`/#${item.id}`}
                aria-current={active ? 'location' : undefined}
                className={`relative flex h-full items-center whitespace-nowrap px-2 text-[13px] transition-colors after:absolute after:inset-x-2 after:bottom-[-1px] after:h-px after:transition-colors lg:px-3.5 lg:after:inset-x-3.5 ${
                  active
                    ? 'text-white after:bg-emerald'
                    : 'text-muted after:bg-transparent hover:text-white'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="flex items-center gap-5">
          <a href={DOCS} className="text-[13px] text-muted transition-colors hover:text-white">
            Docs
          </a>
          <a
            href="https://github.com/MuhamadHamzah/Veto402"
            target="_blank"
            rel="noreferrer"
            className="hidden text-[13px] text-muted transition-colors hover:text-white sm:block min-[880px]:max-lg:hidden"
          >
            GitHub
          </a>
          <Link href="/wallet" className="veto-btn px-4 py-2 text-[13px]">
            Launch app
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>
    </header>
  );
}

export function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access denied: the command stays visible and selectable
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? 'Copied' : `Copy command: ${command}`}
      className="group inline-flex items-center gap-3 rounded-[4px] border border-[var(--line-strong)] bg-panel px-4 py-3 font-mono text-[13px] text-silver transition-colors hover:border-white/45"
    >
      <span className="text-emerald" aria-hidden="true">$</span>
      {command}
      {copied ? (
        <Check className="h-3.5 w-3.5 text-emerald" />
      ) : (
        <Copy className="h-3.5 w-3.5 text-muted transition-colors group-hover:text-white" />
      )}
    </button>
  );
}

export function ScrollReveal({
  children,
  delay = 0,
  className = '',
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            setVisible(true);
          } else if (entry.boundingClientRect.top > 0) {
            // Reset only when scrolled back up above the element so scrolling down replays the animation
            setVisible(false);
          }
        });
      },
      { threshold: 0.1, rootMargin: '0px 0px -30px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={`veto-reveal ${visible ? 'veto-reveal-visible' : ''} ${className}`}
      style={{ transitionDelay: `${delay}ms` }}
    >
      {children}
    </div>
  );
}
