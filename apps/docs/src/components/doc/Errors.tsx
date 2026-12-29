'use client';

import { useEffect, useState } from 'react';
import { ERROR_GROUPS } from '@/lib/errors';

/** All codes. `#4105` in the address, or a few letters in the field, find one of them. */
export function Errors() {
  const [query, setQuery] = useState('');

  useEffect(() => {
    const read = () => {
      const code = /^#(\d{4})$/.exec(location.hash)?.[1];
      if (code) setQuery(code);
    };
    read();
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);

  const words = query.toLowerCase().replace('#', '').split(/\s+/).filter(Boolean);
  const groups = ERROR_GROUPS.map((group) => ({
    ...group,
    codes: group.codes.filter(({ code, name, means, fix }) => {
      const text = `${code} ${name} ${means} ${fix ?? ''}`.toLowerCase();
      return words.every((word) => text.includes(word));
    }),
  })).filter(({ codes }) => codes.length);

  return (
    <div className="not-doc" data-testid="errors">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        aria-label="Find a code"
        placeholder="Type a code or a word, for example 4105 or limit"
        className="field h-12 w-full px-4 text-[16px]"
      />
      {groups.map((group) => (
        <section key={group.id} className="mt-10">
          <h2 id={group.id} className="display text-xl text-white">
            {group.title}
          </h2>
          <p className="mt-1.5 text-[15px] text-muted">{group.about}</p>
          <dl className="mt-4 divide-y divide-line border-y border-line">
            {group.codes.map(({ code, name, means, fix }) => (
              <div key={code} className="grid gap-x-6 gap-y-1.5 py-4 sm:grid-cols-[214px_1fr]">
                <dt className="min-w-0">
                  <span className="font-mono text-[15px] font-semibold text-white">#{code}</span>
                  <span className="block break-words font-mono text-[12.5px] leading-snug text-muted">{name}</span>
                </dt>
                <dd className="space-y-1.5 text-[15.5px] leading-relaxed">
                  <p>{means}</p>
                  {fix && <p className="text-silver">{fix}</p>}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {!groups.length && (
        <p role="status" className="mt-6 text-muted">
          No code matches. Codes below 3000 come from the asset or from Stellar itself: #10 of an asset means that the
          wallet has too little money.
        </p>
      )}
    </div>
  );
}
