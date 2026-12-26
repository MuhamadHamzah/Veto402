import type { NextConfig } from 'next';
import { resolve } from 'node:path';

const repoRoot = resolve(
  typeof __dirname !== 'undefined' ? __dirname : process.cwd(),
  '../..'
);

const nextConfig: NextConfig = {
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
};

export default nextConfig;
