/**
 * Reading and writing the Stellar ledger, for agents and owners alike. Must stay free of Node-only
 * imports, because owners sign in browsers.
 */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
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
import { NETWORKS, type NetworkName } from './network.js';
import { FairQueue } from './queue.js';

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

/** Contracts of XLM and of Circle's USDC on Testnet. `NETWORKS` has those on Mainnet too. */
export const XLM_SAC = NETWORKS.testnet.xlm;
export const USDC_SAC = NETWORKS.testnet.usdc;

/** Public Testnet account that receives demo payments (same merchant as the README proofs). */
export const DEMO_MERCHANT =
  env.NEXT_PUBLIC_VETO_DEMO_MERCHANT ||
  'GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US';

/** Creates Veto402 vaults. They exist only on Testnet. */
export const TESTNET_FACTORY_ID = 'CDFUVRXENYHX3CLJ3J4HAVL2IQ6LSK2T2HGRTJP4UW45QKW6WLPEHZJG';
export const TESTNET_VERIFIER_ID = NETWORKS.testnet.guardVerifierId;
export const TESTNET_POLICY_ID = NETWORKS.testnet.policyId;

/** SHA-256 of OpenZeppelin's smart account, the same code on Testnet and on Mainnet. */
export const ACCOUNT_WASM_HASH = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1';
export const OPENZEPPELIN_TESTNET = {
  ACCOUNT_WASM_HASH,
  ED25519_VERIFIER_ID: NETWORKS.testnet.ed25519VerifierId,
  WEBAUTHN_VERIFIER_ID: NETWORKS.testnet.webauthnVerifierId,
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

/** Something that the ledger, or a contract on it, did not accept. */
export class LedgerError extends Error {
  /** Set when the contract itself refused the call; unset for network trouble. */
  readonly contractCode?: number;
  /**
   * The payment that was refused, when the error comes from one. `item` and `path` are what the shop
   * says about it, and `site` is where the shop is.
   */
  payment?: {
    payTo: string;
    asset: string;
    amount: string;
    site?: string;
    item?: string;
    path?: string;
  };

  constructor(message: string, contractCode?: number) {
    super(message);
    this.name = 'LedgerError';
    this.contractCode = contractCode;
  }
}

/** The transaction did nothing and never will, so it is safe to make it again. */
export class RetryableError extends LedgerError {}

/** What `LedgerError` was called while there was only Testnet. */
export { LedgerError as TestnetError };

/** Longest wait for one RPC server before the next one is asked. */
const RPC_TIMEOUT_MS = 10_000;
/** How long a server that did not answer is asked last. */
const RPC_RETRY_AFTER_MS = 60_000;
/** Errors of a server that is broken or too busy to answer, unlike an answer that is an error. */
const RPC_SERVER_ERRORS = [-32001, -32003, -32004, -32603];
const rpcDownUntil = new Map<string, number>();

/**
 * `VETO_TESTNET_RPC` and `VETO_MAINNET_RPC` may list several servers, separated by commas. Only those
 * are then used.
 */
function rpcUrls(network: NetworkName): readonly string[] {
  const known = NETWORKS[network].rpcUrls;
  const setting =
    network === 'mainnet'
      ? env.VETO_MAINNET_RPC
      : env.VETO_TESTNET_RPC || env.NEXT_PUBLIC_SOROBAN_RPC_URL;
  const configured = (setting ?? '')
    .split(',')
    .map((url) => url.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return configured.length > 0 && configured.join() !== known[0] ? configured : known;
}

/** An RPC client that knows its network, so that what is built with it cannot be for the other. */
export class LedgerServer extends rpc.Server {
  constructor(
    readonly network: NetworkName,
    url: string
  ) {
    const allowHttp = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(url);
    super(url, { timeout: RPC_TIMEOUT_MS, allowHttp });
  }
}

/**
 * RPC client that moves on to the next server when one is broken or busy. An answer that reports an
 * error, such as a refused payment, is final and is never asked again elsewhere.
 */
export function server(network: NetworkName): LedgerServer {
  const urls = rpcUrls(network);
  const srv = new LedgerServer(network, urls[0]!);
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
    throw new LedgerError(`No ${NETWORKS[network].title} RPC server answered (${reason})`);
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
export function toLedgerError(sim: rpc.Api.SimulateTransactionErrorResponse): LedgerError {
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
    return new LedgerError(
      `The contract rejected the call: ${ERROR_NAMES.get(code) ?? 'VetoError'} (#${code})`,
      code
    );
  }
  if (codes.includes(ASSET_BALANCE_ERROR)) {
    return new LedgerError('The account does not hold enough of this asset for the payment');
  }
  return new LedgerError(raw.split('\n')[0]!.slice(0, 240));
}

/**
 * Sequence number of the last transaction that this process saw confirmed, by network and account.
 * One key can have an account on both.
 */
const confirmedSequence = new Map<string, bigint>();

/**
 * Loads an account, waiting while the RPC server is a few ledgers behind. That happens right after
 * Friendbot created the account, or when the last transaction was confirmed by another server.
 */
export async function loadAccount(srv: LedgerServer, address: string, isNew = false) {
  const expected = confirmedSequence.get(`${srv.network} ${address}`) ?? 0n;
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

/** Free money, which only Testnet has. */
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
      throw new LedgerError(`Friendbot could not fund ${address.slice(0, 8)}...: ${last}`);
    }
  }
  // Vaults are funded too, but a contract address has no account to wait for.
  if (address.startsWith('G')) await loadAccount(server('testnet'), address, true);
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

/** A server answers at most this many keys at once. */
const MAX_KEYS = 200;
/** While this many questions are on their way, the next one waits and collects keys. */
const QUESTIONS_AT_ONCE = 4;

interface Question {
  keys: Map<string, xdr.LedgerKey>;
  answer: Promise<{ entries: Map<string, xdr.LedgerEntryData>; latestLedger: number }>;
}

/** The question that keys can still be added to. */
const openQuestions = new Map<NetworkName, Question>();
const reading: Record<NetworkName, FairQueue> = {
  testnet: new FairQueue({ slots: QUESTIONS_AT_ONCE }),
  mainnet: new FairQueue({ slots: QUESTIONS_AT_ONCE }),
};

function openQuestion(network: NetworkName): Question {
  const keys = new Map<string, xdr.LedgerKey>();
  const answer = reading[network].run('', async () => {
    await sleep(0);
    if (openQuestions.get(network) === question) openQuestions.delete(network);
    const found = await server(network).getLedgerEntries(...keys.values());
    const entries = new Map(found.entries.map(({ key, val }) => [key.toXDR('base64'), val]));
    return { entries, latestLedger: found.latestLedger };
  });
  const question = { keys, answer };
  openQuestions.set(network, question);
  return question;
}

/**
 * Entries of the ledger in the order of `keys`. Whoever reads at the same time shares a question to
 * the server, because public servers answer only so many.
 */
async function readLedger(keys: xdr.LedgerKey[], network: NetworkName) {
  const names = keys.map((key) => key.toXDR('base64'));
  let question = openQuestions.get(network);
  if (!question || question.keys.size + keys.length > MAX_KEYS) question = openQuestion(network);
  for (const [i, name] of names.entries()) question.keys.set(name, keys[i]!);
  const { entries, latestLedger } = await question.answer;
  return { entries: names.map((name) => entries.get(name)), latestLedger };
}

/** Number of the newest ledger. `getLatestLedger` would also send everything in it, about 1 MB. */
export async function currentLedger(network: NetworkName): Promise<number> {
  return (await readLedger([instanceKey(NETWORKS[network].xlm)], network)).latestLedger;
}

const locks = new Map<string, Promise<unknown>>();

/** Does the work of an account one by one, because it can have only one transaction on its way. */
export async function withVaultLock<T>(account: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(account) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  locks.set(account, next);
  try {
    return await next;
  } finally {
    if (locks.get(account) === next) locks.delete(account);
  }
}

/** Who a transaction comes from. An `Account` is taken as it is, without asking the ledger. */
type Source = Keypair | Account;

export async function buildTx(srv: LedgerServer, source: Source, op: xdr.Operation) {
  const account =
    source instanceof Account ? source : await loadAccount(srv, source.publicKey());
  return new TransactionBuilder(account, {
    fee: INCLUSION_FEE,
    networkPassphrase: NETWORKS[srv.network].passphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
}

export async function simulateAndSign(srv: LedgerServer, source: Keypair, op: xdr.Operation) {
  const prepared = await simulateTx(srv, source, op);
  prepared.sign(source);
  return prepared;
}

/** Builds a transaction with its resources filled in, but without a signature. */
export async function simulateTx(
  srv: LedgerServer,
  source: Source,
  op: xdr.Operation,
  enforceAuth = false
) {
  const tx = await buildTx(srv, source, op);
  const sim = enforceAuth
    ? await srv.simulateTransaction(tx, undefined, 'enforce')
    : await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toLedgerError(sim);
  return rpc.assembleTransaction(tx, sim).build();
}

export async function readContract(
  srv: LedgerServer,
  contract: string,
  fn: string,
  args: xdr.ScVal[] = []
): Promise<unknown> {
  // Reads are only simulated, so any well-formed source account will do.
  const op = Operation.invokeContractFunction({ contract, function: fn, args });
  const tx = await buildTx(srv, new Account(DEMO_MERCHANT, '0'), op);
  const sim = await srv.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw toLedgerError(sim);
  return scValToNative(sim.result!.retval);
}

/**
 * How many seconds to wait for a transaction. With real money, that is longer than it stays valid, so
 * nobody pays again because the first payment only seemed to have failed.
 */
const PATIENCE: Record<NetworkName, number> = { testnet: 30, mainnet: 90 };

/**
 * An account numbers its transactions, and the ledger takes every number only once. Returns a ledger
 * in which the number of `tx` is used, by `tx` itself or by another transaction.
 */
async function numberUsedIn(srv: LedgerServer, tx: Transaction): Promise<number | undefined> {
  const { account, latestLedger } = await readAccount(srv, tx.source);
  if (!account || BigInt(account.seqNum) < BigInt(tx.sequence)) return undefined;
  confirmedSequence.set(`${srv.network} ${tx.source}`, BigInt(account.seqNum));
  return latestLedger;
}

/** Whether the storage that a transaction uses got more expensive after its simulation. */
function lackedRent(res: rpc.Api.GetTransactionResponse): boolean {
  const result = 'resultXdr' in res ? res.resultXdr.result : undefined;
  return (
    result?.type === 'txFailed' &&
    result.results.some(
      (op) =>
        op.type === 'opInner' &&
        op.tr.type === 'invokeHostFunction' &&
        op.tr.invokeHostFunctionResult.type === 'invokeHostFunctionInsufficientRefundableFee'
    )
  );
}

/** Sends a signed envelope and waits until a ledger includes it. Never reports an unconfirmed hash. */
export async function submitAndConfirm(
  signedXdr: string,
  expected: 'SUCCESS' | 'FAILED' = 'SUCCESS',
  network: NetworkName = 'testnet'
): Promise<SubmittedTx> {
  const srv = server(network);
  const { title, passphrase } = NETWORKS[network];
  const tx = TransactionBuilder.fromXDR(signedXdr, passphrase);
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx;
  const validUntil = Number(inner.timeBounds?.maxTime ?? 0);
  const sent = await srv.sendTransaction(tx);
  if (sent.status === 'TRY_AGAIN_LATER' || sent.errorResult?.result.type === 'txBadSeq') {
    throw new RetryableError(`${title} is busy with another transaction of this account. Try again`);
  }
  // DUPLICATE is refused too: a merchant must not accept one payment twice.
  if (sent.status !== 'PENDING') {
    throw new LedgerError(`${title} did not accept the transaction (${sent.status})`);
  }
  let usedIn: number | undefined;
  for (let i = 0; i < PATIENCE[network]; i += 1) {
    await sleep(1000);
    // The transaction is on its way, whether or not a server can say so right now.
    const res = await srv.getTransaction(sent.hash).catch(() => undefined);
    if (!res) continue;
    if (res.status === 'NOT_FOUND') {
      // Only a server that knows the ledger with this number can say that it was another transaction.
      const isOvertaken = usedIn !== undefined && res.latestLedger >= usedIn;
      const isTooLate = validUntil > 0 && Number(res.latestLedgerCloseTime) > validUntil;
      if (isOvertaken || isTooLate) {
        const why = isOvertaken ? 'did another one of this account instead of' : 'was too busy for';
        throw new RetryableError(
          `${title} ${why} transaction ${sent.hash}. It can no longer happen, so try again`
        );
      }
      // Most transactions are found before this is worth a question.
      if (i >= 3) usedIn ??= await numberUsedIn(srv, inner).catch(() => undefined);
      continue;
    }
    confirmedSequence.set(`${network} ${inner.source}`, BigInt(inner.sequence));
    if (res.status !== expected) {
      const failure = `Transaction ${sent.hash} finished as ${res.status}`;
      throw lackedRent(res)
        ? new RetryableError(`${failure}, because its storage got more expensive meanwhile. Try again`)
        : new LedgerError(failure);
    }
    return {
      txHash: sent.hash,
      xdr: signedXdr,
      result:
        'returnValue' in res && res.returnValue ? scValToNative(res.returnValue) : undefined,
    };
  }
  throw new LedgerError(`Transaction ${sent.hash} was not confirmed within ${PATIENCE[network]} seconds`);
}

/** Retries while the vault's own cooldown is running; every other refusal is final. */
export async function waitOutCooldown<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      const cooling =
        err instanceof LedgerError &&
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
  srv: LedgerServer,
  source: Keypair,
  refused: xdr.Operation,
  allowed: xdr.Operation
): Promise<SubmittedTx> {
  const reference = await buildTx(srv, source, allowed);
  // A payment made seconds ago can still be in cooldown, which would hide the real reason.
  const sim = await waitOutCooldown(async () => {
    const res = await srv.simulateTransaction(reference);
    if (rpc.Api.isSimulationError(res)) throw toLedgerError(res);
    return res;
  });
  const tx = rpc.assembleTransaction(await buildTx(srv, source, refused), sim).build();
  tx.sign(source);
  return submitAndConfirm(tx.toXDR(), 'FAILED', srv.network);
}

/** About twice what our contracts need until they refuse a payment without the guard's signature. */
const REFUSAL_INSTRUCTIONS = 5_000_000;
/** In stroops. The network returns what it does not need, which is most of it. */
const REFUSAL_FEE = 60_000;

/** The same as `submitRefused` when nobody can sign an allowed payment. `keys` is what it reads. */
export async function submitUnread(
  srv: LedgerServer,
  source: Keypair,
  refused: xdr.Operation,
  keys: xdr.LedgerKey[]
): Promise<SubmittedTx> {
  const resources = new SorobanDataBuilder()
    .setFootprint(keys, [])
    .setResources(REFUSAL_INSTRUCTIONS, 0, 0)
    .setResourceFee(REFUSAL_FEE)
    .build();
  const tx = new TransactionBuilder(await loadAccount(srv, source.publicKey()), {
    fee: String(Number(INCLUSION_FEE) + REFUSAL_FEE),
    networkPassphrase: NETWORKS[srv.network].passphrase,
  })
    .addOperation(refused)
    .setSorobanData(resources)
    .setTimeout(60)
    .build();
  tx.sign(source);
  return submitAndConfirm(tx.toXDR(), 'FAILED', srv.network);
}

/** What a facilitator pays to send a simulated payment itself. */
export function facilitatorFee(tx: Transaction): number {
  return Number(tx.fee) - Number(INCLUSION_FEE) + Number(BASE_FEE);
}

/** Whether a facilitator pays the fee of this simulated payment. It refuses more than its limit. */
export function isCheap(tx: Transaction): boolean {
  return facilitatorFee(tx) <= STELLAR_IDENTIFIERS.DEFAULT_X402_MAX_FEE_STROOPS;
}

/**
 * Sends a customer's payment to the ledger. For shops that pay the network fee themselves, as x402 and
 * MPP describe it. Check with `parseTransferEnvelope` first that it is the payment that you asked for.
 */
export async function settlePayment(
  paymentXdr: string,
  payer: Keypair,
  network: NetworkName
): Promise<SubmittedTx> {
  const [op, ...others] = openEnvelope(paymentXdr, network).tx.operations;
  if (op?.type !== 'invokeHostFunction' || others.length > 0) {
    throw new LedgerError('This is not a payment');
  }
  const { func, auth = [] } = op;
  // The payer signs the whole transaction. Otherwise a customer could write into it that the payer
  // agrees to something else as well.
  if (auth.some(({ credentials }) => credentials.type === 'sorobanCredentialsSourceAccount')) {
    throw new LedgerError('A customer can only sign for their own account');
  }
  const operation = Operation.invokeHostFunction({ func, auth });
  const tx = await simulateTx(server(network), payer, operation, true);
  if (!isCheap(tx)) throw new LedgerError('The network fee of this payment is too high');
  tx.sign(payer);
  return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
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
  srv: LedgerServer,
  payer: Keypair,
  keys: xdr.LedgerKey[],
  days: number
): Promise<SubmittedTx> {
  const tx = new TransactionBuilder(await loadAccount(srv, payer.publicKey()), {
    fee: INCLUSION_FEE,
    networkPassphrase: NETWORKS[srv.network].passphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: days * LEDGERS_PER_DAY }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(60)
    .build();
  const ready = await srv.prepareTransaction(tx);
  ready.sign(payer);
  return submitAndConfirm(ready.toXDR(), 'SUCCESS', srv.network);
}

// ---------------------------------------------------------------------------
// Money of an ordinary account, which pays the network fees of an owner
// ---------------------------------------------------------------------------

/** The network locks up this much XLM twice per account, and once more for each asset it holds. */
const BASE_RESERVE = 5_000_000n;

/** An ordinary account as it is in `latestLedger`. It is undefined for a contract or if it does not exist. */
async function readAccount(srv: LedgerServer, address: string) {
  const id = Address.fromString(address).toScAddress();
  if (id.type !== 'scAddressTypeAccount') return { latestLedger: 0 };
  const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: id.accountId }));
  const { entries, latestLedger } = await srv.getLedgerEntries(key);
  const entry = entries[0]?.val;
  return { account: entry?.type === 'account' ? entry.account : undefined, latestLedger };
}

