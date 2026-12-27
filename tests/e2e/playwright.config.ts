import { defineConfig, devices } from '@playwright/test';

// Some tests load the model themselves. The reports that ONNX Runtime sends to Microsoft can hang a
// worker when it exits; the SDK turns them off in the same way.
process.env.ORT_DISABLE_TELEMETRY ??= '1';

const baseURL = process.env.VETO_WEB_URL || 'http://127.0.0.1:3000';
const startServer = process.env.VETO_START_SERVER === '1';

export default defineConfig({
  testDir: './tiers',
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  // The control plane waits for Stellar Testnet to confirm each action (fleet deploy: 4 transactions).
  timeout: 240_000,
  expect: {
    timeout: 60_000,
  },
  reporter:
    process.env.VETO_E2E_JSON === '1'
      ? [['json']]
      : [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 60_000,
    // Opening the control plane also funds and deploys a vault, which takes up to 40 seconds.
    navigationTimeout: 60_000,
  },
  projects: [
    {
      name: 'tier1',
      grep: /@tier1\b/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'tier2',
      grep: /@tier2\b/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'tier3',
      grep: /@tier3\b/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'tier4',
      grep: /@tier4\b/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  ...(startServer
    ? {
        webServer: {
          command: process.env.VETO_WEB_CMD || 'pnpm --dir ../../apps/web start',
          url: baseURL,
          reuseExistingServer: true,
          timeout: 120_000,
        },
      }
    : {}),
});
