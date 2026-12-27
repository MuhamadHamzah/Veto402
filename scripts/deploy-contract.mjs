#!/usr/bin/env node
// Uploads one contract that has no owner and no settings, and creates it on Stellar Testnet.
// Needs `stellar contract build` first.
//
//   node scripts/deploy-contract.mjs veto_policy
import { randomBytes } from 'node:crypto';
import { newAccount, readWasm, stellar } from './lib/testnet.mjs';

const { Address, Operation } = stellar;
const { wasm, hash } = readWasm(process.argv[2]);
const { keypair, submit } = await newAccount();

await submit(Operation.uploadContractWasm({ wasm }));
const { result, txHash } = await submit(
  Operation.createCustomContract({
    address: Address.fromString(keypair.publicKey()),
    wasmHash: hash,
    salt: randomBytes(32),
  })
);
console.log({ contract: result, wasmHash: hash.toString('hex'), txHash });
