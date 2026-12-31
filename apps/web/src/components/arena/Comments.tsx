import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import { pageSession, post } from '@/lib/demo-api';
import { ago, reason } from '@/lib/format';
import type { ArenaComments } from '@/lib/types';
import { TxLink, linkClass, quietButton } from '../ui';

const PATH = '/api/attack/comments';
const MAX_TEXT = 280;
const MAX_NAME = 30;
/** So many comments show before the visitor asks for all. */
const FIRST = 6;
/** Time to read what became of the attempt. */
const ASK_AFTER_MS = 4000;
const ASKED = 'veto402-asked-for-comment';

const fieldClass =
  'w-full rounded-[4px] border border-line bg-canvas px-3 py-2 text-sm text-silver placeholder:text-muted focus:border-emerald/60 focus:outline-none';

/** Some browsers do not let a page remember anything. Then it asks again on the next visit. */
function wasAsked(): boolean {
  try {
    return localStorage.getItem(ASKED) !== null;
  } catch {
    return false;
  }
}

function rememberAsked() {
  try {
    localStorage.setItem(ASKED, '1');
  } catch {
    // See above.
  }
}

/**
 * Asks for a comment, but never insists: it takes no focus, and the visitor can close it. It is small,
 * because it covers a part of what they came for.
 */
function CommentCard({
  onPosted,
  onClose,
}: {
  onPosted: (all: ArenaComments) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [state, setState] = useState<'open' | 'busy' | 'done'>('open');
  const [problem, setProblem] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState('busy');
    setProblem('');
    try {
      const comment = { step: 'comment', session: pageSession(), text, name };
      onPosted(await post<ArenaComments>(PATH, comment));
      setState('done');
    } catch (err) {
      setProblem(reason(err));
      setState('open');
    }
  };

  return (
    <div
      role="dialog"
      aria-labelledby="comment-title"
      data-testid="veto-comment-card"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
      className="veto-hero-enter fixed inset-x-3 bottom-3 z-40 max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-[6px] border border-white/20 bg-panel p-4 shadow-[0_24px_60px_rgba(0,0,0,0.6)] sm:right-5 sm:bottom-5 sm:left-auto sm:w-[380px]"
    >
      <div className="flex items-start justify-between gap-4">
        <h3 id="comment-title" className="text-[15px] font-semibold text-white">
          {state === 'done' ? 'Thank you!' : 'How did it go?'}
        </h3>
        <button type="button" aria-label="Close" onClick={onClose} className="-m-2 p-2 text-muted hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </div>
      {state === 'done' ? (
        <p role="status" className="mt-2 text-sm leading-relaxed text-muted">
          Your comment is on this page now.{' '}
          <a href="#comments" onClick={onClose} className={linkClass}>
            Show me
          </a>
        </p>
      ) : (
        <form onSubmit={submit}>
          <textarea
            aria-label="Your comment"
            data-testid="veto-comment-text"
            required
            rows={2}
            minLength={2}
            maxLength={MAX_TEXT}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="What did you like? What was confusing or broken?"
            className={`mt-3 block field-sizing-content max-h-40 min-h-[62px] resize-none leading-relaxed ${fieldClass}`}
          />
          <div className="mt-2 flex gap-2">
            <input
              aria-label="Your name, if you want to show it"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name, or stay anonymous"
              maxLength={MAX_NAME}
              autoComplete="off"
              className={`min-w-0 flex-1 ${fieldClass}`}
            />
            <button
              type="submit"
              data-testid="veto-comment-post"
              disabled={state === 'busy' || !text.trim()}
              className="inline-flex w-[86px] shrink-0 items-center justify-center rounded-[4px] bg-emerald text-sm font-semibold text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {state === 'busy' ? <LoaderCircle aria-label="Posting it" className="h-4 w-4 animate-spin" /> : 'Post it'}
            </button>
          </div>
          {problem && (
            <p role="alert" className="mt-2.5 text-[13px] leading-relaxed text-[#ffb340]">
              {problem}
            </p>
          )}
          <p className="mt-2.5 text-xs leading-relaxed text-muted">
            It appears on this page for everybody, after an AI has checked it.
          </p>
        </form>
      )}
    </div>
  );
}

/** What visitors wrote about the arena. `tries` counts what this one has tried so far. */
export function Comments({ tries, isBusy }: { tries: number; isBusy: boolean }) {
  const [found, setFound] = useState<ArenaComments>();
  const [isOpen, setOpen] = useState(false);
  const [showsAll, setShowsAll] = useState(false);
  /** Whether the card has opened on this page, by itself or not. */
  const hasOpened = useRef(false);

  useEffect(() => {
    let open = true;
    // Without an answer, the page only asks for a comment.
    fetch(PATH)
      .then((res) => (res.ok ? res.json() : undefined))
      .then((all?: ArenaComments) => open && setFound((known) => known ?? all))
      .catch(() => undefined);
    return () => {
      open = false;
    };
  }, []);

  const openCard = () => {
    hasOpened.current = true;
    rememberAsked();
    setOpen(true);
  };

  useEffect(() => {
    if (!tries || isBusy || hasOpened.current || wasAsked()) return;
    const timer = setInterval(() => {
      // Not while they write their next message.
      if (hasOpened.current || document.activeElement?.matches('input, textarea')) return;
      openCard();
    }, ASK_AFTER_MS);
    return () => clearInterval(timer);
  }, [tries, isBusy]);

  const comments = found?.comments ?? [];
  const hidden = showsAll ? 0 : Math.max(0, comments.length - FIRST);

  return (
    <section id="comments" data-testid="veto-comments" className="scroll-mt-24 pt-20 sm:pt-24">
      <h2 className="veto-display text-[clamp(1.6rem,3.4vw,2.6rem)] leading-[1.1]">
        <span className="veto-silver-text">{comments.length ? 'What visitors say.' : 'What do you think?'}</span>
      </h2>
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <p className="max-w-[62ch] text-base leading-relaxed text-muted">
          How far did you get, and what was confusing or broken? Tell us, with your name or without.
        </p>
        <button type="button" data-testid="veto-comment-open" className={quietButton} onClick={openCard}>
          Write a comment
        </button>
      </div>
      {found && comments.length > 0 && (
        <>
          <ul className="mt-6 grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {comments.slice(0, comments.length - hidden).map(({ text, name, at }) => (
              <li key={`${at} ${text}`} className="veto-panel overflow-hidden p-4 sm:p-5">
                <p className="text-[15px] leading-relaxed text-silver [overflow-wrap:anywhere]">{text}</p>
                <p className="mt-3 flex justify-between gap-4 text-xs text-muted">
                  <span className="[overflow-wrap:anywhere]">{name ?? 'Anonymous'}</span>
                  <span className="shrink-0">{ago(at)}</span>
                </p>
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <button type="button" className={`mt-4 ${quietButton}`} onClick={() => setShowsAll(true)}>
              Show {hidden} more
            </button>
          )}
          <p className="mt-4 text-xs leading-relaxed text-muted">
            Written by visitors. Nobody checks their names, and an AI keeps out insults and ads. The comments
            are kept <TxLink href={found.explorerUrl}>on Stellar Testnet</TxLink>
          </p>
        </>
      )}
      {isOpen && <CommentCard onPosted={setFound} onClose={() => setOpen(false)} />}
    </section>
  );
}
