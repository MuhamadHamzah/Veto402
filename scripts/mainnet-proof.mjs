#!/usr/bin/env node
// Shows on Stellar Mainnet, with real money and a shop that belongs to somebody else, what Veto402
// does for a wallet:
//
//   1. An owner writes "Weather data". The agent wants something else from the shop. The AI guard
//      does not sign it, and when the agent pays without that signature, the contract refuses.
//   2. The owner writes what the shop really sells. The same purchase goes through.
//   3. The agent and the AI guard both sign a theft, as if both had been fooled. The contract refuses.
//
//   node scripts/mainnet-proof.mjs            real money: about 1 XLM, left from the launch
//   node scripts/mainnet-proof.mjs --testnet  rehearsal with free money
//
// Needs `pnpm build` and scripts/launch-mainnet.mjs first, whose key it uses. It can be stopped and
// started again. Addresses and transactions are added to docs/mainnet.json.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root, sdk, stellar } from './lib/testnet.mjs';

const network = process.argv.includes('--testnet') ? 'testnet' : 'mainnet';
const { usdc, title } = sdk.NETWORKS[network];
const SHOP = `https://stellar.org/x402-demo/api/protected/${network}`;
const INTENT = 'Buy the protected content for $0.01';
const LIMITS = { perTxCap: '200000', dailyCap: '500000' }; // 0.02 and 0.05 USDC
const OTHER_PURPOSE = 'Weather data for Jakarta';
/** What the shop calls its only product. */
const PURPOSE = 'Access to protected content';
const XLM_TO_SPEND = '5000000'; // 0.5 XLM, for the USDC that the wallet gets

const { MissingRiskCoSignature, MerchantNotAllowlisted } = sdk.VETO_ERROR_CODES;
const sha256 = (data) => createHash('sha256').update(data).digest();
const publicFile = resolve(root, network === 'mainnet' ? 'docs/mainnet.json' : '.stellar/testnet-launch.json');
const secretFile = resolve(root, `.stellar/${network}-launch-key.json`);
if (!existsSync(secretFile)) throw new Error('Run scripts/launch-mainnet.mjs first');

const payer = stellar.Keypair.fromSecret(JSON.parse(readFileSync(secretFile, 'utf8')).payer);
const owner = sdk.keypairOwner(payer, network);
const salt = new Uint8Array(sha256('veto402:first-wallet'));
const wallet = sdk.deriveContractId(payer.publicKey(), salt, network);
const agent = sdk.openAgentAccount({
  network,
  contractId: wallet,
  seed: sha256(`veto402:first-agent:${payer.secret()}`).toString('hex'),
});

const proof = JSON.parse(readFileSync(publicFile, 'utf8'));
proof.contracts.firstWallet = wallet;
const save = () => writeFileSync(publicFile, `${JSON.stringify(proof, null, 2)}\n`);

/** Does `work` unless an earlier run has done it, and keeps the transaction that proves it. */
async function step(name, title, work) {
  if (!proof.transactions[name]) {
    proof.transactions[name] = (await work()).txHash;
    save();
  }
  console.log(`  ✓  ${title}\n     ${sdk.explorerTxUrl(proof.transactions[name], network)}`);
}

/** A payment that has to end with this error of the contract. */
async function refused(code, payment) {
  const result = await payment;
  if (result.errorCode !== code) throw new Error(`This was not refused with #${code}`);
  return result;
}

const balance = async () => BigInt(await sdk.readTokenBalance(wallet, usdc, network));
const client = new sdk.VetoX402Client({ smartAccount: agent });
const buy = () => client.pay(SHOP, { intent: INTENT });

const challenge = await fetch(SHOP);
const { accepts } = sdk.decodeBase64Json(challenge.headers.get('payment-required'));
const offer = accepts.find((option) => option.asset === usdc);
if (!offer) throw new Error(`${SHOP} does not sell for USDC on ${title}`);

console.log(`\n${title}, wallet ${wallet}\n`);

await step('walletCreate', 'Created an unmodified OpenZeppelin wallet', async () => {
  const existing = await sdk.readSmartAccount(wallet, network);
  if (existing) throw new Error('The wallet exists, but its transaction was not kept');
  return sdk.createSmartAccount(owner, salt);
});

await step('usdcDeposit', 'Bought USDC on Stellar’s exchange and put it into the wallet', async () => {
  const quote = BigInt(await sdk.quoteUsdc(XLM_TO_SPEND, network));
  const minUsdc = ((quote * 98n) / 100n).toString();
  return sdk.buyUsdc(payer, wallet, { xlm: XLM_TO_SPEND, minUsdc }, network);
});

const limits = (purpose) => ({ merchants: [offer.payTo], ...LIMITS, purpose });
await step('rule', `The owner lets an agent buy only “${OTHER_PURPOSE}” from this shop`, () =>
  sdk.submitAddRule(
    owner,
    wallet,
    sdk.guardRule({
      agentPublicKey: agent.agentKeypair.publicKey(),
      guardPublicKey: Buffer.from(agent.riskCommitment).toString('hex'),
      limits: limits(OTHER_PURPOSE),
      asset: usdc,
      name: 'First agent',
      network,
    })
  )
);
const { guarded } = await sdk.readAgentAccess(agent);
const { id: ruleId } = guarded.find((rule) => rule.contract === usdc);

await step('offPurpose', `The agent wanted “${PURPOSE}”. The AI guard did not sign, and the contract refused`, async () => {
  const before = await balance();
  const refusal = await buy().catch((err) => err);
  if (!(refusal instanceof sdk.PurposeError)) throw refusal;
  const payment = sdk.submitAccountTheft(agent, offer.payTo, offer.amount, payer, {
    agentKeyOnly: true,
    asset: usdc,
  });
  const result = await refused(MissingRiskCoSignature, payment);
  if ((await balance()) !== before) throw new Error('Money is missing from the wallet');
  return result;
});

await step('sentence', `The owner changed the sentence to “${PURPOSE}”`, () =>
  sdk.submitSetLimits(owner, wallet, ruleId, limits(PURPOSE))
);

await step('purchase', `The agent bought it from ${new URL(SHOP).host}, which paid the network fee`, async () => {
  const result = await buy();
  if (!result.settledOnChain) {
    throw new Error(`The purchase is not on the ledger: ${result.errorReason ?? result.status}`);
  }
  return { txHash: result.explorerUrl.split('/').at(-1) };
});

await step('theft', 'The agent and the AI guard both signed a theft, and the contract refused', async () => {
  const before = await balance();
  const thief = stellar.Keypair.random().publicKey();
  const theft = sdk.submitAccountTheft(agent, thief, String(before), payer, { asset: usdc });
  const result = await refused(MerchantNotAllowlisted, theft);
  if ((await balance()) !== before) throw new Error('Money is missing from the wallet');
  return result;
});

const xlm = await sdk.readSpendableXlm(payer.publicKey(), network);
console.log(`
The wallet still has ${Number(await balance()) / 1e7} USDC. Left for network fees: ${Number(xlm) / 1e7} XLM.`);
