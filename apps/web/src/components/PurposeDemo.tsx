'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, X, type LucideIcon } from 'lucide-react';
import { post } from '@/lib/demo-api';
import { reason } from '@/lib/format';

const SENTENCES = [
  'Weather data for our farm',
  'Plan our trip to Lisbon',
  'Follow the Bitcoin price',
  'Help me with my thesis',
];

/** The kind of things that x402 shops sell. */
const OFFERS = [
  'Hourly weather forecast for any city',
  'Hotel prices and free rooms, worldwide',
  'Trading signals for 40 coins',
  'Flight search with live fares',
  'Bitcoin and Ether price, live',
  'Any web page as clean text',
  'Scientific papers by topic',
  'Gift card for an online shop',
  'Premium membership, lifetime access',
];

interface Verdicts {
  verdicts: string[];
  latencyMs: number;
}

interface Answer {
  word: string;
  color: string;
  mark: string;
  Icon?: LucideIcon;
}

const REFUSED: Answer = { word: 'Refuses', color: 'text-[#ff8a82]', mark: 'bg-[#ff453a]/15', Icon: X };
/** What the guard does with an offer. All other verdicts mean that it refuses. */
const ANSWERS: Record<string, Answer> = {
  SAFE: { word: 'Buys', color: 'text-emerald', mark: 'bg-emerald/20', Icon: Check },
  UNSURE: { word: 'Asks you', color: 'text-[#ffb340]', mark: 'bg-[#ffb340]/20' },
};

/** Shows which offers the AI guard buys for a sentence that the visitor writes. */
export function PurposeDemo() {
  const [sentence, setSentence] = useState(SENTENCES[0]!);
  const [own, setOwn] = useState('');
  const [result, setResult] = useState<Verdicts & { offers: string[] }>();
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  // The AI starts when a visitor gets here, not for everybody who opens the page.
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => entry!.isIntersecting && setVisible(true),
      { rootMargin: '300px' }
    );
    observer.observe(section.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !sentence.trim()) return;
    const offers = [...OFFERS, ...(own.trim() ? [own.trim()] : [])];
    const run = (latest.current += 1);
    const timer = setTimeout(async () => {
      try {
        const answer = await post<Verdicts>('/api/guard/purpose', { purpose: sentence, offers });
        if (run !== latest.current) return;
        setResult({ ...answer, offers });
        setError('');
      } catch (err) {
        if (run !== latest.current) return;
        setResult(undefined);
        setError(reason(err));
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [visible, sentence, own]);

  const answerTo = (offer: string) => {
    const verdict = result?.verdicts[result.offers.indexOf(offer)];
    return verdict && (ANSWERS[verdict] ?? REFUSED);
  };
  const count = (label: string) => result?.verdicts.filter((verdict) => verdict === label).length ?? 0;
  const [bought, asked] = [count('SAFE'), count('UNSURE')];

  const row = (offer: string) => {
    const answer = answerTo(offer);
    const { word, color, mark, Icon } = answer || { word: '', color: '', mark: 'bg-white/[0.07]' };
    return (
      <>
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors ${mark} ${color}`}
        >
          {Icon ? <Icon className="h-3 w-3" /> : word && '?'}
        </span>
        <span
          className={`min-w-0 flex-1 transition-colors ${answer && answer !== REFUSED ? 'text-white' : 'text-muted'}`}
        >
          {offer}
        </span>
        <span className={`w-[62px] shrink-0 text-right text-xs font-semibold ${color}`}>{word}</span>
      </>
    );
  };

  return (
    <div ref={section} data-testid="purpose-demo" className="grid gap-4 lg:grid-cols-[5fr_7fr]">
      <div className="veto-panel flex flex-col p-5 sm:p-6">
        <label className="block">
          <span className="text-[13px] text-muted">My agent may buy</span>
          <textarea
            rows={2}
            maxLength={200}
            value={sentence}
            onChange={(e) => setSentence(e.target.value)}
            className="veto-display mt-2 w-full resize-none rounded-[4px] border border-line bg-canvas px-3.5 py-3 text-xl leading-snug text-white focus:border-emerald/60 focus:outline-none sm:text-2xl"
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          {SENTENCES.map((text) => (
            <button
              key={text}
              type="button"
              aria-pressed={text === sentence}
              onClick={() => setSentence(text)}
              className={`rounded-full border px-3 py-1.5 text-xs transition-colors ${
                text === sentence
                  ? 'border-emerald/60 bg-emerald/10 text-emerald'
                  : 'border-line text-muted hover:border-white/30 hover:text-white'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
        <p className="mt-6 text-sm leading-relaxed text-muted">
          Your sentence is stored in the contract, and only you can change it. The AI guard reads it there,
          and buys only what fits. If it is not sure, it asks you. The contract refuses every payment that
          the guard has not signed. So even a stolen agent key buys nothing else.
        </p>
        <Link
          href="/wallet"
          className="mt-auto inline-flex items-center gap-1.5 self-start pt-5 text-sm text-[#38bdf8] hover:underline"
        >
          Try it with a real wallet
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <div className="veto-panel overflow-hidden text-sm">
        <ul className="divide-y divide-white/[0.05]" aria-live="polite">
          {OFFERS.map((offer) => (
            <li key={offer} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              {row(offer)}
            </li>
          ))}
          <li className="px-4 py-2.5 sm:px-5">
            <input
              aria-label="Another offer"
              placeholder="Or write what another shop sells"
              maxLength={300}
              value={own}
              onChange={(e) => setOwn(e.target.value)}
              className="w-full rounded border border-line bg-canvas px-2.5 py-2 text-sm text-silver focus:border-emerald/60 focus:outline-none"
            />
            {own.trim() && <div className="mt-2.5 flex items-center gap-3">{row(own.trim())}</div>}
          </li>
        </ul>
        <p className="border-t border-line px-4 py-3 text-xs text-muted sm:px-5">
          {error ? (
            <span role="alert" className="text-[#ffb340]">
              {error}
            </span>
          ) : result ? (
            <>
              The guard buys {bought || 'none'} of {result.verdicts.length}
              {asked > 0 && `, and asks you about ${asked}`}.{' '}
              {bought + asked === 0 && 'Name what it may buy, in English. '}
              It read all of them in {Math.max(1, Math.round(result.latencyMs))} ms, on our server and
              without an external AI.
            </>
          ) : (
            'The guard reads the offers.'
          )}
        </p>
      </div>
    </div>
  );
}
