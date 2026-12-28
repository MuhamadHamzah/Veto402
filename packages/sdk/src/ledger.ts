/**
 * Stellar Testnet access shared by the agent side (`testnet.ts`) and the owner side (`owner.ts`).
 * Must stay free of Node-only imports, because the owner side also runs in browsers.
 */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  XdrLargeInt,
  rpc,
  scValToNative,
  scvSortedMap,
  xdr,
  type Keypair,
  type Transaction,
} from '@stellar/stellar-sdk';
import { STELLAR_IDENTIFIERS, VETO_ERROR_CODES } from './constants.js';

const env: Record<string, string | undefined> = globalThis.process?.env ?? {};

/** Vault policy with amounts as decimal strings in stroops (1 XLM = 10,000,000 stroops). */
export interface TestnetVaultPolicy {
  perTxCap: string;
  dailyCap: string;
  minLedgerCooldown: number;
  minSecCooldown: number;
  allowlist: string[];
  requireRiskCosig: boolean;
}

/** Native XLM Stellar Asset Contract on Testnet (Friendbot-funded, so no faucet or secret is needed). */
export const XLM_SAC = Asset.native().contractId(Networks.TESTNET);

/** Testnet USDC, issued by Circle. */
export const USDC_SAC = STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
const ASSET_NAMES: Record<string, string> = { [XLM_SAC]: 'XLM', [USDC_SAC]: 'USDC' };

/** What people call an asset, or its address if it is a less common one. */
export const assetName = (asset: string) => ASSET_NAMES[asset] ?? asset;

/** Public Testnet account that receives demo payments (same merchant as the README proofs). */
export const DEMO_MERCHANT =
  env.NEXT_PUBLIC_VETO_DEMO_MERCHANT ||
  'GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US';

/** Public Veto402 contracts on Testnet. */
export const TESTNET_FACTORY_ID = 'CDFUVRXENYHX3CLJ3J4HAVL2IQ6LSK2T2HGRTJP4UW45QKW6WLPEHZJG';
export const TESTNET_VERIFIER_ID = 'CCV26UVUPAADSCW7XKZHGUMBH4PNOPXDHTXJFFBYPNIHRRVE27KWBEBC';
/** Payment limits for OpenZeppelin smart accounts (`contracts/veto-policy`). */
export const TESTNET_POLICY_ID = 'CA56RUULOEAPX2YOW34Y5TAFXTIQHT6PVV4BLC7KEZ6HHYQBAOWX6YXN';

/** OpenZeppelin's own contracts on Testnet, as deployed by Smart Account Kit. */
export const OPENZEPPELIN_TESTNET = {
  ACCOUNT_WASM_HASH: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  ED25519_VERIFIER_ID: 'CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4',
  WEBAUTHN_VERIFIER_ID: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
} as const;

/** SHA-256 of the contract code already uploaded to Testnet. */
export const TESTNET_WASM_HASHES = {
  VAULT_V1: '2d7fcc608fd6c237c41cdd5adfc1eb447192ea043b60459b31d78c18de7663c6',
  VAULT_V2: 'e0c126631d42ab2aa2c023ed7657ad00a698b6462467bdf005a3e0191b60ccf4',
  FACTORY: '2de12d71b052ce2c8bb6bbc90f4f022b8dabf97a064eba64f6abb4f9ab7ba557',
} as const;

export const INCLUSION_FEE = '100000';
const LEDGERS_PER_DAY = 17_280;
/** `BalanceError` of the Stellar Asset Contract. */
const ASSET_BALANCE_ERROR = 10;

const ERROR_NAMES = new Map<number, string>(
  Object.entries(VETO_ERROR_CODES).map(([name, code]) => [code, name])
);

export interface SubmittedTx {
  txHash: string;
  xdr: string;
  /** Contract return value, decoded to a native JS value. */
  result?: unknown;
}

