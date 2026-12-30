import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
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
  encodeBase64Json,
  parsePaymentRequired,
  STELLAR_IDENTIFIERS,
  verifyCorsHeaders,
} from '../fixtures/contracts.ts';
import {
  getEnvConfig,
  requireArtifact,
  scanTextForLeakedSecrets,
  WORKSPACE_PATHS,
  type VetoEnvConfig,
} from '../fixtures/env.ts';
import { locateControl } from '../fixtures/selectors.ts';
import { testnetTxStatus } from '../fixtures/testnet.ts';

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

function parseReadmeProofs(readmeText: string) {
  const contractIds = Array.from(new Set(readmeText.match(/\bC[A-Z2-7]{55}\b/g) ?? []));
  const explorerUrls = Array.from(
    new Set(readmeText.match(/https?:\/\/[^\s)>"]*stellar\.expert[^\s)>"]*/gi) ?? [])
  );
  const cRegex = /\bC[A-Z2-7]{55}\b/;
  const hRegex = /\b[0-9a-f]{64}\b/i;

  return {
    contractIds,
    factoryId: extractMatchByLabel(readmeText, /factory/i, cRegex),
    vaultId: extractMatchByLabel(readmeText, /vault/i, cRegex),
    rogueRejectTx: extractMatchByLabel(readmeText, /reject|rogue|bypass/i, hRegex),
    killSwitchTx: extractMatchByLabel(readmeText, /kill[- ]?switch/i, hRegex),
    explorerUrls,
  };
}

function buildValidPaymentTxXdr(feeStroops: number): string {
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

async function terminateProcessTree(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  const pid = child.pid;
  const exited = new Promise<number | null>((resolveExit) => {
    child.once('exit', (code) => resolveExit(code));
  });
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  const timer = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 5000));
  const race = await Promise.race([exited, timer]);
  if (race !== 'timeout') return race;

  if (pid && process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 5000,
    });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  return await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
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

