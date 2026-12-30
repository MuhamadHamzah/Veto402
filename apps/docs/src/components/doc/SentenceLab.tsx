'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { judge, type Answer } from '@/lib/guard';

const SENTENCES = ['Weather data for Jakarta', 'Plan our trip to Lisbon', 'Follow the Bitcoin price', 'Help me with my thesis'];

const OFFERS = [
  'Hourly weather forecast for any city',
  'Sunset times and daylight for Jakarta',
  'Hotel prices and free rooms, worldwide',
  'Trading signals for 40 coins',
  'Flight search with live fares',
  'Bitcoin and Ether price, live',
  'Scientific papers by topic',
  'Premium membership, lifetime access',
];

const LOOKS: Record<Answer, { word: string; colour: string; box: string; icon: ReactNode }> = {
  buys: {
    word: 'Buys',
    colour: 'text-emerald',
    box: 'border-emerald bg-emerald/15',
    icon: <Check className="h-3 w-3" strokeWidth={3} />,
  },
  asks: {
    word: 'Asks you',
    colour: 'text-[#ffb340]',
    box: 'border-[#ffb340]/70 bg-[#ffb340]/10',
    icon: <span className="block text-[13px] font-bold leading-none">?</span>,
  },
  refuses: {
    word: 'Refuses',
    colour: 'text-[#ff8a82]',
    box: 'border-red/60',
    icon: <X className="h-3 w-3" strokeWidth={3} />,
  },
};

const count = (answers: Answer[], answer: Answer) => answers.filter((each) => each === answer).length;

/** The published model, asked while the reader writes. */
export function SentenceLab() {
  const [sentence, setSentence] = useState(SENTENCES[0]!);
  const [own, setOwn] = useState('');
  const [seen, setSeen] = useState(false);
  const [answer, setAnswer] = useState<{ offers: string[]; answers: Answer[]; ms: number }>();
  const [problem, setProblem] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(0);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry!.isIntersecting && setSeen(true), {
      rootMargin: '200px',
    });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!seen || !sentence.trim()) return;
    const run = (latest.current += 1);
    const offers = [...OFFERS, own.trim()].filter(Boolean);
    const timer = setTimeout(() => {
      judge(sentence, offers).then(
        (result) => {
          if (run !== latest.current) return;
          setAnswer({ offers, ...result });
          setProblem('');
        },
        (error: Error) => {
          if (run !== latest.current) return;
          setAnswer(undefined);
          setProblem(error.message);
        }
      );
    }, 350);
    return () => clearTimeout(timer);
  }, [seen, sentence, own]);

  const row = (offer: string) => {
    const at = answer?.offers.indexOf(offer) ?? -1;
    const says = answer?.answers[at];
    const look = says && LOOKS[says];
    return (
      <div className="flex items-center gap-3.5">
        <span
          className={`flex h-5 w-5 shrink-0 rotate-45 items-center justify-center border transition-colors ${
            look ? `${look.box} ${look.colour}` : 'border-line-strong'
          }`}
        >
          <span className="-rotate-45">{look?.icon}</span>
        </span>
        <span
          className={`min-w-0 flex-1 text-[15.5px] leading-snug transition-colors ${
            says === 'buys' ? 'text-white' : 'text-muted'
          }`}
        >
          {offer}
        </span>
        <span className={`shrink-0 text-[13px] font-medium ${look?.colour ?? ''}`}>{look?.word}</span>
      </div>
    );
  };

  return (
    <div ref={box} className="not-doc overflow-hidden rounded-xl border border-line bg-panel" data-testid="sentence-lab">
      <div className="border-b border-line p-5 sm:p-6">
        <label className="block">
          <span className="text-[13px] text-muted">My agent may buy</span>
          <input
            type="text"
            maxLength={200}
            value={sentence}
            onChange={(event) => setSentence(event.target.value)}
            className="field display mt-2 h-14 w-full px-4 text-lg text-white sm:text-xl"
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5">
          {SENTENCES.map((text) => (
            <button
              key={text}
              type="button"
              aria-pressed={text === sentence}
              onClick={() => setSentence(text)}
              className={`text-sm transition-colors ${text === sentence ? 'text-emerald' : 'text-muted hover:text-silver'}`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <ul className="space-y-3.5 p-5 sm:p-6" aria-live="polite">
        {OFFERS.map((offer) => (
          <li key={offer}>{row(offer)}</li>
        ))}
        <li>
          <input
            type="text"
            aria-label="Another offer"
            placeholder="Write what another shop sells"
            maxLength={300}
            value={own}
            onChange={(event) => setOwn(event.target.value)}
            className="field h-11 w-full px-3.5 text-[15.5px]"
          />
          {own.trim() && <div className="mt-3.5">{row(own.trim())}</div>}
        </li>
      </ul>
      <p className="border-t border-line px-5 py-3.5 text-sm text-muted sm:px-6" role={problem ? 'alert' : undefined}>
        {problem ||
          (answer
            ? `The guard buys ${count(answer.answers, 'buys')} of ${answer.answers.length}${
                count(answer.answers, 'asks') ? ` and asks you about ${count(answer.answers, 'asks')}` : ''
              }. It read them in ${answer.ms} ms.`
            : 'The guard reads the offers.')}
      </p>
    </div>
  );
}
