'use client';

import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { TEST_ENDS, isTestOver } from '@/lib/guards';
import type { EnclaveState } from '@/lib/types';
import { TxLink } from '../ui';
import { useEnclave } from '../wallet/useEnclave';

type State = 'asking' | 'running' | 'over' | 'silent';

/** Silent means that the machine should answer, but does not. */
function stateOf(enclave: EnclaveState | null | undefined): State {
  if (enclave === undefined) return 'asking';
  if (enclave?.isUp) return 'running';
  return isTestOver() ? 'over' : 'silent';
}

const TITLES: Record<State, string> = {
  asking: 'This machine is a test',
  running: 'This test is running now',
  over: 'This test is finished, as planned',
  silent: 'The machine does not answer right now',
};

const NOTES: Record<State, string> = {
  asking: 'We rent the machine for a few days, to prove with real money that this works.',
  running: 'We rent the machine for a few days, to prove with real money that this works.',
  over: 'We rented the machine for a few days, to prove with real money that this works. It did. Everything on this page still works without it.',
  silent: 'We rent it for a few days, to prove with real money that this works. Everything on this page works without it.',
};

function Dot({ state }: { state: State }) {
  if (state === 'over') {
    return (
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-emerald/50 bg-emerald/15 text-emerald"
      >
        <Check className="h-3.5 w-3.5" />
      </span>
    );
  }
  const color = { asking: 'bg-muted', running: 'bg-emerald', silent: 'bg-[#ff9f0a]' }[state];
  return (
    <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center">
      <span className={`veto-pulse-soft h-2.5 w-2.5 rounded-full ${color}`} />
    </span>
  );
}

function Event({ day, isDone = true, children }: { day?: string; isDone?: boolean; children: ReactNode }) {
  return (
    <li className="group relative flex gap-3.5 pb-3 last:pb-0">
      <span
        aria-hidden
        className="absolute top-4 -bottom-1 left-[4px] w-px bg-emerald/40 group-last:hidden"
      />
      <span
        aria-hidden
        className={`mt-[5px] h-[9px] w-[9px] shrink-0 rounded-full border border-emerald ${isDone ? 'bg-emerald' : ''}`}
      />
      <div className="min-w-0 flex-1 text-silver">
        {day && <span className="block text-xs text-muted">{day}</span>}
        {children}
      </div>
    </li>
  );
}

/**
 * What our machine has done, from its first day to its last. It is switched off when the test ends. This
 * says so, because a guard that is silent without a reason looks broken.
 */
export function TestRun({ explorerUrl, transactions }: { explorerUrl: string; transactions: Record<string, string> }) {
  const state = stateOf(useEnclave('mainnet'));
  const tx = (step: string) => `${explorerUrl}/tx/${transactions[step]}`;
  return (
    <section className="veto-panel self-start p-5 text-[13px] leading-relaxed" data-testid="guard-test" data-state={state}>
      <h2 className="flex items-center gap-2.5 text-[15px] font-semibold text-white">
        <Dot state={state} />
        {TITLES[state]}
      </h2>
      <p className="mt-2 text-muted">{NOTES[state]}</p>
      <ol className="mt-4">
        <Event day="30 December 2026">
          <TxLink href={tx('enclaveProof')}>The contract accepted its proof</TxLink>
        </Event>
        <Event>
          <TxLink href={tx('enclavePurchase')}>It bought what the owner allowed</TxLink>
        </Event>
        <Event>
          <TxLink href={tx('enclaveTheft')}>A theft without its signature was refused</TxLink>
        </Event>
        <Event day={TEST_ENDS} isDone={state === 'over'}>
          {state === 'over' ? 'We switched the machine off.' : 'The test ends, and we switch the machine off.'}
        </Event>
      </ol>
    </section>
  );
}
