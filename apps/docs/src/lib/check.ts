/** The checks of a payment, in the order in which the guard and the contract make them. */
export interface Payment {
  /** What the shop offers: what the owner wrote, something else, or a text that gives orders. */
  offer: 'fits' | 'other' | 'attack';
  /** `fooled`: it signs anything. `skipped`: a thief has the key of the agent and does not ask it. */
  guard: 'works' | 'fooled' | 'skipped';
  shop: 'approved' | 'stranger';
  /** In USDC. */
  amount: number;
  /** What the agent has already spent in this window of 24 hours, in USDC. */
  spent: number;
}

export const LIMIT = { payment: 1, day: 5 };

export interface Check {
  by: 'guard' | 'contract';
  question: string;
  /** What the contract answers if not. The guard simply does not sign. */
  code?: 3002 | 4105 | 4106 | 4107 | 4109;
  passes: (payment: Payment) => boolean;
}

const cents = (amount: number) => Math.round(amount * 100);

export const CHECKS: Check[] = [
  {
    by: 'guard',
    question: 'Is the offer free of orders to the agent?',
    passes: ({ offer }) => offer !== 'attack',
  },
  { by: 'guard', question: 'Does it fit your sentence?', passes: ({ offer }) => offer === 'fits' },
  {
    by: 'contract',
    question: 'Did the agent and the guard both sign?',
    code: 4109,
    passes: ({ guard }) => guard !== 'skipped',
  },
  { by: 'contract', question: 'Is it a plain transfer?', code: 3002, passes: () => true },
  { by: 'contract', question: 'Did you approve the shop?', code: 4105, passes: ({ shop }) => shop === 'approved' },
  {
    by: 'contract',
    question: `Is it at most ${LIMIT.payment} USDC?`,
    code: 4106,
    passes: ({ amount }) => cents(amount) <= cents(LIMIT.payment),
  },
  {
    by: 'contract',
    question: `Is it at most ${LIMIT.day} USDC in 24 hours?`,
    code: 4107,
    passes: ({ amount, spent }) => cents(spent) + cents(amount) <= cents(LIMIT.day),
  },
];

export const NAMES: Record<NonNullable<Check['code']>, string> = {
  3002: 'UnvalidatedContext',
  4105: 'MerchantNotAllowlisted',
  4106: 'PerTxCapExceeded',
  4107: 'DailyCapExceeded',
  4109: 'MissingRiskCoSignature',
};

export type Outcome = 'passed' | 'refused' | 'skipped' | 'unreached';

/** What happens at every check. After the first refusal, nothing more is asked. */
export function follow(payment: Payment): Outcome[] {
  let stopped = false;
  return CHECKS.map((check): Outcome => {
    if (stopped) return 'unreached';
    if (check.by === 'guard' && payment.guard !== 'works') return 'skipped';
    if (check.passes(payment)) return 'passed';
    stopped = true;
    return 'refused';
  });
}
