import { encodeMuxedAddress } from '@veto402/sdk';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { POST as postCreateVault } from '@/app/api/vault/create/route';
import { GET as getVaultState } from '@/app/api/vault/state/route';
import { formatXlm } from '@/lib/format';
import { subBudgetAddress } from '@/lib/muxed';
import type { VaultState } from '@/lib/types';

const SESSION = 'persistence-test-session';

/** Drops everything the server holds in memory, like a request reaching another instance. */
function switchServerInstance() {
  delete (globalThis as { __vetoVaultStores?: unknown }).__vetoVaultStores;
}

async function createVault(cookie: string) {
  const res = await postCreateVault(
    new NextRequest('http://127.0.0.1:3000/api/vault/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ perTxCap: '4200000', dailyCap: '9000000' }),
    })
  );
  const vaults = /veto_vaults=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
  const body = (await res.json()) as { state?: VaultState } & VaultState;
  return { state: body.state ?? body, vaults };
}

async function readState(cookie: string, vaultId?: string) {
  const res = await getVaultState(
    new NextRequest(
      `http://127.0.0.1:3000/api/vault/state${vaultId ? `?vaultId=${vaultId}` : ''}`,
      { headers: { cookie } }
    )
  );
  const body = (await res.json()) as { state?: VaultState } & VaultState;
  return { status: res.status, state: body.state ?? body };
}

describe('vaults survive a change of server instance', () => {
  beforeEach(switchServerInstance);

  it('restores a created vault with the same address and limits from the cookie', async () => {
    const { state, vaults } = await createVault(`veto_session=${SESSION}`);
    expect(vaults).toBeTruthy();
    switchServerInstance();

    const restored = await readState(
      `veto_session=${SESSION}; veto_vaults=${vaults}`,
      state.contractId
    );
    expect(restored.status).toBe(200);
    expect(restored.state.contractId).toBe(state.contractId);
    expect(restored.state.policy).toEqual(state.policy);
  });

  it('answers 404 for a vault it does not know instead of showing another one', async () => {
    const { state } = await createVault(`veto_session=${SESSION}`);
    switchServerInstance();
    const missing = await readState(`veto_session=${SESSION}`, state.contractId);
    expect(missing.status).toBe(404);
  });

  it('ignores a cookie from another session or with damaged content', async () => {
    const { state, vaults } = await createVault(`veto_session=${SESSION}`);
    switchServerInstance();
    const foreign = await readState(
      `veto_session=someone-else; veto_vaults=${vaults}`,
      state.contractId
    );
    expect(foreign.status).toBe(404);
    expect((await readState(`veto_session=${SESSION}; veto_vaults=%%%`)).status).toBe(200);
  });
});

describe('display helpers', () => {
  it('derives the same W... address as the SDK', () => {
    const vault = 'CB3BY3GI2UBHTZDBMJSYK3LUZHX5BU6Q4QVKTCMSDDUHUNGA6PVSBZDL';
    for (const id of [0n, 1n, 402n, 2n ** 64n - 1n]) {
      expect(subBudgetAddress(vault, id)).toBe(encodeMuxedAddress(vault, id));
    }
  });

  it('shows stroops as XLM', () => {
    expect(formatXlm('10000000')).toBe('1 XLM');
    expect(formatXlm('100000')).toBe('0.01 XLM');
  });
});
