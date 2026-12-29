'use client';

import { useEffect, useState } from 'react';
import type { Heading } from '@/lib/content';

/** The headings of the page. The one that is being read is marked. */
export function Toc({ headings }: { headings: Heading[] }) {
  const [here, setHere] = useState<string>();

  useEffect(() => {
    const elements = headings.flatMap(({ id }) => document.getElementById(id) ?? []);
    const find = () => {
      const passed = elements.filter((element) => element.getBoundingClientRect().top < 160);
      const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 8;
      setHere((atEnd && scrollY > 0 ? elements.at(-1) : passed.at(-1))?.id);
    };
    find();
    addEventListener('scroll', find, { passive: true });
    return () => removeEventListener('scroll', find);
  }, [headings]);

  if (headings.length < 2) return <div className="hidden xl:block" />;
  return (
    <aside className="hidden pl-4 xl:block">
      {/* The gate stands above it, and scrolls away. */}
      <nav aria-label="On this page" className="sticky top-[calc(var(--header)+36px)] mt-[372px] max-h-[calc(100vh-var(--header)-72px)] overflow-y-auto pb-6">
        <h2 className="text-[13px] font-semibold text-white">On this page</h2>
        <ul className="mt-3 space-y-0.5 border-l border-line">
          {headings.map(({ id, text, level }) => (
            <li key={id}>
              <a
                href={`#${id}`}
                aria-current={here === id ? 'location' : undefined}
                className={`-ml-px block border-l py-1 pr-2 text-[13.5px] leading-snug transition-colors ${
                  level === 3 ? 'pl-7' : 'pl-3.5'
                } ${
                  here === id
                    ? 'border-emerald text-white'
                    : 'border-transparent text-muted hover:text-silver'
                }`}
              >
                {text}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
