#!/usr/bin/env node
// Shows with real money what a guard in an Intel enclave adds. Its key was made in the enclave, so nobody
// has it, not even us. The owner's rule names the program instead, and the contract checks Intel's proof.
//
//   1. The contract checks the proof and notes which key belongs to the program.
//   2. The owner lets a new agent buy one thing from one shop, but only together with that program.
//   3. The agent buys it. Then it tries to pay without the enclave, and the contract refuses.
//
//   node scripts/enclave-proof.mjs https://...            real money: less than 1 XLM, 0.01 USDC
//   node scripts/enclave-proof.mjs https://... --testnet  rehearsal with free money
//   node scripts/enclave-proof.mjs https://... --key <file>  if the key is not in .stellar here
//
// The address is the one of the guard. Needs `pnpm build` and the wallet of scripts/mainnet-proof.mjs.
// Can be stopped and started again. The transactions are added to docs/mainnet.json, the guard and its
// proof to apps/web/public/enclave-guard.json, so that they can be checked after the machine is gone.
// The page /guard of the web app shows that file. A rehearsal does not replace a guard with real money.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root, sdk, stellar } from './lib/testnet.mjs';

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { testnet: { type: 'boolean', default: false }, key: { type: 'string' } },
});
const [url] = positionals;
if (!url) throw new Error('Which guard? node scripts/enclave-proof.mjs https://...');
const network = args.testnet ? 'testnet' : 'mainnet';
const { usdc, title } = sdk.NETWORKS[network];
const SHOP = `https://stellar.org/x402-demo/api/protected/${network}`;
const INTENT = 'Buy the protected content for $0.01';
const LIMITS = { perTxCap: '200000', dailyCap: '500000' }; // 0.02 and 0.05 USDC
/** What the shop calls its only product. */
const PURPOSE = 'Access to protected content';
const { MissingRiskCoSignature } = sdk.VETO_ERROR_CODES;

const sha256 = (data) => createHash('sha256').update(data).digest();
const publicFile = resolve(root, args.testnet ? '.stellar/testnet-launch.json' : 'docs/mainnet.json');
const secretFile = args.key ?? resolve(root, `.stellar/${network}-launch-key.json`);
if (!existsSync(secretFile)) throw new Error(`${secretFile} is missing. Run scripts/launch-mainnet.mjs first`);
const payer = stellar.Keypair.fromSecret(JSON.parse(readFileSync(secretFile, 'utf8')).payer);
const owner = sdk.keypairOwner(payer, network);
const wallet = sdk.deriveContractId(
  payer.publicKey(),
  new Uint8Array(sha256('veto402:first-wallet')),
  network
);
const kept = JSON.parse(readFileSync(publicFile, 'utf8'));
if (kept.contracts.firstWallet !== wallet) throw new Error('This key does not own the first wallet');

const guard = await sdk.readEnclaveGuard(url);
const { proof } = guard;
const identity = await sdk.checkGuardProof(proof, network);
if (identity !== guard.identity) throw new Error('The guard claims to be another program');
sdk.readSettings(guard);
const agent = sdk.openAgentAccount({
  network,
  contractId: wallet,
  // Another program gets another agent, so that no rule for an older one is left over.
  seed: sha256(`veto402:enclave-agent:${identity}:${payer.secret()}`).toString('hex'),
  guard: { url, publicKey: identity },
});

/** Does `work` unless the ledger shows that it is done, and keeps the transaction that proves it. */
async function step(name, title, isDone, work) {
  if (!(await isDone())) {
    kept.transactions[name] = (await work()).txHash;
    writeFileSync(publicFile, `${JSON.stringify(kept, null, 2)}\n`);
  }
  console.log(`  ✓  ${title}\n     ${sdk.explorerTxUrl(kept.transactions[name], network)}`);
}
/** Whether an earlier run did a step for this same program. */
const before = kept.enclave === identity;
kept.enclave = identity;

