import { markdownOf } from '@/lib/content';
import { PAGES, pageBySlug } from '@/lib/pages';

export const dynamic = 'force-static';
export const dynamicParams = false;

export const generateStaticParams = () => PAGES.map(({ slug }) => ({ slug: slug.split('/') }));

/** A page as Markdown. It is served at the address of the page with `.md` behind it. */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string[] }> }) {
  const page = pageBySlug((await params).slug.join('/'));
  if (!page) return new Response('Not found', { status: 404 });
  return new Response(markdownOf(page), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
