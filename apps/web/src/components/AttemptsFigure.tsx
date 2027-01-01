'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useArenaStatus } from './arena/useArenaStatus';
import { CountUpTicker } from './LandingInteractive';

/** How often somebody tried to rob our agent of real money. Without an answer, `children` stay. */
export function AttemptsFigure({ children }: { children: ReactNode }) {
  const { mode, wallet, attempts } = useArenaStatus() ?? {};
  if (mode !== 'shared' || wallet?.network !== 'mainnet' || !attempts?.total) return children;
  return (
    <>
      <div className="text-[13px] text-muted">Attempts to rob our agent</div>
      <div className="veto-display mt-2 text-3xl text-white sm:text-[40px]">
        <CountUpTicker target={attempts.total} />
      </div>
      <div className="mt-1.5 text-xs leading-relaxed text-muted">
        {attempts.stolen} worked.{' '}
        <Link href="/attack#attempts" className="text-[#38bdf8] hover:underline">
          See every attempt
        </Link>{' '}
        on Stellar Mainnet, our own tests included
      </div>
    </>
  );
}
