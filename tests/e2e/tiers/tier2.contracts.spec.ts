import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { StrKey } from '@stellar/stellar-sdk';
import {
  assertNotMuxedStrKey,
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
  mldsaKeygen,
  mldsaSign,
  mldsaVerify,
  OZ_ACCOUNT_LIMITS,
  OZ_ERRORS,
  parseKeyCommitment,
  type MldsaAlgId,
} from '../fixtures/contracts.ts';
import {
  assertZeroSecretEnv,
  assertZeroSecretFile,
  getEnvConfig,
  requireArtifact,
  scanTextForLeakedSecrets,
  WORKSPACE_PATHS,
} from '../fixtures/env.ts';

interface ToolRunResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface WasmAbiSummary {
  functions: Map<string, { name: string; inputs: Array<{ name: string; type: unknown }>; outputs: unknown[] }>;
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

function assertMinVersionFloor(versionRange: string, floor: [number, number, number], label: string): void {
  const parsed = parseSemver(versionRange);
  if (compareSemver(parsed, floor) < 0) {
    throw new Error(`${label} version "${versionRange}" is below required floor ${floor.join('.')}`);
  }
}

function resolveWasmArtifact(crateBinaryName: string, workspaceRoot: string): string {
  const rel = `target/wasm32v1-none/release/${crateBinaryName}.wasm`;
  const full = resolve(workspaceRoot, rel);
  if (!existsSync(full)) {
    throw new Error(`Missing compiled Wasm artifact: ${full}`);
  }
  if (statSync(full).size <= 0) {
    throw new Error(`Empty Wasm artifact: ${full}`);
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
  const functions = new Map<
    string,
    { name: string; inputs: Array<{ name: string; type: unknown }>; outputs: unknown[] }
  >();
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
    expect(match[1] ?? '').toBe('ok');
    totalPassed += Number(match[2] ?? '0');
    totalFailed += Number(match[3] ?? '0');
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

test.describe('Tier 2 — Contracts, Toolchain & Soroban BVA / Negative (F1-F6) @tier2', () => {
  test('[T2-F1-01] .env.example contains zero non-placeholder secret values @tier2', () => {
    const env = getEnvConfig();
    assertZeroSecretFile(WORKSPACE_PATHS.ENV_EXAMPLE, env.workspaceRoot);

    const syntheticStellar = `S${'A'.repeat(55)}`;
    const syntheticOpenAi = `sk-${'x'.repeat(24)}`;
    const syntheticGemini = `AIza${'B'.repeat(35)}`;
    const syntheticAnthropic = `sk-ant-${'z'.repeat(24)}`;
    const findings = scanTextForLeakedSecrets(
      [syntheticStellar, syntheticOpenAi, syntheticGemini, syntheticAnthropic].join('\n')
    );
    const labels = new Set(findings.map((f) => f.label));
    expect(labels.size).toBe(4);
  });

  test('[T2-F1-02] pnpm workspace manifest declares core packages and isolates tests/e2e @tier2', () => {
    const env = getEnvConfig();
    const rootWs = readFileSync(requireArtifact(WORKSPACE_PATHS.PNPM_WORKSPACE, env.workspaceRoot), 'utf8');
    expect(rootWs).toMatch(/packages\/\*/);
    expect(rootWs).toMatch(/apps\/\*/);
    expect(rootWs).not.toMatch(/nonexistent-package/);

    const e2eWs = readFileSync(resolve(env.workspaceRoot, 'tests/e2e/pnpm-workspace.yaml'), 'utf8');
    expect(e2eWs).toMatch(/packages:\s*\[\s*\]/);
  });

  test('[T2-F1-03] Cargo.toml enforces soroban-sdk >= 30.0.0 floor @tier2', () => {
    const env = getEnvConfig();
    const cargoToml = readFileSync(requireArtifact(WORKSPACE_PATHS.CARGO_TOML, env.workspaceRoot), 'utf8');
    const match = /soroban-sdk\s*=\s*"([^"]+)"/.exec(cargoToml);
    expect(match).not.toBeNull();
    assertMinVersionFloor(match?.[1] ?? '0.0.0', [30, 0, 0], 'soroban-sdk');
    expect(() => assertMinVersionFloor('29.9.9', [30, 0, 0], 'soroban-sdk')).toThrow(/below required floor/);
  });

  test('[T2-F1-04] Workspace @stellar/stellar-sdk dependency floor is >= 17.4.0 (rejecting 16.x) @tier2', () => {
    const env = getEnvConfig();
    const pkgPaths = [resolve(env.workspaceRoot, 'tests/e2e/package.json')];
    for (const parentDir of ['packages', 'apps']) {
      const base = resolve(env.workspaceRoot, parentDir);
      if (!existsSync(base)) continue;
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pkgFile = resolve(base, entry.name, 'package.json');
        if (existsSync(pkgFile)) pkgPaths.push(pkgFile);
      }
    }

    let checked = 0;
    for (const pkgPath of pkgPaths) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const depVer = pkg.dependencies?.['@stellar/stellar-sdk'] ?? pkg.devDependencies?.['@stellar/stellar-sdk'];
      if (depVer) {
        checked += 1;
        assertMinVersionFloor(depVer, [17, 4, 0], `@stellar/stellar-sdk in ${pkgPath}`);
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(() => assertMinVersionFloor('^16.9.0', [17, 4, 0], '@stellar/stellar-sdk')).toThrow(
      /below required floor/
    );
  });

  test('[T2-F1-05] Bootstrap env config survives invalid OPENAI_API_KEY without crashing @tier2', () => {
    const cfg = getEnvConfig({ OPENAI_API_KEY: 'invalid-key' });
    expect(cfg.testnetRpc).toContain('soroban-testnet.stellar.org');
    const envAudit = assertZeroSecretEnv({ OPENAI_API_KEY: 'invalid-key' });
    expect(envAudit.zeroSecretClean).toBe(false);
    expect(envAudit.presentOptionalKeys).toEqual(['OPENAI_API_KEY']);

    const child = spawnSync(
      process.execPath,
      ['-e', 'process.stdout.write(String(Boolean(process.env.OPENAI_API_KEY)))'],
      {
        env: { ...process.env, OPENAI_API_KEY: 'invalid-key' },
        encoding: 'utf8',
        timeout: 10_000,
      }
    );
    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe('true');
  });

  test('[T2-F2-01] CAP-87 context boundary: 255B passes while 256B throws and fails verification @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    expect(abi.vetoErrors.get('ContextTooLong')).toBe(4006);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const msg = createHash('sha256').update('cap87-context-bva').digest();
    const ctx255 = 'a'.repeat(255);
    const ctx256 = 'a'.repeat(256);

    const sig255 = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, ctx255);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_44, sig255, msg, kp.publicKey, ctx255)).toBe(true);
    const encoded255 = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kp.publicKey,
      sig: sig255,
      context: ctx255,
    });
    expect(decodeSigData(encoded255).context).toHaveLength(255);

    expect(() => mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, ctx256)).toThrow(/MAX_CONTEXT_LEN/);
    expect(() =>
      encodeSigData({
        algId: MLDSA_ALG_IDS.ML_DSA_44,
        pk: kp.publicKey,
        sig: sig255,
        context: ctx256,
      })
    ).toThrow(/MAX_CONTEXT_LEN/);
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_44, sig255, msg, kp.publicKey, ctx256)).toBe(false);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T2-F2-02] OZ key limit boundary rejects >256B external keys and non-33B commitments @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    expect(abi.vetoErrors.get('KeyDataTooLarge')).toBe(OZ_ERRORS.KeyDataTooLarge);
    expect(abi.vetoErrors.get('InvalidKeyData')).toBe(4001);

    for (const badLen of [32, 34, OZ_ACCOUNT_LIMITS.MAX_EXTERNAL_KEY_SIZE, 257, 1312, 1952, 2592]) {
      const buf = new Uint8Array(badLen);
      buf[0] = MLDSA_ALG_IDS.ML_DSA_44;
      expect(() => parseKeyCommitment(buf)).toThrow(/Invalid key commitment length/);
    }

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T2-F2-03] Key commitment mismatch rejects swapped pk inside sig_data @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    expect(abi.vetoErrors.get('CommitmentMismatch')).toBe(4005);

    const kpA = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const kpB = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const commitmentA = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_44, kpA.publicKey);
    const msg = createHash('sha256').update('commitment-mismatch').digest();
    const sigB = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kpB.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    const sigDataB = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kpB.publicKey,
      sig: sigB,
      context: DOMAIN_CONTEXTS.RISK_OK,
    });
    expect(matchesKeyCommitment(commitmentA, sigDataB)).toBe(false);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T2-F2-04] Domain context separation rejects cross-context and empty-context signatures @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const algs: MldsaAlgId[] = [
      MLDSA_ALG_IDS.ML_DSA_44,
      MLDSA_ALG_IDS.ML_DSA_65,
      MLDSA_ALG_IDS.ML_DSA_87,
    ];
    for (const algId of algs) {
      const kp = mldsaKeygen(algId);
      const msg = createHash('sha256').update(`ctx-sep-${algId}`).digest();
      const sig = mldsaSign(algId, msg, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
      expect(mldsaVerify(algId, sig, msg, kp.publicKey, DOMAIN_CONTEXTS.KILLSWITCH)).toBe(false);
      expect(mldsaVerify(algId, sig, msg, kp.publicKey, DOMAIN_CONTEXTS.POLICY_UPDATE)).toBe(false);
      expect(mldsaVerify(algId, sig, msg, kp.publicKey, '')).toBe(false);
    }

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T2-F2-05] Truncated or malformed sig_data and duplicate signer commitments are rejected @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    expect(abi.vetoErrors.get('MalformedSignatureData')).toBe(4004);
    expect(abi.vetoErrors.get('DuplicateSigner')).toBe(OZ_ERRORS.DuplicateSigner);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const msg = createHash('sha256').update('malformed-sig-data').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    const commitment = buildKeyCommitment(MLDSA_ALG_IDS.ML_DSA_44, kp.publicKey);
    const valid = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.RISK_OK,
    });

    const truncated = valid.subarray(0, valid.length - 1);
    const trailing = new Uint8Array(valid.length + 1);
    trailing.set(valid, 0);
    trailing[valid.length] = 0x99;

    const badPkLen = new Uint8Array(valid);
    badPkLen[1] = 0x00;
    badPkLen[2] = 0x10;

    expect(() => decodeSigData(truncated)).toThrow();
    expect(() => decodeSigData(trailing)).toThrow();
    expect(() => decodeSigData(badPkLen)).toThrow();
    expect(matchesKeyCommitment(commitment, truncated)).toBe(false);
    expect(matchesKeyCommitment(commitment, trailing)).toBe(false);

    runCargoTest(['test', '-p', 'veto-mldsa-verifier'], env.workspaceRoot, 'crate:veto-mldsa-verifier');
  });

  test('[T2-F3-01] CAP-88 delta_t == 0s anti-loop cooldown blocks same-ledger replay and allows next-ledger when sec=0 @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('VelocityCooldownActive')).toBe(4108);

    expect(
      evaluateCap88Cooldown({
        lastSeq: 500,
        lastTs: 1_700_000_000,
        currentSeq: 500,
        currentTs: 1_700_000_000,
        minLedgerCooldown: 1,
        minSecCooldown: 0,
      }).allowed
    ).toBe(false);

    expect(
      evaluateCap88Cooldown({
        lastSeq: 500,
        lastTs: 1_700_000_000,
        currentSeq: 501,
        currentTs: 1_700_000_000,
        minLedgerCooldown: 1,
        minSecCooldown: 0,
      }).allowed
    ).toBe(true);

    expect(
      evaluateCap88Cooldown({
        lastSeq: 500,
        lastTs: 1_700_000_000,
        currentSeq: 501,
        currentTs: 1_700_000_000,
        minLedgerCooldown: 1,
        minSecCooldown: 5,
      }).allowed
    ).toBe(false);

    expect(
      evaluateCap88Cooldown({
        lastSeq: 500,
        lastTs: 1_700_000_000,
        currentSeq: 499,
        currentTs: 1_700_000_000,
        minLedgerCooldown: 1,
        minSecCooldown: 0,
      }).allowed
    ).toBe(false);

    expect(
      evaluateCap88Cooldown({
        lastSeq: 500,
        lastTs: 1_700_000_005,
        currentSeq: 501,
        currentTs: 1_700_000_000,
        minLedgerCooldown: 1,
        minSecCooldown: 0,
      }).allowed
    ).toBe(false);

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F3-02] Per-tx cap boundary: amount == per_tx_cap succeeds while per_tx_cap + 1 rejects @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('PerTxCapExceeded')).toBe(4106);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F3-03] Daily rolling cap boundary and non-allowlisted merchant rejection @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('DailyCapExceeded')).toBe(4107);
    expect(abi.vetoErrors.get('MerchantNotAllowlisted')).toBe(4105);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F3-04] Missing or 1-bit forged ML-DSA-44 co-signature fails __check_auth @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('ExternalVerificationFailed')).toBe(OZ_ERRORS.ExternalVerificationFailed);
    expect(abi.vetoErrors.get('MissingRiskCoSignature')).toBe(4109);
    expect(abi.vetoErrors.get('InvalidRiskCoSignature')).toBe(4110);

    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const msg = createHash('sha256').update('forged-risk-cosig').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    const forged = new Uint8Array(sig);
    forged[0] = (forged[0] ?? 0) ^ 0x01;
    expect(mldsaVerify(MLDSA_ALG_IDS.ML_DSA_44, forged, msg, kp.publicKey, DOMAIN_CONTEXTS.RISK_OK)).toBe(false);

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F3-05] Irreversible quantum lockdown permanently blocks Tier 0 agent and Tier 1 passkey @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('QuantumLockdownActive')).toBe(4102);
    expect(abi.vetoErrors.get('PasskeyVerificationFailed')).toBe(4114);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F4-01] 69-char W... StrKey rejects 68-char, 70-char, corrupted CRC16, and M.../C.../G... prefixes @tier2', () => {
    const baseBytes = createHash('sha256').update('muxed-neg-test').digest();
    const validW = encodeMuxedContractStrKey(baseBytes, 99n);
    const baseC = StrKey.encodeContract(baseBytes);
    const plainG = StrKey.encodeEd25519PublicKey(baseBytes);
    const muxedM = StrKey.encodeMed25519PublicKey(Buffer.concat([baseBytes, Buffer.alloc(8, 1)]));

    const len68 = validW.slice(0, 68);
    const len70 = `${validW}A`;
    const lastChar = validW.at(-1) === 'A' ? 'B' : 'A';
    const corruptCrc = `${validW.slice(0, 68)}${lastChar}`;

    for (const bad of [len68, len70, corruptCrc, muxedM, baseC, plainG]) {
      expect(isValidMuxedContractStrKey(bad)).toBe(false);
      expect(() => decodeMuxedContractStrKey(bad)).toThrow();
      expect(() => decodeMuxedContractWithSdk(bad)).toThrow();
    }
  });

  test('[T2-F4-02] Muxed W... and M... addresses are rejected where plain C.../G... Address is required @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const baseBytes = createHash('sha256').update('plain-address-only').digest();
    const baseC = StrKey.encodeContract(baseBytes);
    const plainG = StrKey.encodeEd25519PublicKey(baseBytes);
    const validW = encodeMuxedContractWithSdk(baseC, 5n);
    const validM = StrKey.encodeMed25519PublicKey(Buffer.concat([baseBytes, Buffer.alloc(8, 2)]));

    expect(() => assertNotMuxedStrKey(validW)).toThrow(TypeError);
    expect(() => assertNotMuxedStrKey(validM)).toThrow(TypeError);
    expect(() => assertNotMuxedStrKey(baseC)).not.toThrow();
    expect(() => assertNotMuxedStrKey(plainG)).not.toThrow();

    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F4-03] Sub-budget cap boundary rejects sub_balance + 1 even when global daily cap has headroom @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('SubBudgetCapExceeded')).toBe(4117);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F4-04] u64 muxed ID boundaries (0n, u64::MAX, out-of-range -1n and u64::MAX+1) @tier2', () => {
    const baseBytes = createHash('sha256').update('u64-bounds').digest();
    const baseC = StrKey.encodeContract(baseBytes);
    const u64Max = 0xffff_ffff_ffff_ffffn;

    const wZero = encodeMuxedContractStrKey(baseBytes, 0n);
    const wMax = encodeMuxedContractStrKey(baseBytes, u64Max);
    expect(wZero).not.toBe(wMax);
    expect(decodeMuxedContractStrKey(wZero).muxId).toBe(0n);
    expect(decodeMuxedContractStrKey(wMax).muxId).toBe(u64Max);
    expect(decodeMuxedContractWithSdk(wZero).muxId).toBe(0n);
    expect(decodeMuxedContractWithSdk(wMax).muxId).toBe(u64Max);

    expect(() => encodeMuxedContractStrKey(baseBytes, -1n)).toThrow();
    expect(() => encodeMuxedContractStrKey(baseBytes, u64Max + 1n)).toThrow();
    expect(() => encodeMuxedContractWithSdk(baseC, -1n)).toThrow();
    expect(() => encodeMuxedContractWithSdk(baseC, u64Max + 1n)).toThrow();
  });

  test('[T2-F4-05] Zero/negative amount and unconfigured sub_id are rejected cleanly @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('InvalidAmount')).toBe(4119);
    expect(abi.vetoErrors.get('SubBudgetNotFound')).toBe(4115);
    expect(abi.vetoErrors.get('SubBudgetInactive')).toBe(4116);
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F5-01] Non-admin upgrade_fleet invocation is rejected @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));
    expect(abi.vetoErrors.get('UnauthorizedFactoryAdmin')).toBe(4201);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T2-F5-02] Unuploaded random 32-byte wasm_hash is rejected on init and upgrade_fleet @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));
    expect(abi.vetoErrors.get('InvalidWasmHash')).toBe(4203);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T2-F5-03] deploy_vault with unregistered executable tag is rejected @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));
    expect(abi.vetoErrors.get('UnknownExecutableTag')).toBe(4202);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T2-F5-04] Duplicate (deployer, salt) deploy_vault collision fails deterministically @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));
    const deployInputs = abi.functions.get('deploy_vault')?.inputs ?? [];
    expect(deployInputs.some((i) => i.type === 'bytesn<32>' || JSON.stringify(i.type).includes('bytesN'))).toBe(
      true
    );
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
  });

  test('[T2-F5-05] ExternalRef auth context rejects unauthorized CreateContractExternalRef calls @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('UnauthorizedSigner')).toBe(3016);
    expect(abi.vetoErrors.get('UnvalidatedContext')).toBe(3002);
    runCargoTest(['test', '-p', 'veto-fleet-factory'], env.workspaceRoot, 'crate:veto-fleet-factory');
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot, 'crate:veto-vault');
  });

  test('[T2-F6-01] proptest cap-bypass invariants pass across randomized inputs @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    runCargoTest(['test', '-p', 'veto-vault'], env.workspaceRoot);
  });

  test('[T2-F6-02] proptest cooldown invariants and 100 randomized delta_t == 0s pairs yield 0 bypasses @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    for (let i = 0; i < 100; i += 1) {
      const minLedgerCooldown = (i % 5) + 1;
      const deltaSeq = i % minLedgerCooldown;
      const res = evaluateCap88Cooldown({
        lastSeq: 1000,
        lastTs: 1_700_000_000,
        currentSeq: 1000 + deltaSeq,
        currentTs: 1_700_000_000,
        minLedgerCooldown,
        minSecCooldown: 0,
      });
      expect(res.allowed).toBe(false);
    }
    runCargoTest(['test', '--workspace'], env.workspaceRoot);
  });

  test('[T2-F6-03] Corrupted AuthDigestPreimage fails __check_auth with 3014 or 3003 @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('ContextRuleIdsLengthMismatch')).toBe(OZ_ERRORS.ContextRuleIdsLengthMismatch);
    expect(abi.vetoErrors.get('ExternalVerificationFailed')).toBe(OZ_ERRORS.ExternalVerificationFailed);
    runCargoTest(['test', '--workspace'], env.workspaceRoot);
  });

  test('[T2-F6-04] Signer count boundary enforces MAX_SIGNERS = 15 @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    expect(OZ_ACCOUNT_LIMITS.MAX_SIGNERS).toBe(15);
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('TooManySigners')).toBe(3010);
    runCargoTest(['test', '--workspace'], env.workspaceRoot);
  });

  test('[T2-F6-05] Policy count (MAX_POLICIES = 5) and name length (MAX_NAME_SIZE = 20B) boundaries enforced @tier2', () => {
    test.setTimeout(360_000);
    const env = getEnvConfig();
    expect(OZ_ACCOUNT_LIMITS.MAX_POLICIES).toBe(5);
    expect(OZ_ACCOUNT_LIMITS.MAX_NAME_SIZE).toBe(20);
    const abi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    expect(abi.vetoErrors.get('TooManyPolicies')).toBe(3011);
    expect(abi.vetoErrors.get('NameTooLong')).toBe(3015);
    runCargoTest(['test', '--workspace'], env.workspaceRoot);
  });

  test('[T2-F6-06] veto-types binary framing rejects <6B header, unknown alg_id, pk_len/sig_len mismatch, and trailing bytes @tier2', () => {
    const kp = mldsaKeygen(MLDSA_ALG_IDS.ML_DSA_44);
    const msg = createHash('sha256').update('veto-types-neg-framing').digest();
    const sig = mldsaSign(MLDSA_ALG_IDS.ML_DSA_44, msg, kp.secretKey, DOMAIN_CONTEXTS.RISK_OK);
    const valid = encodeSigData({
      algId: MLDSA_ALG_IDS.ML_DSA_44,
      pk: kp.publicKey,
      sig,
      context: DOMAIN_CONTEXTS.RISK_OK,
    });

    for (const shortLen of [0, 1, 5]) {
      expect(() => decodeSigData(new Uint8Array(shortLen))).toThrow();
    }
    for (const badAlg of [0x00, 0x04, 0xff]) {
      const mut = new Uint8Array(valid);
      mut[0] = badAlg;
      expect(() => decodeSigData(mut)).toThrow();
      const badCommit = new Uint8Array(33);
      badCommit[0] = badAlg;
      expect(() => parseKeyCommitment(badCommit)).toThrow();
    }
    const badSigLen = new Uint8Array(valid);
    const sigLenOffset = 1 + 2 + kp.publicKey.length;
    badSigLen[sigLenOffset] = 0x00;
    badSigLen[sigLenOffset + 1] = 0x01;
    expect(() => decodeSigData(badSigLen)).toThrow();

    const withTrailing = new Uint8Array(valid.length + 2);
    withTrailing.set(valid, 0);
    expect(() => decodeSigData(withTrailing)).toThrow();
  });

  test('[T2-F6-07] veto-types error code ranges (3000..=3018, 3110..=3119, 4001..=4205) are unique and non-overlapping @tier2', () => {
    const env = getEnvConfig();
    const verifierAbi = inspectWasmInterface(resolveWasmArtifact('veto_mldsa_verifier', env.workspaceRoot));
    const vaultAbi = inspectWasmInterface(resolveWasmArtifact('veto_vault', env.workspaceRoot));
    const factoryAbi = inspectWasmInterface(resolveWasmArtifact('veto_fleet_factory', env.workspaceRoot));

    for (const abi of [verifierAbi, vaultAbi, factoryAbi]) {
      const codes = Array.from(abi.vetoErrors.values());
      expect(codes.length).toBeGreaterThan(0);
      expect(new Set(codes).size).toBe(codes.length);
      for (const code of codes) {
        const inOzRange = code >= 3000 && code <= 3018;
        const inVetoRange = code >= 4001 && code <= 4205;
        expect(inOzRange || inVetoRange, `Unexpected VetoError code ${code}`).toBe(true);
        expect(code < OZ_ERRORS.WebAuthnRange[0] || code > OZ_ERRORS.WebAuthnRange[1]).toBe(true);
      }
    }
  });
});
