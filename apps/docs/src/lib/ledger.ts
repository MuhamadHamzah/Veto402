/** Where Veto402 is on the ledger. A test compares the addresses with those that the SDK uses. */
export type NetworkName = 'mainnet' | 'testnet';
export type ContractName = 'policy' | 'verifier' | 'enclaveVerifier' | 'factory';

interface Network {
  title: string;
  explorer: string;
  /** Answers whether a transaction went through, also to a browser. */
  horizon: string;
  contracts: Partial<Record<ContractName, string>>;
}

export const NETWORKS: Record<NetworkName, Network> = {
  mainnet: {
    title: 'Mainnet',
    explorer: 'https://stellar.expert/explorer/public',
    horizon: 'https://horizon.stellar.org',
    contracts: {
      policy: 'CAEGMCX54GCVN3ZTKQEELYCA43OJXRS3ZVZW4ULMR2M5NMAFPR6VNMSU',
      verifier: 'CBYOPHOZ3JF4TZT3VCOEU4VHQMG52COXUM34JXPFDGHWQ5ZHMQ5C43CO',
      enclaveVerifier: 'CCQKSJQUPWKB2X3I4QAWAQCYZNCBOH6MTTM44TCWS6GRXIBCTWYWAUPY',
    },
  },
  testnet: {
    title: 'Testnet',
    explorer: 'https://stellar.expert/explorer/testnet',
    horizon: 'https://horizon-testnet.stellar.org',
    contracts: {
      policy: 'CA56RUULOEAPX2YOW34Y5TAFXTIQHT6PVV4BLC7KEZ6HHYQBAOWX6YXN',
      verifier: 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC',
      enclaveVerifier: 'CC4VAWV55CKQPVLPWJTSQVNSMLCJO4X4BZJ4T7ELDTRDRSTVGDY376XL',
      factory: 'CDFUVRXENYHX3CLJ3J4HAVL2IQ6LSK2T2HGRTJP4UW45QKW6WLPEHZJG',
    },
  },
};

export interface Proof {
  hash: string;
  /** What the transaction shows, as a sentence. */
  shows: string;
  /** Whether the ledger should have refused it. */
  refused?: boolean;
}

/** An agent buys something with real USDC, and is refused everything else. */
export const MAINNET_PROOFS: Proof[] = [
  {
    hash: '329a6ba3b421df5bda7c50008091c2b7d358ba688ccd16454b3ec45e4e6d606b',
    shows:
      'The owner wrote “Weather data for Jakarta”, but the agent wanted “Access to protected content”. The guard did not sign, so the contract refused.',
    refused: true,
  },
  { hash: 'ad1a7ec14adbf53c23b2e724fcac1a3617e94e4417bea4bd0a8d0221650e94c7', shows: 'The owner changed the sentence to “Access to protected content”.' },
  {
    hash: '1ff5218340591cd387f6830f55553cb6616ca990c274b9e89ee6342375e911fc',
    shows: 'The agent bought it at stellar.org for 0.01 USDC. The shop paid the network fee.',
  },
  {
    hash: 'e981ce7f57a0ca8a24d7580e2b2a92a841cdb111ecead18bc22409d16a97e639',
    shows:
      'The agent and the guard both signed a theft of all the money. The contract refused, because the thief is not an approved shop.',
    refused: true,
  },
  {
    hash: 'e677a4b811e1e7f44b85612c732f333e46c44aec6b107a828cacb302d59922dd',
    shows: 'The contract checked Intel’s proof that a guard made its key in an enclave, and noted the key.',
  },
  {
    hash: '1a789ac65b8311c8926e4f22e8d7d2e0499f66d6168f1847882ed99aab3e43a6',
    shows: 'The owner let another agent buy only “Access to protected content”, and only together with that guard.',
  },
  {
    hash: '4f4a28b09bbf740f1a459a2ecfaa2adbc70778c284a7246e80f3d48de1aaee04',
    shows: 'That agent bought it at stellar.org for 0.01 USDC. The enclave had asked the shop itself.',
  },
  {
    hash: '17079b77aadf707e23681ffb7f045b9603d0c9af4262efd92411cb9ee0d3def0',
    shows:
      'With everything that is on the agent’s machine, but without the enclave, somebody tried to pay. The contract refused.',
    refused: true,
  },
];