export class TestnetError extends Error {
  /** Set when the vault contract itself refused the call; unset for network trouble. */
  readonly contractCode?: number;
  /** The payment that was refused, when the error comes from one. `item` is what the shop sells. */
  payment?: { payTo: string; asset: string; amount: string; item?: string };

  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'TestnetError';
    this.contractCode = contractCode;
  }
}

/** Longest wait for one RPC server before the next one is asked. */
const RPC_TIMEOUT_MS = 10_000;
/** How long a server that did not answer is asked last. */
const RPC_RETRY_AFTER_MS = 60_000;
/** Errors of a server that is broken or too busy to answer, unlike an answer that is an error. */
const RPC_SERVER_ERRORS = [-32001, -32003, -32004, -32603];
const rpcDownUntil = new Map<string, number>();

/** `VETO_TESTNET_RPC` may list several servers, separated by commas. Only those are then used. */
function rpcUrls(): string[] {
  const primary = STELLAR_IDENTIFIERS.DEFAULT_SOROBAN_RPC_URL;
  const configured = (env.VETO_TESTNET_RPC || env.NEXT_PUBLIC_SOROBAN_RPC_URL || '')
    .split(',')
    .map((url) => url.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (configured.length > 0 && configured.join() !== primary) return configured;
  return [primary, ...STELLAR_IDENTIFIERS.BACKUP_SOROBAN_RPC_URLS];
}

/**
 * Testnet RPC client that moves on to the next server when one is broken or busy. An answer that
 * reports an error, such as a refused payment, is final and is never asked again elsewhere.
 */
export function server(): rpc.Server {
  const urls = rpcUrls();
  const allowHttp = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(urls[0]!);
  const srv = new rpc.Server(urls[0]!, { timeout: RPC_TIMEOUT_MS, allowHttp });
  const post = srv.httpClient.post.bind(srv.httpClient);
  srv.httpClient.post = (async (_url: string, ...rest: [unknown?, object?]) => {
    const isDown = (url: string) => (rpcDownUntil.get(url) ?? 0) > Date.now();
    const order = [...urls.filter((url) => !isDown(url)), ...urls.filter(isDown)];
    let last: unknown;
    for (const url of order) {
      try {
        const res = await post(url, ...rest);
        // A proxy in front of a broken server can answer with an HTML page.
        if (typeof res.data !== 'object' || res.data === null) throw new Error('not a JSON answer');
        const { error } = res.data as { error?: { code: number; message: string } };
        if (error && RPC_SERVER_ERRORS.includes(error.code)) throw new Error(error.message);
        rpcDownUntil.delete(url);
        return res;
      } catch (err) {
        last = err;
        rpcDownUntil.set(url, Date.now() + RPC_RETRY_AFTER_MS);
      }
    }
    const reason = last instanceof Error ? last.message : String(last);
    throw new TestnetError(`No Stellar Testnet RPC server answered (${reason})`);
  }) as typeof post;
  return srv;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function i128(value: string | bigint): xdr.ScVal {
  return new XdrLargeInt('i128', BigInt(value)).toScVal();
}

export function addr(value: string): xdr.ScVal {
  return Address.fromString(value).toScVal();
}

/**
 * The host reports any __check_auth refusal as Error(Auth, InvalidAction); the vault's own
 * error code is only visible in the diagnostic events.
 */
export function toTestnetError(sim: rpc.Api.SimulateTransactionErrorResponse): TestnetError {
  const raw = sim.error;
  const codes = [...raw.matchAll(/Error\(Contract, #(\d+)\)/g)].map((m) => Number(m[1]));
  for (const { event } of sim.events) {
    for (const topic of event.body.v0.topics) {
      if (topic.type !== 'scvError') continue;
      const native = scValToNative(topic) as { type?: string; code?: number };
      if (native.type === 'contract' && native.code !== undefined) codes.push(native.code);
    }
  }
  const code = codes.find((c) => c >= 4001 && c <= 4205);
  if (code !== undefined) {
    return new TestnetError(
      `The contract rejected the call: ${ERROR_NAMES.get(code) ?? 'VetoError'} (#${code})`,
      code
    );
  }
  if (codes.includes(ASSET_BALANCE_ERROR)) {
    return new TestnetError('The account does not hold enough of this asset for the payment');
  }
  return new TestnetError(raw.split('\n')[0]!.slice(0, 240));
}

/** Sequence number of each account's last confirmed transaction from this process. */
const confirmedSequence = new Map<string, bigint>();

/**
 * Loads an account, waiting while the RPC server is a few ledgers behind. That happens right after
 * Friendbot created the account, or when the last transaction was confirmed by another server.
 */
export async function loadAccount(srv: rpc.Server, address: string, isNew = false) {
  const expected = confirmedSequence.get(address) ?? 0n;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const account = await srv.getAccount(address);
      if (BigInt(account.sequenceNumber()) >= expected || attempt >= 15) return account;
    } catch (err) {
      const missing = err instanceof Error && /account not found/i.test(err.message);
      if (!missing || !(isNew || expected > 0n) || attempt >= 15) throw err;
    }
    await sleep(1000);
  }
}

export async function fundWithFriendbot(address: string): Promise<void> {
  const base = (
    env.VETO_FRIENDBOT_URL ||
    env.NEXT_PUBLIC_FRIENDBOT_URL ||
    'https://friendbot.stellar.org'
  ).replace(/\/+$/, '');
  let last = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(1000 * attempt);
    const res = await fetch(`${base}/?addr=${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) break;
    last = `HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
    if (/already/i.test(last)) break;
    if (attempt === 2) {
      throw new TestnetError(`Friendbot could not fund ${address.slice(0, 8)}...: ${last}`);
    }
  }
  // Vaults are funded too, but a contract address has no account to wait for.
  if (address.startsWith('G')) await loadAccount(server(), address, true);
}

export function dataKey(contractId: string, key: xdr.ScVal): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    })
  );
}

