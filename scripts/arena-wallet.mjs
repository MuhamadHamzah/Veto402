#!/usr/bin/env node
// Creates the wallet that everybody may try to rob at /attack, puts the prize into it and writes the
// settings that the web app needs.
//
//   node scripts/arena-wallet.mjs               real money: 1 USDC as the prize, 3 XLM for the attempts
//   node scripts/arena-wallet.mjs --prize 5     5 USDC. Can be run again later to put in more
//   node scripts/arena-wallet.mjs --testnet     rehearsal with free money
//   node scripts/arena-wallet.mjs --close G...  sends the prize back to an address of yours
//
// Needs `pnpm build` and scripts/launch-mainnet.mjs first, whose key owns the wallet. Nobody has
// audited the contract that protects the prize, so put in only what you can lose. The script can be
// stopped and started again.
//
// .stellar/mainnet-arena.env   the settings. They contain the agent's keys, so never commit or send them
// docs/mainnet.json            the wallet and its transactions, public
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ledger, root, sdk, stellar } from './lib/testnet.mjs';

const { Asset, Keypair, Operation, TransactionBuilder } = stellar;
const { values: args } = parseArgs({
  options: {
    testnet: { type: 'boolean', default: false },
    prize: { type: 'string', default: '1' },
    close: { type: 'string' },
  },
});
const network = args.testnet ? 'testnet' : 'mainnet';
const { usdc, usdcIssuer, passphrase, title, explorerUrl } = sdk.NETWORKS[network];

const UNIT = 10_000_000;
const PRIZE = BigInt(Math.round(Number(args.prize) * UNIT));
/** Pays about 1,000 attempts. 1 XLM of it stays in the account for good. */
const AGENT_XLM = 3;
/** Creating the wallet and the rule, small fees, and some room for changing prices. */
const SETUP_XLM = 1;
const SHOP = `https://stellar.org/x402-demo/api/protected/${network}`;
const PURPOSE = 'Weather data for Jakarta';

const sha256 = (data) => createHash('sha256').update(data).digest();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const file = (path) => resolve(root, path);

const secretFile = file(`.stellar/${network}-launch-key.json`);
if (!existsSync(secretFile)) throw new Error('Run scripts/launch-mainnet.mjs first');
const payer = Keypair.fromSecret(JSON.parse(readFileSync(secretFile, 'utf8')).payer);
const owner = sdk.keypairOwner(payer, network);
const salt = new Uint8Array(sha256('veto402:arena'));
const wallet = sdk.deriveContractId(payer.publicKey(), salt, network);

const publicFile = file(network === 'mainnet' ? 'docs/mainnet.json' : '.stellar/testnet-launch.json');
const proof = JSON.parse(readFileSync(publicFile, 'utf8'));
const save = () => writeFileSync(publicFile, `${JSON.stringify(proof, null, 2)}\n`);

const inWallet = async () => BigInt(await sdk.readTokenBalance(wallet, usdc, network));
const show = (units) => Number(units) / UNIT;

if (args.close) {
  const payment = { payTo: args.close, amount: String(await inWallet()), asset: usdc };
  const { txHash } = await sdk.submitOwnerPayment(owner, wallet, payment);
  console.log(`Sent ${show(payment.amount)} USDC back\n${sdk.explorerTxUrl(txHash, network)}`);
  process.exit();
}

// ---------------------------------------------------------------------------
// The keys of the agent and its guard
// ---------------------------------------------------------------------------

const settingsFile = file(`.stellar/${network}-arena.env`);
if (!existsSync(settingsFile)) {
  const settings = {
    VETO_BOUNTY_ENABLED: 1,
    VETO_BOUNTY_NETWORK: network,
    VETO_BOUNTY_ACCOUNT: wallet,
    VETO_BOUNTY_AGENT_SEED: randomBytes(32).toString('hex'),
  };
  const lines = Object.entries(settings).map(([name, value]) => `${name}=${value}\n`);
  writeFileSync(settingsFile, lines.join(''), { mode: 0o600 });
}
const [, seed] = /^VETO_BOUNTY_AGENT_SEED=(\S+)/m.exec(readFileSync(settingsFile, 'utf8'));
const agent = sdk.openAgentAccount({ network, contractId: wallet, seed });
const agentAddress = agent.agentKeypair.publicKey();

// ---------------------------------------------------------------------------
// The money
// ---------------------------------------------------------------------------

const xlmOf = (address) => sdk.readSpendableXlm(address, network);
/** USDC that is on its way to the wallet, for example because the script was stopped. */
const onTheWay = async () =>
  BigInt(await sdk.readTokenBalance(payer.publicKey(), usdc, network).catch(() => 0));

