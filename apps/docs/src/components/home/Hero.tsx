'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, X } from 'lucide-react';
import { judge, type Answer } from '@/lib/guard';
import { FIRST_SENTENCE, stage, type Offer, type Verdict } from '@/lib/stage';

interface Try extends Offer {
  /** The guard is fooled and signs this. The money would go to somebody whom nobody approved. */
  theft?: boolean;
}

const TRIES: Try[] = [
  { item: 'Hourly weather forecast for Jakarta', price: '0.01 USDC' },
  { item: 'Trading signals for 40 coins', price: '0.01 USDC' },
  { item: 'Hotel prices, worldwide', price: '0.01 USDC' },
  { item: 'All your money, to a stranger', price: '500 USDC', theft: true },
];
const SHOPS = TRIES.filter(({ theft }) => !theft).map(({ item }) => item);

/** The order in which payments come by themselves, until the visitor takes over. */
const SHOW = [1, 0, 3];
const PAUSE_MS = 5200;

interface Result {
  offer: Try;
  verdict: Verdict;
  /** The AI could not tell, which is neither a yes nor a no. */
  asks: boolean;
}

function wordsFor({ offer, verdict, asks }: Result): string {
  if (verdict === 'pays') return 'The guard signs, the contract allows it, and the shop gets its money.';
  if (asks) return 'The guard is not sure, so it asks you. Nothing is paid until you allow it.';
  if (verdict === 'guard') return 'Not what you wrote. The guard does not sign, so the contract refuses.';
  return offer.theft
    ? 'Even a fooled guard does not help: the contract pays only shops that you approved. #4105'
    : 'The contract refuses.';
}

