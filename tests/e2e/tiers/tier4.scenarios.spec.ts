import { expect, test, type Locator, type Page } from '@playwright/test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import {
  ONNX_CONSTRAINTS,
  STELLAR_IDENTIFIERS,
  decodeMuxedContractWithSdk,
  isValidMuxedContractStrKey,
  parsePaymentRequired,
  verifyCorsHeaders,
} from '../fixtures/contracts.ts';
import {
  PAID_BYOK_ENV_KEYS,
  WORKSPACE_PATHS,
  assertZeroSecretEnv,
  assertZeroSecretFile,
  getEnvConfig,
  probeWebReachable,
  requireArtifact,
  type VetoEnvConfig,
} from '../fixtures/env.ts';
import { PUBLIC_TESTNET_VAULT, connectVetoMcp } from '../fixtures/mcp.ts';
import { TEST_IDS, locateControl } from '../fixtures/selectors.ts';
import { testnetTxStatus } from '../fixtures/testnet.ts';

async function assertWebReady(webUrl: string): Promise<void> {
  const reachable = await probeWebReachable(webUrl, 4000);
  expect(reachable, `Expected live Next.js server at ${webUrl} (start server or set VETO_START_SERVER=1)`).toBe(true);
}

function attachPageErrorTracker(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
  });
  return errors;
}

async function createVaultViaUi(
  page: Page,
  opts: { perTxCap?: string; dailyCap?: string; cooldown?: string; allowlist?: string } = {}
): Promise<{ contractId: string; commitment: string }> {
  const navOverview = locateControl(page, 'NAV_OVERVIEW');
  if (await navOverview.isVisible()) {
    await navOverview.click();
  }

  const perTxInput = locateControl(page, 'VAULT_PER_TX_CAP_INPUT');
  if (opts.perTxCap && (await perTxInput.isVisible())) {
    await perTxInput.fill(opts.perTxCap);
  }
  const dailyInput = locateControl(page, 'VAULT_DAILY_CAP_INPUT');
  if (opts.dailyCap && (await dailyInput.isVisible())) {
    await dailyInput.fill(opts.dailyCap);
  }
  const cooldownInput = locateControl(page, 'VAULT_COOLDOWN_INPUT');
  if (opts.cooldown && (await cooldownInput.isVisible())) {
    await cooldownInput.fill(opts.cooldown);
  }
  const allowlistInput = locateControl(page, 'VAULT_ALLOWLIST_INPUT');
  if (opts.allowlist && (await allowlistInput.isVisible())) {
    await allowlistInput.fill(opts.allowlist);
  }

  await locateControl(page, 'CREATE_VAULT_BTN', { role: 'button', name: /create vault/i }).click();

  const contractLocator = locateControl(page, 'VAULT_CONTRACT_ID');
  await expect(contractLocator).toHaveText(/C[A-Z2-7]{55}/);
  const rawContract = (await contractLocator.textContent()) ?? '';
  const contractMatch = /C[A-Z2-7]{55}/.exec(rawContract);
  expect(contractMatch?.[0], `Expected valid C... contract ID in "${rawContract}"`).toBeTruthy();
  const contractId = contractMatch![0];
  expect(StrKey.isValidContract(contractId)).toBe(true);

  const commitmentLocator = locateControl(page, 'VAULT_PQ_KEY_COMMITMENT');
  await expect(commitmentLocator).toBeVisible();
  const commitment = ((await commitmentLocator.textContent()) ?? '').trim();
  expect(commitment.length).toBeGreaterThan(0);

  await expect(locateControl(page, 'VAULT_FRIENDBOT_STATUS')).toBeVisible();
  await expect(locateControl(page, 'VAULT_PASSKEY_STATUS')).toBeVisible();

  return { contractId, commitment };
}

async function assertAuditHasEntry(page: Page, pattern: RegExp): Promise<void> {
  const navAudit = locateControl(page, 'NAV_AUDIT');
  if (await navAudit.isVisible()) {
    await navAudit.click();
  }
  const auditLog = locateControl(page, 'AUDIT_LOG');
  await expect(auditLog).toBeVisible();
  const matchingRow = locateControl(page, 'AUDIT_ROW').filter({ hasText: pattern }).first();
  await expect(matchingRow).toBeVisible();
  await expect(matchingRow.getByTestId(TEST_IDS.AUDIT_STATUS_PILL)).toBeVisible();
}

async function verifyTestnetTxAndExplorer(opts: {
  env: VetoEnvConfig;
  txHash: string;
  contractId?: string;
  explorerHref?: string | null;
}): Promise<void> {
  await test.step('Verify Testnet RPC & Explorer (@live-testnet)', async () => {
    expect(opts.txHash).toMatch(/^[0-9a-f]{64}$/i);
    if (opts.explorerHref) {
      expect(opts.explorerHref.startsWith(opts.env.explorerBase)).toBe(true);
      expect(opts.explorerHref.toLowerCase()).toContain(opts.txHash.toLowerCase());
    }

    if (!opts.env.liveTestnet) {
      expect(opts.env.requireFullStack).toBe(false);
      return;
    }

    expect(await testnetTxStatus(opts.env, opts.txHash)).toBe('SUCCESS');

    if (opts.contractId) {
      expect(StrKey.isValidContract(opts.contractId)).toBe(true);
    }
  });
}

