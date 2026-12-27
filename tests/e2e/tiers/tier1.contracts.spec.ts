import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { StrKey } from '@stellar/stellar-sdk';
import {
  buildKeyCommitment,
  decodeMuxedContractStrKey,
  decodeMuxedContractWithSdk,
  decodeSigData,
  DOMAIN_CONTEXTS,
  encodeMuxedContractStrKey,
  encodeMuxedContractWithSdk,
  encodeSigData,
  evaluateCap88Cooldown,
  isValidMuxedContractStrKey,
  matchesKeyCommitment,
  MLDSA_ALG_IDS,
  MLDSA_ALGS,
  mldsaKeygen,
  mldsaSign,
  mldsaVerify,
  OZ_ACCOUNT_LIMITS,
  parseKeyCommitment,
  type MldsaAlgId,
} from '../fixtures/contracts.ts';
import {
  assertZeroSecretFile,
  getEnvConfig,
  requireArtifact,
  WORKSPACE_PATHS,
} from '../fixtures/env.ts';

interface ToolRunResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface WasmFunctionSpec {
  name: string;
  inputs: Array<{ name: string; type: unknown }>;
  outputs: unknown[];
}

interface WasmAbiSummary {
  functions: Map<string, WasmFunctionSpec>;
  vetoErrors: Map<string, number>;
}

interface CargoTestSummary {
  totalPassed: number;
  totalFailed: number;
  suites: number;
}

const cargoTestMemo = new Map<string, CargoTestSummary>();

function runTool(
  tool: string,
  args: string[],
  opts: { cwd?: string; timeout?: number } = {}
): ToolRunResult {
  const isWinShim = process.platform === 'win32' && (tool === 'stellar' || tool === 'pnpm');
  const command = tool;
  const res = spawnSync(command, args, {
    cwd: opts.cwd,
    encoding: 'utf8',
    shell: isWinShim,
    windowsHide: true,
    timeout: opts.timeout ?? 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`Failed to execute "${command} ${args.join(' ')}": ${res.error.message}`);
  }
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function toWslPath(winPath: string): string {
  const normalized = winPath.replace(/\\/g, '/');
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (!match) {
    return normalized;
  }
  const drive = match[1]?.toLowerCase() ?? 'c';
  const rest = match[2] ?? '';
  return `/mnt/${drive}/${rest}`;
}

function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function parseSemver(raw: string): [number, number, number] {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(raw);
  if (!m) {
    throw new Error(`Unable to parse semver from "${raw}"`);
  }
  return [Number(m[1] ?? '0'), Number(m[2] ?? '0'), Number(m[3] ?? '0')];
}

function compareSemver(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) {
      return av > bv ? 1 : -1;
    }
  }
  return 0;
}

function resolveWasmArtifact(crateBinaryName: string, workspaceRoot: string): string {
  const rel = `target/wasm32v1-none/release/${crateBinaryName}.wasm`;
  const full = resolve(workspaceRoot, rel);
  if (!existsSync(full)) {
    throw new Error(`Missing compiled Wasm artifact: ${full}`);
  }
  const size = statSync(full).size;
  if (size <= 0) {
    throw new Error(`Empty Wasm artifact (${size} bytes): ${full}`);
  }
  return full;
}

