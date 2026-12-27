import type { VetoEnvConfig } from './env.ts';

const HORIZON_URL = 'https://horizon-testnet.stellar.org';

export type TxStatus = 'SUCCESS' | 'FAILED' | 'NOT_FOUND';

/**
 * Status of a Stellar Testnet transaction. RPC servers forget transactions after seven days, so
 * older ones, such as the proofs in the README, are looked up in Horizon.
 */
export async function testnetTxStatus(env: VetoEnvConfig, hash: string): Promise<TxStatus> {
  const rpc = await fetch(env.testnetRpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } }),
  });
  if (!rpc.ok) throw new Error(`Testnet RPC getTransaction returned HTTP ${rpc.status}`);
  const { result, error } = (await rpc.json()) as {
    result?: { status: TxStatus };
    error?: { message?: string };
  };
  if (!result) throw new Error(`Testnet RPC getTransaction error: ${error?.message ?? 'no result'}`);
  if (result.status !== 'NOT_FOUND') return result.status;

  const horizon = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (horizon.status === 404) return 'NOT_FOUND';
  if (!horizon.ok) throw new Error(`Horizon returned HTTP ${horizon.status} for ${hash}`);
  const { successful } = (await horizon.json()) as { successful: boolean };
  return successful ? 'SUCCESS' : 'FAILED';
}
