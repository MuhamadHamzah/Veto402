#!/usr/bin/env node
// Keeps the public Veto402 contracts on Stellar Testnet live for another 170 days. Testnet archives
// contracts that nobody used for a week, and the first payment after that costs more than an x402
// facilitator accepts. Anyone may run this: it needs no key and pays with free Testnet XLM.
import { ledger, newAccount, stellar } from './lib/testnet.mjs';

const { xdr } = stellar;
const { TESTNET_FACTORY_ID, TESTNET_POLICY_ID, TESTNET_VERIFIER_ID, TESTNET_WASM_HASHES } = ledger;

const instances = [TESTNET_FACTORY_ID, TESTNET_POLICY_ID, TESTNET_VERIFIER_ID].map(
  ledger.instanceKey
);
const { entries } = await ledger.server().getLedgerEntries(...instances);
const hashes = new Set(Object.values(TESTNET_WASM_HASHES));
for (const { val } of entries) {
  hashes.add(Buffer.from(val.contractData.val.instance.executable.wasmHash.toXDR()).toString('hex'));
}
const codes = [...hashes].map((hash) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') }))
);

const { keypair } = await newAccount();
const { txHash } = await ledger.extendLifetime(keypair, [...instances, ...codes], 170);
console.log(ledger.explorerTxUrl(txHash));
