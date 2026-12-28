import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const DEFAULT_WORKSPACE_ROOT = resolve(__dirname, '../../..');

export const WORKSPACE_PATHS = {
  CARGO_TOML: 'Cargo.toml',
  PNPM_WORKSPACE: 'pnpm-workspace.yaml',
  TSCONFIG_BASE: 'tsconfig.base.json',
  ROOT_PACKAGE_JSON: 'package.json',
  GITIGNORE: '.gitignore',
  ENV_EXAMPLE: '.env.example',
  README: 'README.md',
  CONTRIBUTING: 'CONTRIBUTING.md',
  START_LOCAL_SCRIPT: 'scripts/start-local.mjs',
  ML_ONNX_MODEL: 'ml/artifacts/vetoguard_int8.onnx',
  ML_VOCAB: 'ml/artifacts/vocab.json',
  ML_TOKENIZER_CONFIG: 'ml/artifacts/tokenizer_config.json',
  ML_LABELS: 'ml/artifacts/labels.json',
  ML_BENCHMARK_JSON: 'ml/artifacts/benchmark_report.json',
  ML_BENCHMARK_MD: 'ml/artifacts/BENCHMARKS.md',
  SDK_PACKAGE_JSON: 'packages/sdk/package.json',
  MCP_PACKAGE_JSON: 'packages/mcp/package.json',
  WEB_PACKAGE_JSON: 'apps/web/package.json',
} as const;

export interface VetoEnvConfig {
  workspaceRoot: string;
  webUrl: string;
  testnetRpc: string;
  friendbotUrl: string;
  explorerBase: string;
  liveTestnet: boolean;
  startServer: boolean;
  requireFullStack: boolean;
  mcpCmd: string;
}

export function getEnvConfig(env: NodeJS.ProcessEnv = process.env): VetoEnvConfig {
  return {
    workspaceRoot: env.VETO_WORKSPACE_ROOT || DEFAULT_WORKSPACE_ROOT,
    webUrl: env.VETO_WEB_URL || 'http://127.0.0.1:3000',
    testnetRpc: env.VETO_TESTNET_RPC || 'https://soroban-testnet.stellar.org',
    friendbotUrl: env.VETO_FRIENDBOT_URL || 'https://friendbot.stellar.org',
    explorerBase: env.VETO_EXPLORER_BASE || 'https://stellar.expert/explorer/testnet/tx/',
    liveTestnet: env.VETO_LIVE_TESTNET === '1',
    startServer: env.VETO_START_SERVER === '1',
    requireFullStack: env.VETO_REQUIRE_FULL_STACK === '1',
    mcpCmd: env.VETO_MCP_CMD || 'node packages/mcp/dist/index.js',
  };
}

export function resolveWorkspacePath(relPath: string, workspaceRoot = getEnvConfig().workspaceRoot): string {
  return resolve(workspaceRoot, relPath);
}

export function artifactExists(relPath: string, workspaceRoot = getEnvConfig().workspaceRoot): boolean {
  return existsSync(resolveWorkspacePath(relPath, workspaceRoot));
}

export function requireArtifact(relPath: string, workspaceRoot = getEnvConfig().workspaceRoot): string {
  const fullPath = resolveWorkspacePath(relPath, workspaceRoot);
  if (!existsSync(fullPath)) {
    throw new Error(`Required Veto402 artifact missing: ${fullPath} (rel: ${relPath})`);
  }
  return fullPath;
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Stellar Secret Seed (S...)', regex: /\bS[A-Z2-7]{55}\b/g },
  { label: 'OpenAI-style API key (sk-...)', regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: 'Google Gemini API key (AIza...)', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { label: 'Anthropic API key (sk-ant-...)', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
];

export interface SecretFinding {
  label: string;
  match: string;
}

export function scanTextForLeakedSecrets(content: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const { label, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(content)) !== null) {
      findings.push({ label, match: m[0]! });
    }
  }
  return findings;
}

export function assertZeroSecretFile(relPath: string, workspaceRoot = getEnvConfig().workspaceRoot): void {
  const fullPath = requireArtifact(relPath, workspaceRoot);
  const text = readFileSync(fullPath, 'utf8');
  const findings = scanTextForLeakedSecrets(text);
  if (findings.length > 0) {
    throw new Error(
      `Leaked secret pattern(s) detected in ${relPath}: ${findings.map((f) => f.label).join(', ')}`
    );
  }
}

export const PAID_BYOK_ENV_KEYS = [
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTHROPIC_API_KEY',
] as const;

export function assertZeroSecretEnv(envObj: Record<string, string | undefined> = process.env): {
  zeroSecretClean: boolean;
  presentOptionalKeys: string[];
} {
  const presentOptionalKeys = PAID_BYOK_ENV_KEYS.filter(
    (k) => typeof envObj[k] === 'string' && envObj[k]!.trim().length > 0
  );
  for (const [k, v] of Object.entries(envObj)) {
    if (!v) continue;
    const findings = scanTextForLeakedSecrets(v);
    if (findings.length > 0 && k.startsWith('VETO_')) {
      throw new Error(`Unexpected secret pattern in Veto env var "${k}"`);
    }
  }
  return {
    zeroSecretClean: presentOptionalKeys.length === 0,
    presentOptionalKeys,
  };
}

export async function probeWebReachable(
  url = getEnvConfig().webUrl,
  timeoutMs = 2500
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
    });
    return res.status >= 200 && res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
