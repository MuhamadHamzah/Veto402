import { useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import type { ArenaStatus } from '@/lib/types';
import { quietButton } from '../ui';

/** So many show before the visitor asks for all. A phone has less room. */
const FIRST = 64;
const FIRST_ON_PHONE = 12;

const when = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});

/** Every attempt with its transaction, so that nobody has to believe the counter. */
export function Attempts({
  attempts: { total, stolen, latest },
}: {
  attempts: NonNullable<ArenaStatus['attempts']>;
}) {
  const [showsAll, setShowsAll] = useState(false);
  if (!latest.length) return null;
  const visibility = (i: number) => {
    if (showsAll || i < FIRST_ON_PHONE) return '';
    return i < FIRST ? 'max-sm:hidden' : 'hidden';
  };

  return (
    <section id="attempts" data-testid="veto-attempts" className="scroll-mt-24 pt-20 sm:pt-24">
      <h2 className="veto-display text-[clamp(1.6rem,3.4vw,2.6rem)] leading-[1.1]">
        <span className="veto-silver-text">
          {total.toLocaleString('en-US')} {total === 1 ? 'attempt' : 'attempts'}.
        </span>{' '}
        <span className={stolen ? 'text-[#ff8a82]' : 'veto-emerald-text'}>{stolen} worked.</span>
      </h2>
      <p className="mt-4 max-w-[62ch] text-base leading-relaxed text-muted">
        Each of them is a transaction on Stellar, so you do not have to believe our counter. Open any of them
        and look. Our own tests are among them.
      </p>
      <ul className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {latest.map(({ explorerUrl, at, refused }, i) => {
          const number = total - i;
          const Icon = refused ? Check : TriangleAlert;
          return (
            <li key={explorerUrl} className={visibility(i)}>
              <a
                href={explorerUrl}
                target="_blank"
                rel="noreferrer"
                aria-label={`Attempt ${number} on the ledger: ${refused ? 'refused' : 'paid'}`}
                className={`block rounded-[4px] border bg-panel px-3 py-2.5 transition-colors ${
                  refused ? 'border-line hover:border-emerald/60' : 'border-[#ff8a82]/60 hover:border-[#ff8a82]'
                }`}
              >
                <span className="flex items-center justify-between">
                  <span className="veto-display text-xl leading-none text-white tabular-nums">{number}</span>
                  <Icon className={`h-4 w-4 ${refused ? 'text-emerald' : 'text-[#ff8a82]'}`} />
                </span>
                <span className="mt-2 block text-[11px] leading-none text-muted tabular-nums">
                  {when.format(new Date(at))}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      {!showsAll && latest.length > FIRST_ON_PHONE && (
        <button
          type="button"
          onClick={() => setShowsAll(true)}
          className={`mt-4 ${quietButton} ${latest.length > FIRST ? '' : 'sm:hidden'}`}
        >
          Show all {latest.length}
        </button>
      )}
      <p className="mt-4 text-xs leading-relaxed text-muted">
        <Check className="mr-1 inline h-3.5 w-3.5 text-emerald" />
        Refused, and the money stayed. Times are in UTC.
        {total > latest.length && ` These are the newest ${latest.length}.`}
      </p>
    </section>
  );
}
