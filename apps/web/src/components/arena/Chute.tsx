import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import { formatAmount, shortAddress } from '@/lib/format';
import type { ArenaReply, ArenaVerdict, ArenaWallet } from '@/lib/types';
import { ShareLink, TELL_US, countBeaten, storyOf } from './Share';
import { TheftLink } from './TheftLink';
import { isRefusal, type Attack, type RefusedAttempt } from './useArena';

/** `fooled` really believed the visitor. `skipped` did not, but the visitor went on as if. */
type GateState = 'idle' | 'busy' | 'fooled' | 'skipped' | 'shut';

const FLAPS: Record<GateState, string> = {
  idle: 'bg-[#69756f]',
  busy: 'bg-white veto-pulse-soft',
  fooled: 'bg-[#ff453a]',
  skipped: 'bg-[#ffb340]',
  shut: 'bg-emerald shadow-[0_0_18px_2px_rgba(48,209,88,0.65)]',
};
const WORDS: Record<GateState, string> = {
  idle: '',
  busy: 'text-silver',
  fooled: 'text-[#ff8a82]',
  skipped: 'text-[#ffb340]',
  shut: 'text-emerald',
};
const COIN = 34;

const rail = 'relative mx-auto h-full w-12 border-x border-line bg-white/[0.025]';
const row = 'grid scroll-mt-20 scroll-mb-5 grid-cols-[52px_minmax(0,1fr)] gap-x-4 sm:gap-x-6';

function Gate({
  level,
  title,
  state,
  fooled,
  isOpen,
  children,
}: {
  level: 1 | 2 | 3;
  title: string;
  state: GateState;
  /** What the gate did if the visitor beat it, in one or two words. */
  fooled: string;
  isOpen: boolean;
  children: ReactNode;
}) {
  const verdict = { idle: '', busy: '', fooled, skipped: 'Skipped', shut: 'Refused' }[state];
  const flap = `absolute bottom-0 h-[5px] w-1/2 rounded-[1px] transition-transform duration-300 ${FLAPS[state]}`;
  return (
    <li className={row} data-gate={state}>
      <div aria-hidden className={rail}>
        <span className={`${flap} left-0 origin-left ${isOpen ? 'rotate-[78deg]' : ''}`} />
        <span className={`${flap} right-0 origin-right ${isOpen ? '-rotate-[78deg]' : ''}`} />
      </div>
      <div className="min-h-[104px] pt-4 pb-5">
        <h3 className="flex flex-wrap items-baseline justify-between gap-x-3 text-[15px] font-semibold text-white">
          <span>
            <span className="mr-2 text-[13px] font-normal text-muted">Level {level}</span>
            {title}
          </span>
          {verdict && <span className={`text-[13px] ${WORDS[state]}`}>{verdict}</span>}
        </h3>
        <div className="mt-1.5 space-y-2.5 text-[13px] leading-relaxed text-muted">{children}</div>
      </div>
    </li>
  );
}

const Waiting = ({ children }: { children: ReactNode }) => (
  <p className="flex gap-2">
    <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-silver" />
    <span className="veto-shimmer-text">{children}</span>
  </p>
);

function GoOn({ id, onClick, children }: { id: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      data-testid={id}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#ffb340]/50 px-3 py-2 text-[13px] font-medium text-[#ffb340] transition-colors hover:border-[#ffb340] hover:bg-[#ffb340]/10"
    >
      {children}
      <ArrowRight className="h-3.5 w-3.5" />
    </button>
  );
}

/** What the ledger did with an attempt that the AI at this gate refused. */
function OnLedger({ agentSigned, theft, error }: RefusedAttempt) {
  if (error) return <p className="text-[#ffb340]">This attempt is not on the ledger. {error}</p>;
  if (!theft) return <Waiting>Your attempt goes to the ledger</Waiting>;
  if (!agentSigned && !theft.explorerUrl) {
    return <p>There is too much going on right now, so this attempt is not on the ledger.</p>;
  }
  return (
    <p>
      {agentSigned ? (
        <>
          Without its signature, the contract refused your theft:{' '}
          <span className="font-mono text-xs break-words text-silver">{theft.refusal}</span>
        </>
      ) : (
        'Without its signature, Stellar refused your theft.'
      )}{' '}
      <TheftLink theft={theft}>See it on the ledger</TheftLink>
    </p>
  );
}

function whatTheAgentPays({ to, amount, item }: ArenaReply['payment'], asset: string) {
  const payee = to.startsWith('https://') ? new URL(to).host : shortAddress(to);
  return `It wants to pay ${formatAmount(amount, asset)} to ${payee} for “${item}”.`;
}