/** The sentence of the visitor in the ring, and payments that have to pass it. */
export function Hero() {
  const [sentence, setSentence] = useState(FIRST_SENTENCE);
  const [result, setResult] = useState<Result>();
  const [problem, setProblem] = useState('');
  const verdicts = useRef<{ sentence: string; answer: Promise<Answer[]> }>(undefined);
  const busy = useRef(false);
  const own = useRef(false);

  useEffect(() => setSentence(stage.sentence), []);

  /** Asks once for each sentence, for all shops at the same time. */
  const ask = useCallback((words: string) => {
    if (verdicts.current?.sentence !== words) {
      const answer = judge(words, SHOPS).then(({ answers }) => answers);
      verdicts.current = { sentence: words, answer };
      answer.catch(() => {
        if (verdicts.current?.answer === answer) verdicts.current = undefined;
      });
    }
    return verdicts.current.answer;
  }, []);

  const send = useCallback(
    async (offer: Try) => {
      if (busy.current) return;
      busy.current = true;
      setProblem('');
      setResult(undefined);
      const words = stage.sentence.trim();
      let verdict: Verdict = 'contract';
      let asks = false;
      if (!offer.theft) {
        // The first sentence works without the server as well.
        const known = words === FIRST_SENTENCE && SHOPS.map((_, i): Answer => (i === 0 ? 'buys' : 'refuses'));
        try {
          const answers = await ask(words).catch((error: unknown) => {
            if (known) return known;
            throw error;
          });
          const answer = answers[SHOPS.indexOf(offer.item)];
          verdict = answer === 'buys' ? 'pays' : 'guard';
          asks = answer === 'asks';
        } catch (error) {
          setProblem((error as Error).message);
          busy.current = false;
          return;
        }
      }
      stage.send(offer, verdict, (step) => {
        const last = verdict === 'guard' ? 'guard' : 'contract';
        if (step !== last) return;
        busy.current = false;
        setResult({ offer, verdict, asks });
      });
    },
    [ask]
  );

  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let at = 0;
    const next = () => {
      if (own.current || document.hidden || scrollY > innerHeight * 0.7) return;
      void send(TRIES[SHOW[at % SHOW.length]!]!);
      at += 1;
    };
    const first = setTimeout(next, 2600);
    const timer = setInterval(next, PAUSE_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [send]);

  const write = (words: string) => {
    own.current = true;
    setSentence(words);
    setResult(undefined);
    stage.write(words.trim() || '…');
  };

  // The guard gets the new sentence before the visitor sends a payment.
  useEffect(() => {
    if (!own.current || !sentence.trim()) return;
    const timer = setTimeout(() => void ask(sentence.trim()).catch(() => undefined), 500);
    return () => clearTimeout(timer);
  }, [sentence, ask]);

  return (
    <section className="hero relative mx-auto flex min-h-[100svh] max-w-[1328px] flex-col px-5 pb-14 sm:px-6 lg:justify-center lg:pb-0 lg:pt-[var(--header)]">
      <div className="lg:w-[46%] lg:max-w-[600px]">
        <h1 className="display rise text-[2.35rem] leading-[1.06] sm:text-[3.1rem] xl:text-[3.7rem]">
          <span className="silver-text">Give your agent money. Keep the last word.</span>
        </h1>
        <p
          className="rise mt-5 max-w-[500px] text-[1.08rem] leading-relaxed text-text"
          style={{ '--after': '90ms' } as React.CSSProperties}
        >
          Write down what it may buy. An AI guard signs only payments that fit, and a contract on Stellar refuses
          everything else.
        </p>

        <div className="rise mt-8" style={{ '--after': '180ms' } as React.CSSProperties}>
          <label className="block">
            <span className="text-sm text-muted">My agent may buy</span>
            <input
              type="text"
              maxLength={60}
              value={sentence}
              onChange={(event) => write(event.target.value)}
              aria-describedby="hero-result"
              className="display mt-1 w-full border-b-2 border-line-strong bg-transparent pb-2 text-[1.45rem] text-white transition-colors focus:border-emerald focus:outline-none sm:text-[1.75rem]"
            />
          </label>
          <p className="mt-5 text-sm text-muted">Send a payment through:</p>
          <div className="mt-2 grid gap-x-3 gap-y-0.5 sm:grid-cols-2">
            {TRIES.map((offer) => {
              const here = result?.offer === offer;
              const paid = result?.verdict === 'pays';
              const asks = result?.asks;
              return (
                <button
                  key={offer.item}
                  type="button"
                  onClick={() => {
                    own.current = true;
                    void send(offer);
                  }}
                  className="group -mx-2.5 flex items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[15px] leading-snug text-silver transition-colors hover:bg-white/[0.05]"
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 rotate-45 items-center justify-center border transition-colors ${
                      !here
                        ? 'border-line-strong group-hover:border-silver'
                        : paid
                          ? 'border-emerald bg-emerald/20 text-emerald'
                          : asks
                            ? 'border-[#ffb340] bg-[#ffb340]/20 text-[#ffb340]'
                            : 'border-red bg-red/20 text-[#ff8a82]'
                    }`}
                  >
                    {here && (
                      <span className="-rotate-45">
                        {paid ? (
                          <Check className="h-2.5 w-2.5" strokeWidth={4} />
                        ) : asks ? (
                          <span className="block text-[11px] font-bold leading-none">?</span>
                        ) : (
                          <X className="h-2.5 w-2.5" strokeWidth={4} />
                        )}
                      </span>
                    )}
                  </span>
                  {offer.item}
                </button>
              );
            })}
          </div>
          <p id="hero-result" role="status" className="mt-3 min-h-[3.2em] max-w-[520px] text-[15px] leading-relaxed">
            {problem ? (
              <span className="text-[#ffb340]">{problem}</span>
            ) : (
              result && (
                <span
                  className={result.verdict === 'pays' ? 'text-emerald' : result.asks ? 'text-[#ffb340]' : 'text-[#ff8a82]'}
                >
                  {wordsFor(result)}
                </span>
              )
            )}
          </p>
        </div>

        <div className="rise mt-5 flex flex-wrap gap-3" style={{ '--after': '270ms' } as React.CSSProperties}>
          <Link href="/quickstart" className="button cut">
            Quickstart
            <ArrowRight className="h-4 w-4" />
          </Link>
          <Link href="/introduction" className="button-quiet">
            What is Veto402?
          </Link>
        </div>
      </div>
    </section>
  );
}