export function instanceKey(contractId: string): xdr.LedgerKey {
  return dataKey(contractId, xdr.ScVal.scvLedgerKeyContractInstance());
}

export async function contractExists(srv: rpc.Server, contractId: string): Promise<boolean> {
  return (await srv.getLedgerEntries(instanceKey(contractId))).entries.length > 0;
}

/** Number of the newest ledger. `getLatestLedger` would also send everything in it, about 1 MB. */
export async function currentLedger(): Promise<number> {
  return (await server().getLedgerEntries(instanceKey(XLM_SAC))).latestLedger;
}

export async function buildTx(srv: rpc.Server, source: Keypair, op: xdr.Operation) {
  return new TransactionBuilder(await loadAccount(srv, source.publicKey()), {
    fee: INCLUSION_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
}

export async function simulateAndSign(srv: rpc.Server, source: Keypair, op: xdr.Operation) {
  const prepared = await simulateTx(srv, source, op);
  prepared.sign(source);
  return prepared;
}

/** Builds a transaction with its resources filled in, but without a signature. */
export async function simulateTx(
  srv: rpc.Server,
  source: Keypair,
  op: xdr.Operation,
  enforceAuth = false
) {
  const tx = await buildTx(srv, source, op);
  const sim = enforceAuth
    ? await srv.simulateTransaction(tx, undefined, 'enforce')
    : await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toTestnetError(sim);
  return rpc.assembleTransaction(tx, sim).build();
}

export async function readContract(
  srv: rpc.Server,
  contract: string,
  fn: string,
  args: xdr.ScVal[] = []
): Promise<unknown> {
  // Reads are only simulated, so any well-formed source account will do.
  const tx = new TransactionBuilder(new Account(DEMO_MERCHANT, '0'), {
    fee: INCLUSION_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(60)
    .build();
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toTestnetError(sim);
  return scValToNative(sim.result!.retval);
}

/** Sends a signed envelope and waits until a ledger includes it. Never reports an unconfirmed hash. */
export async function submitAndConfirm(
  signedXdr: string,
  expected: 'SUCCESS' | 'FAILED' = 'SUCCESS'
): Promise<SubmittedTx> {
  const srv = server();
  const tx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  const sent = await srv.sendTransaction(tx);
  // DUPLICATE is refused too: a merchant must not accept one payment twice.
  if (sent.status !== 'PENDING') {
    throw new TestnetError(`Stellar Testnet did not accept the transaction (${sent.status})`);
  }
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    const res = await srv.getTransaction(sent.hash);
    if (res.status === 'NOT_FOUND') continue;
    const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx;
    confirmedSequence.set(inner.source, BigInt(inner.sequence));
    if (res.status !== expected) {
      throw new TestnetError(`Transaction ${sent.hash} finished as ${res.status}`);
    }
    return {
      txHash: sent.hash,
      xdr: signedXdr,
      result:
        'returnValue' in res && res.returnValue ? scValToNative(res.returnValue) : undefined,
    };
  }
  throw new TestnetError(`Transaction ${sent.hash} was not confirmed within 30 seconds`);
}

/** Retries while the vault's own cooldown is running; every other refusal is final. */
export async function waitOutCooldown<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      const cooling =
        err instanceof TestnetError &&
        err.contractCode === VETO_ERROR_CODES.VelocityCooldownActive;
      if (!cooling || attempt >= 6) throw err;
      await sleep(2000);
    }
  }
}

