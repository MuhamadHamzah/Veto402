/**
 * Signing a call that a contract account authorizes, such as a payment. Veto402 vaults and
 * OpenZeppelin smart accounts both use it. Must stay free of Node-only imports, because owners sign
 * in browsers.
 */
import {
  Address,
  Keypair,
  Operation,
  StrKey,
  hash,
  xdr,
} from '@stellar/stellar-sdk';
import { LedgerError, addr, currentLedger, fromHex, i128, toHex } from './ledger.js';
import { MldsaSigner, parseKeyCommitment } from './mldsa.js';
import { NETWORKS, type NetworkName } from './network.js';
import { buildAuthPayload, computeOzAuthDigest, type AuthSignerEntry } from './policy.js';
import type { AllowedPurchases } from './purpose.js';

/** Longest time a payment signature stays valid, in ledgers. */
export const AUTH_TTL_LEDGERS = 100;
const LEDGER_SECONDS = 5;

/** A risk guard on another machine. See `createGuardService`. */
export interface RemoteGuard {
  url: string;
  /**
   * Commitment (hex) of the guard's ML-DSA-44 key, as the guard prints it. For a guard in an enclave,
   * the identity that it prints instead, see `enclave.ts`.
   */
  publicKey: string;
}

/** What an agent's machine needs to pay: its own key, and the guard's key or where to find it. */
export interface PayingAccount {
  network: NetworkName;
  /** The vault or smart account that holds the money. */
  contractId: string;
  /** Checks the guard's signature. */
  verifierId: string;
  agentKeypair: Keypair;
  /** Commitment of the risk guard's ML-DSA-44 key, or the identity of a guard in an enclave. */
  riskCommitment: Uint8Array;
  /** The guard's key. Missing when the guard runs on another machine. */
  riskSigner?: MldsaSigner;
  remoteGuard?: RemoteGuard;
}

/** Version of OpenZeppelin's `stellar-accounts`. It decides what exactly a signature covers. */
export type AccountVersion = '0.7' | '0.8';

/** Everything the signatures of one payment cover. */
export interface VaultPaymentTerms {
  /** The vault or smart account that pays. */
  vault: string;
  asset: string;
  payTo: string;
  amount: string;
  /** Random number that makes the authorization usable only once. */
  nonce: string;
  signatureExpirationLedger: number;
  /** The rule of a smart account that allows the payment. Vaults only have rule 0, the default. */
  contextRuleId?: number;
  /** Vaults sign like version 0.8, the default. */
  accountVersion?: AccountVersion;
  /** Default: Testnet. */
  network?: NetworkName;
}

/**
 * Signs a digest only if VetoGuard returns SAFE; returns null otherwise. `allowed` is what the owner
 * lets the agent buy, as the ledger has it.
 */
export type GuardedCoSigner = (
  digest: Uint8Array,
  allowed?: AllowedPurchases
) => Promise<Uint8Array | null>;

/**
 * What a guard on another machine gets to buy with. Its own signature is still missing, and it never
 * gives that away.
 */
export interface AgentOrder {
  terms: VaultPaymentTerms;
  /** The agent's signature of `vaultPaymentDigest(terms)`, in hex. */
  agentSignature: string;
}

/** The storage of an account has to be renewed first, because no shop pays a fee that includes it. */
export class StorageError extends LedgerError {
  constructor(readonly entries: xdr.LedgerKey[]) {
    super('The storage of this wallet has to be renewed before it can pay');
  }
}

export interface PaymentOptions {
  asset?: string;
  maxTimeoutSeconds?: number;
  /** The merchant's facilitator sends the payment and pays the network fee. */
  feesSponsored?: boolean;
  /** Whom such a payment comes from until the facilitator puts itself there. Default: the agent. */
  source?: string;
}

/** MPP wants this address there, which is all zeros. */
export const NOBODY = StrKey.encodeEd25519PublicKey(new Uint8Array(32));

/** A contract call that needs the authorization of `account`. */
export interface AccountCall {
  network: NetworkName;
  account: string;
  contract: string;
  function: string;
  args: xdr.ScVal[];
  nonce: string;
  signatureExpirationLedger: number;
  contextRuleId: number;
  accountVersion: AccountVersion;
}

export function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(hash(data));
}

/**
 * Address of the contract that `deployer` creates with `salt`, known before it exists. It is another
 * one on each network.
 */
export function deriveContractId(
  deployer: string,
  salt: Uint8Array,
  network: NetworkName = 'testnet'
): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(NETWORKS[network].passphrase),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployer).toScAddress(),
          salt,
        })
      ),
    })
  );
  return StrKey.encodeContract(sha256(preimage.toXDR()));
}

function rootInvocation(call: AccountCall): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(call.contract).toScAddress(),
        functionName: call.function,
        args: call.args,
      })
    ),
    subInvocations: [],
  });
}

/** The digest that the account's signers sign to authorize `call`. */
export function callDigest(call: AccountCall): Uint8Array {
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: sha256(NETWORKS[call.network].passphrase),
      nonce: xdr.Int64.fromString(call.nonce),
      signatureExpirationLedger: call.signatureExpirationLedger,
      invocation: rootInvocation(call),
    })
  );
  const signaturePayload = sha256(preimage.toXDR());
  const contextRuleIds = [call.contextRuleId];
  if (call.accountVersion === '0.7') {
    const rules = xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id)));
    return sha256(Uint8Array.from([...signaturePayload, ...rules.toXDR()]));
  }
  return computeOzAuthDigest({ account: call.account, signaturePayload, contextRuleIds });
}

