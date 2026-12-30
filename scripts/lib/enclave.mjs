// Shared by the scripts whose agent buys through a guard in an enclave.
import { sdk } from './testnet.mjs';

/** What the shop at `url` asks for in this asset. */
export async function findOffer(url, asset, network) {
  const { site, offers } = await sdk.askShop({ url }, sdk.NETWORKS[network].id);
  const option = offers.flatMap(({ accepts }) => accepts).find((option) => option.asset === asset);
  if (!option) throw new Error(`${url} does not sell for this asset`);
  return { site, asset, payTo: option.payTo, amount: option.amount };
}

/** Lets the agent buy something, and returns the transaction of the shop. */
export async function buy(agent, url, intent) {
  const result = await new sdk.VetoX402Client({ smartAccount: agent }).pay(url, { intent });
  if (!result.settledOnChain) {
    throw new Error(`The purchase is not on the ledger: ${result.errorReason ?? result.status}`);
  }
  return { txHash: result.explorerUrl.split('/').at(-1) };
}

/**
 * Tries to pay with nothing but the signature of the agent, and returns how the contract refused.
 * `payer` pays the network fee.
 */
export async function payWithoutGuard(agent, payer, { payTo, amount, asset }) {
  const balance = () => sdk.readTokenBalance(agent.contractId, asset, agent.network);
  const before = await balance();
  const result = await sdk.submitAccountTheft(agent, payTo, amount, payer, { asset, agentKeyOnly: true });
  if (result.errorCode !== sdk.VETO_ERROR_CODES.MissingRiskCoSignature || (await balance()) !== before) {
    throw new Error('The contract did not refuse this. The wallet is NOT protected');
  }
  return result;
}