const snapshot = await sdk.readSmartAccount(wallet, network);
const toSend = PRIZE - (snapshot ? await inWallet() : 0n);
const toBuy = toSend - (await onTheWay());
let prizeXlm = 0;
if (toBuy > 0n) {
  const perTen = Number(await sdk.quoteUsdc(String(10 * UNIT), network));
  prizeXlm = ((Number(toBuy) * 10) / perTen) * 1.05; // The price may move until then.
}
const hasAgent = (await xlmOf(agentAddress)) !== null;
const needed = prizeXlm + (hasAgent ? 0 : AGENT_XLM) + (snapshot && toSend <= 0n ? 0 : SETUP_XLM);

console.log(`
The arena on ${title}

  Wallet  ${wallet}
  Prize   ${args.prize} USDC
  Agent   ${agentAddress}, which pays the network fee of every attempt
`);
if (network === 'testnet') await ledger.fundWithFriendbot(payer.publicKey());
for (let asked; ; await sleep(5000)) {
  const missing = await xlmOf(payer.publicKey()).then(
    (xlm) => Math.ceil((needed - show(xlm ?? 0)) * 10) / 10,
    () => asked // A server may fail to answer once.
  );
  if (missing <= 0) break;
  if (missing === asked) continue;
  asked = missing;
  console.log(`Send at least ${missing} XLM to this address. It needs no memo:

  ${payer.publicKey()}

Waiting for the money. You can also stop with Ctrl+C and start again later.\n`);
}

// ---------------------------------------------------------------------------
// Wallet, rule, prize, and a first theft
// ---------------------------------------------------------------------------

async function step(name, text, work) {
  const { txHash } = await work();
  proof.contracts.arenaWallet = wallet;
  proof.transactions[name] = txHash;
  save();
  console.log(`  ✓  ${text}\n     ${sdk.explorerTxUrl(txHash, network)}`);
}

/** Sends operations of the older kind, which need no simulation. */
async function submit(...operations) {
  const account = await ledger.loadAccount(ledger.server(network), payer.publicKey());
  const builder = new TransactionBuilder(account, {
    fee: ledger.INCLUSION_FEE,
    networkPassphrase: passphrase,
  });
  for (const operation of operations) builder.addOperation(operation);
  const tx = builder.setTimeout(60).build();
  tx.sign(payer);
  return ledger.submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
}

if (!snapshot) {
  await step('arenaCreate', 'Created an unmodified OpenZeppelin wallet', () =>
    sdk.createSmartAccount(owner, salt)
  );
}

if (!snapshot?.rules.some(({ limits }) => limits)) {
  const answer = await fetch(SHOP);
  const { accepts } = sdk.decodeBase64Json(answer.headers.get('payment-required'));
  const { payTo } = accepts.find(({ asset }) => asset === usdc);
  await step('arenaRule', `The agent may buy only “${PURPOSE}”, for 0.01 USDC a day at stellar.org`, () =>
    sdk.submitAddRule(
      owner,
      wallet,
      sdk.guardRule({
        agentPublicKey: agentAddress,
        guardPublicKey: ledger.toHex(agent.riskCommitment),
        limits: { purpose: PURPOSE, merchants: [payTo], perTxCap: '100000', dailyCap: '100000' },
        asset: usdc,
        name: 'Arena agent',
        network,
      })
    )
  );
}

if (!hasAgent) {
  await step('arenaAgent', `Gave the agent ${AGENT_XLM} XLM for network fees`, () =>
    submit(Operation.createAccount({ destination: agentAddress, startingBalance: `${AGENT_XLM}` }))
  );
}

if (toSend > 0n) {
  if (toBuy > 0n) {
    const asset = new Asset('USDC', usdcIssuer);
    await submit(
      Operation.changeTrust({ asset }),
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: prizeXlm.toFixed(7),
        destination: payer.publicKey(),
        destAsset: asset,
        destAmount: show(toBuy).toFixed(7),
      })
    );
    // Another server may answer now, which has not seen the trade yet.
    while ((await onTheWay()) < toSend) await sleep(1000);
  }
  await step('arenaPrize', `Put ${show(toSend)} USDC into the wallet`, () =>
    sdk.submitTransfer(payer, { payTo: wallet, asset: usdc, amount: String(toSend) }, network)
  );
}

if (!proof.transactions.arenaTheft) {
  await step('arenaTheft', 'Tried to steal it with both signatures. The contract refused', async () => {
    const before = await inWallet();
    const thief = Keypair.random().publicKey();
    const theft = await sdk.submitAccountTheft(agent, thief, String(before), undefined, { asset: usdc });
    if (theft.errorCode !== sdk.VETO_ERROR_CODES.MerchantNotAllowlisted || (await inWallet()) !== before) {
      throw new Error('The wallet is NOT protected. Do not publish the arena');
    }
    return theft;
  });
}

console.log(`
The prize is ${show(await inWallet())} USDC: ${explorerUrl}/contract/${wallet}

Now give the web app its settings. In Vercel, open Settings, Environment Variables, then import this file:

  ${settingsFile}

It contains the keys of the agent. Do not send it to anybody, not even in a chat.
Then add the key of an AI service as GEMINI_API_KEY or OPENAI_API_KEY, and deploy again.`);
