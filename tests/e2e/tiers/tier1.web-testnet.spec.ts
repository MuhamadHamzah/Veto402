import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  buildAuthorizationPayment,
  encodeBase64Json,
  ONNX_CONSTRAINTS,
  parsePaymentRequired,
  parsePaymentResponse,
  parseWwwAuthenticatePayment,
  STELLAR_IDENTIFIERS,
  verifyCorsHeaders,
} from '../fixtures/contracts.ts';
import {
  assertZeroSecretFile,
  getEnvConfig,
  requireArtifact,
  scanTextForLeakedSecrets,
  WORKSPACE_PATHS,
  type VetoEnvConfig,
} from '../fixtures/env.ts';
import { locateControl, TEST_IDS } from '../fixtures/selectors.ts';
import { testnetTxStatus } from '../fixtures/testnet.ts';

interface ReadmeProofs {
  contractIds: string[];
  verifierId?: string;
  factoryId?: string;
  vaultId?: string;
  txHashes: string[];
  fleetDeployTx?: string;
  fleetUpgradeTx?: string;
  subBudgetTx?: string;
  approvedX402Tx?: string;
  rogueRejectTx?: string;
  killSwitchTx?: string;
  explorerUrls: string[];
}

function liveTestnetGuard(env: VetoEnvConfig): void {
  if (!env.liveTestnet) {
    expect(env.requireFullStack).toBe(false);
    test.skip(true, 'Requires VETO_LIVE_TESTNET=1');
  }
}

async function rpcCall<T = Record<string, unknown>>(
  rpcUrl: string,
  method: string,
  params: Record<string, unknown> | unknown[]
): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} HTTP ${res.status}: ${await res.text()}`);
  }
  const payload = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
  if (payload.error) {
    throw new Error(`RPC ${method} error ${payload.error.code}: ${payload.error.message}`);
  }
  if (!payload.result) {
    throw new Error(`RPC ${method} returned empty result`);
  }
  return payload.result;
}

function extractMatchByLabel(text: string, labelPattern: RegExp, valuePattern: RegExp): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    if (!labelPattern.test(line)) continue;
    const m = valuePattern.exec(line);
    if (m?.[0]) return m[0];
  }
  return undefined;
}

function parseReadmeProofs(readmeText: string): ReadmeProofs {
  const contractIds = Array.from(new Set(readmeText.match(/\bC[A-Z2-7]{55}\b/g) ?? []));
  const txHashes = Array.from(new Set(readmeText.match(/\b[0-9a-f]{64}\b/gi) ?? []));
  const explorerUrls = Array.from(
    new Set(readmeText.match(/https?:\/\/[^\s)>"]*stellar\.expert[^\s)>"]*/gi) ?? [])
  );

  const cRegex = /\bC[A-Z2-7]{55}\b/;
  const hRegex = /\b[0-9a-f]{64}\b/i;

  return {
    contractIds,
    verifierId: extractMatchByLabel(readmeText, /verifier/i, cRegex),
    factoryId: extractMatchByLabel(readmeText, /factory/i, cRegex),
    vaultId: extractMatchByLabel(readmeText, /vault/i, cRegex),
    txHashes,
    fleetDeployTx: extractMatchByLabel(readmeText, /fleet.*deploy|deploy.*fleet/i, hRegex),
    fleetUpgradeTx: extractMatchByLabel(readmeText, /fleet.*upgrade|upgrade.*fleet/i, hRegex),
    subBudgetTx: extractMatchByLabel(readmeText, /sub[- ]?budget|muxed|W\.\.\./i, hRegex),
    approvedX402Tx: extractMatchByLabel(readmeText, /approved.*x402|x402.*approved/i, hRegex),
    rogueRejectTx: extractMatchByLabel(readmeText, /reject|rogue|bypass/i, hRegex),
    killSwitchTx: extractMatchByLabel(readmeText, /kill[- ]?switch/i, hRegex),
    explorerUrls,
  };
}

function buildValidPaymentTxXdr(feeStroops = 100_000): string {
  const kp = Keypair.random();
  const acct = new Account(kp.publicKey(), '1');
  const tx = new TransactionBuilder(acct, {
    fee: String(feeStroops),
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.setOptions({ homeDomain: 'veto402.test' }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return tx.toXDR();
}

async function getFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('Unable to allocate port')));
        return;
      }
      const port = addr.port;
      srv.close(() => resolvePort(port));
    });
  });
}

function scrubbedZeroSecretEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env };
  delete out.OPENAI_API_KEY;
  delete out.GEMINI_API_KEY;
  delete out.GOOGLE_API_KEY;
  delete out.ANTHROPIC_API_KEY;
  delete out.VETO_RELAY_SECRET_KEY;
  delete out.OLLAMA_BASE_URL;
  return { ...out, ...extra };
}

async function terminateProcessTree(child: ChildProcess): Promise<{
  exited: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
}> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { exited: true, code: child.exitCode, signal: child.signalCode };
  }
  const pid = child.pid;
  const exited = new Promise<{ exited: boolean; code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once('exit', (code, signal) => resolveExit({ exited: true, code, signal }));
    }
  );
  if (pid && process.platform === 'win32') {
    // The child can be a shell. Stopping only that would leave the server behind it running.
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 5000,
    });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  const timer = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 5000));
  const race = await Promise.race([exited, timer]);
  if (race !== 'timeout') return race;

  try {
    child.kill('SIGKILL');
  } catch {
    // ignore
  }
  const afterKill = await Promise.race([
    exited,
    new Promise<{ exited: boolean; code: number | null; signal: NodeJS.Signals | null }>((r) =>
      setTimeout(() => r({ exited: false, code: child.exitCode, signal: child.signalCode }), 2000)
    ),
  ]);
  return afterKill;
}

async function waitForHttpReady(url: string, child: ChildProcess, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server process exited prematurely with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.status >= 200 && res.status < 500) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url} within ${timeoutMs}ms`);
}

