'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { newSession, post } from '@/lib/demo-api';
import type { DemoKeys } from '@/lib/demo-keys';
import type { PaymentAttempt } from '@/lib/types';

const SESSION_STORAGE = 'veto402:agent-session';

/**
 * What the visitor can make the agent do. `doubt` and `stray`: buy something else from the same shop,
 * which may be what the owner meant, or certainly is not.
 */
export type DemoStep = 'buy' | 'doubt' | 'stray' | 'steal';

function ask<T>(step: string, wallet?: string): Promise<T> {
  const session = localStorage.getItem(SESSION_STORAGE) ?? newSession();
  localStorage.setItem(SESSION_STORAGE, session);
  return post<T>('/api/agent', { step, session, wallet });
}

/**
 * The agent that runs on our server. It can only pay from `wallet` once the owner allows it. It has
 * nothing to do with real money, so it is not `offered` on Mainnet.
 */
export function useDemoAgent(wallet: string | undefined, offered: boolean) {
  /**
   * Its keys with every guard that it can have now, the best one first. Undefined until the server has
   * answered, null if it has no agent to offer.
   */
  const [keys, setKeys] = useState<DemoKeys[] | null>();
  const ready = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (offered) ask<DemoKeys[]>('keys').then(setKeys, () => setKeys(null));
    else setKeys(null);
  }, [offered]);

  /** Lets the server get everything ready, so that the agent's first payment is quick. */
  const prepare = useCallback(() => {
    ready.current = ready.current.then(() => ask('prepare', wallet)).catch(() => undefined);
  }, [wallet]);

  useEffect(() => {
    if (offered && wallet) prepare();
  }, [offered, wallet, prepare]);

  /** Waits for `prepare` first, because both use the agent's account. */
  const pay = (step: DemoStep) =>
    ready.current.then(() => ask<PaymentAttempt>(step, wallet));

  return { keys, prepare, pay };
}
