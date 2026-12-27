#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const rawArgs = process.argv.slice(2);

let tier = 'all';
let listOnly = false;
let liveTestnet = false;
let startServer = false;
let runSmoke = false;
let jsonOutput = false;
const extraArgs = [];

for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === '--list') {
    listOnly = true;
  } else if (arg === '--live-testnet') {
    liveTestnet = true;
  } else if (arg === '--start-server') {
    startServer = true;
  } else if (arg === '--smoke') {
    runSmoke = true;
  } else if (arg === '--json') {
    jsonOutput = true;
  } else if (arg.startsWith('--tier=')) {
    tier = arg.slice('--tier='.length).trim();
  } else if (arg === '--tier') {
    const next = rawArgs[i + 1];
    if (!next || next.startsWith('-')) {
      console.error('Error: --tier requires a value (1|2|3|4|all).');
      process.exit(2);
    }
    tier = next.trim();
    i += 1;
  } else {
    extraArgs.push(arg);
  }
}

const VALID_TIERS = new Set(['1', '2', '3', '4', 'all']);
if (!VALID_TIERS.has(tier)) {
  console.error(`Error: Invalid --tier="${tier}". Expected 1|2|3|4|all.`);
  process.exit(2);
}

const childEnv = {
  ...process.env,
  ...(liveTestnet ? { VETO_LIVE_TESTNET: '1' } : {}),
  ...(startServer ? { VETO_START_SERVER: '1' } : {}),
  ...(jsonOutput ? { VETO_E2E_JSON: '1' } : {}),
};

if (runSmoke) {
  const vitestEntry = resolve(__dirname, 'node_modules/vitest/vitest.mjs');
  if (!existsSync(vitestEntry)) {
    console.error(`Error: Vitest entry not found at ${vitestEntry}. Run pnpm --dir tests/e2e install first.`);
    process.exit(1);
  }
  const vitestArgs = [vitestEntry, 'run', 'fixtures/smoke.test.ts'];
  if (jsonOutput) {
    vitestArgs.push('--reporter=json');
  }
  vitestArgs.push(...extraArgs);
  const res = spawnSync(process.execPath, vitestArgs, {
    cwd: __dirname,
    env: childEnv,
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}

function collectSpecFiles(dir) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSpecFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.spec.ts')) {
      results.push(full);
    }
  }
  return results;
}

const tiersDir = join(__dirname, 'tiers');
const tierSpecs = collectSpecFiles(tiersDir);
const smokeExists = existsSync(join(__dirname, 'fixtures/smoke.test.ts'));

if (tierSpecs.length === 0) {
  if (listOnly) {
    const summary = {
      ok: true,
      mode: 'list',
      tier,
      tiersDirExists: existsSync(tiersDir),
      totalPlaywrightSpecs: 0,
      tierSpecFiles: [],
      smokeTestFiles: smokeExists ? ['fixtures/smoke.test.ts'] : [],
      note: 'No Playwright tier specs found under ./tiers yet (E2E-1 pre-tiers state).',
    };
    if (jsonOutput) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `[run-e2e] 0 Playwright tier specs found under ./tiers (tiersDirExists=${summary.tiersDirExists}).`
      );
      if (smokeExists) {
        console.log('[run-e2e] Available smoke suite: fixtures/smoke.test.ts (run with --smoke)');
      }
    }
    process.exit(0);
  }

  const errPayload = {
    ok: false,
    mode: 'execute',
    tier,
    tiersDirExists: existsSync(tiersDir),
    totalPlaywrightSpecs: 0,
    error: 'Cannot execute E2E tests: zero *.spec.ts files found under ./tiers.',
  };
  if (jsonOutput) {
    console.error(JSON.stringify(errPayload, null, 2));
  } else {
    console.error(`[run-e2e] ERROR: ${errPayload.error}`);
  }
  process.exit(1);
}

const pwCli = resolve(__dirname, 'node_modules/@playwright/test/cli.js');
if (!existsSync(pwCli)) {
  console.error(`Error: Playwright CLI not found at ${pwCli}. Run pnpm --dir tests/e2e install first.`);
  process.exit(1);
}

const pwArgs = [pwCli, 'test'];
if (tier !== 'all') {
  pwArgs.push(`--project=tier${tier}`);
}
if (listOnly) {
  pwArgs.push('--list');
}
if (jsonOutput && !listOnly) {
  pwArgs.push('--reporter=json');
}
pwArgs.push(...extraArgs);

const res = spawnSync(process.execPath, pwArgs, {
  cwd: __dirname,
  env: childEnv,
  stdio: 'inherit',
});

process.exit(res.status ?? 1);
