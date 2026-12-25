#!/usr/bin/env node
// Uploads the built vault contracts to Stellar Testnet and creates a new fleet factory for them.
// Existing factories and vaults are not touched. Needs `stellar contract build` first.
// The factory's admin key is written to .stellar/, which git ignores.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { Address, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative, xdr } =
  createRequire(resolve(root, 'packages/sdk/package.json'))('@stellar/stellar-sdk');

const server = new rpc.Server(process.env.VETO_TESTNET_RPC || 'https://soroban-testnet.stellar.org');
const admin = Keypair.random();

async function submit(operation) {
  const tx = new TransactionBuilder(await server.getAccount(admin.publicKey()), {
    fee: '1000000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(admin);
  const { hash, status, errorResult } = await server.sendTransaction(prepared);
  if (status === 'ERROR') throw new Error(`Rejected: ${JSON.stringify(errorResult)}`);
  const result = await server.pollTransaction(hash, { attempts: 40 });
  if (result.status !== 'SUCCESS') throw new Error(`Transaction ${hash}: ${result.status}`);
  return { hash, value: result.returnValue && scValToNative(result.returnValue) };
}

const read = (name) => readFileSync(resolve(root, `target/wasm32v1-none/release/${name}.wasm`));
const sha256 = (data) => createHash('sha256').update(data).digest();

const funded = await fetch(`https://friendbot.stellar.org/?addr=${admin.publicKey()}`);
if (!funded.ok) throw new Error(`Friendbot: HTTP ${funded.status}`);

const hashes = {};
for (const name of ['veto_vault', 'veto_vault_v2', 'veto_fleet_factory']) {
  const wasm = read(name);
  hashes[name] = sha256(wasm);
  const { hash } = await submit(Operation.uploadContractWasm({ wasm }));
  console.log(name, hashes[name].toString('hex'), hash);
}
const created = await submit(
  Operation.createCustomContract({
    address: Address.fromString(admin.publicKey()),
    wasmHash: hashes.veto_fleet_factory,
    salt: randomBytes(32),
  })
);
const factoryId = String(created.value);
mkdirSync(resolve(root, '.stellar'), { recursive: true });
writeFileSync(
  resolve(root, `.stellar/factory-${factoryId}.json`),
  JSON.stringify({ factoryId, adminSecret: admin.secret() }, null, 2),
  { mode: 0o600 }
);
const init = await submit(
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
console.log('factory', factoryId, init.hash);
