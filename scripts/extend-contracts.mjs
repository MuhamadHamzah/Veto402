#!/usr/bin/env node
// Keeps the contracts live that a payment under Veto402 needs: ours, and those of OpenZeppelin.
// Stellar archives a contract when nobody has paid for its storage for some time, and the first
// payment after that costs more than an x402 facilitator accepts. Anyone may pay, for everybody.
//
//   node scripts/extend-contracts.mjs            Testnet, for 170 days, with free money
//   node scripts/extend-contracts.mjs --mainnet  real money: for 120 days, whatever has less than 60 left
//
// Needs `pnpm build` first. On Mainnet it pays with the key that scripts/launch-mainnet.mjs made.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ledger, newAccount, root, sdk, stellar } from './lib/testnet.mjs';

const { Keypair, xdr } = stellar;
const LEDGERS_PER_DAY = 17_280;
const network = process.argv.includes('--mainnet') ? 'mainnet' : 'testnet';
const { atLeast, days } = { testnet: { atLeast: 170, days: 170 }, mainnet: { atLeast: 60, days: 120 } }[network];
const server = ledger.server(network);

const { policyId, guardVerifierId, enclaveVerifierId, ed25519VerifierId, webauthnVerifierId } =
  sdk.NETWORKS[network];
const contracts = [policyId, guardVerifierId, enclaveVerifierId, ed25519VerifierId, webauthnVerifierId];
const hashes = [ledger.ACCOUNT_WASM_HASH];
if (network === 'testnet') {
  contracts.push(ledger.TESTNET_FACTORY_ID);
  hashes.push(...Object.values(ledger.TESTNET_WASM_HASHES));
}

const instances = contracts.map(ledger.instanceKey);
const { entries } = await server.getLedgerEntries(...instances);
for (const { val } of entries) {
  hashes.push(ledger.toHex(val.contractData.val.instance.executable.wasmHash.toXDR()));
}
const codes = [...new Set(hashes)].map((hash) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') }))
);
const everything = await server.getLedgerEntries(...instances, ...codes);
const daysLeft = (entry) => (entry.liveUntilLedgerSeq - everything.latestLedger) / LEDGERS_PER_DAY;
const due = everything.entries.filter((entry) => daysLeft(entry) < atLeast);

if (due.length === 0) {
  const shortest = Math.floor(Math.min(...everything.entries.map(daysLeft)));
  console.log(`Nothing to do: everything is paid for at least ${shortest} more days`);
  process.exit(0);
}

async function openPayer() {
  if (network === 'testnet') return (await newAccount()).keypair;
  const file = resolve(root, '.stellar/mainnet-launch-key.json');
  if (!existsSync(file)) throw new Error('Run scripts/launch-mainnet.mjs first. Its key pays for this');
  return Keypair.fromSecret(JSON.parse(readFileSync(file, 'utf8')).payer);
}
const payer = await openPayer();
const has = async () =>
  Number((await ledger.readSpendableXlm(payer.publicKey(), network)) ?? 0) / 10_000_000;
const before = await has();
try {
  const { txHash } = await ledger.extendLifetime(server, payer, due.map(({ key }) => key), days);
  console.log(`Paid for ${due.length} of ${everything.entries.length} entries, ${days} days from now`);
  console.log(`${ledger.explorerTxUrl(txHash, network)}\nCost: ${(before - (await has())).toFixed(2)} XLM`);
} catch (err) {
  console.log(`Nothing was paid: ${err.message}`);
  if (network === 'mainnet') console.log(`${payer.publicKey()} can spend ${before} XLM. Send it some more`);
  process.exitCode = 1;
}
