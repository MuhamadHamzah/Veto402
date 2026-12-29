/** Every link leads somewhere, and AI agents get clean Markdown. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { headingsOf, llmsFull, llmsIndex, markdownOf, searchEntries } from '@/lib/content';
import { ERROR_GROUPS } from '@/lib/errors';
import { MAINNET_PROOFS, TESTNET_PROOFS } from '@/lib/ledger';
import { SITE } from '@/lib/links';
import { PAGES } from '@/lib/pages';

const DOCS = resolve(import.meta.dirname, '..');
const filesIn = (folder: string, ending: RegExp) =>
  readdirSync(join(DOCS, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && ending.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

const slugs = PAGES.map(({ slug }) => slug);

/** Whether a link such as `/guides/wallet#real-money` has a goal. */
function leadsSomewhere(link: string): boolean {
  const [path, anchor] = link.split('#') as [string, string?];
  if (path === '/llms.txt' || path === '/') return true;
  const slug = path.slice(1).replace(/\.md$/, '');
  if (!slugs.includes(slug)) return false;
  if (!anchor) return true;
  if (/^\d{4}$/.test(anchor)) {
    return slug === 'reference/errors' && ERROR_GROUPS.some(({ codes }) => codes.some(({ code }) => code === Number(anchor)));
  }
  return headingsOf(slug).some(({ id }) => id === anchor);
}

describe('pages', () => {
  it('has a file for every page, and a page for every file', () => {
    const files = filesIn('content', /\.mdx$/).map((file) =>
      relative(join(DOCS, 'content'), file).replaceAll('\\', '/').replace(/\.mdx$/, '')
    );
    expect(files.sort()).toEqual([...slugs].sort());
  });

  it.each(slugs)('%s has headings with one address each', (slug) => {
    const ids = headingsOf(slug).map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has no link that leads nowhere', () => {
    const broken: string[] = [];
    for (const file of [...filesIn('content', /\.mdx$/), ...filesIn('src', /\.tsx$/)]) {
      const text = readFileSync(file, 'utf8');
      const own = relative(join(DOCS, 'content'), file).replaceAll('\\', '/').replace(/\.mdx$/, '');
      for (const [, link] of text.matchAll(/(?:\]\(|href="|href: ')([/#][^)'"]*)/g)) {
        // On every page there is a link that skips the menu.
        if (link === '#content') continue;
        const full = link!.startsWith('#') ? `/${own}${link}` : link!;
        if (!leadsSomewhere(full)) broken.push(`${own}: ${link}`);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe('Markdown for AI agents', () => {
  it.each(PAGES)('$slug has no component left in it', (page) => {
    const text = markdownOf(page);
    expect(text).toMatch(`# ${page.title}`);
    // Outside of code, a capital letter after `<` is the name of a component.
    expect(text.replace(/```[\s\S]*?```|`[^`]*`/g, '')).not.toMatch(/<\/?[A-Z]/);
    expect((text.match(/^```/gm) ?? []).length % 2).toBe(0);
  });

  it('writes out what the website shows with a component', () => {
    const text = llmsFull();
    for (const { hash } of [...MAINNET_PROOFS, ...TESTNET_PROOFS]) expect(text).toContain(hash);
    for (const { name } of ERROR_GROUPS.flatMap(({ codes }) => codes)) expect(text).toContain(name);
  });

  it('lists every page', () => {
    for (const slug of slugs) expect(llmsIndex()).toContain(`(${SITE}/${slug}.md)`);
  });
});

// After `pnpm build`: the addresses that this code computes against those in the finished pages.
const BUILT = join(DOCS, '.next/server/app');
describe.skipIf(!existsSync(join(BUILT, 'introduction.html')))('the built site', () => {
  const idsIn = (slug: string) => {
    const html = readFileSync(join(BUILT, `${slug}.html`), 'utf8');
    return new Set([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id));
  };

  it('has every heading that its menu and the search lead to', () => {
    const missing = searchEntries().flatMap(({ url }) => {
      const [slug, id] = url.slice(1).split('#') as [string, string?];
      return id && !idsIn(slug).has(id) ? [url] : [];
    });
    expect(missing).toEqual([]);
  });
});