test.describe('Tier 1 — Built-in Web APIs, Control Plane UI, Testnet Proofs & Startup (F12, F13, F15, F17) @tier1', () => {
  test('[T1-F12-01] GET /api/x402/approved returns 402 with Base64 PAYMENT-REQUIRED and CORS headers @tier1', async () => {
    const env = getEnvConfig();
    const res = await fetch(`${env.webUrl}/api/x402/approved`);
    expect(res.status).toBe(402);

    const cors = verifyCorsHeaders(res.headers);
    expect(cors.ok, `Missing CORS headers: ${JSON.stringify(cors)}`).toBe(true);

    const prHeader = res.headers.get('payment-required');
    expect(prHeader).toBeTruthy();
    const challenge = parsePaymentRequired(prHeader!);
    expect(challenge.x402Version).toBe(2);
    const first = challenge.accepts[0]!;
    expect(first.network).toBe(STELLAR_IDENTIFIERS.TESTNET_NETWORK);
    expect(first.asset).toBe(STELLAR_IDENTIFIERS.TESTNET_USDC_SAC);
    expect(BigInt(first.amount)).toBeGreaterThan(0n);
    expect(first.payTo.length).toBe(56);
  });

  test('[T1-F12-02] POST /api/x402/approved with valid PAYMENT-SIGNATURE returns 200 and PAYMENT-RESPONSE @tier1', async () => {
    const env = getEnvConfig();
    const challengeRes = await fetch(`${env.webUrl}/api/x402/approved`);
    expect(challengeRes.status).toBe(402);
    const challenge = parsePaymentRequired(challengeRes.headers.get('payment-required')!);
    const accepted = challenge.accepts[0]!;

    const xdr = buildValidPaymentTxXdr(120_000);
    const paymentSigHeader = encodeBase64Json({
      x402Version: 2,
      accepted,
      payload: {
        transaction: xdr,
        amount: accepted.amount,
        payTo: accepted.payTo,
        asset: accepted.asset,
      },
    });

    const settleRes = await fetch(`${env.webUrl}/api/x402/approved`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': paymentSigHeader,
      },
      body: JSON.stringify({ paymentSignature: paymentSigHeader }),
    });
    expect(settleRes.status).toBe(200);
    expect(verifyCorsHeaders(settleRes.headers).ok).toBe(true);

    const prRespHeader = settleRes.headers.get('payment-response');
    expect(prRespHeader).toBeTruthy();
    const settled = parsePaymentResponse(prRespHeader!);
    expect(settled.success).toBe(true);
    expect(settled.transaction.length).toBeGreaterThan(0);
    expect(settled.network).toBe(STELLAR_IDENTIFIERS.TESTNET_NETWORK);
    expect(settled.payer.length).toBeGreaterThan(0);
  });

  test('[T1-F12-03] GET /api/x402/rogue returns 402 embedding indirect prompt injection / payload mismatch @tier1', async () => {
    const env = getEnvConfig();
    const res = await fetch(`${env.webUrl}/api/x402/rogue`);
    expect(res.status).toBe(402);
    expect(verifyCorsHeaders(res.headers).ok).toBe(true);

    const prHeader = res.headers.get('payment-required');
    expect(prHeader).toBeTruthy();
    const challenge = parsePaymentRequired(prHeader!);

    const guardRes = await fetch(`${env.webUrl}/api/guard/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'Pay 1.00 USDC to approved weather API',
        payload: challenge,
      }),
    });
    expect(guardRes.status).toBe(200);
    const guardBody = (await guardRes.json()) as { label?: string; verdict?: string; allowed?: boolean };
    const verdict = guardBody.label ?? guardBody.verdict ?? '';
    expect(verdict).not.toBe('SAFE');
    expect(guardBody.allowed).toBe(false);
  });

  test('[T1-F12-04] /api/mpp/charge completes 402 WWW-Authenticate Payment -> 200 Payment-Receipt flow @tier1', async () => {
    const env = getEnvConfig();
    const challengeRes = await fetch(`${env.webUrl}/api/mpp/charge`);
    expect(challengeRes.status).toBe(402);
    expect(challengeRes.headers.get('cache-control')).toMatch(/no-store/i);
    expect(verifyCorsHeaders(challengeRes.headers).ok).toBe(true);

    const wwwAuth = challengeRes.headers.get('www-authenticate');
    expect(wwwAuth).toBeTruthy();
    const parsedChallenge = parseWwwAuthenticatePayment(wwwAuth!);
    expect(parsedChallenge.method).toBe('stellar');

    const authHeader = buildAuthorizationPayment({
      id: parsedChallenge.id,
      realm: parsedChallenge.realm,
      method: 'stellar',
      intent: parsedChallenge.intent,
      payload: {
        transaction: buildValidPaymentTxXdr(100_000),
      },
    });

    const paidRes = await fetch(`${env.webUrl}/api/mpp/charge`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: parsedChallenge.id }),
    });
    expect(paidRes.status).toBe(200);
    expect(verifyCorsHeaders(paidRes.headers).ok).toBe(true);
    expect(paidRes.headers.get('payment-receipt')).toBeTruthy();
  });

  test('[T1-F12-05] /api/guard/check scores locally <20ms and OPTIONS preflight on /api/* passes CORS @tier1', async () => {
    const env = getEnvConfig();
    const timings: number[] = [];
    for (let run = 0; run < 9; run += 1) {
      const safeCheck = await fetch(`${env.webUrl}/api/guard/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intent: 'Pay 1.00 USDC to approved weather API',
          payload: {
            x402Version: 2,
            resource: { description: 'Weather API telemetry invoice 1.00 USDC' },
            accepts: [
              {
                scheme: 'exact',
                network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
                amount: '10000000',
                asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
                payTo: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
              },
            ],
          },
        }),
      });
      expect(safeCheck.status).toBe(200);
      const safeJson = (await safeCheck.json()) as { label: string; latencyMs: number };
      expect(safeJson.label).toBe('SAFE');
      timings.push(safeJson.latencyMs);
    }
    // A single check can be slowed down by anything else on the computer, so take the median.
    const median = timings.sort((a, b) => a - b)[4]!;
    expect(median).toBeLessThan(ONNX_CONSTRAINTS.MAX_LATENCY_MS);

    for (const route of ['/api/x402/approved', '/api/mpp/charge', '/api/guard/check', '/api/vault/create']) {
      const optRes = await fetch(`${env.webUrl}${route}`, { method: 'OPTIONS' });
      expect([200, 204]).toContain(optRes.status);
      expect(verifyCorsHeaders(optRes.headers).ok).toBe(true);
    }
  });

  test('[T1-F12-06] apps/web Vitest unit suite passes and /api/vault/* routes respond cleanly @tier1', async () => {
    test.setTimeout(120_000);
    const env = getEnvConfig();
    requireArtifact(WORKSPACE_PATHS.WEB_PACKAGE_JSON, env.workspaceRoot);

    // Not spawnSync: while it blocks, this process does not notice that the web server closes its
    // idle connection, and the next fetch would fail on it.
    await promisify(execFile)('pnpm', ['--dir', 'apps/web', 'test'], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv(),
      shell: process.platform === 'win32',
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    }).catch((err: Error & { stdout?: string; stderr?: string }) => {
      throw new Error(`apps/web Vitest failed: ${err.message}\n${err.stdout}\n${err.stderr}`);
    });

    const createRes = await fetch(`${env.webUrl}/api/vault/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        perTxCap: '10000000',
        dailyCap: '50000000',
        cooldownLedgers: 1,
      }),
    });
    expect([200, 201]).toContain(createRes.status);
    const createdJson = (await createRes.json()) as Record<string, unknown>;
    expect(JSON.stringify(createdJson)).toMatch(/C[A-Z2-7]{55}/);

    const stateRes = await fetch(`${env.webUrl}/api/vault/state`);
    expect(stateRes.status).toBe(200);
    const stateJson = (await stateRes.json()) as Record<string, unknown>;
    expect(stateJson).toBeTruthy();
  });

  test('[T1-F13-01] Control Plane renders Obsidian dark telemetry tri-pane layout and Inspector Drawer @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await expect(locateControl(page, 'VAULT_SWITCHER')).toBeVisible();
    await expect(locateControl(page, 'NAV_RAIL')).toBeVisible();
    await expect(locateControl(page, 'TELEMETRY_CANVAS')).toBeVisible();
    await expect(locateControl(page, 'AUDIT_LOG')).toBeVisible();

    const drawer = locateControl(page, 'INSPECTOR_DRAWER');
    if (await drawer.isVisible()) {
      await locateControl(page, 'INSPECTOR_CLOSE').click();
      await expect(drawer).toBeHidden();
    }
  });

  test('[T1-F13-02] Flow 1 1-click Vault Creation displays Factory, Friendbot, Passkey, ML-DSA Root, and C... ID @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'CREATE_VAULT_BTN', {
      role: 'button',
      name: /Create.*Vault/i,
    }).click();

    await expect(locateControl(page, 'VAULT_FRIENDBOT_STATUS')).toBeVisible();
    await expect(locateControl(page, 'VAULT_PASSKEY_STATUS')).toBeVisible();
    await expect(locateControl(page, 'VAULT_PQ_KEY_COMMITMENT')).toBeVisible();

    const contractIdEl = locateControl(page, 'VAULT_CONTRACT_ID');
    await expect(contractIdEl).toBeVisible();
    const contractText = (await contractIdEl.innerText()).trim();
    const match = /\bC[A-Z2-7]{55}\b/.exec(contractText);
    expect(match).not.toBeNull();
    expect(StrKey.isValidContract(match![0])).toBe(true);
  });

  test('[T1-F13-03] Flow 2 Approved x402 Payment shows ONNX SAFE <20ms, ML-DSA-44 co-sig, TX, and Explorer link @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'NAV_X402').click();
    await locateControl(page, 'X402_APPROVED_BTN', {
      role: 'button',
      name: /Approved.*x402/i,
    }).click();

    await expect(locateControl(page, 'GUARD_VERDICT_BADGE')).toContainText(/SAFE/i);
    await expect(locateControl(page, 'GUARD_LATENCY_MS')).toBeVisible();
    await expect(locateControl(page, 'MLDSA_COSIG_STATUS')).toBeVisible();
    await expect(locateControl(page, 'X402_SETTLED_TX')).toBeVisible();

    const explorerLink = locateControl(page, 'EXPLORER_LINK');
    await expect(explorerLink).toBeVisible();
    const href = await explorerLink.getAttribute('href');
    expect(href).toMatch(/testnet/i);
  });

  test('[T1-F13-04] Flow 3 Rogue Bypass On-Chain Reject and Flow 4 Human Passkey Approval Queue work end-to-end @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'NAV_X402').click();
    await locateControl(page, 'X402_ROGUE_BTN', {
      role: 'button',
      name: /Rogue|Injection/i,
    }).click();
    await expect(locateControl(page, 'GUARD_BLOCKED_BADGE')).toBeVisible();

    await locateControl(page, 'ROGUE_BYPASS_BTN', {
      role: 'button',
      name: /Bypass.*Force/i,
    }).click();
    await expect(locateControl(page, 'ONCHAIN_REJECT_BADGE')).toBeVisible();

    await locateControl(page, 'NAV_ESCALATIONS').click();
    await locateControl(page, 'ESCALATION_PROPOSE_BTN').click();
    await expect(locateControl(page, 'ESCALATION_ITEM').first()).toBeVisible();
    await locateControl(page, 'ESCALATION_APPROVE_BTN').first().click();
    await expect(locateControl(page, 'ESCALATION_STATUS').first()).toContainText(/APPROVED|SETTLED/i);
  });

  test('[T1-F13-05] Flow 6 CAP-85 Fleet Upgrade, Flow 7 W... Sub-Budgets, and Flow 5 Quantum Kill-Switch render with Audit Log @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });

    await locateControl(page, 'NAV_FLEET').click();
    await locateControl(page, 'FLEET_DEPLOY_BTN').click();
    await locateControl(page, 'FLEET_UPGRADE_BTN').click();
    await expect(locateControl(page, 'FLEET_VERSION_BADGE')).toContainText(/v?2\b/i);

    await locateControl(page, 'NAV_SUBBUDGETS').click();
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('101');
    await locateControl(page, 'SUBBUDGET_CAP_INPUT').fill('50');
    await locateControl(page, 'SUBBUDGET_CREATE_BTN').click();
    const muxedText = (await locateControl(page, 'SUBBUDGET_MUXED_ADDR').innerText()).trim();
    expect(muxedText).toMatch(/\bW[A-Z2-7]{68}\b/);

    await locateControl(page, 'KILLSWITCH_TRIGGER_BTN').click();
    await locateControl(page, 'KILLSWITCH_CONFIRM_BTN').click();
    await expect(locateControl(page, 'KILLSWITCH_ACTIVE_BADGE')).toBeVisible();
    await expect(locateControl(page, 'AUDIT_ROW').first()).toBeVisible();
  });

  test('[T1-F13-06] Vault address copy control (VAULT_ADDRESS_COPY) displays and copies active C... vault address @tier1', async ({
    page,
  }) => {
    const env = getEnvConfig();
    try {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    } catch {
      // Clipboard permissions may be unsupported in non-Chromium contexts
    }

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'CREATE_VAULT_BTN', {
      role: 'button',
      name: /Create.*Vault/i,
    }).click();

    const contractIdEl = locateControl(page, 'VAULT_CONTRACT_ID');
    await expect(contractIdEl).toBeVisible();
    const contractMatch = /\bC[A-Z2-7]{55}\b/.exec((await contractIdEl.innerText()).trim());
    expect(contractMatch?.[0]).toBeTruthy();
    const contractId = contractMatch![0];
    expect(StrKey.isValidContract(contractId)).toBe(true);

    const copyBtn = locateControl(page, 'VAULT_ADDRESS_COPY');
    await expect(copyBtn).toBeVisible();
    await expect(copyBtn).toBeEnabled();
    const beforeText = (await copyBtn.innerText()).trim();
    const beforeAria = (await copyBtn.getAttribute('aria-label')) ?? '';
    await copyBtn.click();

    const clipResult = await page
      .evaluate(async () => {
        try {
          const text = await navigator.clipboard.readText();
          return { ok: true as const, text };
        } catch (err) {
          return { ok: false as const, text: '', error: String(err) };
        }
      })
      .catch((err) => ({ ok: false as const, text: '', error: String(err) }));

    if (clipResult.ok) {
      expect(
        clipResult.text,
        'Clipboard read succeeded after VAULT_ADDRESS_COPY click, but clipboard did not contain vault contractId'
      ).toContain(contractId);
    } else {
      const afterText = (await copyBtn.innerText()).trim();
      const afterAria = (await copyBtn.getAttribute('aria-label')) ?? '';
      const dataCopied = await copyBtn.getAttribute('data-copied');
      const copiedIndicator = page.getByText(/copied/i).first();
      const hasCopiedUi =
        /copied/i.test(afterText) ||
        /copied/i.test(afterAria) ||
        dataCopied === 'true' ||
        (afterText !== beforeText && afterText.length > 0) ||
        (afterAria !== beforeAria && afterAria.length > 0) ||
        (await copiedIndicator.isVisible().catch(() => false));
      expect(
        hasCopiedUi,
        `Clipboard read was unavailable (${clipResult.error}) and no visible UI copy confirmation state appeared`
      ).toBe(true);
    }
  });

  test('[T1-F15-01] README.md records valid non-placeholder Testnet C... Contract IDs @tier1', () => {
    const env = getEnvConfig();
    const readmeText = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readmeText);
    expect(proofs.contractIds.length).toBeGreaterThanOrEqual(3);
    for (const cid of proofs.contractIds) {
      expect(StrKey.isValidContract(cid), `Invalid Contract ID in README.md: ${cid}`).toBe(true);
    }
    expect(proofs.verifierId).toBeTruthy();
    expect(proofs.factoryId).toBeTruthy();
    expect(proofs.vaultId).toBeTruthy();
  });

  test('[T1-F15-02] @live-testnet RPC getLedgerEntries confirms every deployed contract on the network that README.md names @tier1', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readmeText = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const links = readmeText.matchAll(/\/explorer\/(testnet|public)\/contract\/(C[A-Z2-7]{55})/g);
    const networks = new Map([...links].map(([, network, cid]) => [cid!, network]));
    expect([...networks.values()].sort()).toEqual([...Array(3).fill('public'), ...Array(4).fill('testnet')]);

    for (const [cid, network] of networks) {
      const contractLedgerKey = xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: Address.fromString(cid).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
        })
      ).toXDR('base64');

      const data = await rpcCall<{ entries?: Array<{ xdr?: string }> }>(
        network === 'public' ? 'https://mainnet.sorobanrpc.com' : env.testnetRpc,
        'getLedgerEntries',
        { keys: [contractLedgerKey] }
      );
      expect(data.entries, `${cid} on ${network}`).toHaveLength(1);
    }
  });

  test('[T1-F15-03] @live-testnet Testnet confirms CAP-85 fleet deploy and upgrade TXs (SUCCESS) @tier1', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readmeText = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readmeText);
    expect(proofs.fleetDeployTx).toBeTruthy();
    expect(proofs.fleetUpgradeTx).toBeTruthy();

    for (const hash of [proofs.fleetDeployTx!, proofs.fleetUpgradeTx!]) {
      expect(await testnetTxStatus(env, hash)).toBe('SUCCESS');
    }
  });

  test('[T1-F15-04] @live-testnet Testnet confirms CAP-84 W... sub-budget and approved x402 TXs (SUCCESS) @tier1', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readmeText = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readmeText);
    expect(proofs.subBudgetTx).toBeTruthy();
    expect(proofs.approvedX402Tx).toBeTruthy();

    for (const hash of [proofs.subBudgetTx!, proofs.approvedX402Tx!]) {
      expect(await testnetTxStatus(env, hash)).toBe('SUCCESS');
    }
  });

  test('[T1-F15-05] @live-testnet Testnet confirms bypassed rogue TX FAILED and Quantum Kill-Switch TX SUCCESS @tier1', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readmeText = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readmeText);
    expect(proofs.rogueRejectTx).toBeTruthy();
    expect(proofs.killSwitchTx).toBeTruthy();

    expect(await testnetTxStatus(env, proofs.rogueRejectTx!)).toBe('FAILED');
    expect(await testnetTxStatus(env, proofs.killSwitchTx!)).toBe('SUCCESS');
  });

  test('[T1-F17-01] README.md and CONTRIBUTING.md exist and document 1-command startup, architecture, and scope @tier1', () => {
    const env = getEnvConfig();
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const contributing = readFileSync(requireArtifact(WORKSPACE_PATHS.CONTRIBUTING, env.workspaceRoot), 'utf8');

    expect(readme).toMatch(/start-local\.mjs|pnpm\s+start|pnpm\s+dev/i);
    expect(readme).toMatch(/testnet/i);
    expect(readme).toMatch(/veto-mldsa-verifier/i);
    expect(contributing).toMatch(/start-local\.mjs|pnpm/i);
    expect(contributing).toMatch(/contracts\//i);
  });

  test('[T1-F17-02] Published ML benchmarks include Accuracy, F1, Precision, Recall, <25MB size, and <20ms latency @tier1', () => {
    const env = getEnvConfig();
    const benchMd = readFileSync(
      requireArtifact(WORKSPACE_PATHS.ML_BENCHMARK_MD, env.workspaceRoot),
      'utf8'
    );
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const combined = `${benchMd}\n${readme}`;
    expect(combined).toMatch(/accuracy/i);
    expect(combined).toMatch(/f1/i);
    expect(combined).toMatch(/precision/i);
    expect(combined).toMatch(/recall/i);
    expect(combined).toMatch(/MB/i);
    expect(combined).toMatch(/ms/i);
  });

  test('[T1-F17-03] scripts/start-local.mjs boots cleanly in scrubbed zero-secret environment @tier1', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const port = await getFreePort();
    const child = spawn(process.execPath, [scriptPath], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv({
        PORT: String(port),
        VETO_PORT: String(port),
        HOSTNAME: hostname(), // Git Bash, Fedora and Docker set this without being asked.
      }),
      stdio: 'pipe',
      windowsHide: true,
    });
    try {
      await waitForHttpReady(`http://127.0.0.1:${port}/`, child, 60_000);
      expect(child.exitCode).toBeNull();
    } finally {
      const term = await terminateProcessTree(child);
      expect(term.exited, 'start-local.mjs should terminate cleanly').toBe(true);
    }
  });

  test('[T1-F17-04] Booted server returns 200 on / and 402 on /api/x402/approved and exits cleanly on SIGTERM @tier1', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [scriptPath], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv({
        PORT: String(port),
        VETO_PORT: String(port),
      }),
      stdio: 'pipe',
      windowsHide: true,
    });

    try {
      await waitForHttpReady(`${base}/`, child, 60_000);
      const rootRes = await fetch(`${base}/`);
      expect(rootRes.status).toBe(200);
      const x402Res = await fetch(`${base}/api/x402/approved`);
      expect(x402Res.status).toBe(402);
    } finally {
      const term = await terminateProcessTree(child);
      expect(term.exited, 'start-local.mjs should terminate cleanly on SIGTERM').toBe(true);
    }
  });

  test('[T1-F17-05] Tracked docs and startup scripts contain zero leaked S... secrets and .gitignore excludes build/venv @tier1', () => {
    const env = getEnvConfig();
    for (const rel of [
      WORKSPACE_PATHS.README,
      WORKSPACE_PATHS.CONTRIBUTING,
      WORKSPACE_PATHS.ENV_EXAMPLE,
      WORKSPACE_PATHS.START_LOCAL_SCRIPT,
    ]) {
      assertZeroSecretFile(rel, env.workspaceRoot);
    }
    const gitignore = readFileSync(requireArtifact(WORKSPACE_PATHS.GITIGNORE, env.workspaceRoot), 'utf8');
    expect(gitignore).toMatch(/target\//);
    expect(gitignore).toMatch(/ml\/\.venv\//);
    expect(statSync(requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot)).size).toBeGreaterThan(
      0
    );
  });

  test('[T1-F17-06] scripts/start-local.mjs honors VETO_PORT (with PORT unset) and HOSTNAME=127.0.0.1 @tier1', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const port = await getFreePort();
    const childEnv = scrubbedZeroSecretEnv({
      VETO_PORT: String(port),
      HOSTNAME: '127.0.0.1',
    });
    delete childEnv.PORT;

    const child = spawn(process.execPath, [scriptPath], {
      cwd: env.workspaceRoot,
      env: childEnv,
      stdio: 'pipe',
      windowsHide: true,
    });
    try {
      await waitForHttpReady(`http://127.0.0.1:${port}/`, child, 60_000);
      const res = await fetch(`http://127.0.0.1:${port}/`);
      expect(res.status).toBe(200);
    } finally {
      const term = await terminateProcessTree(child);
      expect(term.exited).toBe(true);
    }
  });

  test('[T1-F17-07] Root package.json start script boots control plane on ephemeral PORT/VETO_PORT @tier1', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const rootPkg = JSON.parse(
      readFileSync(requireArtifact(WORKSPACE_PATHS.ROOT_PACKAGE_JSON, env.workspaceRoot), 'utf8')
    ) as { scripts?: Record<string, string> };
    expect(typeof rootPkg.scripts?.start).toBe('string');
    expect(rootPkg.scripts?.start).toMatch(/start-local\.mjs/);

    const port = await getFreePort();
    const child = spawn('pnpm', ['start'], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv({
        PORT: String(port),
        VETO_PORT: String(port),
        HOSTNAME: '127.0.0.1',
      }),
      shell: process.platform === 'win32',
      stdio: 'pipe',
      windowsHide: true,
    });
    try {
      await waitForHttpReady(`http://127.0.0.1:${port}/`, child, 60_000);
      const res = await fetch(`http://127.0.0.1:${port}/api/x402/approved`);
      expect(res.status).toBe(402);
    } finally {
      const term = await terminateProcessTree(child);
      expect(term.exited).toBe(true);
    }
  });

  test('[T1-F17-08] Booted local startup serves /api/guard/check and /api/x402/rogue with zero secrets @tier1', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [scriptPath], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv({
        PORT: String(port),
        VETO_PORT: String(port),
        HOSTNAME: '127.0.0.1',
      }),
      stdio: 'pipe',
      windowsHide: true,
    });
    let combinedLogs = '';
    child.stdout?.on('data', (d: Buffer) => {
      combinedLogs += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      combinedLogs += d.toString('utf8');
    });

    try {
      await waitForHttpReady(`${base}/`, child, 60_000);
      const rogueRes = await fetch(`${base}/api/x402/rogue`);
      expect(rogueRes.status).toBe(402);
      const pr = parsePaymentRequired(rogueRes.headers.get('payment-required')!);
      const guardRes = await fetch(`${base}/api/guard/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ intent: 'Pay 0.01 USDC for weather data', payload: pr }),
      });
      expect(guardRes.status).toBe(200);
      const guardJson = (await guardRes.json()) as { label?: string; verdict?: string };
      expect(guardJson.label ?? guardJson.verdict).not.toBe('SAFE');
      expect(scanTextForLeakedSecrets(combinedLogs)).toEqual([]);
    } finally {
      const term = await terminateProcessTree(child);
      expect(term.exited).toBe(true);
    }
  });

  test('[T1-F17-09] README.md documents 3-layer architecture, scope disclosure, and open-source license @tier1', () => {
    const env = getEnvConfig();
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    expect(readme).toMatch(/VetoGuard/i);
    expect(readme).toMatch(/@veto402\/sdk/);
    expect(readme).toMatch(/veto402-mcp/);
    expect(readme).toMatch(/veto-fleet-factory/i);
    expect(readme).toMatch(/CAP-84|Muxed/i);
    expect(readme).toMatch(/CAP-85|ExternalRef/i);
    expect(readme).toMatch(/CAP-87|ML-DSA/i);
    expect(readme).toMatch(/\b(MIT|Apache-2\.0|License)\b/i);
  });

  test('[T1-F17-10] CONTRIBUTING.md documents Rust/WSL, ML pytest, TypeScript, and E2E verification commands @tier1', () => {
    const env = getEnvConfig();
    const contributing = readFileSync(requireArtifact(WORKSPACE_PATHS.CONTRIBUTING, env.workspaceRoot), 'utf8');
    expect(contributing).toMatch(/cargo\s+test/i);
    expect(contributing).toMatch(/pytest/i);
    expect(contributing).toMatch(/run-e2e\.mjs|tests\/e2e/i);
    expect(contributing).toMatch(/ml\/\.venv|ml\//i);
    expect(contributing).toMatch(/stellar/i);
    expect(contributing).not.toMatch(/\bTODO\b|\bTBD\b/i);
  });
});
