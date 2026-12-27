#!/usr/bin/env node
// Uploads the built vault contracts to Stellar Testnet and creates a new fleet factory for them.
// Existing factories and vaults are not touched. Needs `stellar contract build` first.
// The factory's admin key is written to .stellar/, which git ignores.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { newAccount, readWasm, root, stellar } from './lib/testnet.mjs';

const { Address, Operation, xdr } = stellar;
const { keypair: admin, submit } = await newAccount();

const hashes = {};
for (const name of ['veto_vault', 'veto_vault_v2', 'veto_fleet_factory']) {
  const { wasm, hash } = readWasm(name);
  hashes[name] = hash;
  const { txHash } = await submit(Operation.uploadContractWasm({ wasm }));
  console.log(name, hash.toString('hex'), txHash);
}
const { result: factoryId } = await submit(
  Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()),
    wasmHash: hashes.veto_fleet_factory,
    salt: randomBytes(32),
  })
);
mkdirSync(resolve(root, '.stellar'), { recursive: true });
writeFileSync(
  resolve(root, `.stellar/factory-${factoryId}.json`),
  JSON.stringify({ factoryId, adminSecret: admin.secret() }, null, 2),
  { mode: 0o600 }
);
const { txHash } = await submit(
  Operation.invokeContractFunction({
    contract: factoryId,
    function: 'init',
    args: [
      Address.fromString(admin.publicKey()).toScVal(),
      xdr.ScVal.scvString('veto-vault'),
      xdr.ScVal.scvBytes(hashes.veto_vault),
    ],
  })
);
console.log('factory', factoryId, txHash);