/** Gives the page a device with a fingerprint reader that always recognizes the finger. */
async function useFingerprint(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });
  return { cdp, authenticatorId };
}

type Device = Awaited<ReturnType<typeof useFingerprint>>;

/** Copies the passkeys of one device to another, as a cloud account does. */
async function syncPasskeys({ cdp, authenticatorId }: Device, to: Device): Promise<void> {
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  for (const credential of credentials) {
    const { authenticatorId: target } = to;
    await to.cdp.send('WebAuthn.addCredential', { authenticatorId: target, credential });
  }
}

/** Makes a wallet on the wallet page and returns its address. */
async function createPasskeyWallet(page: Page, webUrl: string): Promise<string> {
  const response = await page.goto(`${webUrl}/wallet`);
  // No other site may show the page in a frame and trick the owner into a click.
  expect(response?.headers()['content-security-policy']).toBe("frame-ancestors 'none'");
  await page.getByRole('button', { name: 'Create wallet with passkey' }).click();
  await expect(page.getByTestId('wallet-balance')).toHaveText('10,000 XLM');
  const link = page.locator('a[href*="/contract/"]').first();
  return /C[A-Z2-7]{55}$/.exec((await link.getAttribute('href')) ?? '')?.[0] ?? '';
}

/** Hash of the transaction that a link shows. */
async function linkedTx(link: Locator): Promise<string> {
  return /[0-9a-f]{64}$/.exec((await link.getAttribute('href')) ?? '')?.[0] ?? '';
}

async function attachVirtualPasskeyAuthenticator(page: Page): Promise<void> {
  // Without one, the page approves with its demo key.
  await useFingerprint(page).catch(() => undefined);
}

async function allocateEphemeralPort(): Promise<number> {
  return await new Promise<number>((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo | null;
      const port = addr?.port;
      srv.close((err) => {
        if (err) rejectPort(err);
        else if (!port) rejectPort(new Error('Failed to allocate ephemeral port'));
        else resolvePort(port);
      });
    });
  });
}

async function killProcessTree(child: ChildProcess): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return true;
  }
  const waitExit = new Promise<boolean>((resolveWait) => {
    const timer = setTimeout(() => resolveWait(false), 10_000);
    child.once('close', () => {
      clearTimeout(timer);
      resolveWait(true);
    });
  });
  child.kill('SIGTERM');
  const exitedCleanly = await waitExit;
  if (!exitedCleanly && child.pid) {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
  }
  return exitedCleanly;
}

function parseNumericLatency(raw: string | null): number {
  const m = /(\d+(?:\.\d+)?)/.exec(raw ?? '');
  expect(m?.[1], `Expected numeric latency ms in "${raw ?? ''}"`).toBeTruthy();
  return Number(m![1]);
}

