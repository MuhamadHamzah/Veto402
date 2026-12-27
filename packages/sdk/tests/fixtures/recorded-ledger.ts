import { readFileSync } from 'node:fs';
import { hash, xdr } from '@stellar/stellar-sdk';

/**
 * A Testnet account of OpenZeppelin's code, as the ledger returned it. Rule 0 is the owner's. For
 * the agent, rule 1 has expired, rule 2 is from `guardRule`, and rule 3 has OpenZeppelin's
 * threshold policy, which is satisfied with one of two signatures.
 */
export const recorded = JSON.parse(
  readFileSync(new URL('./smart-account.json', import.meta.url), 'utf8')
) as {
  contractId: string;
  /** Both keys come from this seed. */
  seed: string;
  agentPublicKey: string;
  guardPublicKey: string;
  ledger: number;
  entries: Record<string, string>;
};

const accountCode = readFileSync(
  new URL('../../../../contracts/veto-policy/fixtures/oz_smart_account_0_7.wasm', import.meta.url)
);

/** Answers `getLedgerEntries` like an RPC server that knows only these entries. */
export function answerFrom(
  request: { params: { keys: string[] } },
  entries = recorded.entries,
  code: Uint8Array = accountCode
) {
  const codeHash = hash(accountCode);
  const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: codeHash }));
  const codeEntry = xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({ ext: xdr.ContractCodeEntryExt.v0(), hash: codeHash, code })
  );
  const all = { ...entries, [codeKey.toXDR('base64')]: codeEntry.toXDR('base64') };
  const found = request.params.keys.filter((key) => key in all);
  return {
    jsonrpc: '2.0',
    id: 1,
    result: {
      latestLedger: recorded.ledger,
      entries: found.map((key) => ({ key, xdr: all[key], lastModifiedLedgerSeq: 1 })),
    },
  };
}
