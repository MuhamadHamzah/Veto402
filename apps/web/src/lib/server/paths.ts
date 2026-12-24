import 'server-only';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export function resolveWorkspaceRoot(): string {
  const envRoot = process.env.VETO_WORKSPACE_ROOT;
  const candidates = [
    envRoot ? resolve(envRoot) : '',
    process.cwd(),
    resolve(process.cwd(), '../..'),
    resolve(process.cwd(), '..'),
    resolve(__dirname, '../../../../..'),
    resolve(__dirname, '../../../..'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (
      existsSync(join(candidate, 'pnpm-workspace.yaml')) ||
      existsSync(join(candidate, 'ml', 'artifacts', 'vetoguard_int8.onnx'))
    ) {
      return candidate;
    }
  }
  return process.cwd();
}

export function resolveMlArtifactsDir(): string {
  const envDir = process.env.VETO_ML_ARTIFACTS_DIR;
  if (envDir && existsSync(join(envDir, 'vetoguard_int8.onnx'))) {
    return envDir;
  }
  const root = resolveWorkspaceRoot();
  return join(root, 'ml', 'artifacts');
}

export function resolveWasmArtifactsDir(): string {
  const root = resolveWorkspaceRoot();
  return join(root, 'target', 'wasm32v1-none', 'release');
}
