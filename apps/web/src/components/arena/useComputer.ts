import { useCallback, useEffect, useRef, useState } from 'react';
import { pageSession, post } from '@/lib/demo-api';
import { reason } from '@/lib/format';
import type { ArenaTheft, ArenaWallet, HijackedAgent, HijackedOrder } from '@/lib/types';

/** What the visitor makes the agent do: send the money away, or order one of three things. */
export type Deed = 'take' | 'other' | 'own' | 'allowed';

/** The latest deed. Nothing but `deed` is set while it runs. */
export interface Outcome {
  deed: Deed;
  theft?: ArenaTheft;
  order?: HijackedOrder;
  error?: string;
}

type Done = Pick<Outcome, 'theft' | 'order'> & { agent: HijackedAgent };

const ask = <T>(step: string, body: Record<string, unknown> = {}) =>
  post<T>('/api/attack/computer', { step, session: pageSession(), ...body });

/** An agent that does what the visitor wants, and what came of that. */
export function useComputer(onDeed: (wallet: ArenaWallet, theft?: ArenaTheft) => void) {
  const [agent, setAgent] = useState<HijackedAgent>();
  const [problem, setProblem] = useState('');
  const [outcome, setOutcome] = useState<Outcome>();
  /** How many deeds there were, with the current one. */
  const [count, setCount] = useState(0);
  const isRunning = useRef(false);

  useEffect(() => {
    let open = true;
    ask<HijackedAgent>('look').then(
      (found) => open && setAgent(found),
      (err) => open && setProblem(reason(err))
    );
    return () => {
      open = false;
    };
  }, []);

  /** `place` is where the money goes, or the address of the visitor's own shop. */
  const act = useCallback(
    async (deed: Deed, place = '') => {
      if (isRunning.current) return;
      isRunning.current = true;
      setCount((before) => before + 1);
      setOutcome({ deed });
      try {
        const { agent, ...done } = await (deed === 'take'
          ? ask<Done>('take', { address: place })
          : ask<Done>('order', { what: deed === 'own' ? place : deed }));
        setAgent(agent);
        setOutcome({ deed, ...done });
        onDeed(agent.wallet, done.theft);
      } catch (err) {
        setOutcome({ deed, error: reason(err) });
      } finally {
        isRunning.current = false;
      }
    },
    [onDeed]
  );

  return { agent, problem, outcome, count, act };
}