/** The XLM that may leave an account, or null if there is no such account. */
export async function readSpendableXlm(
  address: string,
  network: NetworkName
): Promise<string | null> {
  const { account } = await readAccount(server(network), address);
  if (!account) return null;
  const { balance, numSubEntries } = account;
  const free = BigInt(balance) - (2n + BigInt(numSubEntries)) * BASE_RESERVE;
  return String(free > 0n ? free : 0n);
}

/** Sends money from an ordinary account. Amounts are in the asset's smallest unit. */
export async function submitTransfer(
  from: Keypair,
  { payTo, asset, amount }: { payTo: string; asset: string; amount: string },
  network: NetworkName
): Promise<SubmittedTx> {
  const operation = Operation.invokeContractFunction({
    contract: asset,
    function: 'transfer',
    args: [addr(from.publicKey()), addr(payTo), i128(amount)],
  });
  const tx = await simulateAndSign(server(network), from, operation);
  return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
}

const usdcOn = (network: NetworkName) => new Asset('USDC', NETWORKS[network].usdcIssuer);

/** The older operations of Stellar take amounts as decimal numbers. */
function decimal(units: string): string {
  const digits = units.padStart(8, '0');
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`;
}

/** Trades on Stellar's own exchange, after allowing the account to hold USDC. */
async function trade(account: Keypair, operation: xdr.Operation, network: NetworkName) {
  const tx = new TransactionBuilder(await loadAccount(server(network), account.publicKey()), {
    fee: INCLUSION_FEE,
    networkPassphrase: NETWORKS[network].passphrase,
  })
    .addOperation(Operation.changeTrust({ asset: usdcOn(network) }))
    .addOperation(operation)
    .setTimeout(60)
    .build();
  tx.sign(account);
  return submitAndConfirm(tx.toXDR(), 'SUCCESS', network);
}

/** How much USDC Stellar's own exchange gives for this much XLM right now. */
export async function quoteUsdc(xlm: string, network: NetworkName): Promise<string> {
  const { horizonUrl, usdcIssuer } = NETWORKS[network];
  const query = new URLSearchParams({
    source_asset_type: 'native',
    source_amount: decimal(xlm),
    destination_assets: `USDC:${usdcIssuer}`,
  });
  const res = await fetch(`${horizonUrl}/paths/strict-send?${query}`, {
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  if (!res.ok) throw new LedgerError(`Stellar's exchange did not answer (HTTP ${res.status})`);
  const { _embedded: found } = (await res.json()) as {
    _embedded: { records: { destination_amount: string; path: unknown[] }[] };
  };
  const direct = found.records.find(({ path }) => path.length === 0);
  if (!direct) throw new LedgerError('Nobody on the exchange sells USDC for XLM right now');
  return BigInt(direct.destination_amount.replace('.', '')).toString();
}

