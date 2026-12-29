'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { APP, GITHUB } from '@/lib/links';
import { Nav } from './Nav';
import { Search } from './Search';

const link = 'inline-flex items-center gap-1 text-[14.5px] text-muted transition-colors hover:text-white';

export function Header() {
  const [scrolled, setScrolled] = useState(false);
  const menu = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const update = () => setScrolled(scrollY > 12);
    update();
    addEventListener('scroll', update, { passive: true });
    // Only now: a page opened with a #heading should start there, not travel to it.
    const timer = setTimeout(() => (document.documentElement.dataset.loaded = ''), 400);
    return () => {
      removeEventListener('scroll', update);
      clearTimeout(timer);
    };
  }, []);

  const close = () => menu.current?.close();

  return (
    <header
      style={{ viewTransitionName: 'site-header' }}
      className={`fixed inset-x-0 top-0 z-30 h-[var(--header)] border-b transition-colors duration-300 ${
        scrolled ? 'border-line bg-canvas/85 backdrop-blur-md' : 'border-transparent'
      }`}
    >
      <div className="mx-auto flex h-full max-w-[1328px] items-center gap-3 px-5 sm:gap-6 sm:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-veto-clean.png" alt="" width={30} height={30} />
          <span className="display text-[17px] text-white">Veto402</span>
          <span className="text-[15px] text-muted">docs</span>
        </Link>
        <Search />
        <nav aria-label="Veto402" className="ml-auto hidden items-center gap-6 md:flex">
          <a href={`${APP}/wallet`} className={link}>
            Wallet
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
          <a href={`${APP}/attack`} className={link}>
            Trick our AI
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
          <a href={GITHUB} className={link}>
            GitHub
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </nav>
        <button
          type="button"
          aria-label="Open the menu"
          onClick={() => menu.current?.showModal()}
          className="-mr-2 flex h-11 w-11 items-center justify-center text-silver lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
      </div>

      <dialog
        ref={menu}
        aria-label="Menu"
        onClick={(event) => event.target === menu.current && close()}
        className="menu m-0 ml-auto h-dvh max-h-none w-[min(340px,88vw)] max-w-none overscroll-contain border-l border-line bg-panel text-text"
      >
        <div className="flex h-[var(--header)] items-center justify-end px-3">
          <button
            type="button"
            aria-label="Close the menu"
            onClick={close}
            className="flex h-11 w-11 items-center justify-center text-silver"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav aria-label="Documentation" className="px-5 pb-12">
          <Nav onNavigate={close} />
          <div className="mt-8 flex flex-col gap-3 border-t border-line px-3 pt-6">
            <a href={`${APP}/wallet`} className={link}>
              Wallet
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <a href={`${APP}/attack`} className={link}>
              Trick our AI
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <a href={GITHUB} className={link}>
              GitHub
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </nav>
      </dialog>
    </header>
  );
}
