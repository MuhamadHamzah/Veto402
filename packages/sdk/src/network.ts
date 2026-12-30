/**
 * The two Stellar networks that Veto402 runs on. An account, its owner and every signature belong to
 * exactly one of them. Must stay free of Node-only imports, because owners sign in browsers.
 */
import { Networks } from '@stellar/stellar-sdk';
import { STELLAR_IDENTIFIERS } from './constants.js';

/** On Testnet the money is free. On Mainnet it is real. */
export type NetworkName = 'testnet' | 'mainnet';

export interface StellarNetwork {
  title: string;
  /** What x402 calls it. */
  id: string;
  /** Part of everything that is signed, so a signature is worth nothing on the other network. */
  passphrase: string;
  /** Public servers. The next one is asked while one does not answer. */
  rpcUrls: readonly string[];
  horizonUrl: string;
  explorerUrl: string;
  /** The payment limits for OpenZeppelin smart accounts, `contracts/veto-policy`. */
  policyId: string;
  /** Checks the signature of the AI guard, `contracts/veto-mldsa-verifier`. */
  guardVerifierId: string;
  /** The same for a guard in an enclave, `contracts/veto-enclave-verifier`. */
  enclaveVerifierId: string;
  /** OpenZeppelin's own contracts, as deployed by Smart Account Kit. */
  ed25519VerifierId: string;
  webauthnVerifierId: string;
  /** Contracts of the two assets, and who issues the second one: Circle. */
  xlm: string;
  usdc: string;
  usdcIssuer: string;
}

export const NETWORKS: Record<NetworkName, StellarNetwork> = {
  testnet: {
    title: 'Stellar Testnet',
    id: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    passphrase: Networks.TESTNET,
    rpcUrls: [
      STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL,
      ...STELLAR_IDENTIFIERS.BACKUP_SOROBAN_RPC_URLS,
    ],
    horizonUrl: 'https://horizon-testnet.stellar.org',
    explorerUrl: 'https://stellar.expert/explorer/testnet',
    policyId: 'CA56RUULOEAPX2YOW34Y5TAFXTIQHT6PVV4BLC7KEZ6HHYQBAOWX6YXN',
    guardVerifierId: 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC',
    enclaveVerifierId: 'CC4VAWV55CKQPVLPWJTSQVNSMLCJO4X4BZJ4T7ELDTRDRSTVGDY376XL',
    ed25519VerifierId: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
    webauthnVerifierId: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
    xlm: STELLAR_IDENTIFIERS.XLM_TESTNET_SAC,
    usdc: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC,
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  },
  mainnet: {
    title: 'Stellar Mainnet',
    id: STELLAR_IDENTIFIERS.PUBNET_NETWORK,
    passphrase: Networks.PUBLIC,
    rpcUrls: [
      'https://mainnet.sorobanrpc.com',
      'https://rpc.lightsail.network',
      'https://soroban-rpc.mainnet.stellar.gateway.fm',
      'https://rpc.ankr.com/stellar_soroban',
    ],
    horizonUrl: 'https://horizon.stellar.org',
    explorerUrl: 'https://stellar.expert/explorer/public',
    policyId: 'CAEGMCX54GCVN3ZTKQEELYCA43OJXRS3ZVZW4ULMR2M5NMAFPR6VNMSU',
    guardVerifierId: 'CBYOPHOZ3JF4TZT3VCOEU4VHQMG52COXUM34JXPFDGHWQ5ZHMQ5C43CO',
    enclaveVerifierId: 'CCQKSJQUPWKB2X3I4QAWAQCYZNCBOH6MTTM44TCWS6GRXIBCTWYWAUPY',
    ed25519VerifierId: 'CBOOZV2BK5OETGL4Q4KGEBESPRLJFN7DOFWDT7OZGLD7EQEZUVOWUEMC',
    webauthnVerifierId: 'CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR',
    xlm: STELLAR_IDENTIFIERS.XLM_PUBNET_SAC,
    usdc: STELLAR_IDENTIFIERS.PUBNET_USDC_SAC,
    usdcIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  },
};

const NAMES = Object.keys(NETWORKS) as NetworkName[];

/** The network that x402 calls `id`, for example `stellar:pubnet`. */
export function networkById(id: unknown): NetworkName | undefined {
  return NAMES.find((name) => NETWORKS[name].id === id);
}

/** What people call an asset, or its address if it is a less common one. */
export function assetName(asset: string): string {
  const networks = Object.values(NETWORKS);
  if (networks.some(({ xlm }) => xlm === asset)) return 'XLM';
  if (networks.some(({ usdc }) => usdc === asset)) return 'USDC';
  return asset;
}