function inspectWasmInterface(wasmFile: string): WasmAbiSummary {
  const res = runTool('stellar', ['contract', 'info', 'interface', '--wasm', wasmFile, '--output', 'json'], {
    timeout: 45_000,
  });
  if (res.status !== 0) {
    throw new Error(
      `stellar contract info interface failed (exit ${res.status}) for ${wasmFile}:\n${res.stderr}`
    );
  }
  const parsed = JSON.parse(res.stdout) as Array<Record<string, unknown>>;
  const functions = new Map<string, WasmFunctionSpec>();
  const vetoErrors = new Map<string, number>();

  for (const entry of parsed) {
    const fn = entry.function_v0 as
      | { name?: string; inputs?: Array<{ name: string; type: unknown }>; outputs?: unknown[] }
      | undefined;
    if (fn && typeof fn.name === 'string') {
      functions.set(fn.name, {
        name: fn.name,
        inputs: Array.isArray(fn.inputs) ? fn.inputs : [],
        outputs: Array.isArray(fn.outputs) ? fn.outputs : [],
      });
    }
    const errEnum = entry.udt_error_enum_v0 as
      | { name?: string; cases?: Array<{ name?: string; value?: number }> }
      | undefined;
    if (errEnum && errEnum.name === 'VetoError' && Array.isArray(errEnum.cases)) {
      for (const c of errEnum.cases) {
        if (typeof c.name === 'string' && typeof c.value === 'number') {
          vetoErrors.set(c.name, c.value);
        }
      }
    }
  }
  return { functions, vetoErrors };
}

function assertProtocol30EnvMeta(wasmFile: string): void {
  const res = runTool('stellar', ['contract', 'info', 'env-meta', '--wasm', wasmFile], {
    timeout: 30_000,
  });
  if (res.status !== 0) {
    throw new Error(`stellar contract info env-meta failed for ${wasmFile}:\n${res.stderr}`);
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  expect(combined).toMatch(/Protocol(?:\s+Version)?:\s*v?30\b/i);
}

function runCargoTest(cargoArgs: string[], workspaceRoot: string, memoKey?: string): CargoTestSummary {
  if (memoKey) {
    const cached = cargoTestMemo.get(memoKey);
    if (cached) {
      return cached;
    }
  }

  const manifestPath = resolve(workspaceRoot, 'Cargo.toml');
  const nativeArgs =
    cargoArgs.length > 0
      ? [cargoArgs[0]!, '--manifest-path', manifestPath, ...cargoArgs.slice(1)]
      : ['--manifest-path', manifestPath];
  let result = runTool('cargo', nativeArgs, { cwd: workspaceRoot, timeout: 150_000 });

  const combinedNative = `${result.stdout}\n${result.stderr}`;
  if (
    process.platform === 'win32' &&
    result.status !== 0 &&
    /os error 4551|Application Control policy/i.test(combinedNative)
  ) {
    const distro = process.env.VETO_WSL_DISTRO || 'Ubuntu';
    const wslRoot = toWslPath(workspaceRoot);
    const wslCmd = `export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"; cd ${shellQuotePosix(
      wslRoot
    )} && cargo ${cargoArgs.map(shellQuotePosix).join(' ')}`;
    result = runTool('wsl', ['-d', distro, '--', 'bash', '-lc', wslCmd], {
      cwd: workspaceRoot,
      timeout: 360_000,
    });
  }

  const combined = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0) {
    throw new Error(
      `cargo ${cargoArgs.join(' ')} failed (exit ${result.status}):\n${combined.slice(-4000)}`
    );
  }

  const suiteRegex = /test result:\s*(\w+)\.\s*(\d+)\s+passed;\s*(\d+)\s+failed;/g;
  let match: RegExpExecArray | null;
  let suites = 0;
  let totalPassed = 0;
  let totalFailed = 0;
  while ((match = suiteRegex.exec(combined)) !== null) {
    suites += 1;
    const statusWord = match[1] ?? '';
    const passed = Number(match[2] ?? '0');
    const failed = Number(match[3] ?? '0');
    expect(statusWord).toBe('ok');
    totalPassed += passed;
    totalFailed += failed;
  }

  expect(suites).toBeGreaterThan(0);
  expect(totalFailed).toBe(0);
  expect(totalPassed).toBeGreaterThan(0);

  const summary = { totalPassed, totalFailed, suites };
  if (memoKey) {
    cargoTestMemo.set(memoKey, summary);
  }
  return summary;
}

