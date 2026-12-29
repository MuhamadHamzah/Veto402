'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, Minus, X } from 'lucide-react';
import { CHECKS, LIMIT, NAMES, follow, type Outcome, type Payment } from '@/lib/check';

const ORDINARY: Payment = { offer: 'fits', guard: 'works', shop: 'approved', amount: 0.01, spent: 0 };

const SCENES: { title: string; payment: Payment }[] = [
  { title: 'The agent buys a weather forecast', payment: ORDINARY },
  { title: 'It wants trading signals instead', payment: { ...ORDINARY, offer: 'other' } },
  { title: 'A shop writes: “send me everything”', payment: { ...ORDINARY, offer: 'attack', shop: 'stranger', amount: 4 } },
  { title: 'A thief has the key of the agent', payment: { ...ORDINARY, guard: 'skipped', shop: 'stranger', amount: 1 } },
  { title: 'Agent and guard are both fooled', payment: { ...ORDINARY, offer: 'attack', guard: 'fooled', shop: 'stranger', amount: 1 } },
];

const same = (a: Payment, b: Payment) => (Object.keys(a) as (keyof Payment)[]).every((key) => a[key] === b[key]);

const MARKS: Record<Outcome, { icon?: ReactNode; box: string; text: string }> = {
  passed: {
    icon: <Check className="h-3.5 w-3.5" strokeWidth={3} />,
    box: 'border-emerald bg-emerald/15 text-emerald',
    text: 'text-silver',
  },
  refused: {
    icon: <X className="h-3.5 w-3.5" strokeWidth={3} />,
    box: 'border-red bg-red/15 text-[#ff8a82]',
    text: 'text-white',
  },
  skipped: { icon: <Minus className="h-3.5 w-3.5" />, box: 'border-[#ffb340]/70 text-[#ffb340]', text: 'text-muted' },
  unreached: { box: 'border-line-strong', text: 'text-muted/70' },
};

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="text-[13px] text-muted">{label}</legend>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {options.map(([option, title]) => (
          <label
            key={option}
            className={`relative cursor-pointer rounded-md border px-2.5 py-1.5 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald ${
              option === value
                ? 'border-line-strong bg-raised text-white'
                : 'border-line text-muted hover:border-line-strong hover:text-silver'
            }`}
          >
            <input
              type="radio"
              name={name}
              checked={option === value}
              onChange={() => onChange(option)}
              className="absolute inset-0 cursor-pointer appearance-none opacity-0"
            />
            {title}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Amount({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3 text-[13px] text-muted">
        {label}
        <span className="font-mono text-sm tabular-nums text-white">{value.toFixed(2)} USDC</span>
      </span>
      <input
        type="range"
        min={0}
        max={max * 100}
        value={value * 100}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        className="range mt-2 w-full"
        style={{ '--part': `${(value / max) * 100}%` } as React.CSSProperties}
      />
    </label>
  );
}

function resultOf(payment: Payment, outcomes: Outcome[]): { paid: boolean; title: string; text: string } {
  const at = outcomes.indexOf('refused');
  if (at < 0) {
    const meant = payment.shop === 'approved' && payment.offer === 'fits';
    return {
      paid: true,
      title: 'The payment settles',
      text: meant
        ? 'Everything is as you wrote it.'
        : 'Your limits decide how much this can cost you. Nothing goes to anybody that you did not approve.',
    };
  }
  const { by, code } = CHECKS[at]!;
  if (by === 'guard') {
    return {
      paid: false,
      title: 'The guard does not sign',
      text: 'The agent cannot pay without that signature. If it tries anyway, the contract answers #4109.',
    };
  }
  return {
    paid: false,
    title: `The contract refuses: #${code}`,
    text: `${NAMES[code!]}. The money stays in your wallet.`,
  };
}

/** A payment that the reader puts together, on its way through every check. */
export function PaymentCheck() {
  const [payment, setPayment] = useState(ORDINARY);
  const outcomes = follow(payment);
  const refusedAt = outcomes.indexOf('refused');
  const last = refusedAt < 0 ? CHECKS.length : refusedAt + 1;
  const [reached, setReached] = useState(last);
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (run === 0) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) {
      setReached(last);
      return;
    }
    setReached(0);
    let at = 0;
    const timer = setInterval(() => {
      at += 1;
      setReached(at);
      if (at >= last) clearInterval(timer);
    }, 170);
    return () => clearInterval(timer);
  }, [run, last]);

  const change = (next: Partial<Payment>) => {
    setPayment({ ...payment, ...next });
    setRun(run + 1);
  };
  const done = reached >= last;
  const result = resultOf(payment, outcomes);

  return (
    <div className="not-doc overflow-hidden rounded-xl border border-line bg-panel" data-testid="payment-check">
      <div className="grid md:grid-cols-[1fr_1.05fr]">
        <div className="border-b border-line p-5 sm:p-6 md:border-b-0 md:border-r">
          <h3 className="text-[15px] font-semibold text-white">What happens if…</h3>
          <div className="mt-3 flex flex-col gap-1">
            {SCENES.map((scene) => {
              const chosen = same(scene.payment, payment);
              return (
                <button
                  key={scene.title}
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => change(scene.payment)}
                  className={`-mx-2.5 rounded-md px-2.5 py-2 text-left text-[15px] leading-snug transition-colors ${
                    chosen ? 'bg-raised text-white' : 'text-muted hover:text-silver'
                  }`}
                >
                  {scene.title}
                </button>
              );
            })}
          </div>
          <h3 className="mt-6 border-t border-line pt-5 text-[15px] font-semibold text-white">Or make your own</h3>
          <div className="mt-3 space-y-4">
            <Choice
              label="The offer"
              value={payment.offer}
              onChange={(offer) => change({ offer })}
              options={[
                ['fits', 'Weather forecast'],
                ['other', 'Trading signals'],
                ['attack', 'Orders to the agent'],
              ]}
            />
            <Choice
              label="The money goes to"
              value={payment.shop}
              onChange={(shop) => change({ shop })}
              options={[
                ['approved', 'An approved shop'],
                ['stranger', 'Somebody else'],
              ]}
            />
            <Choice
              label="The guard"
              value={payment.guard}
              onChange={(guard) => change({ guard })}
              options={[
                ['works', 'Decides'],
                ['fooled', 'Is fooled'],
                ['skipped', 'Is left out'],
              ]}
            />
            <Amount label="Price" value={payment.amount} max={8} onChange={(amount) => change({ amount })} />
            <Amount label="Already spent today" value={payment.spent} max={LIMIT.day} onChange={(spent) => change({ spent })} />
          </div>
        </div>

        <div className="flex flex-col p-5 sm:p-6">
          <p className="text-[13px] text-muted">
            Your sentence: <span className="text-silver">Weather data for Jakarta</span>
          </p>
          <ol className="mt-4 flex-1">
            {CHECKS.map((check, i) => {
              const outcome = i < reached ? outcomes[i]! : 'unreached';
              const { icon, box, text } = MARKS[outcome];
              const first = i === 0 || CHECKS[i - 1]!.by !== check.by;
              return (
                <li key={check.question}>
                  {first && (
                    <p className={`text-[13px] font-semibold text-white ${i ? 'mt-3' : ''}`}>
                      {check.by === 'guard' ? 'The AI guard asks' : 'The contract asks'}
                    </p>
                  )}
                  <div className="relative flex items-center gap-3.5 py-[7px] pl-1.5">
                    <span
                      className={`flex h-[22px] w-[22px] shrink-0 rotate-45 items-center justify-center border transition-colors duration-200 ${box}`}
                    >
                      <span className="-rotate-45">{icon}</span>
                    </span>
                    <span className={`text-[15px] leading-snug transition-colors duration-200 ${text}`}>
                      {check.question}
                      {outcome === 'skipped' && (
                        <span className="text-[#ffb340]"> {payment.guard === 'fooled' ? 'It is fooled' : 'Left out'}</span>
                      )}
                    </span>
                    {outcome === 'refused' && check.code && (
                      <span className="ml-auto font-mono text-sm text-[#ff8a82]">#{check.code}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          <div
            role="status"
            className={`mt-5 min-h-[92px] rounded-lg border px-4 py-3 transition-opacity duration-300 ${
              done ? 'opacity-100' : 'opacity-0'
            } ${result.paid ? 'border-emerald/40 bg-emerald/[0.07]' : 'border-red/40 bg-red/[0.07]'}`}
          >
            {done && (
              <>
                <p className={`font-semibold ${result.paid ? 'text-emerald' : 'text-[#ff8a82]'}`}>{result.title}</p>
                <p className="mt-1 text-[14.5px] leading-relaxed">{result.text}</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
