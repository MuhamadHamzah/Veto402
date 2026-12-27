#!/usr/bin/env node
// Keeps the public Veto402 contracts on Stellar Testnet live for another 170 days, and the contracts
// of OpenZeppelin that wallets need. Testnet archives contracts that nobody used for a week, and the
// first payment after that costs more than an x402 facilitator accepts. Anyone may run this: it
// needs no key and pays with free Testnet XLM.
import { ledger, newAccount, stellar } from './lib/testnet.mjs';

const { xdr } = stellar;
const { OPENZEPPELIN_TESTNET, TESTNET_WASM_HASHES } = ledger;

const instances = [
  ledger.TESTNET_FACTORY_ID,
  ledger.TESTNET_POLICY_ID,
  ledger.TESTNET_VERIFIER_ID,
  OPENZEPPELIN_TESTNET.ED25519_VERIFIER_ID,
  OPENZEPPELIN_TESTNET.WEBAUTHN_VERIFIER_ID,
].map(ledger.instanceKey);
const { entries } = await ledger.server().getLedgerEntries(...instances);
const hashes = new Set([
  ...Object.values(TESTNET_WASM_HASHES),
  OPENZEPPELIN_TESTNET.ACCOUNT_WASM_HASH,
]);
for (const { val } of entries) {
  hashes.add(Buffer.from(val.contractData.val.instance.executable.wasmHash.toXDR()).toString('hex'));
}
const codes = [...hashes].map((hash) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') }))
);

const { keypair } = await newAccount();
const { txHash } = await ledger.extendLifetime(keypair, [...instances, ...codes], 170);
console.log(ledger.explorerTxUrl(txHash));
