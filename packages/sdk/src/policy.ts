import { createHash } from 'node:crypto';
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  XdrLargeInt,
  encodeMuxedContractAddress,
  scvSortedMap,
  xdr,
} from '@stellar/stellar-sdk';
import {
  DOMAIN_CONTEXTS,
  MLDSA_ALG_IDS,
  STELLAR_IDENTIFIERS,
  OZ_ACCOUNT_LIMITS,
} from './constants.js';
import { MldsaSigner, decodeSigData } from './mldsa.js';

export interface VetoPolicyClientConfig {
  rpcUrl?: string;
  network?: string;
  networkPassphrase?: string;
  networkId?: Uint8Array;
  defaultSource?: string;
  vaultId?: string;
  factoryId?: string;
  verifierId?: string;
}

export interface DecodedMuxedAddress {
  baseAddress: string;
  contractId: string;
  contractIdBytes: Uint8Array;
  muxId: bigint;
  subId: bigint;
}

export interface DelegatedSigner {
  kind: 'Delegated';
  address: string;
  toScVal(): xdr.ScVal;
}

export interface ExternalSigner {
  kind: 'External';
  address: string;
  verifierAddress: string;
  keyData: Uint8Array;
  toScVal(): xdr.ScVal;
}

export interface SignerSortInput {
  kind?: 'Delegated' | 'External' | string;
  address: string;
  verifierAddress?: string;
  keyData?: Uint8Array;
  sigData?: Uint8Array;
  [key: string]: unknown;
}

export interface AuthSignerEntry extends SignerSortInput {
  sigData: Uint8Array;
}

export interface ContractInvocation {
  contractId: string;
  fnName: string;
  function: string;
  args: xdr.ScVal[];
  operation: xdr.Operation;
  context?: string;
  meta?: Record<string, string | number | boolean>;
}

export interface PolicyConfigInput {
  perTxCap?: bigint | number | string;
  per_tx_cap?: bigint | number | string;
  dailyCap?: bigint | number | string;
  daily_cap?: bigint | number | string;
  minLedgerCooldown?: number;
  min_ledger_cooldown?: number;
  minSecCooldown?: number;
  min_sec_cooldown?: number;
  allowlist?: string[];
  requireRiskCosig?: boolean;
  require_risk_cosig?: boolean;
}

export interface PolicyStateInput {
  quantum_lockdown?: boolean;
  quantumLockdown?: boolean;
  lastSpendLedger?: number;
  last_spend_ledger?: number;
  lastSpendTimestamp?: number;
  last_spend_timestamp?: number;
  dailySpent?: bigint | number | string;
  daily_spent?: bigint | number | string;
}

function sha256(data: Uint8Array | string): Uint8Array {
  return new Uint8Array(createHash('sha256').update(data).digest());
}

function resolveNetworkPassphrase(networkOrPassphrase?: string): string {
  if (!networkOrPassphrase) {
    return Networks.TESTNET;
  }
  if (networkOrPassphrase === STELLAR_IDENTIFIERS.PUBNET_NETWORK) {
    return Networks.PUBLIC;
  }
  if (networkOrPassphrase === STELLAR_IDENTIFIERS.TESTNET_NETWORK) {
    return Networks.TESTNET;
  }
  return networkOrPassphrase;
}

function toBytes32(val: Uint8Array | string, label: string): Uint8Array {
  if (val instanceof Uint8Array) {
    if (val.length !== 32) {
      throw new Error(`${label} must be 32 bytes, got ${val.length}`);
    }
    return val;
  }
  if (typeof val === 'string') {
    const clean = val.startsWith('0x') ? val.slice(2) : val;
    if (/^[0-9a-fA-F]{64}$/.test(clean)) {
      return new Uint8Array(Buffer.from(clean, 'hex'));
    }
  }
  throw new Error(`${label} must be a 32-byte Uint8Array or 64-char hex string`);
}

