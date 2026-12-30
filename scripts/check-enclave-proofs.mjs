#!/usr/bin/env node
// Sends Intel's proofs of six real machines to `veto-enclave-verifier` on Stellar Testnet, then the
// same proof with single bits changed. The calls are only simulated, so this needs no account and
// costs nothing. Needs `pnpm build`.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ledger, root, stellar } from './lib/testnet.mjs';

const CONTRACT = 'CC4VAWV55CKQPVLPWJTSQVNSMLCJO4X4BZJ4T7ELDTRDRSTVGDY376XL';
const { scvBytes, scvVec } = stellar.xdr.ScVal;

/** The proof and the events that the machine recorded about its program. */
function read(name) {
  const file = resolve(root, `contracts/veto-enclave-verifier/fixtures/${name}.hex`);
  const [quote, ...log] = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => Buffer.from(line, 'hex'));
  return { quote, log };
}

async function check(label, { quote, log }) {
  const args = [scvBytes(quote), scvVec(log.map((event) => scvBytes(event)))];
  try {
    const proven = await ledger.readContract(ledger.server('testnet'), CONTRACT, 'check', args);
    console.log(`  accepted  ${label}  ${Buffer.from(proven.identity).toString('hex')}`);
    return true;
  } catch (error) {
    console.log(`  refused   ${label}  ${error.message.split('\n')[0]}`);
    return false;
  }
}

/** Changes one bit. */
function changed(bytes, at) {
  const copy = Buffer.from(bytes);
  copy[at] ^= 1;
  return copy;
}

console.log(`${CONTRACT} on Stellar Testnet\n\nReal machines, with the identity of each`);
const machines = [
  'dstack-getquote',
  'dstack-report',
  'phala',
  'google-cos',
  'google-spr',
  'automata',
];
let correct = true;
for (const name of machines) correct &&= await check(name.padEnd(15), read(name));

console.log('\nThe first one with a single bit changed');
const { quote, log } = read(machines[0]);
const compose = log.findIndex((event) => event.includes(':compose-hash:'));
const changes = {
  'the system   ': { quote: changed(quote, 472), log },
  'the program  ': { quote, log: log.with(compose, changed(log[compose], 49)) },
  'its own words': { quote: changed(quote, 568), log },
  'debug mode   ': { quote: changed(quote, 168), log },
};
for (const [label, proof] of Object.entries(changes)) correct &&= !(await check(label, proof));
process.exit(correct ? 0 : 1);
