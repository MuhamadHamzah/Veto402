'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Search as Glass } from 'lucide-react';
import type MiniSearch from 'minisearch';
import type { SearchEntry } from '@/lib/content';

/** Shown before anything is typed: what most people come for. */
const FIRST: Hit[] = [
  { url: '/quickstart', heading: 'Quickstart', page: 'Get started', text: '' },
  { url: '/guides/connect-agent', heading: 'Connect your agent', page: 'Guides', text: '' },
  { url: '/concepts/payment-check', heading: 'How a payment is checked', page: 'How it works', text: '' },
  { url: '/reference/errors', heading: 'Error codes', page: 'Reference', text: '' },
  { url: '/trust/security', heading: 'Security and limits', page: 'Trust', text: '' },
];

type Hit = Pick<SearchEntry, 'url' | 'heading' | 'page' | 'text'>;

let index: Promise<MiniSearch<SearchEntry>> | undefined;

const load = () =>
  (index ??= (async () => {
    const [{ default: MiniSearch }, response] = await Promise.all([import('minisearch'), fetch('/search.json')]);
    if (!response.ok) throw new Error('The search could not be loaded');
    const search = new MiniSearch<SearchEntry>({
      fields: ['heading', 'page', 'text'],
      storeFields: ['url', 'heading', 'page', 'text'],
      searchOptions: {
        boost: { heading: 5, page: 2 },
        prefix: (term) => term.length > 1,
        fuzzy: (term) => (term.length > 4 ? 0.2 : false),
        combineWith: 'AND',
      },
    });
    search.addAll((await response.json()) as SearchEntry[]);
    return search;
  })().catch((error: unknown) => {
    index = undefined;
    throw error;
  }));

/** The words around the first match. */
function excerpt(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const found = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0);
  const at = found.length ? Math.min(...found) : 0;
  const start = at < 50 ? 0 : text.indexOf(' ', at - 40) + 1;
  return `${start > 0 ? '…' : ''}${text.slice(start, start + 150)}${text.length > start + 150 ? '…' : ''}`;
}

function Marked({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return text;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pieces = text.split(new RegExp(`(${escaped.join('|')})`, 'gi'));
  return pieces.map((piece, i) =>
    i % 2 ? (
      <mark key={i} className="bg-transparent font-semibold text-emerald">
        {piece}
      </mark>
    ) : (
      piece
    )
  );
}

export function Search() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ hits: Hit[]; terms: string[] }>({ hits: FIRST, terms: [] });
  const [chosen, setChosen] = useState(0);
  const [failed, setFailed] = useState(false);
  const [shortcut, setShortcut] = useState('');
  const id = useId();

  const open = () => {
    dialog.current?.showModal();
    load().then(
      () => setFailed(false),
      () => setFailed(true)
    );
  };

  useEffect(() => {
    setShortcut(/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K');
    const listen = (event: globalThis.KeyboardEvent) => {
      const typing = (event.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
      const wanted = (event.key === 'k' && (event.metaKey || event.ctrlKey)) || (event.key === '/' && !typing);
      if (!wanted) return;
      event.preventDefault();
      if (dialog.current?.open) dialog.current.close();
      else open();
    };
    addEventListener('keydown', listen);
    return () => removeEventListener('keydown', listen);
  }, []);

  useEffect(() => {
    let old = false;
    const words = query.trim();
    if (!words) {
      setFound({ hits: FIRST, terms: [] });
      setChosen(0);
      return;
    }
    load().then(
      (search) => {
        if (old) return;
        let results = search.search(words);
        // Nothing has all the words: show what has most of them.
        if (!results.length) results = search.search(words, { combineWith: 'OR' });
        const terms = [...new Set(results.slice(0, 8).flatMap(({ terms }) => terms))];
        setFound({ hits: results.slice(0, 8) as unknown as Hit[], terms });
        setChosen(0);
        setFailed(false);
      },
      () => !old && setFailed(true)
    );
    return () => {
      old = true;
    };
  }, [query]);

  useEffect(() => {
    list.current?.children[chosen]?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);

  const go = (url: string) => {
    dialog.current?.close();
    router.push(url);
  };

  const move = (event: KeyboardEvent) => {
    const { hits } = found;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (hits.length) setChosen((chosen + (event.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
    } else if (event.key === 'Enter' && hits[chosen]) {
      event.preventDefault();
      go(hits[chosen].url);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={open}
        onPointerEnter={() => void load().catch(() => undefined)}
        className="ml-auto flex h-10 items-center gap-2.5 rounded-md border border-line bg-panel/80 px-3 text-[14.5px] text-muted transition-colors hover:border-line-strong hover:text-silver md:ml-2 md:w-64"
      >
        <Glass className="h-4 w-4 shrink-0" />
        <span className="hidden sm:inline">Search</span>
        <kbd className="ml-auto hidden font-mono text-xs text-muted md:inline">{shortcut}</kbd>
        <span className="sr-only sm:hidden">Search</span>
      </button>

      <dialog
        ref={dialog}
        aria-label="Search the documentation"
        onClick={(event) => event.target === dialog.current && dialog.current.close()}
        onClose={() => setQuery('')}
        className="search mx-auto mb-auto mt-[12vh] w-[min(640px,calc(100vw-32px))] max-w-none overflow-hidden rounded-xl border border-line-strong bg-panel p-0 text-text"
      >
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Glass className="h-[18px] w-[18px] shrink-0 text-muted" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={found.hits.length ? `${id}-${chosen}` : undefined}
            aria-label="Search the documentation"
            placeholder="What do you want to know?"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={move}
            className="h-14 min-w-0 flex-1 bg-transparent text-[17px] text-white placeholder:text-muted focus:outline-none"
          />
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="rounded border border-line px-2 py-1 font-mono text-xs text-muted hover:text-white"
          >
            Esc
          </button>
        </div>
        <ul ref={list} id={id} role="listbox" aria-label="Results" className="max-h-[min(56vh,460px)] overflow-y-auto p-2">
          {found.hits.map((hit, i) => (
            <li
              key={hit.url}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === chosen}
              onPointerMove={() => setChosen(i)}
              onClick={() => go(hit.url)}
              className={`cursor-pointer rounded-lg px-3 py-2.5 ${i === chosen ? 'bg-raised' : ''}`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className={`font-medium ${i === chosen ? 'text-white' : 'text-silver'}`}>
                  <Marked text={hit.heading} terms={found.terms} />
                </span>
                {hit.page !== hit.heading && <span className="shrink-0 text-[13px] text-muted">{hit.page}</span>}
              </div>
              {hit.text && (
                <p className="mt-0.5 line-clamp-2 text-sm leading-relaxed text-muted">
                  <Marked text={excerpt(hit.text, found.terms)} terms={found.terms} />
                </p>
              )}
            </li>
          ))}
        </ul>
        {(failed || !found.hits.length) && (
          <p role="status" className="px-5 pb-6 pt-3 text-[15px] text-muted">
            {failed
              ? 'The search could not be loaded. Check your connection and type again.'
              : 'Nothing found. Try a single word, such as “limits” or “4109”.'}
          </p>
        )}
      </dialog>
    </>
  );
}