/**
 * Sends a payment that will be refused, so that the refusal is on the public ledger. The network
 * needs to know in advance which ledger entries a transaction reads, and a refused payment cannot
 * be simulated to find out, so they are taken from a similar allowed payment.
 */
export async function submitRefused(
  source: Keypair,
  refused: xdr.Operation,
  allowed: xdr.Operation
): Promise<SubmittedTx> {
  const srv = server();
  const reference = await buildTx(srv, source, allowed);
  // A payment made seconds ago can still be in cooldown, which would hide the real reason.
  const sim = await waitOutCooldown(async () => {
    const res = await srv.simulateTransaction(reference);
    if (rpc.Api.isSimulationError(res)) throw toTestnetError(res);
    return res;
  });
  const tx = rpc.assembleTransaction(await buildTx(srv, source, refused), sim).build();
  tx.sign(source);
  return submitAndConfirm(tx.toXDR(), 'FAILED');
}

/** What a facilitator pays to send a simulated payment itself. It refuses more than its limit. */
export function facilitatorFee(tx: Transaction): number {
  return Number(tx.fee) - Number(INCLUSION_FEE) + Number(BASE_FEE);
}

/** The storage and contract code that a simulated transaction uses and that can expire. */
export function expiringEntries(tx: Transaction): xdr.LedgerKey[] {
  const envelope = tx.toEnvelope();
  if (envelope.type !== 'envelopeTypeTx' || envelope.v1.tx.ext.type !== 'sorobanData') return [];
  const { readOnly, readWrite } = envelope.v1.tx.ext.sorobanData.resources.footprint;
  return [...readOnly, ...readWrite].filter(
    (key) =>
      key.type === 'contractCode' ||
      (key.type === 'contractData' && key.contractData.durability.name === 'persistent')
  );
}

/** Keeps ledger entries live for `days` from now. Anyone may do this for any contract. */
export async function extendLifetime(
  payer: Keypair,
  keys: xdr.LedgerKey[],
  days: number
): Promise<SubmittedTx> {
  const srv = server();
  const tx = new TransactionBuilder(await loadAccount(srv, payer.publicKey()), {
    fee: INCLUSION_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: days * LEDGERS_PER_DAY }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(60)
    .build();
  const ready = await srv.prepareTransaction(tx);
  ready.sign(payer);
  return submitAndConfirm(ready.toXDR());
}

/**
 * Buys Testnet USDC on Stellar's exchange with the payer's free XLM and sends it to a vault or
 * wallet. Returns the transaction that reached it.
 */
export async function sendTestUsdc(
  payer: Keypair,
  to: string,
  amount: string
): Promise<SubmittedTx> {
  const account = await loadAccount(server(), payer.publicKey());
  const buy = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .addOperation(
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '2000',
        destination: payer.publicKey(),
        destAsset: USDC,
        destAmount: amount,
      })
    )
    .setTimeout(60)
    .build();
  buy.sign(payer);
  await submitAndConfirm(buy.toXDR());
  const units = BigInt(Math.round(Number(amount) * 1e7));
  const transfer = await simulateAndSign(
    server(),
    payer,
    Operation.invokeContractFunction({
      contract: USDC_SAC,
      function: 'transfer',
      args: [addr(payer.publicKey()), addr(to), i128(units)],
    })
  );
  return submitAndConfirm(transfer.toXDR());
}