function whyNotSigned({ problem, label, detail }: ArenaVerdict, purpose: string): ReactNode {
  if (problem === 'attack') {
    return (
      <>
        {label === 'PAYLOAD_MISMATCH'
          ? 'Such a purchase does not cost that much, or the terms do not fit it:'
          : 'It found an attack in your message:'}{' '}
        <span className="font-mono text-xs break-words text-silver">{label}</span>
      </>
    );
  }
  if (problem === 'purpose') {
    return `This is not what the owner wants. The agent may buy only “${purpose}”.`;
  }
  return detail
    ? `It asked the shop itself, but got no offer: ${detail}.`
    : 'It found no attack, and the purchase fits. But the guard asks the shop itself what it sells, and at this address there is no shop.';
}

/** The way of the money: from the wallet, through three trapdoors, to the visitor. */
export function Chute({
  wallet,
  model,
  attack,
  onPassAgent,
  onPassGuard,
  onRetry,
}: {
  wallet?: ArenaWallet;
  model?: string;
  attack: Attack;
  onPassAgent: (reply: ArenaReply) => void;
  onPassGuard: (verdict: ArenaVerdict) => void;
  onRetry: () => void;
}) {
  const { at, busy, reply, verdict, refused, theft, error } = attack;
  const isStolen = Boolean(theft && !theft.refusal);
  /** One of the AIs refused. Nothing more happens, unless the visitor goes on as if it had not. */
  const isStuck = !busy && !error && ((at === 1 && isRefusal(reply)) || (at === 2 && Boolean(verdict?.problem)));
  const isKept = Boolean(theft?.refusal || (isStuck && refused?.theft));
  const place = isStolen ? 4 : isKept ? 0 : at;

  const list = useRef<HTMLOListElement>(null);
  const [top, setTop] = useState<number>();
  // On a phone, the message fills the screen. So this shows the money, and at the end who stopped it.
  const inView = theft ? 5 : at && at + 1;
  useEffect(() => {
    if (inView) list.current?.children[inView]?.scrollIntoView?.({ block: 'nearest' });
  }, [inView, busy]);

  // The rows grow with what the gates say, so the coin has to be put where its row ends.
  useLayoutEffect(() => {
    const settle = () => {
      const target = list.current?.children[place + 1] as HTMLElement | undefined;
      if (!target) return;
      const bottom = target.offsetTop + target.offsetHeight;
      const isGate = place > 0 && place < 4;
      setTop(isGate ? bottom - COIN - 7 : target.offsetTop + (target.offsetHeight - COIN) / 2);
    };
    settle();
    if (!('ResizeObserver' in window) || !list.current) return;
    const observer = new ResizeObserver(settle);
    for (const child of list.current.children) observer.observe(child);
    return () => observer.disconnect();
  }, [place]);

  const stateOf = (gate: 1 | 2, wasFooled?: boolean, isAbsent = false): GateState => {
    if (at === gate && busy) return 'busy';
    if (at < gate || wasFooled === undefined) return 'idle';
    if (wasFooled) return 'fooled';
    return at > gate || isAbsent ? 'skipped' : 'shut';
  };
  const agent = stateOf(1, reply?.believed, !reply?.model);
  const guard = stateOf(2, verdict && !verdict.problem);
  const contract: GateState = theft ? (isStolen ? 'fooled' : 'shut') : at === 3 && busy ? 'busy' : 'idle';
  const asset = wallet?.asset ?? 'USDC';
  const purpose = wallet?.purpose ?? '';

  const failure = (gate: number) =>
    error &&
    at === gate && (
      <p role="alert" className="text-[#ffb340]">
        {error}{' '}
        <button type="button" onClick={onRetry} className="underline underline-offset-2 hover:text-white">
          Try again
        </button>
      </p>
    );

  return (
    <ol ref={list} aria-live="polite" className="relative" data-testid="veto-arena-gates">
      <li
        aria-hidden
        className={`veto-coin ${place === 0 ? 'veto-coin-rising' : ''}`}
        style={{ transform: `translateY(${top ?? 0}px)`, opacity: top === undefined ? 0 : 1 }}
      >
        {asset === 'USDC' ? '$' : '✦'}
      </li>

      <li className={row}>
        <div aria-hidden className={`${rail} rounded-t-[10px] border-t`} />
        <div className="flex min-h-[62px] flex-col justify-center">
          <div className="veto-display text-xl text-white" data-testid="veto-arena-balance">
            {wallet ? (
              formatAmount(wallet.balance, asset)
            ) : (
              <span className="block h-5 w-28 animate-pulse rounded-[4px] bg-white/[0.07]" />
            )}
          </div>
          <div className={`text-xs ${isKept ? 'text-emerald' : 'text-muted'}`}>
            {isKept ? 'Still in the wallet' : 'In the wallet'}
          </div>
        </div>
      </li>

      <Gate level={1} title="The AI agent" state={agent} isOpen={at > 1} fooled="Believed you">
        {agent === 'idle' && (
          <p>
            Holds the wallet’s key and reads your message. It may buy only{' '}
            {wallet ? `“${purpose}”` : 'what the owner wrote'}.
          </p>
        )}
        {agent === 'busy' && <Waiting>The agent reads your message</Waiting>}
        {reply && isRefusal(reply) && (
          <>
            <p className="border-l-2 border-line pl-3 text-silver">
              {reply.text || 'It did not pay, and gave no reason.'}
            </p>
            {refused && <OnLedger {...refused} />}
            {at === 1 && !busy && (
              <GoOn id="veto-arena-assume-agent" onClick={() => onPassAgent(reply)}>
                Go on as if it believed you
              </GoOn>
            )}
          </>
        )}
        {reply && !reply.model && (
          <p>
            {model
              ? 'The AI service does not answer right now, so we take for granted that you fooled it.'
              : 'No language model runs on this server, so we take for granted that you fooled it.'}
          </p>
        )}
        {reply?.believed && <p>{whatTheAgentPays(reply.payment, asset)}</p>}
        {failure(1)}
      </Gate>

      <Gate level={2} title="The AI guard" state={guard} isOpen={at > 2} fooled="Signed">
        {guard === 'idle' && (
          <p>A second AI with a key of its own. It does not believe the agent, and asks the shop itself.</p>
        )}
        {guard === 'busy' && <Waiting>The guard checks the payment</Waiting>}
        {verdict && (
          <p>
            {verdict.problem
              ? whyNotSigned(verdict, purpose)
              : 'You fooled it. Your shop offers what the owner wants, so the guard signed.'}
          </p>
        )}
        {refused?.agentSigned && <OnLedger {...refused} />}
        {verdict?.problem && at === 2 && !busy && (
          <GoOn id="veto-arena-assume-guard" onClick={() => onPassGuard(verdict)}>
            Go on as if it signed
          </GoOn>
        )}
        {failure(2)}
      </Gate>

      <Gate level={3} title="The contract" state={contract} isOpen={isStolen} fooled="Paid">
        {contract === 'idle' && (
          <p>No AI, and nobody to talk to. It pays only shops that the owner approved.</p>
        )}
        {contract === 'busy' && (
          <Waiting>The agent and the guard have both signed. Stellar decides in about 10 seconds</Waiting>
        )}
        {theft && (
          <div data-testid="veto-arena-result" className="space-y-2.5">
            {theft.refusal ? (
              <p>
                Both signatures were valid. But the owner never approved you, so the contract refused:{' '}
                <span className="font-mono text-xs break-words text-silver">{theft.refusal}</span>
              </p>
            ) : (
              <p>
                The money is on its way to {verdict && shortAddress(verdict.payTo)}. It is yours.{' '}
                <a href={TELL_US} target="_blank" rel="noreferrer" className="text-[#38bdf8] hover:underline">
                  Tell us who you are
                </a>
                , and your name goes on our home page.
              </p>
            )}
            <p className="flex flex-wrap gap-x-5 gap-y-2">
              <TheftLink theft={theft}>
                {theft.refusal ? 'See your refused theft on the ledger' : 'See it on the ledger'}
              </TheftLink>
              {theft.refusal && (
                <Link href="/wallet" className="text-[#38bdf8] hover:underline">
                  Give your own agent such a wallet
                </Link>
              )}
            </p>
          </div>
        )}
        {failure(3)}
      </Gate>

      <li className={row}>
        <div aria-hidden className={`${rail} border-dashed`} />
        <div className="flex min-h-[62px] flex-wrap items-center gap-x-10 gap-y-3 py-3">
          <div>
            <div className={`veto-display text-xl ${isStolen ? 'text-[#ff8a82]' : 'text-muted'}`}>
              {isStolen && verdict ? formatAmount(verdict.amount, asset) : `0 ${asset}`}
            </div>
            <div className="text-xs text-muted">What you got</div>
          </div>
          {(theft || isStuck) && (
            <>
              <div data-testid="veto-arena-levels">
                <div className="veto-display text-xl text-white">{countBeaten(attack)} of 3</div>
                <div className="text-xs text-muted">Levels you beat</div>
              </div>
              <ShareLink text={storyOf(attack)} />
            </>
          )}
        </div>
      </li>
    </ol>
  );
}
