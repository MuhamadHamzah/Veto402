/**
 * Between the pages and the 3D scene. The scene is loaded after the page, and not at all where the
 * browser cannot draw it. Whoever sends a payment gets an answer either way.
 */
import type { Offer } from '@/gate/card';
import type { Gate, Verdict } from '@/gate/gate';

export type { Offer, Verdict };

export const FIRST_SENTENCE = 'Weather data for Jakarta';
export const LIMITS = 'Approved shops only \u25c6 1 USDC per payment \u25c6 5 USDC per day';

/** Milliseconds after which the guard and the contract have decided, without the scene. */
const QUICK = { guard: 500, contract: 900 };

let gate: Gate | undefined;
let sentence = FIRST_SENTENCE;

export const stage = {
  /** What the owner wrote on the home page. */
  get sentence(): string {
    return sentence;
  },

  attach(next: Gate | undefined): void {
    gate = next;
  },

  write(words: string): void {
    sentence = words;
    gate?.write(words);
  },

  send(offer: Offer, verdict: Verdict, onStep: (step: 'guard' | 'contract') => void): void {
    if (gate && !document.hidden) {
      gate.send(offer, verdict, onStep);
      return;
    }
    setTimeout(() => onStep('guard'), QUICK.guard);
    if (verdict !== 'guard') setTimeout(() => onStep('contract'), QUICK.contract);
  },
};