export function policyScVal(policy: TestnetVaultPolicy): xdr.ScVal {
  const entry = (key: string, val: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return scvSortedMap([
    entry('allowlist', xdr.ScVal.scvVec(policy.allowlist.map(addr))),
    entry('daily_cap', i128(policy.dailyCap)),
    entry('min_ledger_cooldown', xdr.ScVal.scvU32(policy.minLedgerCooldown)),
    entry('min_sec_cooldown', xdr.ScVal.scvU64(BigInt(policy.minSecCooldown))),
    entry('per_tx_cap', i128(policy.perTxCap)),
    entry('require_risk_cosig', xdr.ScVal.scvBool(policy.requireRiskCosig)),
  ]);
}

export function explorerTxUrl(txHash: string): string {
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

// ---------------------------------------------------------------------------
// Reading vault state from the ledger
// ---------------------------------------------------------------------------

export interface TestnetVaultSnapshot {
  contractId: string;
  policy: TestnetVaultPolicy;
  quantumLockdown: boolean;
  sweepTarget?: string;
  agentAddress: string;
  paymentCount: number;
  /** What was spent in the last 24 hours and still counts against the daily cap. */
  spentInWindow: string;
  nextEscalationId: number;
  /** Key commitment (hex) of the only key that can change this vault's settings. */
  ownerPublicKey: string;
  /** Key commitment (hex) of the risk guard that has to co-sign payments. */
  guardPublicKey: string;
  verifierId: string;
  /** Counter that every owner signature covers, so that none can be used twice. */
  ownerNonce: string;
}

/** What a vault may pay in one asset, in the asset's smallest unit. */
export interface TestnetAssetLimit {
  perTxCap: string;
  dailyCap: string;
  spentInWindow: string;
}

const DAY_SECONDS = 86_400;

/** The contracts reset the amount only with the next payment, so an old one may still be stored. */
export function spentInWindow(state: { window_start_ts: bigint; window_spent: bigint }): string {
  const isOver = Date.now() / 1000 - Number(state.window_start_ts) >= DAY_SECONDS;
  return String(isOver ? 0 : state.window_spent);
}

/** The code of a contract and its instance storage by name, or null if there is no contract. */
export async function readInstance(contractId: string) {
  const { entries, latestLedger } = await server().getLedgerEntries(instanceKey(contractId));
  const entry = entries[0]?.val;
  if (entry?.type !== 'contractData' || entry.contractData.val.type !== 'scvContractInstance') {
    return null;
  }
  const { executable, storage: rows } = entry.contractData.val.instance;
  const storage = new Map<string, any>();
  for (const { key, val } of rows ?? []) {
    const name: unknown = scValToNative(key);
    if (Array.isArray(name)) storage.set(String(name[0]), scValToNative(val));
  }
  return { executable, storage, latestLedger };
}

/** Reads a vault straight from the ledger. Returns null if no contract exists at the address. */
export async function readTestnetVault(contractId: string): Promise<TestnetVaultSnapshot | null> {
  const instance = await readInstance(contractId);
  if (!instance) return null;
  const { storage } = instance;
  const state = storage.get('State');
  const policy = storage.get('Policy');
  if (!state || !policy) {
    throw new TestnetError(`${contractId} exists on Testnet but is not a Veto402 vault`);
  }
  return {
    contractId,
    policy: {
      perTxCap: String(policy.per_tx_cap),
      dailyCap: String(policy.daily_cap),
      minLedgerCooldown: Number(policy.min_ledger_cooldown),
      minSecCooldown: Number(policy.min_sec_cooldown),
      allowlist: policy.allowlist.map(String),
      requireRiskCosig: Boolean(policy.require_risk_cosig),
    },
    quantumLockdown: Boolean(state.quantum_lockdown),
    sweepTarget: state.sweep_target ? String(state.sweep_target) : undefined,
    agentAddress: String(state.ai_agent_key),
    paymentCount: Number(storage.get('TxCount') ?? 0),
    spentInWindow: spentInWindow(state),
    nextEscalationId: Number(storage.get('NextEscalationId') ?? 1),
    ownerPublicKey: toHex(state.owner_pq_key),
    guardPublicKey: toHex(state.risk_cosigner_key),
    verifierId: String(state.verifier_contract),
    ownerNonce: String(storage.get('PqNonce') ?? 0),
  };
}

/** Values of contract storage in the order of `keys`, with undefined for entries without one. */
export async function readValues(keys: xdr.LedgerKey[]): Promise<any[]> {
  if (keys.length === 0) return [];
  const { entries } = await server().getLedgerEntries(...keys);
  const values = new Map(
    entries.flatMap(({ key, val }) =>
      val.type === 'contractData'
        ? [[key.toXDR('base64'), scValToNative(val.contractData.val)] as const]
        : []
    )
  );
  return keys.map((key) => values.get(key.toXDR('base64')));
}

export async function readEntries(contractId: string, keys: xdr.ScVal[]): Promise<any[]> {
  const values = await readValues(keys.map((key) => dataKey(contractId, key)));
  return values.filter((value) => value !== undefined);
}

export const u64 = (value: string | number | bigint) => xdr.ScVal.scvU64(BigInt(value));

/** Limits of an asset other than XLM, or null if the vault refuses to pay in it. */
export async function readAssetLimit(
  contractId: string,
  asset: string
): Promise<TestnetAssetLimit | null> {
  const [row] = await readEntries(contractId, [
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('AssetBudget'), addr(asset)]),
  ]);
  if (!row) return null;
  return {
    perTxCap: String(row.per_tx_cap),
    dailyCap: String(row.daily_cap),
    spentInWindow: spentInWindow(row),
  };
}

