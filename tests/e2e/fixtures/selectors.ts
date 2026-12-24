import type { Locator, Page } from '@playwright/test';

export const TEST_IDS = {
  // Shell & Navigation
  VAULT_SWITCHER: 'veto-vault-switcher',
  NETWORK_BADGE: 'veto-network-badge',
  VAULT_ADDRESS_COPY: 'veto-vault-address-copy',
  NAV_RAIL: 'veto-nav-rail',
  NAV_OVERVIEW: 'veto-nav-overview',
  NAV_X402: 'veto-nav-x402',
  NAV_ESCALATIONS: 'veto-nav-escalations',
  NAV_SUBBUDGETS: 'veto-nav-subbudgets',
  NAV_FLEET: 'veto-nav-fleet',
  NAV_AUDIT: 'veto-nav-audit',
  TELEMETRY_CANVAS: 'veto-telemetry-canvas',
  POLICY_SUMMARY: 'veto-policy-summary',
  PIPELINE_TIMELINE: 'veto-pipeline-timeline',
  INSPECTOR_DRAWER: 'veto-inspector-drawer',
  INSPECTOR_CLOSE: 'veto-inspector-close',
  INSPECTOR_XDR: 'veto-inspector-xdr',
  INSPECTOR_SIG: 'veto-inspector-sig',
  INSPECTOR_RISK: 'veto-inspector-risk',
  INSPECTOR_TXHASH: 'veto-inspector-txhash',
  AUDIT_LOG: 'veto-audit-log',
  AUDIT_ROW: 'veto-audit-row',
  AUDIT_STATUS_PILL: 'veto-audit-status-pill',

  // Flow 1: Vault Creation
  CREATE_VAULT_BTN: 'veto-create-vault-btn',
  VAULT_PER_TX_CAP_INPUT: 'veto-vault-per-tx-cap-input',
  VAULT_DAILY_CAP_INPUT: 'veto-vault-daily-cap-input',
  VAULT_COOLDOWN_INPUT: 'veto-vault-cooldown-input',
  VAULT_ALLOWLIST_INPUT: 'veto-vault-allowlist-input',
  VAULT_FRIENDBOT_STATUS: 'veto-vault-friendbot-status',
  VAULT_CONTRACT_ID: 'veto-vault-contract-id',
  VAULT_PQ_KEY_COMMITMENT: 'veto-vault-pq-key-commitment',
  VAULT_PASSKEY_STATUS: 'veto-vault-passkey-status',

  // Flow 2: Approved x402 + Explorer
  X402_APPROVED_BTN: 'veto-x402-approved-btn',
  X402_URL_INPUT: 'veto-x402-url-input',
  GUARD_VERDICT_BADGE: 'veto-guard-verdict-badge',
  GUARD_LATENCY_MS: 'veto-guard-latency-ms',
  MLDSA_COSIG_STATUS: 'veto-mldsa-cosig-status',
  X402_SETTLED_TX: 'veto-x402-settled-tx',
  EXPLORER_LINK: 'veto-explorer-link',

  // Flow 3: Indirect Prompt Injection -> On-Chain Reject
  X402_ROGUE_BTN: 'veto-x402-rogue-btn',
  ROGUE_BYPASS_BTN: 'veto-rogue-bypass-btn',
  GUARD_BLOCKED_BADGE: 'veto-guard-blocked-badge',
  ONCHAIN_REJECT_BADGE: 'veto-onchain-reject-badge',
  ONCHAIN_REJECT_ERROR: 'veto-onchain-reject-error',

  // Flow 4: Human Passkey Approval Queue
  ESCALATION_QUEUE: 'veto-escalation-queue',
  ESCALATION_ITEM: 'veto-escalation-item',
  ESCALATION_PROPOSE_BTN: 'veto-escalation-propose-btn',
  ESCALATION_APPROVE_BTN: 'veto-escalation-approve-btn',
  ESCALATION_REJECT_BTN: 'veto-escalation-reject-btn',
  ESCALATION_STATUS: 'veto-escalation-status',

  // Flow 5: ML-DSA Quantum Kill-Switch
  KILLSWITCH_TRIGGER_BTN: 'veto-killswitch-trigger-btn',
  KILLSWITCH_SWEEP_INPUT: 'veto-killswitch-sweep-input',
  KILLSWITCH_CONFIRM_BTN: 'veto-killswitch-confirm-btn',
  KILLSWITCH_ACTIVE_BADGE: 'veto-killswitch-active-badge',
  KILLSWITCH_TXHASH: 'veto-killswitch-txhash',

  // Flow 6: CAP-85 Fleet Upgrade
  FLEET_DEPLOY_BTN: 'veto-fleet-deploy-btn',
  FLEET_TAG_INPUT: 'veto-fleet-tag-input',
  FLEET_WASM_HASH_INPUT: 'veto-fleet-wasm-hash-input',
  FLEET_UPGRADE_BTN: 'veto-fleet-upgrade-btn',
  FLEET_VERSION_BADGE: 'veto-fleet-version-badge',
  FLEET_UPGRADE_TXHASH: 'veto-fleet-upgrade-txhash',

  // Flow 7: CAP-84 W... Muxed Sub-Budgets
  SUBBUDGET_ID_INPUT: 'veto-subbudget-id-input',
  SUBBUDGET_CAP_INPUT: 'veto-subbudget-cap-input',
  SUBBUDGET_CREATE_BTN: 'veto-subbudget-create-btn',
  SUBBUDGET_MUXED_ADDR: 'veto-subbudget-muxed-addr',
  SUBBUDGET_DEPOSIT_BTN: 'veto-subbudget-deposit-btn',
  SUBBUDGET_SPEND_BTN: 'veto-subbudget-spend-btn',
  SUBBUDGET_BALANCE: 'veto-subbudget-balance',
} as const;

export type TestIdKey = keyof typeof TEST_IDS;

export interface AccessibleRoleFallback {
  role: Parameters<Page['getByRole']>[0];
  name: string | RegExp;
}

export function locateControl(
  page: Page,
  key: TestIdKey,
  fallback?: AccessibleRoleFallback
): Locator {
  const byTestId = page.getByTestId(TEST_IDS[key]);
  if (!fallback) {
    return byTestId;
  }
  return byTestId.or(page.getByRole(fallback.role, { name: fallback.name }));
}
