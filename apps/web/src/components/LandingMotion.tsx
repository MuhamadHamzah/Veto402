'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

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
          background:
            'linear-gradient(90deg, #30d158 0%, #38bdf8 48%, #a78bfa 100%)',
          boxShadow: '0 0 10px rgba(48, 209, 88, 0.45)',
        }}
      />
    </div>
  );
}

const NAV_LINKS = [
  { id: 'architecture', label: 'Architecture', href: '#architecture' },
  { id: 'primitives', label: 'Primitives', href: '#primitives' },
  { id: 'proofs', label: 'Testnet Proofs', href: '#proofs' },
  { id: 'sdk', label: 'SDK & MCP', href: '#sdk' },
] as const;

export function FloatingHeader() {
  const [scrolled, setScrolled] = useState(false);
  const [activeId, setActiveId] = useState<string>('architecture');

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 28);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target.id) {
          setActiveId(visible[0].target.id);
        }
      },
      { rootMargin: '-30% 0px -45% 0px', threshold: [0.1, 0.35, 0.6] }
    );

    NAV_LINKS.forEach(({ id }) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });

    return () => {
      window.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, []);

  return (
    <header className="pointer-events-none fixed inset-x-0 top-3.5 z-40 flex justify-center px-3 sm:top-5">
      <div
        className={`pointer-events-auto flex w-full max-w-[980px] items-center justify-between gap-2 rounded-full border px-2.5 py-1.5 backdrop-blur-xl transition-all duration-300 sm:w-auto sm:gap-3 sm:px-3 ${
          scrolled
            ? 'border-white/15 bg-[#09090c]/82 shadow-[0_12px_40px_rgba(0,0,0,0.65),0_0_0_1px_rgba(48,209,88,0.08)]'
            : 'border-white/10 bg-[#050507]/60 shadow-[0_8px_28px_rgba(0,0,0,0.45)]'
        }`}
      >
        <Link
          href="/"
          className="group flex shrink-0 items-center gap-2 rounded-full pl-1 pr-2 font-mono text-sm font-semibold tracking-[-0.02em] text-white"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.04] ring-1 ring-white/10 transition-all duration-300 group-hover:ring-[#30d158]/45 group-hover:shadow-[0_0_14px_rgba(48,209,88,0.28)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo-veto-clean.png"
              alt="Veto402 logo"
              className="h-4.5 w-4.5 object-contain"
            />
          </span>
          <span>Veto402</span>
        </Link>

        <nav className="hidden items-center gap-0.5 rounded-full bg-white/[0.03] p-0.5 md:flex">
          {NAV_LINKS.map((item) => {
            const active = activeId === item.id;
            return (
              <a
                key={item.id}
                href={item.href}
                className={`rounded-full px-3 py-1 font-mono text-[11px] transition-all duration-200 ${
                  active
                    ? 'bg-white/12 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'text-[rgba(235,235,245,0.58)] hover:bg-white/[0.06] hover:text-white'
                }`}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="hidden h-4 w-px bg-white/10 sm:block" aria-hidden="true" />

        <div className="flex items-center gap-2">
          <span className="hidden items-center gap-1.5 rounded-full bg-[#30d158]/10 px-2.5 py-1 font-mono text-[10px] font-medium text-[#30d158] ring-1 ring-[#30d158]/25 lg:inline-flex">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#30d158]" />
            P28 + P30 Live
          </span>
          <Link
            href="/app"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-black transition-all duration-200 hover:scale-[1.02] hover:bg-neutral-100 hover:shadow-[0_0_20px_rgba(255,255,255,0.22)]"
          >
            <span className="hidden sm:inline">Launch Control Plane</span>
            <span className="sm:hidden">Launch App</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
      </div>
    </header>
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

export function AuroraText({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <span className={`veto-aurora-text ${className}`}>{children}</span>;
}

export function ShinyText({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <span className={`veto-shiny-text ${className}`}>{children}</span>;
}

export function SectionGlowTransition({
  accent = 'emerald',
}: {
  accent?: 'emerald' | 'blue' | 'violet';
}) {
  const colorMap = {
    emerald: 'rgba(48, 209, 88, 0.16)',
    blue: 'rgba(56, 189, 248, 0.14)',
    violet: 'rgba(167, 139, 250, 0.15)',
  };
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none relative h-24 w-full overflow-hidden sm:h-28"
    >
      <div
        className="veto-spotlight-drift absolute left-1/2 top-1/2 h-[220px] w-[760px] max-w-[115%] -translate-x-1/2 -translate-y-1/2 rounded-full blur-[72px]"
        style={{
          background: `radial-gradient(ellipse at center, ${colorMap[accent]} 0%, transparent 70%)`,
        }}
      />
      <div className="veto-dot-masked absolute inset-0 opacity-45" />
    </div>
  );
}