function compareUint8Arrays(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a[i]! - b[i]!;
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

/**
 * Compare two Soroban ScVal values in canonical Soroban host order
 * (matching `@stellar/stellar-sdk/lib/esm/base/scval.js` and `soroban-env-host`).
 */
export function compareScVal(a: xdr.ScVal, b: xdr.ScVal): number {
  if (a.type !== b.type) {
    return xdr.ScValType[a.type].value - xdr.ScValType[b.type].value;
  }

  switch (a.type) {
    case 'scvBool':
      return Number(a.b) - Number((b as typeof a).b);
    case 'scvVoid':
    case 'scvLedgerKeyContractInstance':
      return 0;
    case 'scvU32': {
      const av = BigInt(a.u32);
      const bv = BigInt((b as typeof a).u32);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvI32': {
      const av = BigInt(a.i32);
      const bv = BigInt((b as typeof a).i32);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvU64': {
      const av = BigInt(a.u64);
      const bv = BigInt((b as typeof a).u64);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvI64': {
      const av = BigInt(a.i64);
      const bv = BigInt((b as typeof a).i64);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvTimepoint': {
      const av = BigInt(a.timepoint);
      const bv = BigInt((b as typeof a).timepoint);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvDuration': {
      const av = BigInt(a.duration);
      const bv = BigInt((b as typeof a).duration);
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case 'scvBytes':
      return compareUint8Arrays(a.bytes.value, (b as typeof a).bytes.value);
    case 'scvString':
      return compareUint8Arrays(a.str.bytes, (b as typeof a).str.bytes);
    case 'scvSymbol':
      return compareUint8Arrays(a.sym.bytes, (b as typeof a).sym.bytes);
    case 'scvVec': {
      const va = a.vec ?? [];
      const vb = (b as typeof a).vec ?? [];
      const len = Math.min(va.length, vb.length);
      for (let i = 0; i < len; i += 1) {
        const cmp = compareScVal(va[i]!, vb[i]!);
        if (cmp !== 0) return cmp;
      }
      return va.length - vb.length;
    }
    case 'scvMap': {
      const ma = a.map ?? [];
      const mb = (b as typeof a).map ?? [];
      const len = Math.min(ma.length, mb.length);
      for (let i = 0; i < len; i += 1) {
        const kCmp = compareScVal(ma[i]!.key, mb[i]!.key);
        if (kCmp !== 0) return kCmp;
        const vCmp = compareScVal(ma[i]!.val, mb[i]!.val);
        if (vCmp !== 0) return vCmp;
      }
      return ma.length - mb.length;
    }
    default:
      return compareUint8Arrays(a.toXdr(), b.toXdr());
  }
}

export function compareScValAddress(addrA: string, addrB: string): number {
  return compareScVal(
    Address.fromString(addrA).toScVal(),
    Address.fromString(addrB).toScVal()
  );
}

export function encodeMuxedAddress(
  contractId: string,
  subId: bigint | number | string
): string {
  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid C... contract address: ${String(contractId)}`);
  }
  const id = BigInt(subId);
  if (id < 0n || id > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`Muxed subId out of u64 range: ${id.toString()}`);
  }
  return encodeMuxedContractAddress(contractId, id.toString());
}

export function decodeMuxedAddress(wAddr: string): DecodedMuxedAddress {
  if (
    typeof wAddr !== 'string' ||
    wAddr.length !== 69 ||
    !StrKey.isValidMuxedContract(wAddr)
  ) {
    throw new Error(`Invalid W... muxed contract address: ${String(wAddr)}`);
  }
  const payload40 = new Uint8Array(StrKey.decodeMuxedContract(wAddr));
  const contractIdBytes = payload40.slice(0, 32);
  const baseAddress = StrKey.encodeContract(contractIdBytes);
  const view = new DataView(
    payload40.buffer,
    payload40.byteOffset,
    payload40.byteLength
  );
  const muxId = view.getBigUint64(32, false);
  return {
    baseAddress,
    contractId: baseAddress,
    contractIdBytes,
    muxId,
    subId: muxId,
  };
}

export function assertNotMuxed(address: string): void {
  if (
    typeof address === 'string' &&
    (StrKey.isValidMuxedContract(address) ||
      StrKey.isValidMed25519PublicKey(address))
  ) {
    throw new TypeError(
      `Muxed address ("W..." or "M...") is not allowed: ${address}`
    );
  }
}

export function createDelegatedSigner(address: string): DelegatedSigner {
  if (
    typeof address !== 'string' ||
    StrKey.isValidContract(address) ||
    StrKey.isValidMuxedContract(address) ||
    StrKey.isValidMed25519PublicKey(address) ||
    !StrKey.isValidEd25519PublicKey(address)
  ) {
    throw new Error(
      `Delegated signer must be an Ed25519 G... account address; C... contract and muxed addresses are rejected (got: ${String(address)})`
    );
  }
  return {
    kind: 'Delegated',
    address,
    toScVal: () =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Delegated'),
        Address.fromString(address).toScVal(),
      ]),
  };
}

export function createExternalSigner(
  verifierAddress: string,
  keyData: Uint8Array
): ExternalSigner {
  if (!StrKey.isValidContract(verifierAddress)) {
    throw new Error(
      `External signer verifierAddress must be a valid C... contract ID: ${String(verifierAddress)}`
    );
  }
  if (!(keyData instanceof Uint8Array)) {
    throw new TypeError('External signer keyData must be a Uint8Array');
  }
  if (keyData.length === 0 || keyData.length > OZ_ACCOUNT_LIMITS.MAX_EXTERNAL_KEY_SIZE) {
    throw new Error(
      `External signer keyData length ${keyData.length} must be in 1..=${OZ_ACCOUNT_LIMITS.MAX_EXTERNAL_KEY_SIZE}`
    );
  }
  return {
    kind: 'External',
    address: verifierAddress,
    verifierAddress,
    keyData: keyData.slice(),
    toScVal: () =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('External'),
        Address.fromString(verifierAddress).toScVal(),
        xdr.ScVal.scvBytes(keyData),
      ]),
  };
}

function signerToScVal(item: SignerSortInput): xdr.ScVal {
  if (item.kind === 'External' || (item.verifierAddress && item.keyData)) {
    const verifier = item.verifierAddress ?? item.address;
    const keyData = item.keyData ?? new Uint8Array(0);
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol('External'),
      Address.fromString(verifier).toScVal(),
      xdr.ScVal.scvBytes(keyData),
    ]);
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('Delegated'),
    Address.fromString(item.address).toScVal(),
  ]);
}

export function sortSigners<T extends SignerSortInput>(signers: readonly T[]): T[] {
  return [...signers].sort((a, b) =>
    compareScVal(signerToScVal(a), signerToScVal(b))
  );
}

export const sortAuthSigners = sortSigners;

export interface SorobanAuthDigestPreimageArgs {
  networkId?: Uint8Array;
  nonce: bigint | number;
  signatureExpirationLedger: number;
  invocations?: xdr.SorobanAuthorizedInvocation[];
  invocation?: xdr.SorobanAuthorizedInvocation;
  address?: string;
}

export interface OzAuthDigestPreimageArgs {
  account: string;
  signaturePayload: Uint8Array;
  contextRuleIds: number[];
}

function buildPlaceholderInvocation(): xdr.SorobanAuthorizedInvocation {
  const zeroContract = Address.fromString(
    StrKey.encodeContract(new Uint8Array(32))
  ).toScAddress();
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: zeroContract,
        functionName: 'noop',
        args: [],
      })
    ),
    subInvocations: [],
  });
}

export function buildAuthDigestPreimage(
  args: SorobanAuthDigestPreimageArgs | OzAuthDigestPreimageArgs
): Uint8Array {
  if ('account' in args && 'signaturePayload' in args) {
    const scVal = scvSortedMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('account'),
        val: Address.fromString(args.account).toScVal(),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('context_rule_ids'),
        val: xdr.ScVal.scvVec(
          args.contextRuleIds.map((id) => xdr.ScVal.scvU32(id))
        ),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signature_payload'),
        val: xdr.ScVal.scvBytes(args.signaturePayload),
      }),
    ]);
    return new Uint8Array(scVal.toXdr());
  }

  const networkId = Buffer.from(
    args.networkId ?? sha256(Networks.TESTNET)
  );
  if (networkId.length !== 32) {
    throw new Error(`networkId must be 32 bytes, got ${networkId.length}`);
  }
  const rootInvocation =
    args.invocation ??
    args.invocations?.[0] ??
    buildPlaceholderInvocation();

  const preimage =
    xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId,
        nonce: BigInt(args.nonce) as unknown as xdr.Int64,
        signatureExpirationLedger: args.signatureExpirationLedger,
        invocation: rootInvocation,
      })
    );
  return new Uint8Array(preimage.toXdr());
}

export function computeOzAuthDigest(args: OzAuthDigestPreimageArgs): Uint8Array {
  return sha256(buildAuthDigestPreimage(args));
}

export interface BuiltAuthPayload<T extends SignerSortInput = AuthSignerEntry> {
  digest?: Uint8Array;
  signers: T[];
  contextRuleIds: number[];
  scVal: xdr.ScVal;
  xdr: string;
}

export function buildAuthPayload<T extends SignerSortInput>(
  digestOrOpts:
    | Uint8Array
    | {
        digest?: Uint8Array;
        signers: T[];
        contextRuleIds?: number[];
      },
  signersArg?: T[],
  contextRuleIdsArg?: number[]
): BuiltAuthPayload<T> {
  let digest: Uint8Array | undefined;
  let rawSigners: T[];
  let contextRuleIds: number[];

  if (digestOrOpts instanceof Uint8Array) {
    digest = digestOrOpts;
    rawSigners = signersArg ?? [];
    contextRuleIds = contextRuleIdsArg ?? [0];
  } else {
    digest = digestOrOpts.digest;
    rawSigners = digestOrOpts.signers;
    contextRuleIds = digestOrOpts.contextRuleIds ?? [0];
  }

  const sorted = sortAuthSigners(rawSigners);
  const signerMapEntries = sorted.map(
    (entry) =>
      new xdr.ScMapEntry({
        key: signerToScVal(entry),
        val: xdr.ScVal.scvBytes(
          entry.sigData instanceof Uint8Array ? entry.sigData : new Uint8Array(0)
        ),
      })
  );

  const scVal = scvSortedMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('context_rule_ids'),
      val: xdr.ScVal.scvVec(
        contextRuleIds.map((id) => xdr.ScVal.scvU32(id))
      ),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('signers'),
      val: scvSortedMap(signerMapEntries),
    }),
  ]);

  return {
    digest,
    signers: sorted,
    contextRuleIds,
    scVal,
    xdr: scVal.toXdr('base64'),
  };
}

export function validatePolicyConfig(cfg: PolicyConfigInput): {
  perTxCap: bigint;
  dailyCap: bigint;
  minLedgerCooldown: number;
  minSecCooldown: number;
  allowlist: string[];
  requireRiskCosig: boolean;
} {
  const rawPerTx = cfg.perTxCap ?? cfg.per_tx_cap;
  const rawDaily = cfg.dailyCap ?? cfg.daily_cap;
  if (rawPerTx === undefined || rawDaily === undefined) {
    throw new Error('validatePolicyConfig requires perTxCap and dailyCap');
  }
  const perTxCap = BigInt(rawPerTx);
  const dailyCap = BigInt(rawDaily);
  if (perTxCap <= 0n) {
    throw new RangeError(`perTxCap must be > 0 (got ${perTxCap})`);
  }
  if (dailyCap <= 0n) {
    throw new RangeError(`dailyCap must be > 0 (got ${dailyCap})`);
  }
  if (perTxCap > dailyCap) {
    throw new RangeError(
      `perTxCap (${perTxCap}) cannot exceed dailyCap (${dailyCap})`
    );
  }
  const minLedgerCooldown =
    cfg.minLedgerCooldown ?? cfg.min_ledger_cooldown ?? 0;
  const minSecCooldown = cfg.minSecCooldown ?? cfg.min_sec_cooldown ?? 0;
  if (minLedgerCooldown < 0 || !Number.isInteger(minLedgerCooldown)) {
    throw new RangeError(`Invalid minLedgerCooldown: ${minLedgerCooldown}`);
  }
  if (minSecCooldown < 0 || !Number.isInteger(minSecCooldown)) {
    throw new RangeError(`Invalid minSecCooldown: ${minSecCooldown}`);
  }

  const allowlist = cfg.allowlist ?? [];
  for (const addr of allowlist) {
    assertNotMuxed(addr);
  }

  return {
    perTxCap,
    dailyCap,
    minLedgerCooldown,
    minSecCooldown,
    allowlist,
    requireRiskCosig: cfg.requireRiskCosig ?? cfg.require_risk_cosig ?? true,
  };
}

export class VetoPolicyClient {
  readonly rpcUrl: string;
  readonly network: string;
  readonly networkPassphrase: string;
  readonly networkId: Uint8Array;
  readonly defaultSource: string;
  readonly vaultId?: string;
  readonly factoryId?: string;
  readonly verifierId?: string;

  constructor(config: VetoPolicyClientConfig = {}) {
    this.rpcUrl = config.rpcUrl ?? STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL;
    this.network =
      config.network ??
      (config.networkPassphrase === Networks.PUBLIC
        ? STELLAR_IDENTIFIERS.PUBNET_NETWORK
        : STELLAR_IDENTIFIERS.TESTNET_NETWORK);
    this.networkPassphrase =
      config.networkPassphrase ?? resolveNetworkPassphrase(this.network);
    this.networkId = config.networkId ?? sha256(this.networkPassphrase);
    this.defaultSource =
      config.defaultSource ??
      StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 0x01));
    this.vaultId = config.vaultId;
    this.factoryId = config.factoryId;
    this.verifierId = config.verifierId;
  }

  static encodeMuxedAddress = encodeMuxedAddress;
  static decodeMuxedAddress = decodeMuxedAddress;
  static assertNotMuxed = assertNotMuxed;
  static createDelegatedSigner = createDelegatedSigner;
  static createExternalSigner = createExternalSigner;
  static compareScVal = compareScVal;
  static compareScValAddress = compareScValAddress;
  static sortSigners = sortSigners;
  static sortAuthSigners = sortAuthSigners;
  static buildAuthDigestPreimage = buildAuthDigestPreimage;
  static computeOzAuthDigest = computeOzAuthDigest;
  static buildAuthPayload = buildAuthPayload;
  static validatePolicyConfig = validatePolicyConfig;

  encodeMuxedAddress(
    contractId: string,
    subId: bigint | number | string
  ): string {
    return encodeMuxedAddress(contractId, subId);
  }

  decodeMuxedAddress(wAddr: string): DecodedMuxedAddress {
    return decodeMuxedAddress(wAddr);
  }

  assertNotMuxed(address: string): void {
    assertNotMuxed(address);
  }

  createDelegatedSigner(address: string): DelegatedSigner {
    return createDelegatedSigner(address);
  }

  createExternalSigner(
    verifierAddress: string,
    keyData: Uint8Array
  ): ExternalSigner {
    return createExternalSigner(verifierAddress, keyData);
  }

  sortSigners<T extends SignerSortInput>(signers: readonly T[]): T[] {
    return sortSigners(signers);
  }

  sortAuthSigners<T extends SignerSortInput>(signers: readonly T[]): T[] {
    return sortAuthSigners(signers);
  }

  buildAuthDigestPreimage(
    args: SorobanAuthDigestPreimageArgs | OzAuthDigestPreimageArgs
  ): Uint8Array {
    if (!('account' in args) && !args.networkId) {
      return buildAuthDigestPreimage({
        ...args,
        networkId: this.networkId,
      });
    }
    return buildAuthDigestPreimage(args);
  }

  buildAuthPayload<T extends SignerSortInput>(
    digestOrOpts:
      | Uint8Array
      | {
          digest?: Uint8Array;
          signers: T[];
          contextRuleIds?: number[];
        },
    signersArg?: T[],
    contextRuleIdsArg?: number[]
  ): BuiltAuthPayload<T> {
    return buildAuthPayload(digestOrOpts, signersArg, contextRuleIdsArg);
  }

  validatePolicyConfig(cfg: PolicyConfigInput) {
    return validatePolicyConfig(cfg);
  }

  buildDeployVaultInvocation(args: {
    factoryId: string;
    salt: Uint8Array | string;
    tag: string;
    deployer?: string;
  }): ContractInvocation {
    if (!StrKey.isValidContract(args.factoryId)) {
      throw new Error(`Invalid factoryId C... contract address: ${args.factoryId}`);
    }
    if (!args.tag || args.tag.trim().length === 0) {
      throw new Error('Executable tag must be non-empty');
    }
    const deployer = args.deployer ?? this.defaultSource;
    if (deployer === args.factoryId) {
      throw new Error('deployer must not equal factoryId');
    }
    assertNotMuxed(deployer);
    const saltBytes = toBytes32(args.salt, 'salt');
    const scArgs = [
      Address.fromString(deployer).toScVal(),
      xdr.ScVal.scvBytes(saltBytes),
      xdr.ScVal.scvString(args.tag),
    ];
    return {
      contractId: args.factoryId,
      fnName: 'deploy_vault',
      function: 'deploy_vault',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: args.factoryId,
        function: 'deploy_vault',
        args: scArgs,
      }),
      meta: {
        factoryId: args.factoryId,
        deployer,
        tag: args.tag,
      },
    };
  }

  /**
   * M1 Advisory #4 helper:
   * When an initialized `veto-vault` smart account acts as `deployer` in `factory.deploy_vault`,
   * `soroban-env-host 30.0.1` emits 2 authorization contexts (`[Contract(deploy_vault), CreateContractHostFn(...)]`),
   * requiring `contextRuleIds.length === 2` and Tier 2 ML-DSA-65/87 with `POLICY_UPDATE` context.
   */
  buildDeployVaultAuthForSmartAccount(args: {
    vaultId: string;
    factoryId: string;
    salt: Uint8Array | string;
    tag: string;
    contextRuleIds?: number[];
    verifierId?: string;
    pqSigner?: MldsaSigner;
    signaturePayload?: Uint8Array;
  }): {
    invocation: ContractInvocation;
    contextRuleIds: [number, number];
    domainContext: string;
    sigData?: Uint8Array;
    authPayload?: BuiltAuthPayload<AuthSignerEntry>;
  } {
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid smart account vaultId: ${args.vaultId}`);
    }
    const ids = args.contextRuleIds ?? [0, 0];
    if (ids.length !== 2) {
      throw new Error(
        `Smart account deploy_vault requires exactly 2 contextRuleIds ([Contract(deploy_vault), CreateContractHostFn]), got ${ids.length}`
      );
    }
    const invocation = this.buildDeployVaultInvocation({
      factoryId: args.factoryId,
      salt: args.salt,
      tag: args.tag,
      deployer: args.vaultId,
    });
    const contextRuleIds: [number, number] = [ids[0]!, ids[1]!];
    const domainContext = DOMAIN_CONTEXTS.POLICY_UPDATE;

    if (!args.pqSigner) {
      return { invocation, contextRuleIds, domainContext };
    }
    if (
      args.pqSigner.algId !== MLDSA_ALG_IDS.ML_DSA_65 &&
      args.pqSigner.algId !== MLDSA_ALG_IDS.ML_DSA_87
    ) {
      throw new Error(
        'Smart account deploy_vault requires Tier 2 ML-DSA-65 or ML-DSA-87 signer'
      );
    }

    const sigPayload = args.signaturePayload ?? new Uint8Array(32);
    const digest = computeOzAuthDigest({
      account: args.vaultId,
      signaturePayload: sigPayload,
      contextRuleIds,
    });
    const sigData = args.pqSigner.signSigData(digest, domainContext);
    const verifier =
      args.verifierId ??
      this.verifierId ??
      StrKey.encodeContract(Buffer.alloc(32, 0x09));
    const authPayload = buildAuthPayload({
      digest,
      contextRuleIds,
      signers: [
        {
          kind: 'External',
          address: verifier,
          verifierAddress: verifier,
          keyData: args.pqSigner.getCommitment(),
          sigData,
        },
      ],
    });

    return {
      invocation,
      contextRuleIds,
      domainContext,
      sigData,
      authPayload,
    };
  }

  buildGetPolicyInvocation(args: { vaultId: string }): ContractInvocation {
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid vaultId C... contract address: ${args.vaultId}`);
    }
    return {
      contractId: args.vaultId,
      fnName: 'get_policy',
      function: 'get_policy',
      args: [],
      operation: Operation.invokeContractFunction({
        contract: args.vaultId,
        function: 'get_policy',
        args: [],
      }),
      meta: {
        vaultId: args.vaultId,
      },
    };
  }

  buildProposeEscalationInvocation(args: {
    vaultId: string;
    merchant: string;
    amount: bigint | number | string;
    proposer?: string;
    asset?: string;
    reason?: string;
    ttlLedgers?: number;
  }): ContractInvocation {
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid vaultId C... contract address: ${args.vaultId}`);
    }
    const amount = BigInt(args.amount);
    if (amount <= 0n) {
      throw new RangeError(`Escalation amount must be > 0 (got ${amount})`);
    }
    const proposer = args.proposer ?? this.defaultSource;
    const asset = args.asset ?? STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
    const reason = args.reason ?? 'Over-cap payment escalation';
    const ttlLedgers = args.ttlLedgers ?? 17_280;
    assertNotMuxed(proposer);
    assertNotMuxed(args.merchant);
    assertNotMuxed(asset);

    const scArgs = [
      Address.fromString(proposer).toScVal(),
      Address.fromString(asset).toScVal(),
      Address.fromString(args.merchant).toScVal(),
      new XdrLargeInt('i128', amount).toScVal(),
      xdr.ScVal.scvString(reason),
      xdr.ScVal.scvU32(ttlLedgers),
    ];

    return {
      contractId: args.vaultId,
      fnName: 'propose_escalation',
      function: 'propose_escalation',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: args.vaultId,
        function: 'propose_escalation',
        args: scArgs,
      }),
      meta: {
        vaultId: args.vaultId,
        proposer,
        merchant: args.merchant,
        amount: amount.toString(),
        asset,
        ttlLedgers,
      },
    };
  }

  buildApproveEscalationInvocation(args: {
    vaultId: string;
    txId: bigint | number | string;
    webauthnSigData?: Uint8Array;
    /** The risk guard's ML-DSA-44 SigData over the escalation digest. */
    riskSigData?: Uint8Array;
  }): ContractInvocation {
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid vaultId C... contract address: ${args.vaultId}`);
    }
    const txId = BigInt(args.txId);
    if (txId < 0n) {
      throw new RangeError(`Escalation txId must be >= 0 (got ${txId})`);
    }
    const webauthnSigData = args.webauthnSigData ?? new Uint8Array(0);
    const scArgs = [
      xdr.ScVal.scvU64(txId as unknown as xdr.Uint64),
      xdr.ScVal.scvBytes(webauthnSigData),
      xdr.ScVal.scvBytes(args.riskSigData ?? new Uint8Array(0)),
    ];

    return {
      contractId: args.vaultId,
      fnName: 'approve_escalation',
      function: 'approve_escalation',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: args.vaultId,
        function: 'approve_escalation',
        args: scArgs,
      }),
      meta: {
        vaultId: args.vaultId,
        txId: txId.toString(),
      },
    };
  }

  buildUpgradeFleetInvocation(args: {
    factoryId: string;
    tag: string;
    newWasmHash: Uint8Array | string;
    admin?: string;
  }): ContractInvocation {
    if (!StrKey.isValidContract(args.factoryId)) {
      throw new Error(`Invalid factoryId C... contract address: ${args.factoryId}`);
    }
    if (!args.tag || args.tag.trim().length === 0) {
      throw new Error('Executable tag must be non-empty');
    }
    const admin = args.admin ?? this.defaultSource;
    assertNotMuxed(admin);
    const wasmHash = toBytes32(args.newWasmHash, 'newWasmHash');
    const scArgs = [
      Address.fromString(admin).toScVal(),
      xdr.ScVal.scvString(args.tag),
      xdr.ScVal.scvBytes(wasmHash),
    ];

    return {
      contractId: args.factoryId,
      fnName: 'upgrade_fleet',
      function: 'upgrade_fleet',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: args.factoryId,
        function: 'upgrade_fleet',
        args: scArgs,
      }),
      meta: {
        factoryId: args.factoryId,
        admin,
        tag: args.tag,
      },
    };
  }

  buildTriggerKillSwitchInvocation(args: {
    vaultId: string;
    sweepTo: string;
    asset?: string;
    context?: string;
    sigData: Uint8Array;
  }): ContractInvocation {
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid vaultId C... contract address: ${args.vaultId}`);
    }
    assertNotMuxed(args.sweepTo);
    const asset = args.asset ?? STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
    assertNotMuxed(asset);

    if (args.context !== undefined && args.context !== DOMAIN_CONTEXTS.KILLSWITCH) {
      throw new Error(
        `Invalid kill-switch domain context "${args.context}" (expected "${DOMAIN_CONTEXTS.KILLSWITCH}")`
      );
    }

    const decoded = decodeSigData(args.sigData);
    if (
      decoded.algId !== MLDSA_ALG_IDS.ML_DSA_65 &&
      decoded.algId !== MLDSA_ALG_IDS.ML_DSA_87
    ) {
      throw new Error(
        `Kill-switch requires Tier 2 ML-DSA-65 or ML-DSA-87 signature (got algId=0x${decoded.algId.toString(16)})`
      );
    }
    const embeddedCtx = Buffer.from(decoded.context).toString('utf8');
    if (embeddedCtx !== DOMAIN_CONTEXTS.KILLSWITCH) {
      throw new Error(
        `Kill-switch sigData context "${embeddedCtx}" must equal "${DOMAIN_CONTEXTS.KILLSWITCH}"`
      );
    }

    const scArgs = [
      Address.fromString(args.sweepTo).toScVal(),
      Address.fromString(asset).toScVal(),
      xdr.ScVal.scvBytes(args.sigData),
    ];

    return {
      contractId: args.vaultId,
      fnName: 'trigger_kill_switch',
      function: 'trigger_kill_switch',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: args.vaultId,
        function: 'trigger_kill_switch',
        args: scArgs,
      }),
      context: DOMAIN_CONTEXTS.KILLSWITCH,
      meta: {
        vaultId: args.vaultId,
        sweepTo: args.sweepTo,
        asset,
        context: DOMAIN_CONTEXTS.KILLSWITCH,
      },
    };
  }

  static buildDepositSubBudgetTx(args: {
    from: string;
    toMuxed: string;
    asset: string;
    amount: bigint | number | string;
    source?: string;
    sequence?: string;
    feeStroops?: number | string;
    network?: string;
    networkPassphrase?: string;
  }): string {
    const decoded = decodeMuxedAddress(args.toMuxed);
    const amount = BigInt(args.amount);
    if (amount <= 0n) {
      throw new RangeError(`Sub-budget deposit amount must be > 0 (got ${amount})`);
    }
    assertNotMuxed(args.from);
    assertNotMuxed(args.asset);

    const source = args.source ?? args.from;
    const passphrase =
      args.networkPassphrase ?? resolveNetworkPassphrase(args.network);
    const op = Operation.invokeContractFunction({
      contract: decoded.baseAddress,
      function: 'deposit_sub_budget',
      args: [
        Address.fromString(args.from).toScVal(),
        Address.fromString(args.toMuxed).toScVal(),
        Address.fromString(args.asset).toScVal(),
        new XdrLargeInt('i128', amount).toScVal(),
      ],
    });

    const tx = new TransactionBuilder(new Account(source, args.sequence ?? '1'), {
      fee: String(args.feeStroops ?? 100_000),
      networkPassphrase: passphrase,
    })
      .addOperation(op)
      .setTimeout(60)
      .build();

    return tx.toXDR();
  }

  buildDepositSubBudgetTx(args: {
    from: string;
    toMuxed: string;
    asset: string;
    amount: bigint | number | string;
    source?: string;
    sequence?: string;
    feeStroops?: number | string;
    network?: string;
    networkPassphrase?: string;
  }): string {
    return VetoPolicyClient.buildDepositSubBudgetTx({
      networkPassphrase: this.networkPassphrase,
      ...args,
    });
  }

  static buildTransferXdr(args: {
    payTo: string;
    amount: bigint | number | string;
    asset: string;
    network?: string;
    networkPassphrase?: string;
    feeStroops?: number | string;
    agentSecretKey?: string;
    riskSigner?: MldsaSigner;
    domainContext?: string;
    vaultId?: string;
    source?: string;
    sequence?: string;
  }): string {
    const amount = BigInt(args.amount);
    if (amount <= 0n) {
      throw new RangeError(`Transfer amount must be > 0 (got ${amount})`);
    }
    assertNotMuxed(args.asset);

    const agentKp = args.agentSecretKey
      ? Keypair.fromSecret(args.agentSecretKey)
      : Keypair.random();
    const sourceAddr = args.source ?? agentKp.publicKey();
    const fromAddr = args.vaultId ?? sourceAddr;
    const passphrase =
      args.networkPassphrase ?? resolveNetworkPassphrase(args.network);

    const op = Operation.invokeContractFunction({
      contract: args.asset,
      function: 'transfer',
      args: [
        Address.fromString(fromAddr).toScVal(),
        Address.fromString(args.payTo).toScVal(),
        new XdrLargeInt('i128', amount).toScVal(),
      ],
    });

    const tx = new TransactionBuilder(
      new Account(sourceAddr, args.sequence ?? '1'),
      {
        fee: String(args.feeStroops ?? 120_000),
        networkPassphrase: passphrase,
      }
    )
      .addOperation(op)
      .setTimeout(60)
      .build();

    tx.sign(agentKp);

    if (args.riskSigner) {
      const ctx = args.domainContext ?? DOMAIN_CONTEXTS.RISK_OK;
      args.riskSigner.signSigData(new Uint8Array(tx.hash()), ctx);
    }

    return tx.toXDR();
  }

  buildTransferXdr(args: {
    payTo: string;
    amount: bigint | number | string;
    asset: string;
    network?: string;
    networkPassphrase?: string;
    feeStroops?: number | string;
    agentSecretKey?: string;
    riskSigner?: MldsaSigner;
    domainContext?: string;
    vaultId?: string;
    source?: string;
    sequence?: string;
  }): string {
    return VetoPolicyClient.buildTransferXdr({
      networkPassphrase: this.networkPassphrase,
      ...args,
    });
  }

  buildTier0Transfer(args: {
    vaultId: string;
    merchant: string;
    amount: bigint | number | string;
    asset?: string;
    policyState?: PolicyStateInput;
    policyConfig?: PolicyConfigInput;
    currentLedger?: number;
    currentTimestamp?: number;
  }): ContractInvocation {
    if (
      args.policyState?.quantum_lockdown === true ||
      args.policyState?.quantumLockdown === true
    ) {
      throw new Error('Quantum lockdown active: Tier 0 transfer rejected');
    }
    if (!StrKey.isValidContract(args.vaultId)) {
      throw new Error(`Invalid vaultId C... contract address: ${args.vaultId}`);
    }
    const amount = BigInt(args.amount);
    if (amount <= 0n) {
      throw new RangeError(`Tier 0 transfer amount must be > 0 (got ${amount})`);
    }
    assertNotMuxed(args.merchant);
    const asset = args.asset ?? STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
    assertNotMuxed(asset);

    if (args.policyConfig) {
      const validated = validatePolicyConfig(args.policyConfig);
      if (
        validated.allowlist.length > 0 &&
        !validated.allowlist.includes(args.merchant)
      ) {
        throw new Error(`Merchant ${args.merchant} is not on Tier 0 allowlist`);
      }
      if (amount > validated.perTxCap) {
        throw new RangeError(
          `Tier 0 amount ${amount} exceeds perTxCap ${validated.perTxCap}`
        );
      }
      const priorDaily = BigInt(
        args.policyState?.dailySpent ?? args.policyState?.daily_spent ?? 0n
      );
      if (priorDaily + amount > validated.dailyCap) {
        throw new RangeError(
          `Tier 0 cumulative daily spend ${priorDaily + amount} exceeds dailyCap ${validated.dailyCap}`
        );
      }
      if (
        args.currentLedger !== undefined &&
        (args.policyState?.lastSpendLedger ?? args.policyState?.last_spend_ledger) !==
          undefined
      ) {
        const lastLedger =
          args.policyState?.lastSpendLedger ??
          args.policyState?.last_spend_ledger ??
          0;
        if (args.currentLedger - lastLedger < validated.minLedgerCooldown) {
          throw new Error('CAP-88 ledger velocity cooldown active');
        }
      }
      if (
        args.currentTimestamp !== undefined &&
        (args.policyState?.lastSpendTimestamp ??
          args.policyState?.last_spend_timestamp) !== undefined
      ) {
        const lastTs =
          args.policyState?.lastSpendTimestamp ??
          args.policyState?.last_spend_timestamp ??
          0;
        if (args.currentTimestamp - lastTs < validated.minSecCooldown) {
          throw new Error('CAP-88 timestamp velocity cooldown active');
        }
      }
    }

    const scArgs = [
      Address.fromString(args.vaultId).toScVal(),
      Address.fromString(args.merchant).toScVal(),
      new XdrLargeInt('i128', amount).toScVal(),
    ];

    return {
      contractId: asset,
      fnName: 'transfer',
      function: 'transfer',
      args: scArgs,
      operation: Operation.invokeContractFunction({
        contract: asset,
        function: 'transfer',
        args: scArgs,
      }),
      meta: {
        vaultId: args.vaultId,
        merchant: args.merchant,
        amount: amount.toString(),
        asset,
      },
    };
  }
}