export const TESTNET_PROOFS: Proof[] = [
  {
    hash: '37d4f22769b9d9179f8ad12fe59faa52ad008e33180df83d94ed49b7ebde3184',
    shows: 'An owner writes what their agent may buy at stellar.org: “Access to protected content”.',
  },
  {
    hash: 'c4b4c0668b275122e95ee2aa8fabd04ea5410dbecde555ccc2fc4c44217e30ee',
    shows: 'The agent buys it there, through the official facilitator.',
  },
  {
    hash: '72e43b4bbdcb31a99109807d2236479926d4fd7db86e543053f32dc217b4f993',
    shows:
      'Another owner wrote “Weather data”. Their agent tries to buy trading signals from the approved shop, without the signature of the guard.',
    refused: true,
  },
  {
    hash: 'e6f1c6be022c36a7d08e7303bc877f51e77409626751a6999439eee521f5f2ee',
    shows: 'The key of the agent alone, as if it were stolen, tries to pay the approved shop.',
    refused: true,
  },
  {
    hash: 'd238bac3a9d71f136a27223d9f3b68a0a72d35f528e52723d1c7baac4b1a4e12',
    shows: 'The agent and the guard sign a payment to a thief.',
    refused: true,
  },
  {
    hash: '10c1b03bd9650dd139cd3fbe0c32e2adbbab0eab9120791180fec891547bdeb7',
    shows: 'An agent pays stellar.org from a wallet that was made with a passkey on our wallet page.',
  },
  {
    hash: 'cbc10a636433148b9505565cd16a109415034ae5486b91bfc65290781f3e3c96',
    shows: 'A wallet from Stellar’s Smart Account Kit pays under Veto402, through x402.org.',
  },
  {
    hash: '50b9e7d7e2ec7268c794511ac7af574a127044a72bf7364f8d6219c3aff521b0',
    shows: 'An OpenZeppelin wallet pays under Veto402, through the facilitator of OpenZeppelin.',
  },
  {
    hash: 'd3de639b5c58f58441ea3e0e0db747cbccc8653ca55a56f052a4595b3991e74c',
    shows: 'An agent with a Veto402 vault pays stellar.org.',
  },
  {
    hash: '9f0fcf3c4e1653e09397d5a29949f709478cff55ce94988f309bdf2b266c045f',
    shows: 'A vault refuses a payment without the signature of the guard.',
    refused: true,
  },
  {
    hash: '1e754cff021b614257a9417ad79766bf0b461ec8b988545d33bfbbd42de582c5',
    shows: 'A person approves a larger payment of a vault with a passkey.',
  },
  {
    hash: '86a0fc0e7d4ff401d57e0b3106a68c421cbed97c992283463e4b0c3b5d95f7ac',
    shows: 'An agent pays from its own budget in a vault, an address that starts with W.',
  },
  {
    hash: '8812687ff5a13923cc7f7ed813e3634978e8bdf46f1ba3523317394561332eb5',
    shows: 'One transaction upgrades every vault of a factory.',
  },
  {
    hash: 'c10f8ba62d901729e2721d1ae49d1a2296cdc2622f4f787862d93a6769751658',
    shows: 'The kill switch: a post-quantum signature freezes a vault and moves its money to safety.',
  },
];

export const shorten = (address: string) => `${address.slice(0, 6)}…${address.slice(-6)}`;
export const txUrl = (hash: string, network: NetworkName = 'testnet') =>
  `${NETWORKS[network].explorer}/tx/${hash}`;
export const contractUrl = (id: string, network: NetworkName = 'testnet') =>
  `${NETWORKS[network].explorer}/contract/${id}`;
