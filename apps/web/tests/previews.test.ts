import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = resolve(__dirname, '../src/app');
const pages = readdirSync(app, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('page.tsx'))
  .map((file) => resolve(app, file));

describe('pictures of shared links', () => {
  // A page with its own `openGraph` does not get the picture of the layout. X then shows a grey box.
  it.each(pages)('%s has one', (page) => {
    const source = readFileSync(page, 'utf8');
    if (!source.includes('openGraph:')) return;
    const own = ['jpg', 'png'].some((type) => existsSync(resolve(dirname(page), `opengraph-image.${type}`)));
    expect(own || /openGraph: \{[^}]*images:/.test(source)).toBe(true);
  });
});
