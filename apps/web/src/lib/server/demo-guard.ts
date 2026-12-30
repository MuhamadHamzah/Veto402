/**
 * The guards that buy for the demos of this site. As long as the machine of our guard runs, it is that
 * one, in its enclave. After that, a guard on this server does the same, so no demo needs the machine.
 */
import 'server-only';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { StrKey } from '@stellar/stellar-sdk';
import {
  MldsaSigner,
  createGuardService,
  findMissingProof,
  openAgentAccount,
  type NetworkName,
  type RemoteGuard,
} from '@veto402/sdk';
import published from '../../../public/enclave-guard.json';
import { SITE } from '../links';
import { cached } from './cached';
import { getSharedGuardClient } from './guard';

const { VETO402_GUARD_URL, VETO402_GUARD_KEY } = process.env;
const isOurs = !VETO402_GUARD_URL || !VETO402_GUARD_KEY;

/** Our guard in the enclave, or another one that the settings of this server name. */
export const REMOTE_GUARD: RemoteGuard = isOurs
  ? { url: published.url, publicKey: published.identity }
  : { url: VETO402_GUARD_URL, publicKey: VETO402_GUARD_KEY };

const UP_CACHE_MS = 60_000;
const PATIENCE_MS = 6000;

/** Whether it answers, and buys by itself. Versions before 0.4.0 did not. */
async function buys({ url }: RemoteGuard): Promise<boolean> {
  const res = await fetch(new URL('buy', `${url}/`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
    cache: 'no-store',
  });
  return res.status === 400;
}

/** Whether that guard can buy now. On Mainnet, the ledger has to know the proof of its enclave already. */
export const isRemoteGuardUp = (network: NetworkName): Promise<boolean> =>
  cached(`guard on ${network}`, UP_CACHE_MS, async () => {
    const contractId = StrKey.encodeContract(new Uint8Array(32));
    const anybody = openAgentAccount({ network, contractId, seed: '', guard: REMOTE_GUARD });
    const answers = Promise.all([buys(REMOTE_GUARD), findMissingProof(anybody)]);
    try {
      const answer = await Promise.race([answers, sleep(PATIENCE_MS)]);
      if (!answer) return false;
      const [isReady, missing] = answer;
      return isReady && (!missing || network === 'testnet');
    } catch {
      return false;
    }
  });

/**
 * Where the remote guard finds the shop of this site. Our enclave reaches only the internet, so it cannot
 * buy from a server on somebody's computer.
 */
export const shopFor = (origin: string) => (isOurs ? SITE : origin);

/**
 * The key of a guard on this server. Each wallet has one of its own, made from its secret. For the wallet
 * that all visitors share, scripts/arena-wallet.mjs makes the same one.
 */
export function serverGuard(secret: string) {
  const seed = createHash('sha256').update(`veto402:server-guard:${secret}`).digest();
  const guardKey = MldsaSigner.fromSeed('ML-DSA-44', seed);
  return { guardKey, publicKey: Buffer.from(guardKey.getCommitment()).toString('hex') };
}

/** Starts a guard on this server that buys for the time of `work`. */
export async function withServerGuard<T>(
  signer: MldsaSigner,
  allowPrivateShops: boolean,
  work: (url: string) => Promise<T>
): Promise<T> {
  const guard = await getSharedGuardClient();
  const service = createGuardService({ signer, guard, allowPrivateShops });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  try {
    return await work(`http://127.0.0.1:${(service.address() as AddressInfo).port}`);
  } finally {
    service.close();
    service.closeAllConnections();
  }
}
