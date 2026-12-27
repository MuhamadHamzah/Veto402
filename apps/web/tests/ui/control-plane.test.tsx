// @vitest-environment jsdom
import '@testing-library/dom';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { ControlPlaneApp } from '@/components/ControlPlaneApp';
import { TEST_IDS } from '@/lib/test-ids';
import type { VaultState } from '@/lib/types';

afterEach(() => {
  cleanup();
});

function buildSampleVaultState(): VaultState {
  const contractId = StrKey.encodeContract(new Uint8Array(32).fill(0x11));
  const agentAddr = Keypair.random().publicKey();
  return {
    vaultId: contractId,
    contractId,
    label: 'Primary Agent Vault',
    network: 'stellar:testnet',
    factoryId: StrKey.encodeContract(new Uint8Array(32).fill(0x22)),
    verifierId: StrKey.encodeContract(new Uint8Array(32).fill(0x33)),
    pqKeyCommitment: `0x02${'aa'.repeat(32)}`,
    riskKeyCommitment: `0x01${'bb'.repeat(32)}`,
    aiAgentAddress: agentAddr,
    passkeyStatus: 'Passkey secp256r1 Active',
    friendbotStatus: 'Testnet Ephemeral Funded',
    perTxCap: '100000',
    dailyCap: '5000000',
    cooldownLedgers: 1,
    minLedgerCooldown: 1,
    minSecCooldown: 5,
    allowlist: ['CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
    requireRiskCosig: true,
    quantumLockdown: false,
    lockdown: false,
    fleetTag: 'veto-vault',
    fleetVersion: 'v1',
    fleetWasmHash: 'c'.repeat(64),
    policy: {
      perTxCap: '100000',
      dailyCap: '5000000',
      minLedgerCooldown: 1,
      minSecCooldown: 5,
      allowlist: ['CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
      requireRiskCosig: true,
    },
    subBudgets: {
      '101': {
        subId: '101',
        muxedAddress: 'W'.padEnd(69, 'A'),
        cap: '1000000',
        balance: '500000',
        spent: '0',
      },
      '102': {
        subId: '102',
        muxedAddress: 'W'.padEnd(69, 'B'),
        cap: '500000',
        balance: '250000',
        spent: '0',
      },
    },
    escalations: [
      {
        id: 'esc_1',
        txId: '1',
        merchant: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
        amount: '500000',
        asset: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
        reason: 'Over-cap request',
        status: 'PENDING',
        createdAt: new Date().toISOString(),
      },
    ],
    auditLog: [
      {
        id: 'aud_1',
        timestamp: new Date().toISOString(),
        flow: 'Flow 1 · Vault Init',
        title: 'Deployed Vault',
        status: 'CREATED',
        detail: 'perTxCap=100000',
        xdr: 'AAAAAQ==',
        signature: '0x02aa',
        riskSummary: 'SAFE',
        txHash: 'd'.repeat(64),
      },
    ],
    vaults: [
      {
        vaultId: contractId,
        contractId,
        label: 'Primary Agent Vault',
        fleetVersion: 'v1',
        quantumLockdown: false,
      },
    ],
  };
}

describe('ControlPlaneApp UI & 67 TEST_IDS contract', () => {
  it('renders shell, persistent policy/kill-switch/audit, inspector open/close, and all view TEST_IDS', () => {
    const initial = buildSampleVaultState();
    render(<ControlPlaneApp initialVault={initial} />);

    // Shell & Flow 1
    expect(screen.getByTestId(TEST_IDS.VAULT_SWITCHER)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.VAULT_ADDRESS_COPY)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.NETWORK_BADGE).textContent).toMatch(/testnet/i);
    expect(screen.getByTestId(TEST_IDS.NAV_RAIL)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.TELEMETRY_CANVAS)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.POLICY_SUMMARY).textContent).toContain('100000');
    expect(screen.getByTestId(TEST_IDS.PIPELINE_TIMELINE)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.AUDIT_LOG)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.CREATE_VAULT_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.VAULT_CONTRACT_ID).textContent).toBe(
      initial.contractId
    );
    expect(screen.getByTestId(TEST_IDS.KILLSWITCH_TRIGGER_BTN)).toBeTruthy();

    // Inspector closed initially, opens on PIPELINE_TIMELINE click, closes on INSPECTOR_CLOSE
    expect(screen.queryByTestId(TEST_IDS.INSPECTOR_DRAWER)).toBeNull();
    fireEvent.click(screen.getByTestId(TEST_IDS.PIPELINE_TIMELINE));
    expect(screen.getByTestId(TEST_IDS.INSPECTOR_DRAWER)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.INSPECTOR_TXHASH).textContent).toBe(
      'd'.repeat(64)
    );
    fireEvent.click(screen.getByTestId(TEST_IDS.INSPECTOR_CLOSE));
    expect(screen.queryByTestId(TEST_IDS.INSPECTOR_DRAWER)).toBeNull();

    // Escalations tab (Flow 4)
    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_ESCALATIONS));
    expect(screen.getByTestId(TEST_IDS.ESCALATION_QUEUE)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.ESCALATION_APPROVE_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.ESCALATION_REJECT_BTN)).toBeTruthy();

    // Sub-Budgets tab (Flow 7): text input, reactive balance switching, inline validation
    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_SUBBUDGETS));
    const subIdInput = screen.getByTestId(
      TEST_IDS.SUBBUDGET_ID_INPUT
    ) as HTMLInputElement;
    expect(subIdInput.type).toBe('text');
    expect(screen.getByTestId(TEST_IDS.SUBBUDGET_BALANCE).textContent).toBe('500000');

    fireEvent.change(subIdInput, { target: { value: '102' } });
    expect(screen.getByTestId(TEST_IDS.SUBBUDGET_BALANCE).textContent).toBe('250000');

    fireEvent.change(subIdInput, { target: { value: 'WINVALID' } });
    fireEvent.change(screen.getByTestId(TEST_IDS.SUBBUDGET_CAP_INPUT), {
      target: { value: '-5' },
    });
    expect(screen.getByText(/must be a non-negative integer/i)).toBeTruthy();

    // Fleet tab (Flow 6)
    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_FLEET));
    expect(screen.getByTestId(TEST_IDS.FLEET_DEPLOY_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.FLEET_UPGRADE_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.FLEET_VERSION_BADGE).textContent).toBe('v1');

    // x402 tab (Flows 2 & 3)
    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_X402));
    expect(screen.getByTestId(TEST_IDS.X402_APPROVED_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.X402_URL_INPUT)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.X402_ROGUE_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.ROGUE_BYPASS_BTN)).toBeTruthy();

    // Audit tab
    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_AUDIT));
    const auditRows = screen.getAllByTestId(TEST_IDS.AUDIT_ROW);
    expect(auditRows.length).toBeGreaterThan(0);
    for (const row of auditRows) {
      const aria = row.getAttribute('aria-label') ?? '';
      expect(aria).toMatch(/^Inspect audit entry /);
      expect(aria).not.toMatch(/Create.*Vault|Deploy|Approve|Upgrade|Kill/i);
    }
    expect(screen.getAllByTestId(TEST_IDS.AUDIT_STATUS_PILL).length).toBeGreaterThan(0);

    // NavRail Fleet button accessible name must not collide with /Upgrade/i
    expect(
      screen.getByTestId(TEST_IDS.NAV_FLEET).getAttribute('aria-label')
    ).not.toMatch(/Upgrade/i);

    // Kill-Switch trigger reveals confirm button
    fireEvent.click(screen.getByTestId(TEST_IDS.KILLSWITCH_TRIGGER_BTN));
    expect(screen.getByTestId(TEST_IDS.KILLSWITCH_CONFIRM_BTN)).toBeTruthy();
    expect(screen.getByTestId(TEST_IDS.KILLSWITCH_SWEEP_INPUT)).toBeTruthy();
  });

  it('opens the Payments tab when a link asks for it, and points to the attack demo', () => {
    render(<ControlPlaneApp initialVault={buildSampleVaultState()} initialTab="x402" />);

    expect(screen.getByTestId(TEST_IDS.NAV_X402).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'attack demo' }).getAttribute('href')).toBe('/attack');
  });

  it('renders lockdown, fleet upgrade, and all 67 TEST_IDS definitions cleanly', () => {
    const locked = buildSampleVaultState();
    locked.quantumLockdown = true;
    locked.lockdown = true;
    locked.killSwitchTxHash = 'e'.repeat(64);
    locked.fleetVersion = 'v2';
    locked.fleetUpgradeTxHash = 'f'.repeat(64);

    render(<ControlPlaneApp initialVault={locked} />);
    expect(screen.getByTestId(TEST_IDS.KILLSWITCH_ACTIVE_BADGE).textContent).toMatch(/LOCKDOWN/i);
    expect(screen.getByTestId(TEST_IDS.KILLSWITCH_TXHASH).textContent).toBe('e'.repeat(64));

    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_FLEET));
    expect(screen.getByTestId(TEST_IDS.FLEET_VERSION_BADGE).textContent).toBe('v2');
    expect(screen.getByTestId(TEST_IDS.FLEET_UPGRADE_TXHASH).textContent).toBe('f'.repeat(64));

    fireEvent.click(screen.getByTestId(TEST_IDS.NAV_X402));
    const approvedBtn = screen.getByTestId(TEST_IDS.X402_APPROVED_BTN) as HTMLButtonElement;
    expect(approvedBtn.disabled).toBe(true);

    expect(Object.keys(TEST_IDS)).toHaveLength(67);
  });
});