/**
 * Changes XLM of `payer` into USDC on Stellar's own exchange and sends all of its USDC to a wallet.
 * If the price moved and less than `minUsdc` would come out, nothing is exchanged. Returns the
 * transaction that reached the wallet.
 */
export async function buyUsdc(
  payer: Keypair,
  to: string,
  { xlm, minUsdc }: { xlm: string; minUsdc: string },
  network: NetworkName
): Promise<SubmittedTx & { usdc: string }> {
  const address = payer.publicKey();
  const { usdc: asset } = NETWORKS[network];
  await trade(
    payer,
    Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: decimal(xlm),
      destination: address,
      destAsset: usdcOn(network),
      destMin: decimal(minUsdc),
    }),
    network
  );
  // Another server may answer now, which has not seen the trade yet.
  let usdc = '0';
  for (let i = 0; i < 15 && BigInt(usdc) < BigInt(minUsdc); i += 1) {
    if (i > 0) await sleep(1000);
    usdc = await readTokenBalance(address, asset, network);
  }
  // The trade cannot be undone, so one hiccup of the network must not leave the money halfway.
  for (let attempt = 1; ; attempt += 1) {
    try {
      const sent = await submitTransfer(payer, { payTo: to, asset, amount: usdc }, network);
      return { ...sent, usdc };
    } catch (err) {
      if (attempt === 3) throw err;
      await sleep(3000);
    }
  }
}

