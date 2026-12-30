import type { ReactNode } from 'react';
import type { ArenaTheft } from '@/lib/types';
import { TxLink } from '../ui';

/** Where everybody can check what came of a theft. */
export function TheftLink({ theft, children }: { theft: ArenaTheft; children: ReactNode }) {
  if (theft.explorerUrl) return <TxLink href={theft.explorerUrl}>{children}</TxLink>;
  return (
    <span>
      This one is not on the ledger. There is too much going on right now, so we only asked the contract
      what it would do.
    </span>
  );
}
