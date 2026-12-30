/**
 * A guard in an Intel TDX enclave, a machine that not even its operator can look into. The guard makes
 * its key there, and the chip proves which program made it. The contract `veto-enclave-verifier` checks
 * that proof on the ledger, up to Intel's root key. So an owner trusts a program instead of whoever
 * holds a key. Must stay free of Node-only imports, because owners check a guard in the browser.
 */
import { Operation, xdr, type Keypair } from '@stellar/stellar-sdk';
import {
  LedgerError,
  dataKey,
  fromHex,
  readContract,
  readValues,
  server,
  simulateAndSign,
  submitAndConfirm,
  toHex,
  u64,
  type SubmittedTx,
} from './ledger.js';
import { NETWORKS, type NetworkName } from './network.js';
import { isEnclaveIdentity, sha256, type PayingAccount } from './payment.js';

const KEY_CONTEXT = 'veto402:enclave-key:v1';
const REQUEST_TIMEOUT_MS = 30_000;
/** A payment has to reach the ledger while the proof still counts. */
const MIN_SECONDS_LEFT = 600;

/** Shows which program holds a key. Everything but the date is hex. */
export interface GuardProof {
  /** SHA-256 of the guard's ML-DSA-44 public key. */
  key: string;
  /** Until when the guard may sign with it, in seconds since 1970. */
  validUntil: number;
  /** What the chip signed. */
  quote: string;
  /** What the machine recorded about the program when it started. */
  log: string[];
}

/** What a guard in an enclave says about itself. Only the contract can tell whether it is true. */
export interface EnclaveGuard {
  /** Stands for the program, its machine and nothing else. Rules name it instead of a key. */
  identity: string;
  proof: GuardProof;
  /** The settings that the program was started with. Their SHA-256 is in the log of the proof. */
  program: string;
}

/** What the chip has to sign (64 bytes, hex), so that a proof is about this key and this date. */
export function reportData(key: Uint8Array, validUntil: number): string {
  const date = new Uint8Array(8);
  new DataView(date.buffer).setBigUint64(0, BigInt(validUntil));
  const statement = Uint8Array.from([...new TextEncoder().encode(KEY_CONTEXT), ...key, ...date]);
  return toHex(sha256(statement)).padEnd(128, '0');
}

function verifierOn(network: NetworkName): string {
  const { title, enclaveVerifierId } = NETWORKS[network];
  if (!enclaveVerifierId) throw new LedgerError(`${title} cannot check an enclave yet`);
  return enclaveVerifierId;
}

const bytes = (hex: string) => xdr.ScVal.scvBytes(fromHex(hex));
const evidence = ({ quote, log }: GuardProof) => [bytes(quote), xdr.ScVal.scvVec(log.map(bytes))];

/**
 * Lets the contract check a proof without sending anything to the ledger. Returns the identity of the
 * guard. Throws if the proof is wrong, or about another key.
 */
export async function checkGuardProof(
  proof: GuardProof,
  network: NetworkName = 'testnet'
): Promise<string> {
  const contract = verifierOn(network);
  const proven = (await readContract(server(network), contract, 'check', evidence(proof))) as {
    identity: Uint8Array;
    report_data: Uint8Array;
  };
  if (toHex(proven.report_data) !== reportData(fromHex(proof.key), proof.validUntil)) {
    throw new LedgerError('This proof is about another key or another date');
  }
  return toHex(proven.identity);
}

/** Records a proof on the ledger, so that the guard may sign. Anyone can do that. */
export function submitGuardProof(
  payer: Keypair,
  proof: GuardProof,
  network: NetworkName = 'testnet'
): Promise<SubmittedTx> {
  const operation = Operation.invokeContractFunction({
    contract: verifierOn(network),
    function: 'attest',
    args: [...evidence(proof), bytes(proof.key), u64(proof.validUntil)],
  });
  return simulateAndSign(server(network), payer, operation).then((tx) =>
    submitAndConfirm(tx.toXDR(), 'SUCCESS', network)
  );
}

/** Until when the ledger lets a guard sign with `key`, in seconds since 1970. 0 if it does not. */
export async function readProvenUntil(
  identity: string,
  key: string,
  network: NetworkName = 'testnet'
): Promise<number> {
  const entry = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Guard'), bytes(identity), bytes(key)]);
  const [until] = await readValues([dataKey(verifierOn(network), entry)], network);
  return Number(until ?? 0);
}

/** Asks a guard in an enclave for its proof. */
export async function readEnclaveGuard(url: string): Promise<EnclaveGuard> {
  let body: { publicKey?: string } & Partial<EnclaveGuard>;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    body = await res.json();
  } catch {
    throw new LedgerError(`The guard at ${url} does not answer, so nothing was paid`);
  }
  const { publicKey: identity, proof, program = '' } = body;
  if (!identity || !isEnclaveIdentity(identity) || !proof) {
    throw new LedgerError(`The guard at ${url} does not run in an enclave`);
  }
  return { identity, proof, program };
}

/**
 * The proof that the ledger still needs before the guard of `account` can sign, or undefined. A guard
 * has a new key whenever it starts, and a proof counts for some days only.
 */
export async function findMissingProof(account: PayingAccount): Promise<GuardProof | undefined> {
  const { network, remoteGuard } = account;
  if (!remoteGuard || !isEnclaveIdentity(remoteGuard.publicKey)) return undefined;
  const { identity, proof } = await readEnclaveGuard(remoteGuard.url);
  if (identity !== remoteGuard.publicKey) {
    throw new LedgerError(
      `The guard at ${remoteGuard.url} is another program than the owner trusts, or runs on another machine. Its identity is ${identity}`
    );
  }
  const until = await readProvenUntil(identity, proof.key, network);
  return until > Date.now() / 1000 + MIN_SECONDS_LEFT ? undefined : proof;
}
