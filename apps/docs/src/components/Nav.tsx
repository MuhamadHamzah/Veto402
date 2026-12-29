'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { SECTIONS } from '@/lib/pages';

/** All pages, for the menu at the side and the one on a phone. */
export function Nav({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <div className="space-y-7">
      {SECTIONS.map((section) => (
        <div key={section.title}>
          <h2 className="px-3 text-[13px] font-semibold text-white">{section.title}</h2>
          <ul className="mt-2 border-l border-line">
            {section.pages.map(({ slug, title, short }) => {
              const here = path === `/${slug}`;
              return (
                <li key={slug}>
                  <Link
                    href={`/${slug}`}
                    aria-current={here ? 'page' : undefined}
                    onClick={onNavigate}
                    className={`relative -ml-px block border-l py-[7px] pl-3 pr-2 text-[14.5px] leading-snug transition-colors ${
                      here
                        ? 'border-emerald text-white'
                        : 'border-transparent text-muted hover:border-line-strong hover:text-silver'
                    }`}
                  >
                    {short ?? title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