const challenge = await fetch(SHOP);
const offers = sdk.decodeBase64Json(challenge.headers.get('payment-required'));
const offer = offers.accepts.find((option) => option.asset === usdc);
if (!offer) throw new Error(`${SHOP} does not sell for USDC on ${title}`);
const balance = async () => BigInt(await sdk.readTokenBalance(wallet, usdc, network));

console.log(`\n${title}, wallet ${wallet}\nGuard ${identity}\n`);

await step(
  'enclaveProof',
  'The contract checked Intel’s proof, up to Intel’s root key',
  async () => (await sdk.readProvenUntil(identity, proof.key, network)) > Date.now() / 1000 + 3600,
  () => sdk.submitGuardProof(payer, proof, network)
);
await step(
  'enclaveRule',
  `The owner lets an agent buy only “${PURPOSE}”, and only together with that program`,
  async () => (await sdk.readAgentAccess(agent)).guarded.length > 0,
  () =>
    sdk.submitAddRule(
      owner,
      wallet,
      sdk.guardRule({
        agentPublicKey: agent.agentKeypair.publicKey(),
        guardPublicKey: identity,
        limits: { merchants: [offer.payTo], ...LIMITS, purpose: PURPOSE },
        asset: usdc,
        name: 'Enclave agent',
        network,
      })
    )
);
await step(
  'enclavePurchase',
  `The agent bought it from ${new URL(SHOP).host}, and the enclave signed`,
  () => before && Boolean(kept.transactions.enclavePurchase),
  async () => {
    const result = await new sdk.VetoX402Client({ smartAccount: agent }).pay(SHOP, { intent: INTENT });
    if (!result.settledOnChain) {
      throw new Error(`The purchase is not on the ledger: ${result.errorReason ?? result.status}`);
    }
    return { txHash: result.explorerUrl.split('/').at(-1) };
  }
);
await step(
  'enclaveTheft',
  'Whoever steals everything from the agent’s machine still cannot pay: the contract refused',
  () => before && Boolean(kept.transactions.enclaveTheft),
  async () => {
    const money = await balance();
    // The enclave signs one more honest purchase, which is not sent. It only shows what a payment reads.
    const coSign = (_, { vault, nonce, signatureExpirationLedger, contextRuleId, accountVersion }) =>
      sdk.requestCoSignature(agent.remoteGuard, {
        intent: INTENT,
        purchase: { url: SHOP },
        payload: { ...offers, accepts: [offer] },
        ...{ vault, nonce, signatureExpirationLedger, contextRuleId, accountVersion },
      });
    const opts = { asset: usdc, feesSponsored: true };
    const { xdr: allowed } = await sdk.prepareAccountPayment(agent, offer.payTo, offer.amount, coSign, opts);
    const thief = { agentKeyOnly: true, asset: usdc, allowed };
    const result = await sdk.submitAccountTheft(agent, offer.payTo, offer.amount, payer, thief);
    if (result.errorCode !== MissingRiskCoSignature || (await balance()) !== money) {
      throw new Error('The contract did not refuse this');
    }
    return result;
  }
);

const guardFile = resolve(root, 'apps/web/public/enclave-guard.json');
const shown = existsSync(guardFile) && JSON.parse(readFileSync(guardFile, 'utf8'));
if (!args.testnet || shown?.network !== 'mainnet') {
  const transactions = Object.entries(kept.transactions).filter(([name]) => name.startsWith('enclave'));
  const published = { network, url, ...guard, transactions: Object.fromEntries(transactions) };
  writeFileSync(guardFile, `${JSON.stringify(published, null, 2)}\n`);
}
const xlm = await sdk.readSpendableXlm(payer.publicKey(), network);
console.log(`
The wallet still has ${Number(await balance()) / 1e7} USDC. Left for network fees: ${Number(xlm) / 1e7} XLM.`);