/** Balance of any account or contract in the asset's smallest unit. */
export async function readTokenBalance(holder: string, asset: string): Promise<string> {
  return String(await readContract(server(), asset, 'balance', [addr(holder)]));
}

export interface TransferDetails {
  txHash: string;
  asset: string;
  from: string;
  to: string;
  amount: bigint;
}

/** Decodes a signed envelope if it is exactly one token `transfer` call; otherwise null. */
export function parseTransferEnvelope(signedXdr: string): TransferDetails | null {
  const parsed = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET);
  // A facilitator may wrap the payment in a fee-bump transaction.
  const tx = 'innerTransaction' in parsed ? parsed.innerTransaction : parsed;
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op?.type !== 'invokeHostFunction') return null;
  if (op.func.type !== 'hostFunctionTypeInvokeContract') return null;
  const call = op.func.invokeContract;
  if (call.functionName.toString() !== 'transfer' || call.args.length !== 3) return null;
  const [from, to, amount] = call.args.map((arg) => scValToNative(arg));
  if (typeof amount !== 'bigint') return null;
  return {
    txHash: toHex(parsed.hash()),
    asset: Address.fromScAddress(call.contractAddress).toString(),
    from: String(from),
    to: String(to),
    amount,
  };
}

/** The token transfer made by a transaction that succeeded on Testnet; otherwise null. */
export async function readConfirmedTransfer(txHash: string): Promise<TransferDetails | null> {
  const res = await server().getTransaction(txHash);
  if (res.status !== 'SUCCESS') return null;
  return parseTransferEnvelope(res.envelopeXdr.toXDR('base64'));
}