test.describe('Tier 2 — Built-in Web APIs, Control Plane UI, Testnet Proofs & Startup BVA / Negative (F12, F13, F15, F17) @tier2', () => {
  test('[T2-F12-01] OPTIONS preflight and 402 responses include exact required CORS expose/allow headers @tier2', async () => {
    const env = getEnvConfig();
    for (const route of ['/api/x402/approved', '/api/x402/rogue', '/api/mpp/charge']) {
      const opt = await fetch(`${env.webUrl}${route}`, { method: 'OPTIONS' });
      expect([200, 204]).toContain(opt.status);
      const optCors = verifyCorsHeaders(opt.headers);
      expect(optCors.ok, `OPTIONS ${route} missing CORS: ${JSON.stringify(optCors)}`).toBe(true);

      const getRes = await fetch(`${env.webUrl}${route}`);
      expect(getRes.status).toBe(402);
      const getCors = verifyCorsHeaders(getRes.headers);
      expect(getCors.ok, `402 ${route} missing CORS: ${JSON.stringify(getCors)}`).toBe(true);
    }
  });

  test('[T2-F12-02] Malformed Base64 or empty PAYMENT-SIGNATURE on /api/x402/approved returns 400/402 with errorReason @tier2', async () => {
    const env = getEnvConfig();
    for (const badSig of ['', '!!!not-base64!!!']) {
      const res = await fetch(`${env.webUrl}/api/x402/approved`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(badSig ? { 'PAYMENT-SIGNATURE': badSig } : {}),
        },
        body: JSON.stringify({ paymentSignature: badSig }),
      });
      expect([400, 402]).toContain(res.status);
      expect(res.status).not.toBe(200);
      const text = await res.text();
      expect(text).toMatch(/errorReason|error/i);
    }
  });

  test('[T2-F12-03] Fee ceiling rejects excessive fee XDR while allowing ML-DSA fee envelope @tier2', async () => {
    const env = getEnvConfig();
    const challengeRes = await fetch(`${env.webUrl}/api/x402/approved`);
    expect(challengeRes.status).toBe(402);
    const challenge = parsePaymentRequired(challengeRes.headers.get('payment-required')!);
    const accepted = challenge.accepts[0]!;

    const excessiveXdr = buildValidPaymentTxXdr(10_000_000);
    const badSig = encodeBase64Json({
      x402Version: 2,
      accepted,
      payload: {
        transaction: excessiveXdr,
        amount: accepted.amount,
        payTo: accepted.payTo,
        asset: accepted.asset,
      },
    });

    const rejectRes = await fetch(`${env.webUrl}/api/x402/approved`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': badSig,
      },
      body: JSON.stringify({ paymentSignature: badSig }),
    });
    expect([400, 402]).toContain(rejectRes.status);

    // ML-DSA envelope (> 50_000 stock ceiling, e.g. 150_000 stroops) is accepted under ML-DSA-aware fee ceiling
    const mldsaXdr = buildValidPaymentTxXdr(150_000);
    const okSig = encodeBase64Json({
      x402Version: 2,
      accepted,
      payload: {
        transaction: mldsaXdr,
        amount: accepted.amount,
        payTo: accepted.payTo,
        asset: accepted.asset,
      },
    });
    const okRes = await fetch(`${env.webUrl}/api/x402/approved`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': okSig,
      },
      body: JSON.stringify({ paymentSignature: okSig }),
    });
    expect(okRes.status).toBe(200);
  });

  test('[T2-F12-04] /api/x402/approved rejects wrong payTo or under-paid amount @tier2', async () => {
    const env = getEnvConfig();
    const challengeRes = await fetch(`${env.webUrl}/api/x402/approved`);
    expect(challengeRes.status).toBe(402);
    const challenge = parsePaymentRequired(challengeRes.headers.get('payment-required')!);
    const accepted = challenge.accepts[0]!;
    const xdr = buildValidPaymentTxXdr(100_000);

    const wrongPayToSig = encodeBase64Json({
      x402Version: 2,
      accepted: {
        ...accepted,
        payTo: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      },
      payload: {
        transaction: xdr,
        amount: accepted.amount,
        payTo: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
        asset: accepted.asset,
      },
    });
    const wrongRes = await fetch(`${env.webUrl}/api/x402/approved`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': wrongPayToSig,
      },
      body: JSON.stringify({ paymentSignature: wrongPayToSig }),
    });
    expect([400, 402]).toContain(wrongRes.status);

    const underPaidSig = encodeBase64Json({
      x402Version: 2,
      accepted: { ...accepted, amount: '1' },
      payload: {
        transaction: xdr,
        amount: '1',
        payTo: accepted.payTo,
        asset: accepted.asset,
      },
    });
    const underRes = await fetch(`${env.webUrl}/api/x402/approved`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-SIGNATURE': underPaidSig,
      },
      body: JSON.stringify({ paymentSignature: underPaidSig }),
    });
    expect([400, 402]).toContain(underRes.status);
  });

  test('[T2-F12-05] /api/mpp/charge rejects malformed Authorization Payment token and omits Payment-Receipt @tier2', async () => {
    const env = getEnvConfig();
    const res = await fetch(`${env.webUrl}/api/mpp/charge`, {
      method: 'POST',
      headers: {
        Authorization: 'Payment !!!invalid_base64url===',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect([400, 401, 402]).toContain(res.status);
    expect(res.headers.get('payment-receipt')).toBeNull();
  });

  test('[T2-F13-01] Flow 3 displays Guardrail Block and On-Chain Soroban Reject without settled TX @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'NAV_X402').click();
    await locateControl(page, 'X402_ROGUE_BTN').click();
    await locateControl(page, 'ROGUE_BYPASS_BTN').click();

    await expect(locateControl(page, 'GUARD_BLOCKED_BADGE')).toBeVisible();
    await expect(locateControl(page, 'ONCHAIN_REJECT_BADGE')).toBeVisible();
    await expect(locateControl(page, 'ONCHAIN_REJECT_ERROR')).toBeVisible();
    await expect(locateControl(page, 'X402_SETTLED_TX')).toHaveCount(0);
  });

  test('[T2-F13-02] Invalid W... StrKey or negative amount in Sub-Budgets UI shows inline validation error @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'NAV_SUBBUDGETS').click();
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('WINVALID');
    await locateControl(page, 'SUBBUDGET_CAP_INPUT').fill('-5');

    const createBtn = locateControl(page, 'SUBBUDGET_CREATE_BTN');
    if (await createBtn.isEnabled()) {
      await createBtn.click();
    }
    await expect(page.getByText(/invalid|negative|error|must be/i).first()).toBeVisible();
  });

  test('[T2-F13-03] After Flow 5 Quantum Kill-Switch activation, Flow 2 autonomous x402 payment is locked/rejected @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'KILLSWITCH_TRIGGER_BTN').click();
    await locateControl(page, 'KILLSWITCH_CONFIRM_BTN').click();
    await expect(locateControl(page, 'KILLSWITCH_ACTIVE_BADGE')).toBeVisible();

    await locateControl(page, 'NAV_X402').click();
    const payBtn = locateControl(page, 'X402_APPROVED_BTN');
    if (await payBtn.isDisabled()) {
      await expect(payBtn).toBeDisabled();
    } else {
      await payBtn.click();
      await expect(page.getByText(/lockdown|frozen|kill[- ]?switch/i).first()).toBeVisible();
    }
  });

  test('[T2-F13-04] Rejecting pending escalation marks status REJECTED and emits no settlement TX @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await locateControl(page, 'NAV_ESCALATIONS').click();
    await locateControl(page, 'ESCALATION_PROPOSE_BTN').click();
    await locateControl(page, 'ESCALATION_REJECT_BTN').first().click();
    await expect(locateControl(page, 'ESCALATION_STATUS').first()).toContainText(/REJECTED/i);
  });

  test('[T2-F13-05] Inspector Drawer empty state, zero console/page errors, and zero horizontal overflow at 1440x900 @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    );
    expect(overflow).toBe(true);

    const drawer = locateControl(page, 'INSPECTOR_DRAWER');
    if (await drawer.isVisible()) {
      await locateControl(page, 'INSPECTOR_CLOSE').click();
    }
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('[T2-F13-06] Every page fits a phone, and one line runs from the machine through the cards below it @tier2', async ({
    browser,
  }) => {
    // The wallet page moves itself from the IP address to this name.
    const baseURL = getEnvConfig().webUrl.replace('127.0.0.1', 'localhost');
    const phone = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true };
    const context = await browser.newContext({ ...phone, baseURL });
    const open = async (path: string) => {
      const page = await context.newPage();
      await page.goto(path, { waitUntil: 'load' });
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, `width of ${path}`).toBeLessThanOrEqual(phone.viewport.width);
      return page;
    };
    const [page] = await Promise.all(['/', '/attack', '/wallet', '/owner', '/app'].map(open));

    const machine = page!.getByRole('img', { name: /^3D Veto402/ });
    const cards = ['Payment request', 'Decision', 'AI gate', 'Payment rail', 'Vault'].map((name) =>
      page!.locator('.veto-panel', { has: page!.getByRole('heading', { name, exact: true }) }).first()
    );
    for (const [i, card] of cards.entries()) {
      const above = await (cards[i - 1] ?? machine).boundingBox();
      const line = await card.locator('> [aria-hidden]').first().boundingBox();
      const box = await card.boundingBox();
      // The machine floats up to 7 px, so the line has to begin well inside its picture.
      expect(line!.y).toBeLessThanOrEqual(above!.y + above!.height - (i === 0 ? 10 : 0));
      expect(line!.y + line!.height).toBeGreaterThanOrEqual(box!.y);
    }
    await context.close();
  });

  test('[T2-F13-07] Links to a section scroll to it and the logo to the top, while the address stays that of the page @tier2', async ({
    page,
  }) => {
    const env = getEnvConfig();
    const expectAt = async (section: string, path: string) => {
      await expect
        .poll(() => page.locator(section).evaluate((el) => Math.round(el.getBoundingClientRect().top)))
        .toBeLessThan(160);
      await expect.poll(() => page.url()).toBe(`${env.webUrl}${path}`);
    };
    await page.goto(`${env.webUrl}/`, { waitUntil: 'load' });
    const menu = page.getByRole('navigation', { name: 'Sections' });
    await menu.getByRole('link', { name: 'Proofs' }).click();
    await expectAt('#proofs', '/');
    await page.getByRole('link', { name: 'Add the rule' }).click();
    await expectAt('#add-rule', '/attack');
    await menu.getByRole('link', { name: 'Protocol' }).click();
    await expectAt('#primitives', '/');
    await page.getByRole('banner').getByRole('link', { name: 'Veto402' }).click();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('[T2-F15-01] README.md contains zero TODO, TBD, 0x0000, or placeholder Contract IDs/TX hashes @tier2', () => {
    const env = getEnvConfig();
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    expect(readme).not.toMatch(/\b(TODO|TBD|PLACEHOLDER|0x0{8,}|C[X]{10,})\b/i);
  });

  test('[T2-F15-02] @live-testnet Recorded fleet/vault Contract IDs are valid 56-char C... StrKeys and synthetic invalid IDs fail RPC lookup @tier2', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readme);
    expect(proofs.factoryId).toBeTruthy();
    expect(proofs.vaultId).toBeTruthy();
    expect(StrKey.isValidContract(proofs.factoryId!)).toBe(true);
    expect(StrKey.isValidContract(proofs.vaultId!)).toBe(true);

    const nonExistent = StrKey.encodeContract(Buffer.alloc(32, 0x99));
    const nonExistentKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(nonExistent).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      })
    ).toXDR('base64');

    const res = await rpcCall<{ entries?: Array<{ xdr?: string }> }>(
      env.testnetRpc,
      'getLedgerEntries',
      { keys: [nonExistentKey] }
    );
    expect(res.entries?.length ?? 0).toBe(0);
  });

  test('[T2-F15-03] @live-testnet Recorded bypassed-AI rogue TX resolves on Testnet RPC with FAILED status @tier2', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readme);
    expect(proofs.rogueRejectTx).toBeTruthy();
    expect(await testnetTxStatus(env, proofs.rogueRejectTx!)).toBe('FAILED');
  });

  test('[T2-F15-04] @live-testnet Post-Kill-Switch vault state on Testnet confirms irreversible lockdown @tier2', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const proofs = parseReadmeProofs(readme);
    expect(proofs.killSwitchTx).toBeTruthy();
    expect(await testnetTxStatus(env, proofs.killSwitchTx!)).toBe('SUCCESS');
  });

  test('[T2-F15-05] @live-testnet Explorer links in README.md lead to testnet, or to what docs/mainnet.json recorded, with the result that mainnet confirms @tier2', async () => {
    const env = getEnvConfig();
    liveTestnetGuard(env);

    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const { contracts, transactions } = JSON.parse(
      readFileSync(resolve(env.workspaceRoot, 'docs/mainnet.json'), 'utf8')
    ) as Record<'contracts' | 'transactions', Record<string, string>>;
    const recorded = [...Object.values(contracts), ...Object.values(transactions)];
    const { explorerUrls } = parseReadmeProofs(readme);
    expect(explorerUrls.length).toBeGreaterThan(0);
    for (const url of explorerUrls) {
      const [, network, id] = /\/explorer\/(\w+)\/(?:tx|contract)\/(\w+)$/.exec(url) ?? [];
      if (network === 'public') expect(recorded).toContain(id);
      else expect(network, url).toBe('testnet');
    }

    const results = [...readme.matchAll(/`(SUCCESS|FAILED)`[^|\n]*\|[^|\n]*\/public\/tx\/(\w+)/g)];
    expect(results).toHaveLength(8);
    for (const [, status, hash] of results) {
      const res = await fetch(`https://horizon.stellar.org/transactions/${hash}`);
      const { successful } = (await res.json()) as { successful: boolean };
      expect(successful, hash).toBe(status === 'SUCCESS');
    }
  });

  test('[T2-F17-01] Startup exits non-zero without hanging when bound port is already occupied @tier2', async () => {
    test.setTimeout(60_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const busyServer = createServer();
    await new Promise<void>((r, j) => {
      busyServer.once('error', j);
      busyServer.listen(0, '127.0.0.1', () => r());
    });
    const addr = busyServer.address();
    if (!addr || typeof addr === 'string') {
      busyServer.close();
      throw new Error('Failed to bind busy port');
    }

    let child: ChildProcess | undefined;
    try {
      child = spawn(process.execPath, [scriptPath], {
        cwd: env.workspaceRoot,
        env: scrubbedZeroSecretEnv({
          PORT: String(addr.port),
          VETO_PORT: String(addr.port),
        }),
        stdio: 'pipe',
        windowsHide: true,
      });

      const exitCode = await new Promise<number | null>((resolveExit, rejectTimeout) => {
        const timer = setTimeout(
          () => rejectTimeout(new Error('start-local.mjs hung on occupied port')),
          20_000
        );
        child!.once('exit', (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
      });
      expect(exitCode).not.toBe(0);
    } finally {
      if (child) await terminateProcessTree(child);
      await new Promise<void>((r) => busyServer.close(() => r()));
    }
  });

  test('[T2-F17-02] README.md explicitly discloses Testnet/local scope without claiming Mainnet custody @tier2', () => {
    const env = getEnvConfig();
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    expect(readme).toMatch(/testnet/i);
    expect(readme).not.toMatch(/audited\s+mainnet\s+custody|production\s+mainnet\s+ready/i);
  });

  test('[T2-F17-03] Documented startup runs cleanly when OPENAI_API_KEY, GEMINI_API_KEY, OLLAMA_BASE_URL are unset @tier2', async () => {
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

      const guardRes = await fetch(`${base}/api/guard/check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intent: 'Pay 1.00 USDC to approved weather API',
          payload: {
            x402Version: 2,
            resource: { description: 'Weather API invoice 1.00 USDC' },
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
      expect(guardRes.status).toBe(200);
    } finally {
      await terminateProcessTree(child);
    }
  });

  test('[T2-F17-04] CONTRIBUTING.md workspace paths and commands match existing repository directories and scripts @tier2', () => {
    const env = getEnvConfig();
    const contributing = readFileSync(requireArtifact(WORKSPACE_PATHS.CONTRIBUTING, env.workspaceRoot), 'utf8');
    for (const dirRel of ['contracts', 'ml', 'packages', 'apps/web', 'tests/e2e', 'scripts']) {
      expect(contributing).toContain(dirRel);
      expect(existsSync(resolve(env.workspaceRoot, dirRel)), `Missing dir ${dirRel}`).toBe(true);
    }
    expect(existsSync(resolve(env.workspaceRoot, 'scripts/start-local.mjs'))).toBe(true);
  });

  test('[T2-F17-05] Published ML metrics in README.md match ml/artifacts/benchmark_report.json @tier2', () => {
    const env = getEnvConfig();
    const report = JSON.parse(
      readFileSync(requireArtifact(WORKSPACE_PATHS.ML_BENCHMARK_JSON, env.workspaceRoot), 'utf8')
    ) as {
      artifact?: { size_mb?: number };
      metrics?: { accuracy?: number; macro_f1?: number };
    };
    const readme = readFileSync(requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot), 'utf8');
    const acc = report.metrics?.accuracy;
    const f1 = report.metrics?.macro_f1;
    expect(typeof acc).toBe('number');
    expect(typeof f1).toBe('number');

    const accPct = (acc! * 100).toFixed(1);
    const accDec = acc!.toFixed(2);
    const f1Pct = (f1! * 100).toFixed(1);
    const f1Dec = f1!.toFixed(2);
    expect(readme.includes(accPct) || readme.includes(accDec)).toBe(true);
    expect(readme.includes(f1Pct) || readme.includes(f1Dec)).toBe(true);
  });

  test('[T2-F17-06] scripts/start-local.mjs rejects invalid or out-of-range PORT/VETO_PORT cleanly @tier2', async () => {
    test.setTimeout(60_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);

    for (const badPort of ['0', '-1', '70000', 'not-a-port']) {
      const childEnv = scrubbedZeroSecretEnv({ PORT: badPort, VETO_PORT: badPort });
      const res = spawnSync(process.execPath, [scriptPath], {
        cwd: env.workspaceRoot,
        env: childEnv,
        encoding: 'utf8',
        timeout: 15_000,
        windowsHide: true,
      });
      expect(res.status, `Expected non-zero exit for invalid PORT=${badPort}`).not.toBe(0);
    }
  });

  test('[T2-F17-07] scripts/start-local.mjs boots with only PORT set and with only VETO_PORT set @tier2', async () => {
    test.setTimeout(120_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);

    for (const key of ['PORT', 'VETO_PORT'] as const) {
      const port = await getFreePort();
      const childEnv = scrubbedZeroSecretEnv({ HOSTNAME: '127.0.0.1' });
      delete childEnv.PORT;
      delete childEnv.VETO_PORT;
      childEnv[key] = String(port);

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
        await terminateProcessTree(child);
      }
    }
  });

  test('[T2-F17-08] scripts/start-local.mjs emits zero secret patterns in logs even with invalid optional BYOK keys @tier2', async () => {
    test.setTimeout(90_000);
    const env = getEnvConfig();
    const scriptPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    const port = await getFreePort();
    const child = spawn(process.execPath, [scriptPath], {
      cwd: env.workspaceRoot,
      env: scrubbedZeroSecretEnv({
        PORT: String(port),
        VETO_PORT: String(port),
        HOSTNAME: '127.0.0.1',
        OLLAMA_BASE_URL: 'http://127.0.0.1:1',
      }),
      stdio: 'pipe',
      windowsHide: true,
    });
    let logs = '';
    child.stdout?.on('data', (d: Buffer) => {
      logs += d.toString('utf8');
    });
    child.stderr?.on('data', (d: Buffer) => {
      logs += d.toString('utf8');
    });
    try {
      await waitForHttpReady(`http://127.0.0.1:${port}/`, child, 60_000);
      expect(scanTextForLeakedSecrets(logs)).toEqual([]);
    } finally {
      await terminateProcessTree(child);
    }
  });

  test('[T2-F17-09] README.md and CONTRIBUTING.md contain zero broken relative links and zero local absolute filesystem paths @tier2', () => {
    const env = getEnvConfig();
    for (const relDoc of [WORKSPACE_PATHS.README, WORKSPACE_PATHS.CONTRIBUTING]) {
      const content = readFileSync(requireArtifact(relDoc, env.workspaceRoot), 'utf8');
      expect(content).not.toMatch(/[A-Za-z]:\\(?:DATA|Users|home)\\/i);
      expect(content).not.toMatch(/\/(?:home|Users)\/[A-Za-z0-9._-]+\//);

      const linkRegex = /\[[^\]]+\]\(([^)#?\s]+)(?:#[^)]*)?\)/g;
      let match: RegExpExecArray | null;
      while ((match = linkRegex.exec(content)) !== null) {
        const target = match[1] ?? '';
        if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
        const resolved = resolve(env.workspaceRoot, target);
        expect(existsSync(resolved), `Broken relative link "${target}" in ${relDoc}`).toBe(true);
      }
    }
  });

  test('[T2-F17-10] README.md and CONTRIBUTING.md never require paid API keys or hardcode secret values @tier2', () => {
    const env = getEnvConfig();
    for (const relDoc of [WORKSPACE_PATHS.README, WORKSPACE_PATHS.CONTRIBUTING]) {
      const content = readFileSync(requireArtifact(relDoc, env.workspaceRoot), 'utf8');
      expect(scanTextForLeakedSecrets(content)).toEqual([]);
      expect(content).toMatch(/zero[- ]secret|no\s+api\s+keys?\s+required|optional/i);
    }
  });
});
