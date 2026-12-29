'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from '@phosphor-icons/react';
import { formatAmount } from '@/lib/format';
import type { ArenaStatus } from '@/lib/types';

const line =
  'mx-auto mt-5 block w-fit text-balance text-[13px] leading-relaxed text-muted transition-colors hover:text-white';

function Pulse() {
  return (
    <span
      aria-hidden="true"
      className="veto-pulse-soft mr-2 inline-block h-1.5 w-1.5 rounded-full bg-emerald align-middle"
    />
  );
}

/** The real money that visitors can try to steal right now. Without any, a purchase on Mainnet. */
export function HeroProof({ purchaseUrl }: { purchaseUrl: string }) {
  const [arena, setArena] = useState<ArenaStatus>();

  useEffect(() => {
    let open = true;
    fetch('/api/attack/stats')
      .then((res) => (res.ok ? res.json() : undefined))
      .then((found) => open && setArena(found))
      .catch(() => {});
    return () => {
      open = false;
    };
  }, []);

  const { mode, wallet, attempts } = arena ?? {};
  if (mode === 'shared' && wallet?.network === 'mainnet' && wallet.balance !== '0') {
    return (
      <Link href="/attack" className={line}>
        <Pulse />
        Our agent’s wallet holds {formatAmount(wallet.balance, wallet.asset)} on Stellar Mainnet.{' '}
        {attempts?.total
          ? `${attempts.total.toLocaleString('en-US')} thefts tried, ${attempts.stolen} worked`
          : 'If you can take it, it is yours'}
      </Link>
    );
  }
  return (
    <a href={purchaseUrl} target="_blank" rel="noreferrer" className={line}>
      <Pulse />
      Live on Stellar Mainnet. See a purchase with real USDC
      <ArrowUpRight size={13} weight="bold" className="ml-1.5 inline align-middle" />
    </a>
  );
}
