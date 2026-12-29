import type { NetworkName } from '@veto402/sdk/smart-account';

const STORAGE = 'veto402:network';

/** The network that the address of the page names, or else the one that the visitor used last. */
export function readNetwork(): NetworkName {
  const params = new URLSearchParams(window.location.search);
  // Links from agents are about one wallet. They name its network only if it is not Testnet.
  const name =
    params.get('network') ?? (params.has('wallet') ? null : localStorage.getItem(STORAGE));
  return name === 'mainnet' ? name : 'testnet';
}

/** Remembers the visitor's choice. What an agent asked for on the other network is dropped. */
export function chooseNetwork(network: NetworkName): void {
  localStorage.setItem(STORAGE, network);
  const query = network === 'mainnet' ? '?network=mainnet' : '';
  window.history.replaceState(null, '', window.location.pathname + query);
}
