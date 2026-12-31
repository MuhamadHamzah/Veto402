/** A theft that nobody has signed. The SDK cannot send one, because its agents always sign. */
import 'server-only';
import {
  Address,
  Contract,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  type Keypair,
} from '@stellar/stellar-sdk';
import { NETWORKS, submitAndConfirm, type NetworkName, type PayingAccount } from '@veto402/sdk';

const SERVER_TIMEOUT_MS = 10_000;
/** Four times what Stellar needs to find out that the owner of the money has not signed. */
const INSTRUCTIONS = 300_000;
/** The most that we would pay, in stroops. It takes about 1,700, and the network returns the rest. */
const INCLUSION_FEE = '100000';
const RESOURCE_FEE = 20_000;

/** The answer of whichever public server is the first. */
const loadPayer = (address: string, network: NetworkName) =>
  Promise.any(
    NETWORKS[network].rpcUrls.map((url) =>
      new rpc.Server(url, { timeout: SERVER_TIMEOUT_MS }).getAccount(address)
    )
  );

/**
 * Asks the contract of `asset` to move money out of the account without any signature. Stellar refuses
 * that, whatever the account is. `payer` pays the network fee. Returns the hash of the transaction.
 */
export async function submitUnsignedTheft(
  { network, contractId }: PayingAccount,
  payTo: string,
  amount: string,
  asset: string,
  payer: Keypair
): Promise<string> {
  const token = new Contract(asset);
  const theft = token.call(
    'transfer',
    Address.fromString(contractId).toScVal(),
    Address.fromString(payTo).toScVal(),
    nativeToScVal(BigInt(amount), { type: 'i128' })
  );
  // What will be refused cannot be simulated, so this says itself what it needs.
  const resources = new SorobanDataBuilder()
    .setFootprint([token.getFootprint()], [])
    .setResources(INSTRUCTIONS, 0, 0)
    .setResourceFee(RESOURCE_FEE)
    .build();
  const tx = new TransactionBuilder(await loadPayer(payer.publicKey(), network), {
    fee: INCLUSION_FEE,
    networkPassphrase: NETWORKS[network].passphrase,
  })
    .addOperation(theft)
    .setSorobanData(resources)
    .setTimeout(60)
    .build();
  tx.sign(payer);
  const { txHash } = await submitAndConfirm(tx.toXDR(), 'FAILED', network);
  return txHash;
}