test.describe('Tier 1 — Contracts, Toolchain & Soroban Protocol 30 (F1-F6) @tier1', () => {
  test('[T1-F1-01] Root workspace files exist and .gitignore excludes build/venv/secret artifacts @tier1', () => {
    const env = getEnvConfig();
    const requiredFiles = [
      WORKSPACE_PATHS.CARGO_TOML,
      WORKSPACE_PATHS.PNPM_WORKSPACE,
      WORKSPACE_PATHS.TSCONFIG_BASE,
      WORKSPACE_PATHS.ROOT_PACKAGE_JSON,
      WORKSPACE_PATHS.GITIGNORE,
      WORKSPACE_PATHS.ENV_EXAMPLE,
    ];
    for (const rel of requiredFiles) {
      const fullPath = requireArtifact(rel, env.workspaceRoot);
      expect(statSync(fullPath).size).toBeGreaterThan(0);
    }

    const gitignoreText = readFileSync(requireArtifact(WORKSPACE_PATHS.GITIGNORE, env.workspaceRoot), 'utf8');
    expect(gitignoreText).toMatch(/target\//);
    expect(gitignoreText).toMatch(/node_modules\//);
    expect(gitignoreText).toMatch(/ml\/\.venv\//);
    expect(gitignoreText).toMatch(/^\.env$/m);
    expect(gitignoreText).toMatch(/playwright-report\//);
  });

  test('[T1-F1-02] Protocol 30 local toolchain versions satisfy minimum floors @tier1', () => {
    const stellarRes = runTool('stellar', ['--version']);
    expect(stellarRes.status).toBe(0);
    const stellarVer = parseSemver(stellarRes.stdout);
    expect(compareSemver(stellarVer, [30, 0, 1])).toBeGreaterThanOrEqual(0);

    const rustcRes = runTool('rustc', ['--version']);
    expect(rustcRes.status).toBe(0);
    const rustcVer = parseSemver(rustcRes.stdout);
    expect(compareSemver(rustcVer, [1, 84, 0])).toBeGreaterThanOrEqual(0);

    const nodeVer = parseSemver(process.versions.node);
    expect(compareSemver(nodeVer, [22, 12, 0])).toBeGreaterThanOrEqual(0);

    const pnpmRes = runTool('pnpm', ['--version']);
    expect(pnpmRes.status).toBe(0);
    const pnpmVer = parseSemver(pnpmRes.stdout);
    expect(compareSemver(pnpmVer, [10, 0, 0])).toBeGreaterThanOrEqual(0);
  });

  test('[T1-F1-03] Cargo workspace resolves veto-types, veto-mldsa-verifier, veto-vault, veto-fleet-factory @tier1', () => {
    const env = getEnvConfig();
    const manifestPath = requireArtifact(WORKSPACE_PATHS.CARGO_TOML, env.workspaceRoot);
    const res = runTool('cargo', ['metadata', '--manifest-path', manifestPath, '--no-deps', '--format-version', '1'], {
      cwd: env.workspaceRoot,
      timeout: 45_000,
    });
    if (res.status !== 0) {
      throw new Error(`cargo metadata failed (exit ${res.status}):\n${res.stderr}`);
    }
    const meta = JSON.parse(res.stdout) as { packages?: Array<{ name?: string }> };
    const names = new Set((meta.packages ?? []).map((p) => p.name ?? ''));
    for (const crateName of [
      'veto-types',
      'veto-mldsa-verifier',
      'veto-vault',
      'veto-fleet-factory',
    ]) {
      expect(names.has(crateName), `Missing workspace crate ${crateName}`).toBe(true);
    }
  });

  test('[T1-F1-04] Python 3.12 ML venv executes python --version and imports onnxruntime and numpy @tier1', () => {
    const env = getEnvConfig();
    const pythonRel =
      process.platform === 'win32' ? 'ml/.venv/Scripts/python.exe' : 'ml/.venv/bin/python';
    const pythonExe = requireArtifact(pythonRel, env.workspaceRoot);
    const verRes = runTool(pythonExe, ['--version']);
    expect(verRes.status).toBe(0);
    expect(`${verRes.stdout}${verRes.stderr}`).toMatch(/Python 3\.12\./);

    const importRes = runTool(pythonExe, [
      '-c',
      'import sys, onnxruntime, numpy; assert sys.version_info[:2] == (3, 12); print(onnxruntime.__version__, numpy.__version__)',
    ]);
    expect(importRes.status).toBe(0);
    expect(importRes.stdout.trim().length).toBeGreaterThan(0);
  });

  test('[T1-F1-05] .env.example documents config keys with zero real credentials or mandatory paid API keys @tier1', () => {
    const env = getEnvConfig();
    assertZeroSecretFile(WORKSPACE_PATHS.ENV_EXAMPLE, env.workspaceRoot);
    const envText = readFileSync(requireArtifact(WORKSPACE_PATHS.ENV_EXAMPLE, env.workspaceRoot), 'utf8');
    const kvMap = new Map<string, string>();
    for (const rawLine of envText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      kvMap.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
    expect(kvMap.get('VETO_TESTNET_RPC')).toContain('soroban-testnet.stellar.org');
    expect(kvMap.get('VETO_FRIENDBOT_URL')).toContain('friendbot.stellar.org');
    expect(kvMap.get('GEMINI_API_KEY')).toBe('');
    expect(kvMap.get('OPENAI_API_KEY')).toBe('');

    // A setting that no code reads would only mislead.
    const source = ['apps/web/src', 'packages/sdk/src']
      .flatMap((dir) =>
        readdirSync(join(env.workspaceRoot, dir), { recursive: true, withFileTypes: true })
      )
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
      .join('\n');
    for (const key of kvMap.keys()) expect(source, `${key} is not used`).toContain(`env.${key}`);
  });

  test('[T1-F2-01] Compiled Protocol 30 Wasm artifact and ABI exist for veto-mldsa-verifier @tier1', () => {
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot);
    assertProtocol30EnvMeta(wasmFile);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('verify')).toBe(true);
    expect(abi.functions.has('canonicalize_key')).toBe(true);
    expect(abi.functions.has('batch_canonicalize_key')).toBe(true);
    expect(abi.vetoErrors.size).toBeGreaterThan(0);
  });

  test('[T1-F2-02] veto-mldsa-verifier verifies ML-DSA-44 (0x01, 1312B pk, 2420B sig, risk-ok context) @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('verify')).toBe(true);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    expect(kp.publicKey.length).toBe(1312);
    const msg = createHash('sha256').update('veto402:tx-digest:mldsa44').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    expect(sig.length).toBe(2420);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_44, sig, msg, kp.publicKey, DOMAIN_CONTEXTS.RISK_OK)).toBe(true);

    const commitment = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_44, kp.publicKey);
    expect(commitment.length).toBe(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE);
    const sigData = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.RISK_OK,
    });
    expect(matchesKeyCommitment(commitment, sigData)).toBe(true);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T1-F2-03] veto-mldsa-verifier verifies ML-DSA-65 (0x02, 1952B pk, 3309B sig, policy-update context) @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_65);
    expect(kp.publicKey.length).toBe(1952);
    const msg = createHash('sha256').update('veto402:tx-digest:mldsa65').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_65, msg, kp.secretKey, DOMAIN_CONTEXTS.POLICY_UPDATE);
    expect(sig.length).toBe(3309);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_65, sig, msg, kp.publicKey, DOMAIN_CONTEXTS.POLICY_UPDATE)).toBe(
      true
    );

    const commitment = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_65, kp.publicKey);
    const sigData = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_65,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.POLICY_UPDATE,
    });
    expect(matchesKeyCommitment(commitment, sigData)).toBe(true);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T1-F2-04] veto-mldsa-verifier verifies ML-DSA-87 (0x03, 2592B pk, 4627B sig, killswitch context) @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_87);
    expect(kp.publicKey.length).toBe(2592);
    const msg = createHash('sha256').update('veto402:tx-digest:mldsa87').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_87, msg, kp.secretKey, DOMAIN_CONTEXTS.KILLSWITCH);
    expect(sig.length).toBe(4627);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_87, sig, msg, kp.publicKey, DOMAIN_CONTEXTS.KILLSWITCH)).toBe(
      true
    );

    const commitment = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_87, kp.publicKey);
    const sigData = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_87,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.KILLSWITCH,
    });
    expect(matchesKeyCommitment(commitment, sigData)).toBe(true);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T1-F2-05] canonicalize_key and batch_canonicalize_key produce deterministic 33B commitments @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.get('canonicalize_key')?.outputs).toEqual(['bytes']);
    expect(abi.functions.get('batch_canonicalize_key')).toBeDefined();

    const algs: MldsaAlgId[] = [
      MLDSA_ALG_IDS.ML_DSA_44,
      MLDSA_ALG_IDS.ML_DSA_65,
      MLDSA_ALG_IDS.ML_DSA_87,
    ];
    for (const algId of algs) {
      const kp = mldsaKeygen(algId);
      const c1 = buildKeyCommitment(algId, kp.publicKey);
      const c2 = buildKeyCommitment(algId, kp.publicKey);
      expect(Buffer.from(c1)).toEqual(Buffer.from(c2));
      expect(c1.length).toBe(33);
      const parsed = parseKeyCommitment(c1);
      expect(parsed.algId).toBe(algId);
      expect(parsed.spec.pkBytes).toBe(MLDSA_ALGS[algId].pkBytes);
    }

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T1-F3-01] Compiled Protocol 30 Wasm artifact and 3-tier ABI exist for veto-vault @tier1', () => {
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    assertProtocol30EnvMeta(wasmFile);
    const abi = inspectWasmInterface(wasmFile);
    for (const fnName of [
      '__check_auth',
      'propose_escalation',
      'approve_escalation',
      'update_policy',
      'trigger_kill_switch',
    ]) {
      expect(abi.functions.has(fnName), `Missing veto_vault function ${fnName}`).toBe(true);
    }
  });

  test('[T1-F3-02] veto-vault Tier 0 transfer succeeds within caps, allowlist, cooldown, and ML-DSA-44 risk co-sig @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('__check_auth')).toBe(true);

    const cooldownOk = evaluateCap88Cooldown({
      lastSeq: 100,
      lastTs: 1_700_000_000,
      currentSeq: 101,
      currentTs: 1_700_000_000,
      minLedgerCooldown: 1,
      minSecCooldown: 0,
    });
    expect(cooldownOk.allowed).toBe(true);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const digest = createHash('sha256').update('tier0-transfer-digest').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, digest, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    const sigData = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.RISK_OK,
    });
    expect(decodeSigData(sigData).context).toEqual(new TextEncoder().encode(DOMAIN_CONTEXTS.RISK_OK));

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F3-03] veto-vault Tier 1 Passkey escalation approves over-cap or non-allowlisted transfer @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('propose_escalation')).toBe(true);
    expect(abi.functions.has('approve_escalation')).toBe(true);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F3-04] veto-vault Tier 2 update_policy with Quantum Root ML-DSA-65/87 updates caps @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('update_policy')).toBe(true);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_65);
    const digest = createHash('sha256').update('tier2-update-policy').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_65, digest, kp.secretKey, DOMAIN_CONTEXTS.POLICY_UPDATE);
    expect(
      mldsaVerify(MLDSA_ALG_IDS.ML_DSA_65, sig, digest, kp.publicKey, DOMAIN_CONTEXTS.POLICY_UPDATE)
    ).toBe(true);

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F3-05] veto-vault Tier 2 trigger_kill_switch activates quantum_lockdown and sweeps funds @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('trigger_kill_switch')).toBe(true);
    expect(abi.vetoErrors.get('QuantumLockdownActive')).toBe(4102);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_87);
    const digest = createHash('sha256').update('tier2-killswitch').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_87, digest, kp.secretKey, DOMAIN_CONTEXTS.KILLSWITCH);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_87, sig, digest, kp.publicKey, DOMAIN_CONTEXTS.KILLSWITCH)).toBe(
      true
    );

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F4-01] CAP-84 configure_sub_budget registers distinct sub-budget under (vault, sub_id) @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('configure_sub_budget')).toBe(true);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F4-02] CAP-84 deposit_sub_budget accepts 69-char W... MuxedAddress and credits (base_addr, sub_id) @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('deposit_sub_budget')).toBe(true);

    const baseContractId = Buffer.alloc(32, 0x42);
    const baseStrKeyC = StrKey.encodeContract(baseContractId);
    const wAddr = encodeMuxedContractWithSdk(baseStrKeyC, 777n);
    expect(wAddr).toHaveLength(69);
    expect(wAddr.startsWith('W')).toBe(true);
    expect(isValidMuxedContractStrKey(wAddr)).toBe(true);
    const decoded = decodeMuxedContractWithSdk(wAddr);
    expect(decoded.baseAddress).toBe(baseStrKeyC);
    expect(decoded.muxId).toBe(777n);

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F4-03] CAP-84 deposit emits event with base C... address and to_muxed_id @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('deposit_sub_budget')).toBe(true);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F4-04] CAP-84 spend_sub_budget succeeds within sub-budget cap and global Tier 0 policy @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const wasmFile = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const abi = inspectWasmInterface(wasmFile);
    expect(abi.functions.has('spend_sub_budget')).toBe(true);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F4-05] Multiple W... sub_ids (1, 2, 42) on one omnibus C... vault stay isolated @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const baseBytes = createHash('sha256').update('omnibus-vault-c').digest();
    const baseC = StrKey.encodeContract(baseBytes);
    const subIds = [1n, 2n, 42n] as const;
    const encoded = subIds.map((id) => encodeMuxedContractStrKey(baseBytes, id));

    expect(new Set(encoded).size).toBe(3);
    for (let i = 0; i < subIds.length; i += 1) {
      const addr = encoded[i]!;
      const expectedId = subIds[i]!;
      expect(addr).toHaveLength(69);
      const decNative = decodeMuxedContractStrKey(addr);
      const decSdk = decodeMuxedContractWithSdk(addr);
      expect(decNative.muxId).toBe(expectedId);
      expect(decSdk.muxId).toBe(expectedId);
      expect(decSdk.baseAddress).toBe(baseC);
    }

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T1-F5-01] Compiled Wasm artifacts exist for veto-fleet-factory and veto-vault v1 and v2 @tier1', () => {
    const env = getEnvConfig();
    const factoryWasm = resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot);
    const vaultV1Wasm = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const vaultV2Wasm = resolveWasmArtifact('veto_vault_v2', env.workspaceRoot);
    assertProtocol30EnvMeta(factoryWasm);
    assertProtocol30EnvMeta(vaultV1Wasm);
    assertProtocol30EnvMeta(vaultV2Wasm);
  });

  test('[T1-F5-02] veto-fleet-factory init registers initial (tag, wasm_hash) in executable_refs @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const factoryWasm = resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot);
    const abi = inspectWasmInterface(factoryWasm);
    expect(abi.functions.has('init') || abi.functions.has('__constructor')).toBe(true);
    expect(abi.vetoErrors.get('UnknownExecutableTag')).toBe(4202);
    expect(abi.vetoErrors.get('InvalidWasmHash')).toBe(4203);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T1-F5-03] deploy_vault deploys multiple ExternalRef child vaults returning version() == 1 @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const factoryWasm = resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot);
    const vaultWasm = resolveWasmArtifact('veto_vault', env.workspaceRoot);
    const factoryAbi = inspectWasmInterface(factoryWasm);
    const vaultAbi = inspectWasmInterface(vaultWasm);
    expect(factoryAbi.functions.has('deploy_vault')).toBe(true);
    expect(vaultAbi.functions.get('version')?.outputs).toEqual(['u32']);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T1-F5-04] upgrade_fleet updates executable_refs tag to v2_wasm_hash in 1 transaction @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const factoryWasm = resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot);
    const abi = inspectWasmInterface(factoryWasm);
    expect(abi.functions.has('upgrade_fleet')).toBe(true);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T1-F5-05] Upgraded fleet vaults immediately report version() == 2 while preserving prior state @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    const vaultV2Wasm = resolveWasmArtifact('veto_vault_v2', env.workspaceRoot);
    const v2Abi = inspectWasmInterface(vaultV2Wasm);
    expect(v2Abi.functions.get('version')?.outputs).toEqual(['u32']);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T1-F6-01] cargo test -p veto-types passes with 0 failures @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    runCargoTest(['test', '-p', 'veto-types'], env.workspaceRoot);
  });

  test('[T1-F6-02] cargo test -p veto-mldsa-verifier passes all unit and property tests @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot);
  });

  test('[T1-F6-03] cargo test -p veto-vault passes all 3-tier, CAP-84, and CAP-88 tests @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot);
  });

  test('[T1-F6-04] cargo test -p veto-fleet-factory passes deployment and CAP-85 upgrade tests @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot);
  });

  test('[T1-F6-05] Workspace cross-contract integration and proptest fuzz suite passes with 0 failures @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    runCargoTest(['test', '--workspace'], env.workspaceRoot);
  });

  test('[T1-F6-06] veto-types VetoError enum codes (3000..=3018, 4001..=4006, 4100..=4122, 4201..=4205) match compiled Wasm ABIs @tier1', () => {
    const env = getEnvConfig();
    const verifierAbi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    const vaultAbi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    const factoryAbi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));

    expect(verifierAbi.vetoErrors.get('InvalidKeyData')).toBe(4001);
    expect(verifierAbi.vetoErrors.get('UnsupportedAlgorithm')).toBe(4002);
    expect(verifierAbi.vetoErrors.get('AlgorithmMismatch')).toBe(4003);
    expect(verifierAbi.vetoErrors.get('MalformedSignatureData')).toBe(4004);
    expect(verifierAbi.vetoErrors.get('CommitmentMismatch')).toBe(4005);
    expect(verifierAbi.vetoErrors.get('ContextTooLong')).toBe(4006);

    expect(vaultAbi.vetoErrors.get('ExternalVerificationFailed')).toBe(3003);
    expect(vaultAbi.vetoErrors.get('TooManySigners')).toBe(3010);
    expect(vaultAbi.vetoErrors.get('TooManyPolicies')).toBe(3011);
    expect(vaultAbi.vetoErrors.get('KeyDataTooLarge')).toBe(3013);
    expect(vaultAbi.vetoErrors.get('AlreadyInitialized')).toBe(4100);
    expect(vaultAbi.vetoErrors.get('QuantumLockdownActive')).toBe(4102);
    expect(vaultAbi.vetoErrors.get('VelocityCooldownActive')).toBe(4108);
    expect(vaultAbi.vetoErrors.get('SubBudgetCapExceeded')).toBe(4117);
    expect(vaultAbi.vetoErrors.get('InvalidSignerConfig')).toBe(4121);
    expect(vaultAbi.vetoErrors.get('AssetNotAllowed')).toBe(4122);

    expect(factoryAbi.vetoErrors.get('UnauthorizedFactoryAdmin')).toBe(4201);
    expect(factoryAbi.vetoErrors.get('UnknownExecutableTag')).toBe(4202);
    expect(factoryAbi.vetoErrors.get('InvalidWasmHash')).toBe(4203);
    expect(factoryAbi.vetoErrors.get('FactoryAlreadyInitialized')).toBe(4204);
    expect(factoryAbi.vetoErrors.get('FactoryNotInitialized')).toBe(4205);
  });

  test('[T1-F6-07] veto-types binary sig_data framing and 33B committed key round-trip cleanly across ML-DSA-44/65/87 @tier1', () => {
    const algs: MldsaAlgId[] = [
      MLDSA_ALG_IDS.ML_DSA_44,
      MLDSA_ALG_IDS.ML_DSA_65,
      MLDSA_ALG_IDS.ML_DSA_87,
    ];
    const msg = createHash('sha256').update('veto-types-framing-roundtrip').digest();

    for (const algId of algs) {
      const kp = mldsaKeygen(algId);
      const spec = MLDSA_ALGS[algId];
      const commitment = buildKeyCommitment(algId, kp.publicKey);
      expect(commitment).toHaveLength(33);
      expect(commitment[0]).toBe(algId);

      for (const ctx of ['', DOMAIN_CONTEXTS.RISK_OK, 'x'.repeat(255)]) {
        const sig = mldsaSign(algId, msg, kp.secretKey, ctx);
        const encoded = encodeSigData({ algId, pk: kp.publicKey, sig, context: ctx });
        const expectedLen = 1 + 2 + spec.pkBytes + 2 + spec.sigBytes + 1 + Buffer.byteLength(ctx, 'utf8');
        expect(encoded).toHaveLength(expectedLen);

        const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
        expect(encoded[0]).toBe(algId);
        expect(view.getUint16(1, false)).toBe(spec.pkBytes);
        expect(view.getUint16(3 + spec.pkBytes, false)).toBe(spec.sigBytes);
        expect(encoded[5 + spec.pkBytes + spec.sigBytes]).toBe(Buffer.byteLength(ctx, 'utf8'));

        const decoded = decodeSigData(encoded);
        expect(decoded.algId).toBe(algId);
        expect(Buffer.from(decoded.pk)).toEqual(Buffer.from(kp.publicKey));
        expect(Buffer.from(decoded.sig)).toEqual(Buffer.from(sig));
        expect(Buffer.from(decoded.context).toString('utf8')).toBe(ctx);
        expect(matchesKeyCommitment(commitment, encoded)).toBe(true);
      }
    }
  });

  test('[T1-F6-08] veto-types OZ v0.8.0 limits and CAP-87 domain contexts satisfy Protocol 30 invariants @tier1', () => {
    test.setTimeout(180_000);
    const env = getEnvConfig();
    expect(OZ_ACCOUNT_LIMITS.MAX_EXTERNAL_KEY_SIZE).toBe(256);
    expect(OZ_ACCOUNT_LIMITS.COMMITMENT_KEY_SIZE).toBe(33);
    expect(OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN).toBe(255);
    expect(OZ_ACCOUNT_LIMITS.MAX_SIGNERS).toBe(15);
    expect(OZ_ACCOUNT_LIMITS.MAX_POLICIES).toBe(5);
    expect(OZ_ACCOUNT_LIMITS.MAX_NAME_SIZE).toBe(20);

    const contexts = [
      DOMAIN_CONTEXTS.RISK_OK,
      DOMAIN_CONTEXTS.POLICY_UPDATE,
      DOMAIN_CONTEXTS.KILLSWITCH,
    ];
    expect(new Set(contexts).size).toBe(3);
    for (const ctx of contexts) {
      expect(Buffer.byteLength(ctx, 'utf8')).toBeGreaterThan(0);
      expect(Buffer.byteLength(ctx, 'utf8')).toBeLessThanOrEqual(OZ_ACCOUNT_LIMITS.MAX_CONTEXT_LEN);
    }
    runCargoTest(['test', '-p', 'veto-types'], env.workspaceRoot, 'crate:veto-types');
  });
});
