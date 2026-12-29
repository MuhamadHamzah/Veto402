import Link from 'next/link';
import { ViewTransition } from 'react';
import { ArrowLeft, ArrowRight, Pencil } from 'lucide-react';
import { GITHUB } from '@/lib/links';
import { neighbours } from '@/lib/pages';

/** The way on, and a way to correct the page. */
export function PageEnd({ slug }: { slug: string }) {
  const { previous, next } = neighbours(slug);
  return (
    <footer className="mt-20">
      {next && (
        <Link
          href={`/${next.slug}`}
          className="cut group flex items-center gap-6 bg-panel px-6 py-6 transition-colors hover:bg-raised sm:px-8"
        >
          <span className="min-w-0 flex-1">
            <span className="text-sm text-muted">Next</span>
            <ViewTransition name={`title-${next.slug.replaceAll('/', '-')}`} share="title" default="none">
              <span className="display mt-1 block w-fit text-xl text-white sm:text-2xl">{next.title}</span>
            </ViewTransition>
          </span>
          <ArrowRight className="h-6 w-6 shrink-0 text-muted transition-transform duration-300 group-hover:translate-x-1.5 group-hover:text-emerald" />
        </Link>
      )}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-muted">
        {previous ? (
          <Link href={`/${previous.slug}`} className="inline-flex items-center gap-2 hover:text-white">
            <ArrowLeft className="h-4 w-4" />
            {previous.title}
          </Link>
        ) : (
          <span />
        )}
        <a
          href={`${GITHUB}/edit/main/apps/docs/content/${slug}.mdx`}
          className="inline-flex items-center gap-2 hover:text-white"
        >
          <Pencil className="h-3.5 w-3.5" />
          Correct this page on GitHub
        </a>
      </div>
    </footer>
  );
}
