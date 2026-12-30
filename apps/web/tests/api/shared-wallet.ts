import { randomBytes } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { vi } from 'vitest';

/** Gives this server a shared wallet that no earlier test used, and returns its address. */
export function openSharedWallet(network: string): string {
  const address = StrKey.encodeContract(randomBytes(32));
  vi.stubEnv('VETO_LIVE_TESTNET', '1');
  vi.stubEnv('VETO_BOUNTY_ENABLED', '1');
  vi.stubEnv('VETO_BOUNTY_NETWORK', network);
  vi.stubEnv('VETO_BOUNTY_ACCOUNT', address);
  vi.stubEnv('VETO_BOUNTY_AGENT_SEED', `test ${address}`);
  return address;
}

interface Entry {
  successful: boolean;
  hoursAgo?: number;
  type?: string;
  by?: string;
}

/** The history of the agent as Horizon tells it. Every entry is one transaction, the latest first. */
export function history(...entries: Entry[]) {
  const asked = vi.fn(async (url: string) => {
    const owner = /accounts\/(\w+)\//.exec(url)![1];
    const records = entries.map(({ successful, hoursAgo = 1, type, by = owner }, i) => ({
      type: type ?? 'invoke_host_function',
      source_account: by,
      transaction_hash: String(i).padStart(64, '0'),
      created_at: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
      transaction_successful: successful,
    }));
    return Response.json({ _embedded: { records }, _links: { next: { href: `${url}&next` } } });
  });
  vi.stubGlobal('fetch', asked);
  return asked;
}
