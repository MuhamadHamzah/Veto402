import type { EnclaveGuard, NetworkName } from '@veto402/sdk/smart-account';

export const REPO = 'MuhamadHamzah/Veto402';

/** Guards in an enclave that run a release of this repository, by their identity. See deploy/enclave. */
export const KNOWN_GUARDS: Record<string, string> = {
  '37ccf9b903221a91281514d57aaf3723422b6eaef554319fb1a31806e587ac85': '0.3.0',
  '6f79ab88f66e98bb09dcf4c724f86c70f5458bb1c2a7f7158618d3e98477a608': '0.4.0',
};

/** The guard that we run ourselves. scripts/enclave-proof.mjs saves its proof here. */
export const GUARD_FILE = '/enclave-guard.json';

/** We rent its machine for a few days only, to prove with real money that such a guard works. */
export const TEST_ENDS = '2 January 2027';
/** Whether a machine that does not answer was switched off as planned. */
export const isTestOver = () => Date.now() >= Date.UTC(2027, 0, 2);

export interface PublishedGuard extends EnclaveGuard {
  network: NetworkName;
  url: string;
  /** What it did with real money, by the names in scripts/enclave-proof.mjs. */
  transactions: Record<string, string>;
}
