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
  outputFileTracingExcludes: {
    '/api/**': [
      '**/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_cuda.so',
      '**/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime_providers_tensorrt.so',
      '**/onnxruntime-node/bin/napi-v6/linux/arm64/**',
      '**/onnxruntime-node/bin/napi-v6/win32/**',
      '**/onnxruntime-node/bin/napi-v6/darwin/**',
    ],
  },
  reactStrictMode: true,
};

export default nextConfig;