/**
 * Buys Testnet USDC with the payer's free XLM and sends it to a vault or wallet. Returns the
 * transaction that reached it.
 */
export async function sendTestUsdc(
  payer: Keypair,
  to: string,
  amount: string
): Promise<SubmittedTx> {
  await trade(
    payer,
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: '2000',
      destination: payer.publicKey(),
      destAsset: usdcOn('testnet'),
      destAmount: amount,
    }),
    'testnet'
  );
  const units = String(Math.round(Number(amount) * 1e7));
  return submitTransfer(payer, { payTo: to, asset: USDC_SAC, amount: units }, 'testnet');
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

export function explorerTxUrl(txHash: string, network: NetworkName = 'testnet'): string {
  return `${NETWORKS[network].explorerUrl}/tx/${txHash}`;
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
export async function readInstance(contractId: string, network: NetworkName) {
  const { entries, latestLedger } = await readLedger([instanceKey(contractId)], network);
  const [entry] = entries;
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
  const instance = await readInstance(contractId, 'testnet');
  if (!instance) return null;
  const { storage } = instance;
  const state = storage.get('State');
  const policy = storage.get('Policy');
  if (!state || !policy) {
    throw new LedgerError(`${contractId} exists on Testnet but is not a Veto402 vault`);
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
export async function readValues(keys: xdr.LedgerKey[], network: NetworkName): Promise<any[]> {
  if (keys.length === 0) return [];
  const { entries } = await readLedger(keys, network);
  return entries.map((entry) =>
    entry?.type === 'contractData' ? scValToNative(entry.contractData.val) : undefined
  );
}

/** Entries of a vault, without those that do not exist. */
export async function readEntries(contractId: string, keys: xdr.ScVal[]): Promise<any[]> {
  const values = await readValues(
    keys.map((key) => dataKey(contractId, key)),
    'testnet'
  );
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
export async function readTokenBalance(
  holder: string,
  asset: string,
  network: NetworkName = 'testnet'
): Promise<string> {
  return String(await readContract(server(network), asset, 'balance', [addr(holder)]));
}

export interface TransferDetails {
  txHash: string;
  asset: string;
  from: string;
  to: string;
  amount: bigint;
  /** The ledger accepts this number only once for `from`. Only contracts have one. */
  nonce?: string;
}

/** A facilitator may have wrapped the payment in a fee-bump transaction, which has its own hash. */
function openEnvelope(envelopeXdr: string, network: NetworkName) {
  const outer = TransactionBuilder.fromXDR(envelopeXdr, NETWORKS[network].passphrase);
  const tx = 'innerTransaction' in outer ? outer.innerTransaction : outer;
  return { tx, hash: toHex(outer.hash()) };
}

/** Decodes a signed envelope if it is exactly one token `transfer` call; otherwise null. */
export function parseTransferEnvelope(
  signedXdr: string,
  network: NetworkName = 'testnet'
): TransferDetails | null {
  const { tx, hash } = openEnvelope(signedXdr, network);
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op?.type !== 'invokeHostFunction') return null;
  if (op.func.type !== 'hostFunctionTypeInvokeContract') return null;
  const call = op.func.invokeContract;
  if (call.functionName.toString() !== 'transfer' || call.args.length !== 3) return null;
  const [from, to, amount] = call.args.map((arg) => scValToNative(arg));
  if (typeof amount !== 'bigint') return null;
  const credentials = op.auth?.[0]?.credentials;
  const signed = credentials?.type === 'sorobanCredentialsAddress' && credentials.address;
  return {
    txHash: hash,
    asset: Address.fromScAddress(call.contractAddress).toString(),
    from: String(from),
    to: String(to),
    amount,
    ...(signed && { nonce: String(signed.nonce) }),
  };
}

/** Whether the ledger has accepted the signatures of a payment, in any transaction. */
export async function isPaymentUsed(
  { from, nonce }: Pick<TransferDetails, 'from' | 'nonce'>,
  network: NetworkName
): Promise<boolean> {
  if (nonce === undefined) return false;
  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(from).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: xdr.Int64.fromString(nonce) })),
      durability: xdr.ContractDataDurability.temporary,
    })
  );
  const { entries } = await readLedger([key], network);
  return entries[0] !== undefined;
}

/** The token transfer made by a transaction that succeeded; otherwise null. */
export async function readConfirmedTransfer(
  txHash: string,
  network: NetworkName = 'testnet'
): Promise<TransferDetails | null> {
  const res = await server(network).getTransaction(txHash);
  if (res.status !== 'SUCCESS') return null;
  return parseTransferEnvelope(res.envelopeXdr.toXDR('base64'), network);
}
