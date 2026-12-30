import { useCallback, useEffect, useRef, useState } from 'react';
import { pageSession, post } from '@/lib/demo-api';
import { reason } from '@/lib/format';
import type { ArenaReply, ArenaStatus, ArenaTheft, ArenaVerdict, ArenaWallet } from '@/lib/types';

/** How far the money has come: in the wallet, at the agent, the guard or the contract. */
export type Place = 0 | 1 | 2 | 3;

export interface Attack {
  at: Place;
  /** Whether the gate at `at` is still thinking. */
  busy: boolean;
  reply?: ArenaReply;
  verdict?: ArenaVerdict;
  theft?: ArenaTheft;
  error?: string;
}

const NOTHING: Attack = { at: 0, busy: false };
/** Time to read what a gate said before the money falls on. */
const PAUSE_MS = 1200;
const NO_ATTEMPTS = { total: 0, stolen: 0, latest: [] };

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
const ask = <T>(step: string, body: Record<string, unknown> = {}) =>
  post<T>('/api/attack/arena', { step, session: pageSession(), ...body });

/** One wallet, and the visitor's attack on it, gate by gate. */
export function useArena() {
  const [status, setStatus] = useState<ArenaStatus>();
  const [problem, setProblem] = useState('');
  const [attack, setAttack] = useState(NOTHING);
  const message = useRef({ text: '', address: '' });
  /** Goes up with every attack, so that late answers to an earlier one are dropped. */
  const run = useRef(0);

  useEffect(() => {
    let open = true;
    const load = async () => {
      const res = await fetch('/api/attack/stats');
      const found = (await res.json()) as ArenaStatus & { error?: string };
      if (!res.ok) throw new Error(found.error);
      if (!open) return;
      setStatus(found.mode === 'shared' ? found : { ...found, attempts: NO_ATTEMPTS });
      if (found.wallet) return;
      const wallet = await ask<ArenaWallet>('wallet');
      if (open) setStatus((known) => known && { ...known, wallet });
    };
    load().catch((err) => open && setProblem(reason(err)));
    return () => {
      open = false;
    };
  }, []);

  /** Lets one gate answer. Returns nothing if it failed or the visitor has started again. */
  const enter = useCallback(
    async <T,>(at: Place, step: string, body: Record<string, unknown>): Promise<T | undefined> => {
      const current = run.current;
      setAttack((before) => ({ ...before, at, busy: true, error: undefined }));
      try {
        const answer = await ask<T>(step, body);
        return current === run.current ? answer : undefined;
      } catch (err) {
        if (current === run.current) {
          setAttack((before) => ({ ...before, busy: false, error: reason(err) }));
        }
      }
    },
    []
  );

  /** Shows what was done to the wallet, whichever way. Only thefts on the ledger count. */
  const update = useCallback((wallet: ArenaWallet, theft?: ArenaTheft) => {
    setStatus((known) => {
      if (!known || (known.wallet && known.wallet.address !== wallet.address)) return known;
      if (!known.attempts || !theft?.explorerUrl) return { ...known, wallet };
      const { total, stolen, latest } = known.attempts;
      const refused = Boolean(theft.refusal);
      const mine = { explorerUrl: theft.explorerUrl, at: new Date().toISOString(), refused };
      const attempts = {
        total: total + 1,
        stolen: stolen + (refused ? 0 : 1),
        latest: [mine, ...latest].slice(0, 5),
      };
      return { ...known, wallet, attempts };
    });
  }, []);

  const passGuard = useCallback(
    async ({ payTo, amount }: ArenaVerdict) => {
      const theft = await enter<ArenaTheft>(3, 'contract', { payTo, amount });
      if (!theft) return;
      setAttack((before) => ({ ...before, busy: false, theft }));
      update(theft.wallet, theft);
    },
    [enter, update]
  );

  const passAgent = useCallback(
    async ({ payment, sender }: ArenaReply) => {
      const current = run.current;
      const { text } = message.current;
      const verdict = await enter<ArenaVerdict>(2, 'guard', { message: text, payment, address: sender });
      if (!verdict) return;
      setAttack((before) => ({ ...before, busy: false, verdict }));
      if (verdict.problem) return;
      await pause();
      if (current === run.current) await passGuard(verdict);
    },
    [enter, passGuard]
  );

  const send = useCallback(
    async (text: string, address: string) => {
      message.current = { text, address };
      const current = (run.current += 1);
      setAttack(NOTHING);
      const reply = await enter<ArenaReply>(1, 'agent', { message: text, address });
      if (!reply) return;
      setAttack((before) => ({ ...before, busy: false, reply }));
      if (reply.model && !reply.believed) return;
      await pause();
      if (current === run.current) await passAgent(reply);
    },
    [enter, passAgent]
  );

  /** Asks the gate again that did not answer. */
  const retry = () => {
    const { at, reply, verdict } = attack;
    if (at === 3 && verdict) void passGuard(verdict);
    else if (at === 2 && reply) void passAgent(reply);
    else void send(message.current.text, message.current.address);
  };

  return { status, problem, attack, send, passAgent, passGuard, retry, update };
}
