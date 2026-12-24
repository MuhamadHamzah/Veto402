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
  reactStrictMode: true,
};

export default nextConfig;
