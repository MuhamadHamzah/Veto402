import 'server-only';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import GithubSlugger from 'github-slugger';
import { SITE } from './links';
import { PAGES, sectionOf, type Page } from './pages';
import { toMarkdown } from './markdown';

const source = (slug: string) => readFileSync(join(process.cwd(), 'content', `${slug}.mdx`), 'utf8');

export interface Heading {
  id: string;
  text: string;
  level: 2 | 3;
}

/** One page as plain Markdown, for AI agents and for the search. */
export function markdownOf(page: Page): string {
  return `# ${page.title}\n\n> ${page.description}\n\n${toMarkdown(source(page.slug))}\n`;
}

const plain = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\|[-:| ]+\|$/gm, '')
    .replace(/^\| (.*) \|$/gm, (_, cells: string) => `${cells.replaceAll(' | ', ' \u00b7 ')}.`)
    .replace(/[`*|>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

interface Part {
  heading?: Heading;
  text: string;
}

/** Splits a page at its headings. The ids are those that `rehype-slug` gives them. */
function partsOf(slug: string): Part[] {
  const slugger = new GithubSlugger();
  const parts: Part[] = [{ text: '' }];
  let inCode = false;
  for (const line of toMarkdown(source(slug)).split('\n')) {
    if (line.trimStart().startsWith('```')) inCode = !inCode;
    const match = inCode ? null : /^(#{2,4}) (.+)$/.exec(line);
    if (match) {
      const text = plain(match[2]!);
      const id = slugger.slug(text);
      const level = match[1]!.length;
      if (level > 3) continue;
      parts.push({ heading: { id, text, level: level as 2 | 3 }, text: '' });
    } else if (!line.trimStart().startsWith('```')) {
      parts.at(-1)!.text += `${line}\n`;
    }
  }
  return parts;
}

export const headingsOf = (slug: string): Heading[] =>
  partsOf(slug).flatMap(({ heading }) => heading ?? []);

export interface SearchEntry {
  id: string;
  url: string;
  page: string;
  section: string;
  heading: string;
  text: string;
}

/** What the search looks through: every part of every page. */
export const searchEntries = (): SearchEntry[] =>
  PAGES.flatMap((page) =>
    partsOf(page.slug).map(({ heading, text }) => {
      const url = `/${page.slug}${heading ? `#${heading.id}` : ''}`;
      return {
        id: url,
        url,
        page: page.short ?? page.title,
        section: sectionOf(page.slug)!.title,
        heading: heading?.text ?? page.title,
        text: heading ? plain(text) : `${page.description} ${plain(text)}`,
      };
    })
  );

/** The index at /llms.txt, in the format of llmstxt.org. */
export function llmsIndex(): string {
  const sections = new Map<string, string[]>();
  for (const page of PAGES) {
    const { title } = sectionOf(page.slug)!;
    const line = `- [${page.title}](${SITE}/${page.slug}.md): ${page.description}`;
    sections.set(title, [...(sections.get(title) ?? []), line]);
  }
  const list = [...sections].map(([title, lines]) => `## ${title}\n\n${lines.join('\n')}`).join('\n\n');
  return `# Veto402

> A payment firewall for AI agents on Stellar. The owner writes in one sentence what an agent may buy. An AI guard signs only the x402 payments that fit and asks the owner when it is not sure, and a Soroban contract refuses all others. It runs on Stellar Mainnet and Testnet. We audited the contracts ourselves, but nobody outside has yet.

All pages in one file: ${SITE}/llms-full.txt

${list}
`;
}

export const llmsFull = (): string => PAGES.map(markdownOf).join('\n---\n\n');
