import { readFileSync } from 'node:fs';
import { StrKey, hash, xdr } from '@stellar/stellar-sdk';
import { DEMO_MERCHANT, TESTNET_POLICY_ID, addr, dataKey } from '../../src/ledger.js';
import { NETWORKS } from '../../src/network.js';
import { writePurchases, type AllowedPurchases } from '../../src/purpose.js';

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

const key = (contract: string, ...parts: xdr.ScVal[]) =>
  dataKey(contract, xdr.ScVal.scvVec(parts)).toXDR('base64');

export const ruleKey = (id: number) =>
  key(recorded.contractId, xdr.ScVal.scvSymbol('ContextRuleData'), xdr.ScVal.scvU32(id));

const limitsKey = (id: number) =>
  key(
    TESTNET_POLICY_ID,
    xdr.ScVal.scvSymbol('Rule'),
    addr(recorded.contractId),
    xdr.ScVal.scvU32(id)
  );

const remove = (entries: Record<string, string>, keys: string[]) =>
  Object.fromEntries(Object.entries(entries).filter(([name]) => !keys.includes(name)));

/** The recorded entries after the owner removed these rules. */
export const without = (...ruleIds: number[]) => remove(recorded.entries, ruleIds.map(ruleKey));

/** The same entries after the ledger archived the limits of a rule. */
export const withoutLimits = (entries: Record<string, string>, ruleId: number) =>
  remove(entries, [limitsKey(ruleId)]);

/** The same entries with another text in the limits of rule 2, as its owner's software stored it. */
function withText(entries: Record<string, string>, text: string) {
  const name = limitsKey(2);
  const entry = Buffer.from(entries[name]!, 'base64').toString('latin1');
  // The ledger stores the length before a text, and fills it up to a multiple of four.
  const length = String.fromCharCode(text.length >> 8, text.length & 255);
  const stored = `\0\0${length}${text}${'\0'.repeat(-text.length & 3)}`;
  const changed = entry.replace('\0\0\0\x18Weather data for Jakarta', () => stored);
  return { ...entries, [name]: Buffer.from(changed, 'latin1').toString('base64') };
}

export const withEmptyPurpose = () => withText(recorded.entries, '');

export const withPurchases = (entries: Record<string, string>, allowed: AllowedPurchases) =>
  withText(entries, writePurchases(allowed, [DEMO_MERCHANT])!);

/** The same entries, as if the account had been made on Mainnet: with the contracts that are there. */
export function onMainnet(entries: Record<string, string>) {
  const { testnet, mainnet } = NETWORKS;
  const hex = (address: string) => Buffer.from(StrKey.decodeContract(address)).toString('hex');
  const swap = (base64: string) => {
    let bytes = Buffer.from(base64, 'base64').toString('hex');
    for (const name of ['policyId', 'guardVerifierId', 'ed25519VerifierId', 'xlm'] as const) {
      bytes = bytes.replaceAll(hex(testnet[name]), hex(mainnet[name]));
    }
    return Buffer.from(bytes, 'hex').toString('base64');
  };
  return Object.fromEntries(Object.entries(entries).map(([key, entry]) => [swap(key), swap(entry)]));
}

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
