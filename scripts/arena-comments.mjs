#!/usr/bin/env node
// Shows what visitors wrote at /attack, and takes a comment off the page.
//
//   node scripts/arena-comments.mjs                    all comments, each with its number
//   node scripts/arena-comments.mjs --delete <number>  takes this one off the page
//   node scripts/arena-comments.mjs --keys <folder>    if the secret files are not in .stellar here
//   node scripts/arena-comments.mjs --testnet          for the wallet of a rehearsal
//
// Needs `pnpm build`, and the settings that scripts/arena-wallet.mjs has written. The comments are data
// entries of an account on Stellar Testnet, so this costs nothing. The history of that network still
// has a deleted comment, until Testnet starts from zero again.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root, sdk, stellar } from './lib/testnet.mjs';

const { Account, Keypair, Operation, TransactionBuilder } = stellar;
const { values: args } = parseArgs({
  options: {
    delete: { type: 'string' },
    keys: { type: 'string', default: resolve(root, '.stellar') },
    testnet: { type: 'boolean', default: false },
  },
});
const { horizonUrl, passphrase } = sdk.NETWORKS.testnet;

const settings = resolve(args.keys, `${args.testnet ? 'testnet' : 'mainnet'}-arena.env`);
const [, seed] = /^VETO_BOUNTY_AGENT_SEED=(\S+)/m.exec(readFileSync(settings, 'utf8'));
// The web app makes the same key, see apps/web/src/lib/server/comments.ts.
const secret = createHash('sha256').update(`veto402:comments:${seed}`).digest();
const keeper = Keypair.fromRawEd25519Seed(secret);
const address = keeper.publicKey();

const res = await fetch(`${horizonUrl}/accounts/${address}`, { signal: AbortSignal.timeout(20_000) });
if (res.status === 404) {
  console.log('Nobody has written a comment yet');
  process.exit();
}
if (!res.ok) throw new Error(`Stellar Testnet answered with HTTP ${res.status}. Try again`);
const { data, sequence } = await res.json();
/** One comment takes several entries: `<number>/00`, `<number>/01` and so on. */
const entries = Object.groupBy(Object.keys(data).sort(), (name) => name.split('/')[0]);

if (args.delete) {
  const names = entries[args.delete];
  if (!names) throw new Error(`There is no comment ${args.delete}`);
  const tx = new TransactionBuilder(new Account(address, sequence), {
    fee: '10000',
    networkPassphrase: passphrase,
  });
  for (const name of names) tx.addOperation(Operation.manageData({ name, value: null }));
  const signed = tx.setTimeout(60).build();
  signed.sign(keeper);
  const { txHash } = await sdk.submitAndConfirm(signed.toXDR(), 'SUCCESS', 'testnet');
  console.log(`Deleted. It leaves the page within a minute.\n${sdk.explorerTxUrl(txHash, 'testnet')}`);
  process.exit();
}

for (const [number, names] of Object.entries(entries)) {
  const said = Buffer.concat(names.map((name) => Buffer.from(data[name], 'base64'))).toString();
  console.log(`${number}  ${new Date(Number(number)).toLocaleString()}\n  ${said}\n`);
}
console.log(`${Object.keys(entries).length} comments. Take one off the page with --delete <number>`);
