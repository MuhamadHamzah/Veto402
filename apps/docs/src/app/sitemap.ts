import type { MetadataRoute } from 'next';
import { SITE } from '@/lib/links';
import { PAGES } from '@/lib/pages';

export default function sitemap(): MetadataRoute.Sitemap {
  return [{ url: SITE }, ...PAGES.map(({ slug }) => ({ url: `${SITE}/${slug}` }))];
}
