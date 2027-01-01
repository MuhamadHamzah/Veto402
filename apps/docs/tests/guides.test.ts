/** What the guides at the root of the repository name has to exist: files, headings and contracts. */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n');
const exists = (path: string) => existsSync(resolve(ROOT, path));
/** Every first group of a pattern. */
const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, found]) => found!);
const textOf = (guide: string) => read(guide).replace(/^```[\s\S]*?^```/gm, '');

/** The addresses that GitHub gives the headings of a file. */
const anchorsOf = (guide: string) =>
  all(textOf(guide), /^#{1,6} (.+)$/gm).map((heading) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
  );

describe.each(['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md'])('%s', (guide) => {
  it('has no link that leads nowhere', () => {
    const links = all(textOf(guide), /(?:\]\(|href="|src=")(?!https?:)([^)"\s]+)/g);
    const broken = links.filter((link) => {
      const [path, anchor] = link.split('#') as [string, string?];
      const file = path || guide;
      return !exists(file) || (anchor && file.endsWith('.md') && !anchorsOf(file).includes(anchor));
    });
    expect(links.length).toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });

  it('names only files and folders that exist', () => {
    const inCommands = all(read(guide), /\b(?:node|bash|python|pytest) ((?:\w[\w-]*\/)+[\w-]+\.\w+)/g);
    const inText = all(textOf(guide), /`((?:apps|contracts|deploy|docs|ml|packages|scripts|tests)\/[\w./-]*)`/g);
    // A new clone does not have these yet: the reader makes them with a command of the guide.
    const made = /\/(?:dist|\.venv)(?:\/|$)/;
    expect([...inCommands, ...inText].filter((path) => !made.test(path) && !exists(path))).toEqual([]);
  });
});

it('AGENTS.md has the contracts on Mainnet', () => {
  const { policy, verifier, enclave } = JSON.parse(read('docs/mainnet.json')).contracts;
  expect(read('AGENTS.md').match(/\bC[A-Z2-7]{55}\b/g)).toEqual([policy, verifier, enclave]);
});