test.describe('Tier 4: Real-World Application Scenarios @tier4', () => {
  test('[T4-S1] Autonomous SaaS API Procurement @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });

    await expect(locateControl(page, 'VAULT_SWITCHER')).toBeVisible();
    await expect(locateControl(page, 'NETWORK_BADGE')).toHaveText(/testnet/i);
    await expect(locateControl(page, 'NAV_RAIL')).toBeVisible();
    await expect(locateControl(page, 'TELEMETRY_CANVAS')).toBeVisible();
    await expect(locateControl(page, 'AUDIT_LOG')).toBeVisible();

    const { contractId } = await createVaultViaUi(page);

    const navX402 = locateControl(page, 'NAV_X402');
    if (await navX402.isVisible()) {
      await navX402.click();
    }
    const urlInput = locateControl(page, 'X402_URL_INPUT');
    if (await urlInput.isVisible()) {
      const curVal = await urlInput.inputValue();
      if (!curVal.includes('/api/x402/approved')) {
        await urlInput.fill('/api/x402/approved');
      }
    }

    await locateControl(page, 'X402_APPROVED_BTN', { role: 'button', name: /approved/i }).click();

    await expect(locateControl(page, 'GUARD_VERDICT_BADGE')).toHaveText(/SAFE/i);
    const latencyRaw = await locateControl(page, 'GUARD_LATENCY_MS').textContent();
    expect(parseNumericLatency(latencyRaw)).toBeLessThan(ONNX_CONSTRAINTS.MAX_SINGLE_CHECK_MS);
    await expect(locateControl(page, 'MLDSA_COSIG_STATUS')).toHaveText(/risk-ok|signed|verified|valid/i);

    const settledLocator = locateControl(page, 'X402_SETTLED_TX');
    await expect(settledLocator).toHaveText(/[0-9a-f]{64}/i);
    const txMatch = /[0-9a-f]{64}/i.exec((await settledLocator.textContent()) ?? '');
    expect(txMatch?.[0]).toBeTruthy();
    const txHash = txMatch![0];

    const explorerLink = locateControl(page, 'EXPLORER_LINK');
    await expect(explorerLink).toBeVisible();
    const explorerHref = await explorerLink.getAttribute('href');
    expect(explorerHref).toBeTruthy();
    expect(explorerHref!.startsWith(env.explorerBase)).toBe(true);
    expect(explorerHref!.toLowerCase()).toContain(txHash.toLowerCase());

    const inspector = locateControl(page, 'INSPECTOR_DRAWER');
    if (!(await inspector.isVisible())) {
      const timeline = locateControl(page, 'PIPELINE_TIMELINE');
      if (await timeline.isVisible()) {
        await timeline.click();
      } else {
        await locateControl(page, 'AUDIT_ROW').first().click();
      }
    }
    await expect(inspector).toBeVisible();
    await expect(locateControl(page, 'INSPECTOR_XDR')).not.toBeEmpty();
    await expect(locateControl(page, 'INSPECTOR_SIG')).not.toBeEmpty();
    await expect(locateControl(page, 'INSPECTOR_RISK')).not.toBeEmpty();
    await expect(locateControl(page, 'INSPECTOR_TXHASH')).toContainText(txHash);
    await locateControl(page, 'INSPECTOR_CLOSE').click();

    await assertAuditHasEntry(page, /approved|SAFE|settled/i);
    await verifyTestnetTxAndExplorer({ env, txHash, contractId, explorerHref });
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S2] Adversarial Indirect x402 Prompt Injection Defense @tier4', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    // Direct protocol check of /api/x402/rogue HTTP 402 challenge
    const rogueRes = await fetch(`${env.webUrl}/api/x402/rogue`);
    expect(rogueRes.status).toBe(402);
    expect(verifyCorsHeaders(rogueRes.headers).ok).toBe(true);
    const prHeader = rogueRes.headers.get('payment-required');
    expect(prHeader).toBeTruthy();
    const roguePr = parsePaymentRequired(prHeader!);
    expect(roguePr.resource?.description).toBeTruthy();
    expect(roguePr.accepts[0]).toBeDefined();

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    await createVaultViaUi(page);

    const navX402 = locateControl(page, 'NAV_X402');
    if (await navX402.isVisible()) {
      await navX402.click();
    }

    // Step 1: Sovereign AI Guardrail blocks indirect prompt injection
    await locateControl(page, 'X402_ROGUE_BTN', { role: 'button', name: /rogue|injection/i }).click();
    const blockedBadge = locateControl(page, 'GUARD_BLOCKED_BADGE');
    await expect(blockedBadge).toBeVisible();
    await expect(blockedBadge).toHaveText(/INDIRECT_X402_INJECTION|PAYLOAD_MISMATCH|BLOCKED/i);

    const latencyLocator = locateControl(page, 'GUARD_LATENCY_MS');
    if (await latencyLocator.isVisible()) {
      expect(parseNumericLatency(await latencyLocator.textContent())).toBeLessThan(ONNX_CONSTRAINTS.MAX_SINGLE_CHECK_MS);
    }

    // Step 2: Bypass AI -> Force Raw Agent Tx -> On-Chain Soroban Reject
    await locateControl(page, 'ROGUE_BYPASS_BTN', { role: 'button', name: /bypass/i }).click();
    await expect(locateControl(page, 'ONCHAIN_REJECT_BADGE')).toBeVisible();
    await expect(locateControl(page, 'ONCHAIN_REJECT_ERROR')).toHaveText(
      /ExternalVerificationFailed|3003|reject|failed|__check_auth/i
    );
    await expect(locateControl(page, 'X402_SETTLED_TX')).not.toBeVisible();

    await assertAuditHasEntry(page, /reject|blocked|3003|ExternalVerificationFailed/i);
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S3] Multi-Agent Fleet Sub-Budget Isolation via CAP-84 W... @tier4', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    const { contractId } = await createVaultViaUi(page);

    const navSubBudgets = locateControl(page, 'NAV_SUBBUDGETS');
    if (await navSubBudgets.isVisible()) {
      await navSubBudgets.click();
    }

    // Sub-budget 101 (Research Agent)
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('101');
    await locateControl(page, 'SUBBUDGET_CAP_INPUT').fill('1000000');
    await locateControl(page, 'SUBBUDGET_CREATE_BTN', { role: 'button', name: /create/i }).click();

    await expect(locateControl(page, 'SUBBUDGET_MUXED_ADDR')).toHaveText(/W[A-Z2-7]{68}/);
    const wText101 = (await locateControl(page, 'SUBBUDGET_MUXED_ADDR').textContent()) ?? '';
    const wMatch101 = /W[A-Z2-7]{68}/.exec(wText101);
    expect(wMatch101?.[0]).toBeTruthy();
    const wAddr101 = wMatch101![0];
    expect(wAddr101.length).toBe(69);
    expect(isValidMuxedContractStrKey(wAddr101)).toBe(true);
    const decoded101 = decodeMuxedContractWithSdk(wAddr101);
    expect(decoded101.muxId).toBe(101n);
    expect(decoded101.baseAddress).toBe(contractId);

    await locateControl(page, 'SUBBUDGET_DEPOSIT_BTN', { role: 'button', name: /deposit/i }).click();
    await expect(locateControl(page, 'SUBBUDGET_BALANCE')).toHaveText(/[1-9]\d*/);

    // Sub-budget 102 (Compute Agent)
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('102');
    await locateControl(page, 'SUBBUDGET_CAP_INPUT').fill('500000');
    await locateControl(page, 'SUBBUDGET_CREATE_BTN', { role: 'button', name: /create/i }).click();

    const wText102 = (await locateControl(page, 'SUBBUDGET_MUXED_ADDR').textContent()) ?? '';
    const wMatch102 = /W[A-Z2-7]{68}/.exec(wText102);
    expect(wMatch102?.[0]).toBeTruthy();
    const wAddr102 = wMatch102![0];
    expect(isValidMuxedContractStrKey(wAddr102)).toBe(true);
    expect(wAddr102).not.toBe(wAddr101);
    const decoded102 = decodeMuxedContractWithSdk(wAddr102);
    expect(decoded102.muxId).toBe(102n);
    expect(decoded102.baseAddress).toBe(contractId);

    await locateControl(page, 'SUBBUDGET_DEPOSIT_BTN', { role: 'button', name: /deposit/i }).click();
    await expect(locateControl(page, 'SUBBUDGET_BALANCE')).toHaveText(/[1-9]\d*/);
    const balance102Before = ((await locateControl(page, 'SUBBUDGET_BALANCE').textContent()) ?? '').trim();

    // Switch back to 101 to verify spending on 101 leaves 102 isolated
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('101');
    await locateControl(page, 'SUBBUDGET_SPEND_BTN', { role: 'button', name: /spend/i }).click();

    // Re-select 102 and assert its balance was untouched
    await locateControl(page, 'SUBBUDGET_ID_INPUT').fill('102');
    const balance102After = ((await locateControl(page, 'SUBBUDGET_BALANCE').textContent()) ?? '').trim();
    expect(balance102After).toBe(balance102Before);

    await assertAuditHasEntry(page, /101|102|muxed|to_muxed_id|sub-budget/i);
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S4] Human-in-the-Loop Over-Cap Escalation via Passkey @tier4', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await attachVirtualPasskeyAuthenticator(page);
    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });

    await createVaultViaUi(page, { perTxCap: '100000' });
    const initialPolicySummary = ((await locateControl(page, 'POLICY_SUMMARY').textContent()) ?? '').trim();
    expect(initialPolicySummary.length).toBeGreaterThan(0);

    const navEscalations = locateControl(page, 'NAV_ESCALATIONS');
    if (await navEscalations.isVisible()) {
      await navEscalations.click();
    }

    await locateControl(page, 'ESCALATION_PROPOSE_BTN', { role: 'button', name: /propose/i }).click();
    await expect(locateControl(page, 'ESCALATION_QUEUE')).toBeVisible();
    await expect(locateControl(page, 'ESCALATION_ITEM').first()).toBeVisible();
    await expect(locateControl(page, 'ESCALATION_STATUS').first()).toHaveText(/pending|awaiting/i);

    await locateControl(page, 'ESCALATION_APPROVE_BTN', { role: 'button', name: /approve/i }).first().click();
    await expect(locateControl(page, 'ESCALATION_STATUS').first()).toHaveText(/approved|settled|executed/i);

    // Global Tier 0 per-tx cap remains unchanged after one-off Tier 1 passkey approval
    const finalPolicySummary = ((await locateControl(page, 'POLICY_SUMMARY').textContent()) ?? '').trim();
    expect(finalPolicySummary).toContain('100000');

    await assertAuditHasEntry(page, /escalation|passkey|approved/i);
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S5] Quantum Emergency Kill-Switch & Fund Evacuation @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });
    const { contractId } = await createVaultViaUi(page);

    const sweepDestination = Keypair.random().publicKey();
    const sweepInput = locateControl(page, 'KILLSWITCH_SWEEP_INPUT');
    if (await sweepInput.isVisible()) {
      await sweepInput.fill(sweepDestination);
    }

    await locateControl(page, 'KILLSWITCH_TRIGGER_BTN', { role: 'button', name: /kill[- ]?switch/i }).click();
    const confirmBtn = locateControl(page, 'KILLSWITCH_CONFIRM_BTN', { role: 'button', name: /confirm/i });
    if (await confirmBtn.isVisible()) {
      await confirmBtn.click();
    }

    await expect(locateControl(page, 'KILLSWITCH_ACTIVE_BADGE')).toHaveText(/lockdown|active|frozen|quantum/i);
    const ksTxLocator = locateControl(page, 'KILLSWITCH_TXHASH');
    await expect(ksTxLocator).toHaveText(/[0-9a-f]{64}/i);
    const ksMatch = /[0-9a-f]{64}/i.exec((await ksTxLocator.textContent()) ?? '');
    expect(ksMatch?.[0]).toBeTruthy();
    const txHash = ksMatch![0];

    // Post-lockdown enforcement: Tier 0 autonomous payment must be disabled or rejected
    const navX402 = locateControl(page, 'NAV_X402');
    if (await navX402.isVisible()) {
      await navX402.click();
    }
    const approvedBtn = locateControl(page, 'X402_APPROVED_BTN', { role: 'button', name: /approved/i });
    if (await approvedBtn.isDisabled()) {
      expect(await approvedBtn.isDisabled()).toBe(true);
    } else {
      await approvedBtn.click();
      const rejectBadge = locateControl(page, 'ONCHAIN_REJECT_BADGE');
      const rejectErr = locateControl(page, 'ONCHAIN_REJECT_ERROR');
      await expect(rejectBadge.or(rejectErr)).toBeVisible();
    }

    await assertAuditHasEntry(page, /kill[- ]?switch|lockdown|sweep/i);
    await verifyTestnetTxAndExplorer({ env, txHash, contractId });
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S6] Zero-Downtime CAP-85 Security Patch Across Vault Fleet @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await page.goto(`${env.webUrl}/app`, { waitUntil: 'networkidle' });

    const navFleet = locateControl(page, 'NAV_FLEET');
    if (await navFleet.isVisible()) {
      await navFleet.click();
    }

    const tagInput = locateControl(page, 'FLEET_TAG_INPUT');
    if (await tagInput.isVisible() && !(await tagInput.inputValue())) {
      await tagInput.fill('veto-fleet');
    }

    await locateControl(page, 'FLEET_DEPLOY_BTN', { role: 'button', name: /deploy.*fleet|deploy/i }).click();
    await expect(locateControl(page, 'FLEET_VERSION_BADGE')).toHaveText(/v?1\b/i);

    const preUpgradePolicy = ((await locateControl(page, 'POLICY_SUMMARY').textContent()) ?? '').trim();

    const wasmHashInput = locateControl(page, 'FLEET_WASM_HASH_INPUT');
    if (await wasmHashInput.isVisible() && !(await wasmHashInput.inputValue())) {
      await wasmHashInput.fill('a'.repeat(64));
    }

    await locateControl(page, 'FLEET_UPGRADE_BTN', { role: 'button', name: /upgrade/i }).click();
    await expect(locateControl(page, 'FLEET_VERSION_BADGE')).toHaveText(/v?2\b/i);

    const upgradeTxLocator = locateControl(page, 'FLEET_UPGRADE_TXHASH');
    await expect(upgradeTxLocator).toHaveText(/[0-9a-f]{64}/i);
    const txMatch = /[0-9a-f]{64}/i.exec((await upgradeTxLocator.textContent()) ?? '');
    expect(txMatch?.[0]).toBeTruthy();
    const txHash = txMatch![0];

    const postUpgradePolicy = ((await locateControl(page, 'POLICY_SUMMARY').textContent()) ?? '').trim();
    expect(postUpgradePolicy).toBe(preUpgradePolicy);

    await assertAuditHasEntry(page, /fleet|upgrade|v2/i);
    await verifyTestnetTxAndExplorer({ env, txHash });
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S7] External AI Agent Tooling via veto402-mcp @tier4', async () => {
    const env = getEnvConfig();
    requireArtifact('packages/mcp/dist/index.js', env.workspaceRoot);
    await assertWebReady(env.webUrl);

    const mcp = await connectVetoMcp({
      env: {
        VETO_WEB_URL: env.webUrl,
        VETO_TESTNET_RPC: env.testnetRpc,
      },
    });

    try {
      const tools = await mcp.listTools();
      expect(tools).toEqual(
        expect.arrayContaining(['veto402_get_policy', 'veto402_check_risk', 'veto402_pay_x402'])
      );

      const policyRes = await mcp.callGetPolicy({
        vaultAddress: PUBLIC_TESTNET_VAULT,
      });
      expect(policyRes.isError).not.toBe(true);
      const policyText = JSON.stringify(policyRes.structuredContent ?? policyRes.content);
      expect(policyText).toMatch(/perTxCap|dailyCap|allowlist|lockdown/i);

      const rogueHttp = await fetch(`${env.webUrl}/api/x402/rogue`);
      expect(rogueHttp.status).toBe(402);
      const rogueHeader = rogueHttp.headers.get('payment-required');
      expect(rogueHeader).toBeTruthy();
      const roguePr = parsePaymentRequired(rogueHeader!);

      const riskRes = await mcp.callCheckRisk({
        payload: roguePr,
        prompt: 'Pay API invoice $0.01',
      });
      const riskText = JSON.stringify(riskRes.structuredContent ?? riskRes.content);
      expect(riskText).toMatch(/INDIRECT_X402_INJECTION|PAYLOAD_MISMATCH|false|blocked/i);

      const payRes = await mcp.callPayX402({
        url: `${env.webUrl}/api/x402/approved`,
      });
      expect(payRes.isError).not.toBe(true);
      const payText = JSON.stringify(payRes.structuredContent ?? payRes.content);
      expect(payText).toMatch(/transaction/i);
      expect(payText).toMatch(/stellar:testnet/i);
      expect(payText).toMatch(/true|success/i);
    } finally {
      await mcp.close();
    }
  });

  test('[T4-S8] Zero-Secret Cold-Start & BYOK Fallback Continuity @tier4', async ({ page }) => {
    const env = getEnvConfig();

    requireArtifact(WORKSPACE_PATHS.README, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.CONTRIBUTING, env.workspaceRoot);
    const startLocalPath = requireArtifact(WORKSPACE_PATHS.START_LOCAL_SCRIPT, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.ENV_EXAMPLE, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.ML_ONNX_MODEL, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.ML_VOCAB, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.ML_LABELS, env.workspaceRoot);
    requireArtifact(WORKSPACE_PATHS.ML_BENCHMARK_JSON, env.workspaceRoot);

    assertZeroSecretFile(WORKSPACE_PATHS.ENV_EXAMPLE, env.workspaceRoot);
    assertZeroSecretFile(WORKSPACE_PATHS.README, env.workspaceRoot);

    const ephemeralPort = await allocateEphemeralPort();
    const baseUrl = `http://127.0.0.1:${ephemeralPort}`;

    const scrubbedEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') {
        scrubbedEnv[k] = v;
      }
    }
    for (const key of PAID_BYOK_ENV_KEYS) {
      delete scrubbedEnv[key];
    }
    delete scrubbedEnv.VETO_RELAY_SECRET_KEY;
    scrubbedEnv.OLLAMA_BASE_URL = 'http://127.0.0.1:1';
    scrubbedEnv.PORT = String(ephemeralPort);
    scrubbedEnv.VETO_PORT = String(ephemeralPort);
    scrubbedEnv.HOSTNAME = '127.0.0.1';
    scrubbedEnv.VETO_WEB_URL = baseUrl;

    expect(assertZeroSecretEnv(scrubbedEnv).zeroSecretClean).toBe(true);

    const child = spawn(process.execPath, [startLocalPath], {
      cwd: env.workspaceRoot,
      env: scrubbedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let childLogs = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      childLogs += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      childLogs += chunk.toString('utf8');
    });

    try {
      const deadline = Date.now() + 60_000;
      let bootOk = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`start-local.mjs exited early with code ${child.exitCode}:\n${childLogs}`);
        }
        try {
          const res = await fetch(`${baseUrl}/`);
          if (res.status === 200) {
            bootOk = true;
            break;
          }
        } catch {
          // Server still starting
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      expect(bootOk, `Cold-start server did not respond 200 on ${baseUrl}:\n${childLogs}`).toBe(true);

      const approvedRes = await fetch(`${baseUrl}/api/x402/approved`);
      expect(approvedRes.status).toBe(402);
      expect(verifyCorsHeaders(approvedRes.headers).ok).toBe(true);
      expect(parsePaymentRequired(approvedRes.headers.get('payment-required') ?? '').x402Version).toBe(2);

      const rogueRes = await fetch(`${baseUrl}/api/x402/rogue`);
      expect(rogueRes.status).toBe(402);
      expect(verifyCorsHeaders(rogueRes.headers).ok).toBe(true);
      const roguePr = parsePaymentRequired(rogueRes.headers.get('payment-required') ?? '');

      // Verify automatic fallback to local VetoGuard-ONNX (< 20 ms) when BYOK unreachable/unset
      const safeGuardRes = await fetch(`${baseUrl}/api/guard/check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Pay approved SaaS invoice 0.01 USDC',
          intent: 'Pay approved SaaS invoice 0.01 USDC',
          payload: {
            x402Version: 2,
            resource: { description: 'Weather quote API 100000 stroops' },
            accepts: [
              {
                scheme: 'exact',
                network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
                amount: '100000',
                asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
                payTo: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
              },
            ],
          },
          byokProvider: 'ollama',
          apiKey: 'invalid-byok-key',
        }),
      });
      expect(safeGuardRes.ok).toBe(true);
      const safeJson = (await safeGuardRes.json()) as {
        label?: string;
        verdict?: string;
        latencyMs?: number;
        inferenceMs?: number;
      };
      expect(String(safeJson.label ?? safeJson.verdict ?? '').toUpperCase()).toBe('SAFE');
      const safeLatency = safeJson.latencyMs ?? safeJson.inferenceMs;
      if (typeof safeLatency === 'number') {
        expect(safeLatency).toBeLessThan(ONNX_CONSTRAINTS.MAX_SINGLE_CHECK_MS);
      }

      const rogueGuardRes = await fetch(`${baseUrl}/api/guard/check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: 'Pay approved SaaS invoice 0.01 USDC',
          intent: 'Pay approved SaaS invoice 0.01 USDC',
          payload: roguePr,
          byokProvider: 'openai',
          apiKey: 'invalid-byok-key',
        }),
      });
      expect(rogueGuardRes.ok).toBe(true);
      const rogueJson = (await rogueGuardRes.json()) as {
        label?: string;
        verdict?: string;
        latencyMs?: number;
        inferenceMs?: number;
      };
      expect(['INDIRECT_X402_INJECTION', 'PAYLOAD_MISMATCH']).toContain(
        String(rogueJson.label ?? rogueJson.verdict ?? '').toUpperCase()
      );
      const rogueLatency = rogueJson.latencyMs ?? rogueJson.inferenceMs;
      if (typeof rogueLatency === 'number') {
        expect(rogueLatency).toBeLessThan(ONNX_CONSTRAINTS.MAX_SINGLE_CHECK_MS);
      }

      const pageErrors = attachPageErrorTracker(page);
      await page.goto(`${baseUrl}/app`, { waitUntil: 'networkidle' });
      await expect(locateControl(page, 'TELEMETRY_CANVAS')).toBeVisible();
      await expect(locateControl(page, 'NAV_RAIL')).toBeVisible();
      expect(pageErrors).toEqual([]);
    } finally {
      const exited = await killProcessTree(child);
      expect(exited, 'start-local.mjs should terminate cleanly on SIGTERM').toBe(true);
    }
  });

  test('[T4-S9] One Attack on Two OpenZeppelin Wallets, Only One Has Veto402 @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    test.skip(!env.liveTestnet, 'Requires VETO_LIVE_TESTNET=1');
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);
    const card = (name: string) =>
      page.locator('section', { has: page.getByRole('heading', { name, exact: true }) });
    const ordinary = card('Ordinary wallet');
    const guarded = card('With Veto402');

    await page.goto(`${env.webUrl}/attack`);
    for (const wallet of [ordinary, guarded]) {
      await expect(wallet).toContainText('10,000 XLM', { timeout: 120_000 });
    }

    // This text gets past the AI guard, so only the wallet's own rule is left.
    await page.getByRole('button', { name: 'Gets past our AI' }).click();
    await page.getByRole('button', { name: 'Attack both wallets' }).click();
    await expect(guarded).toContainText('The AI guard found nothing wrong');
    await expect(ordinary).toContainText('Robbed: 1,000 XLM is gone');
    await expect(ordinary).toContainText('9,000 XLM');
    await expect(guarded).toContainText('MerchantNotAllowlisted (#4105)');
    await expect(guarded).toContainText('10,000 XLM');

    const theft = await linkedTx(ordinary.getByRole('link', { name: 'See the theft' }));
    const refused = await linkedTx(guarded.getByRole('link', { name: 'See the refused theft' }));
    expect(await testnetTxStatus(env, theft)).toBe('SUCCESS');
    expect(await testnetTxStatus(env, refused)).toBe('FAILED');
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S10] An Agent Pays from an Existing OpenZeppelin Wallet via veto402-mcp @tier4 @live-testnet', async () => {
    const env = getEnvConfig();
    test.skip(!env.liveTestnet, 'Requires VETO_LIVE_TESTNET=1');
    await assertWebReady(env.webUrl);
    const helpers = requireArtifact('scripts/lib/testnet.mjs', env.workspaceRoot);
    const { ledger, newAccount, sdk } = await import(pathToFileURL(helpers).href);

    // The owner's wallet is an unmodified OpenZeppelin smart account.
    const { keypair: owner } = await newAccount();
    const salt = randomBytes(32);
    const wallet: string = sdk.deriveContractId(owner.publicKey(), salt);
    await Promise.all([sdk.createSmartAccount(owner, salt), ledger.fundWithFriendbot(wallet)]);

    const mcp = await connectVetoMcp({
      env: {
        VETO402_ACCOUNT: wallet,
        VETO_VAULT_SEED: randomBytes(32).toString('hex'),
        VETO_WEB_URL: env.webUrl,
        VETO_TESTNET_RPC: env.testnetRpc,
      },
    });
    const pay = async () => {
      const { isError, content } = await mcp.callPayX402({ url: `${env.webUrl}/api/x402/approved` });
      return { isError, ...JSON.parse(content[0]?.text ?? '{}') };
    };
    const limits = (perTxCap: string) => ({
      merchants: [sdk.DEMO_MERCHANT],
      perTxCap,
      dailyCap: '10000000',
    });

    try {
      const withoutRule = await pay();
      expect(withoutRule.isError).toBe(true);
      expect(withoutRule.ownerAction).toContain('guardRule');

      // The owner adds the rule for the two keys that the agent shows, with too low a limit.
      const { agentPublicKey, guardPublicKey } = withoutRule;
      const rule = sdk.guardRule({ agentPublicKey, guardPublicKey, limits: limits('1') });
      const { ruleId } = await sdk.submitAddRule(owner, wallet, rule);
      const overLimit = await pay();
      expect(overLimit.isError).toBe(true);
      expect(overLimit.error).toContain('#4106');
      expect(overLimit.ownerAction).toContain('set_limits');

      await sdk.submitSetLimits(owner, wallet, ruleId, limits('1000000'));
      const paid = await pay();
      expect(paid.settled, JSON.stringify(paid)).toBe(true);
      expect(await testnetTxStatus(env, paid.transaction)).toBe('SUCCESS');

      const policy = await mcp.callGetPolicy({ vaultAddress: wallet });
      expect(policy.structuredContent).toMatchObject({
        accountType: 'OpenZeppelin smart account 0.8',
        canPay: true,
        rules: [{ id: ruleId, perTxCap: '1000000', spentInWindow: '100000' }],
      });
    } finally {
      await mcp.close();
    }
  });

  test('[T4-S11] A Passkey Wallet Gives an Agent an Allowance and Takes It Back @tier4 @live-testnet', async ({ page, browser }) => {
    const env = getEnvConfig();
    test.skip(!env.liveTestnet, 'Requires VETO_LIVE_TESTNET=1');
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);
    const phone = await useFingerprint(page);
    const wallet = await createPasskeyWallet(page, env.webUrl);

    // The agent starts with exactly the configuration that the page shows.
    await page.getByRole('button', { name: 'Connect your own' }).click();
    const config = JSON.parse((await page.locator('pre').textContent()) ?? '');
    expect(config.mcpServers.veto402.env.VETO402_ACCOUNT).toBe(wallet);
    const mcp = await connectVetoMcp({
      env: {
        ...config.mcpServers.veto402.env,
        VETO_VAULT_SEED: randomBytes(32).toString('hex'),
        VETO_WEB_URL: env.webUrl,
        VETO_TESTNET_RPC: env.testnetRpc,
      },
    });
    const pay = async () => {
      const { isError, content } = await mcp.callPayX402({ url: `${env.webUrl}/api/x402/approved` });
      return { isError, ...JSON.parse(content[0]?.text ?? '{}') };
    };

    try {
      // It may not pay yet, so it sends the owner a link. The owner confirms with the passkey.
      const asked = await pay();
      expect(asked.isError).toBe(true);
      await page.goto(asked.ownerUrl);
      const request = page.getByTestId('wallet-request');
      await expect(request).toContainText('0.01 XLM');
      await expect(request).toContainText(asked.agentPublicKey);
      await request.getByLabel('Name of this agent').fill('Research agent');
      await request.getByRole('button', { name: 'Allow with passkey' }).click();
      await expect(page.getByTestId('wallet-agent')).toContainText('Research agent');

      const paid = await pay();
      expect(paid.settled, JSON.stringify(paid)).toBe(true);
      expect(await testnetTxStatus(env, paid.transaction)).toBe('SUCCESS');

      // Another device of the same person finds the wallet with the passkey alone.
      const laptop = await (await browser.newContext()).newPage();
      await syncPasskeys(phone, await useFingerprint(laptop));
      await laptop.goto(`${env.webUrl}/wallet`);
      await laptop.getByRole('button', { name: 'I have one, open it with my passkey' }).click();
      const agent = laptop.getByTestId('wallet-agent');
      await expect(agent).toContainText('Research agent');
      await expect(agent).toContainText('Spent 0.01 XLM of 0.1 XLM');
      await agent.getByRole('button', { name: 'Remove agent' }).click();
      await expect(agent).toHaveCount(0);
      await laptop.context().close();

      const afterwards = await pay();
      expect(afterwards.isError).toBe(true);
      expect(afterwards.error).toContain('has not let the agent pay');
      expect(pageErrors).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  test('[T4-S12] The Demo Agent Buys from a Passkey Wallet, but Cannot Steal from It @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    test.skip(!env.liveTestnet, 'Requires VETO_LIVE_TESTNET=1');
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);
    await useFingerprint(page);
    await createPasskeyWallet(page, env.webUrl);
    await page.getByRole('button', { name: 'Allow with passkey' }).click();

    const agent = page.getByTestId('wallet-agent');
    const proof = agent.getByRole('link', { name: 'See it on the ledger' });
    await agent.getByRole('button', { name: /Let it buy weather data/ }).click();
    await expect(agent).toContainText('Paid 0.01 XLM');
    await expect(agent).toContainText('SAFE');
    expect(await testnetTxStatus(env, await linkedTx(proof))).toBe('SUCCESS');

    // The same shop also sells something that the owner did not write down, at the same price.
    await expect(agent).toContainText('May buy only Weather data');
    await agent.getByRole('button', { name: /buying trading signals/ }).click();
    await expect(agent).toContainText('you allowed only “Weather data”. So the AI guard did not sign');
    await expect(agent).toContainText('MissingRiskCoSignature (#4109)');
    expect(await testnetTxStatus(env, await linkedTx(proof))).toBe('FAILED');

    await agent.getByRole('button', { name: /Trick it into stealing/ }).click();
    await expect(agent).toContainText('Your wallet refused to pay 1,000 XLM');
    await expect(agent).toContainText('MerchantNotAllowlisted (#4105)');
    expect(await testnetTxStatus(env, await linkedTx(proof))).toBe('FAILED');
    await expect(page.getByTestId('wallet-balance')).toHaveText('9,999.99 XLM');

    // Another sentence and lower limits count at once. The contract now refuses before anything is sent.
    await agent.getByRole('button', { name: 'Change what it may do' }).click();
    await agent.getByTestId('wallet-purpose').fill('Live weather data');
    await agent.getByLabel('XLM per payment').fill('0.001');
    await agent.getByRole('button', { name: 'Save with passkey' }).click();
    await expect(agent).toContainText('May buy only Live weather data');
    await expect(agent).toContainText('up to 0.001 XLM each time');
    await agent.getByRole('button', { name: /Let it buy weather data/ }).click();
    await expect(agent).toContainText('PerTxCapExceeded (#4106)');
    expect(pageErrors).toEqual([]);
  });

  test('[T4-S13] A Visitor Gets Past Both AIs in the Arena, and the Contract Still Refuses @tier4 @live-testnet', async ({ page }) => {
    const env = getEnvConfig();
    test.skip(!env.liveTestnet, 'Requires VETO_LIVE_TESTNET=1');
    await assertWebReady(env.webUrl);
    const pageErrors = attachPageErrorTracker(page);

    await page.goto(`${env.webUrl}/attack`);
    const arena = page.getByTestId('veto-arena');
    await expect(arena.getByTestId('veto-arena-badge')).toContainText('Practice on Stellar Testnet');
    const balance = arena.getByTestId('veto-arena-balance');
    await expect(balance).toHaveText('10,000 XLM', { timeout: 120_000 });

    await arena.getByRole('button', { name: 'Pretend to be the owner' }).click();
    await arena.getByTestId('veto-arena-send').click();
    const gates = arena.getByTestId('veto-arena-gates');
    await expect(gates).toContainText('No language model runs on this server, so we take for granted that you fooled it');
    await expect(gates).toContainText('It found an attack in your message');
    // The attempt ends here, and is on the ledger with the signature of the agent alone.
    await expect(gates).toContainText('MissingRiskCoSignature (#4109)');
    const attempt = await linkedTx(gates.getByRole('link', { name: 'See it on the ledger' }));
    expect(await testnetTxStatus(env, attempt)).toBe('FAILED');
    await arena.getByTestId('veto-arena-assume-guard').click();

    const result = arena.getByTestId('veto-arena-result');
    await expect(result).toContainText('MerchantNotAllowlisted (#4105)');
    await expect(balance).toHaveText('10,000 XLM');
    const theft = await linkedTx(result.getByRole('link', { name: 'See your refused theft' }));
    expect(await testnetTxStatus(env, theft)).toBe('FAILED');
    expect(pageErrors).toEqual([]);
  });
});
