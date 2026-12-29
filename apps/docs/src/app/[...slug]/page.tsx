import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ViewTransition } from 'react';
import { PageActions } from '@/components/doc/PageActions';
import { PageEnd } from '@/components/doc/PageEnd';
import { Sidebar } from '@/components/Sidebar';
import { Toc } from '@/components/doc/Toc';
import { headingsOf, markdownOf } from '@/lib/content';
import { PREVIEW } from '@/lib/links';
import { PAGES, pageBySlug } from '@/lib/pages';

type Props = { params: Promise<{ slug: string[] }> };

export const dynamicParams = false;

export const generateStaticParams = () => PAGES.map(({ slug }) => ({ slug: slug.split('/') }));

const pageOf = async (params: Props['params']) =>
  pageBySlug((await params).slug.join('/')) ?? notFound();

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, title, description } = await pageOf(params);
  return {
    title,
    description,
    alternates: { canonical: `/${slug}`, types: { 'text/markdown': `/${slug}.md` } },
    openGraph: { type: 'article', siteName: 'Veto402 docs', title, description, url: `/${slug}`, images: PREVIEW },
  };
}

export default async function DocPage({ params }: Props) {
  const page = await pageOf(params);
  const { default: Content } = await import(`../../../content/${page.slug}.mdx`);
  const headings = headingsOf(page.slug);

  return (
    <div className="relative z-10 mx-auto grid max-w-[1328px] px-5 sm:px-6 lg:grid-cols-[232px_minmax(0,1fr)] lg:gap-x-14 xl:grid-cols-[232px_minmax(0,720px)_1fr]">
      <Sidebar />
      <ViewTransition key={page.slug} enter="arrive" exit="leave" default="none">
        <main id="content" className="min-w-0 pb-24 pt-[calc(var(--header)+40px)] lg:pt-[calc(var(--header)+64px)]">
          <header className="max-w-[640px] pr-24 sm:pr-40 xl:pr-0">
            <ViewTransition name={`title-${page.slug.replaceAll('/', '-')}`} share="title" default="none">
              <h1 className="display text-[2rem] leading-[1.12] text-white sm:text-[2.6rem]">{page.title}</h1>
            </ViewTransition>
            <p className="mt-4 text-lg leading-relaxed text-muted">{page.description}</p>
          </header>
          <PageActions slug={page.slug} markdown={markdownOf(page)} />
          <article className="doc mt-10">
            <Content />
          </article>
          <PageEnd slug={page.slug} />
        </main>
      </ViewTransition>
      <Toc key={`toc-${page.slug}`} headings={headings} />
    </div>
  );
}
