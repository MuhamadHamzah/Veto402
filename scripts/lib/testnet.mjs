// Shared by the scripts that send transactions to Stellar Testnet. Needs `pnpm build` first.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const load = (...path) => import(pathToFileURL(resolve(root, 'packages/sdk', ...path)).href);

export const [sdk, ledger, payment] = await Promise.all(
  ['index', 'ledger', 'payment'].map((name) => load(`dist/${name}.js`))
);
// The copy that the SDK imports too. It does not accept values made by the CommonJS copy.
const { resolve: find } = createRequire(resolve(root, 'packages/sdk/package.json'));
export const stellar = await load(dirname(find('@stellar/stellar-sdk')), '../esm/index.js');

/** Reads a contract built with `stellar contract build`. */
export function readWasm(name) {
  const wasm = readFileSync(resolve(root, `target/wasm32v1-none/release/${name}.wasm`));
  return { wasm, hash: createHash('sha256').update(wasm).digest() };
}

/** Creates an account with free Testnet XLM and a function that sends one operation from it. */
export async function newAccount() {
  const keypair = stellar.Keypair.random();
  await ledger.fundWithFriendbot(keypair.publicKey());
  const submit = async (operation) => {
    const tx = await ledger.simulateAndSign(ledger.server('testnet'), keypair, operation);
    return ledger.submitAndConfirm(tx.toXDR());
  };
  return { keypair, submit };
}