/** The operation that makes `call`, authorized by these signatures over its digest. */
export function signedCallOp(call: AccountCall, signers: AuthSignerEntry[]): xdr.Operation {
  const payload = buildAuthPayload({ signers, contextRuleIds: [call.contextRuleId] });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(call.account).toScAddress(),
        nonce: xdr.Int64.fromString(call.nonce),
        signatureExpirationLedger: call.signatureExpirationLedger,
        signature: payload.scVal,
      })
    ),
    rootInvocation: rootInvocation(call),
  });
  return Operation.invokeContractFunction({
    contract: call.contract,
    function: call.function,
    args: call.args,
    auth: [entry],
  });
}

/** The token transfer that `terms` describe. */
export function paymentCall(terms: VaultPaymentTerms): AccountCall {
  return {
    network: terms.network ?? 'testnet',
    account: terms.vault,
    contract: terms.asset,
    function: 'transfer',
    args: [addr(terms.vault), addr(terms.payTo), i128(terms.amount)],
    nonce: terms.nonce,
    signatureExpirationLedger: terms.signatureExpirationLedger,
    contextRuleId: terms.contextRuleId ?? 0,
    accountVersion: terms.accountVersion ?? '0.8',
  };
}

/** The digest that the agent key and the risk guard sign for this payment. */
export function vaultPaymentDigest(terms: VaultPaymentTerms): Uint8Array {
  return callDigest(paymentCall(terms));
}

/** A random nonce, and an expiration `ttlLedgers` from now. */
export async function newValidity(ttlLedgers: number, network: NetworkName) {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  bytes[0]! &= 0x7f;
  return {
    nonce: new DataView(bytes.buffer).getBigInt64(0).toString(),
    signatureExpirationLedger: (await currentLedger(network)) + ttlLedgers,
  };
}

/** How long a payment stays valid. An x402 facilitator refuses more than the merchant's limit. */
export function paymentTtl(maxTimeoutSeconds = 60): number {
  return Math.min(Math.max(2, Math.floor(maxTimeoutSeconds / LEDGER_SECONDS)), AUTH_TTL_LEDGERS);
}

/** A signer as a rule lists it: an address of its own, or a key and the contract that checks it. */
export interface RuleSigner {
  address: string;
  /** Hex */
  key?: string;
}

/** The signature of one signer, in the form that the account checks. */
export function signatureOf({ address, key }: RuleSigner, sigData: Uint8Array): AuthSignerEntry {
  return key === undefined
    ? { kind: 'Delegated', address, sigData }
    : { kind: 'External', address, verifierAddress: address, keyData: fromHex(key), sigData };
}

export function guardSignature(account: PayingAccount, sigData: Uint8Array): AuthSignerEntry {
  return signatureOf({ address: account.verifierId, key: toHex(account.riskCommitment) }, sigData);
}

/** Reads a public key as the owner page or the guard prints it. `prefix` names the key types. */
export function parsePublicKey(hex: string, whose: string, prefix: string): Uint8Array {
  const clean = hex.trim().toLowerCase().replace(/^0x/, '');
  if (!new RegExp(`^(${prefix})[0-9a-f]{64}$`).test(clean)) {
    throw new Error(
      `Invalid ${whose} public key: expected 66 hexadecimal characters that start with ${prefix.replace('|', ' or ')}`
    );
  }
  const commitment = fromHex(clean);
  parseKeyCommitment(commitment);
  return commitment;
}

/** A guard in an enclave has an identity instead of a key. It is one byte shorter than a commitment. */
export function isEnclaveIdentity(guardPublicKey: string): boolean {
  return /^[0-9a-f]{64}$/.test(guardPublicKey);
}

/** The signer that a rule lists for a guard: the contract that checks it, and what that needs to know. */
export function guardSigner(
  guardPublicKey: string,
  network: NetworkName
): Pick<PayingAccount, 'verifierId' | 'riskCommitment'> {
  const { guardVerifierId, enclaveVerifierId } = NETWORKS[network];
  const key = guardPublicKey.trim().toLowerCase();
  return isEnclaveIdentity(key)
    ? { verifierId: enclaveVerifierId, riskCommitment: fromHex(key) }
    : { verifierId: guardVerifierId, riskCommitment: parsePublicKey(key, 'guard', '01') };
}

/** The agent key that belongs to `seed`. */
export function agentKey(seed: string): Keypair {
  return Keypair.fromRawEd25519Seed(sha256(`${seed}:agent`));
}

/** The guard key that belongs to `seed`, for a guard on the agent's own machine. */
export function localGuard(seed: string) {
  const riskSigner = MldsaSigner.fromSeed('ML-DSA-44', sha256(`${seed}:risk`));
  return { riskSigner, riskCommitment: riskSigner.getCommitment() };
}

export function openGuard(
  seed: string,
  remote?: RemoteGuard,
  network: NetworkName = 'testnet'
): Pick<PayingAccount, 'verifierId' | 'riskCommitment' | 'riskSigner' | 'remoteGuard'> {
  if (!remote) return { verifierId: NETWORKS[network].guardVerifierId, ...localGuard(seed) };
  const signer = guardSigner(remote.publicKey, network);
  const { protocol } = new URL(remote.url);
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('The guard URL must start with http:// or https://');
  }
  return {
    ...signer,
    remoteGuard: { url: remote.url, publicKey: toHex(signer.riskCommitment) },
  };
}
