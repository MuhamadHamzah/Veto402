import { resolve } from 'node:path';
import createMDX from '@next/mdx';
import rehypeShiki from '@shikijs/rehype';
import rehypeSlug from 'rehype-slug';
import remarkGfm from 'remark-gfm';
import { createCssVariablesTheme } from 'shiki';

/** Hands the title of a code block, as in ```ts title="agent.ts", to the component that shows it. */
const codeTitle = {
  name: 'code-title',
  pre(node) {
    const title = /title="([^"]+)"/.exec(this.options.meta?.__raw ?? '')?.[1];
    if (title) node.properties['data-title'] = title;
    node.properties['data-language'] = this.options.lang;
  },
};

const withMDX = createMDX({
  options: {
    remarkPlugins: [remarkGfm],
    rehypePlugins: [
      rehypeSlug,
      [
        rehypeShiki,
        {
          theme: createCssVariablesTheme({ name: 'veto', variablePrefix: '--code-' }),
          langs: ['ts', 'json', 'bash', 'toml', 'rust', 'text'],
          transformers: [codeTitle],
        },
      ],
    ],
  },
});

// Not a TypeScript file: with one, Next.js breaks `require` of ES modules on Node.js 22.12.
/** @type {import('next').NextConfig} */
const nextConfig = {
  devIndicators: false,
  reactStrictMode: true,
  outputFileTracingRoot: resolve(import.meta.dirname, '../..'),
  // Every page is also there as Markdown, for AI agents: /guides/wallet.md
  rewrites: async () => [{ source: '/:path*.md', destination: '/markdown/:path*' }],
};

export default withMDX(nextConfig);
