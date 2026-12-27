import { resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');

// Not a TypeScript file: with one, Next.js breaks `require` of ES modules on Node.js 22.12.
/** @type {import('next').NextConfig} */
const nextConfig = {
  devIndicators: false,
  serverExternalPackages: ['onnxruntime-node', '@veto402/sdk'],
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    '/api/**': ['../../ml/artifacts/**/*'],
  },
  // The server runs on Linux x64 without a GPU. Every other build of the ONNX runtime only makes it
  // start more slowly. The paths start at this folder, so they must go up to the workspace root.
  outputFileTracingExcludes: {
    '/**': ['linux/x64/libonnxruntime_providers_*', 'linux/arm64/**', 'win32/**', 'darwin/**'].map(
      (file) =>
        `../../node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v6/${file}`
    ),
  },
  reactStrictMode: true,
  // Otherwise another site could show these pages in a frame and trick the owner into a click.
  headers: async () => [
    {
      source: '/:page(wallet|owner)',
      headers: [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }],
    },
  ],
};

export default nextConfig;
