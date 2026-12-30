import { Account, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  canonicalizeMppAsX402,
  decodeBase64Json,
  decodeBase64UrlNoPad,
  encodeBase64Json,
  formatForNeutralIntent,
  mppPayment,
  parsePaymentRequired,
  parsePaymentResponse,
  parseWwwAuthenticatePayment,
  x402Payment,
  type MppChallenge,
  type PaymentRequiredV2,
  type SettlementResponseV2,
  type X402AcceptOption,
} from './challenge.js';
import { VetoGuardClient, type CheckRiskResult } from './guard.js';
import { AnswerLostError, buyThroughGuard } from './guard-service.js';
import { isPaymentUsed, sleep, type TransferDetails } from './ledger.js';
import type { MldsaSigner } from './mldsa.js';
import { NETWORKS, assetName, networkById, type NetworkName } from './network.js';
import {
  NOBODY,
  type AgentOrder,
  type GuardedCoSigner,
  type PayingAccount,
  type PaymentOptions,
} from './payment.js';
import { purposeOf, readOffer } from './purpose.js';
import { PAY_ATTEMPTS, isKnownSite, type PaidRequest } from './shop.js';
import {
  PurposeError,
  orderAccountPayment,
  prepareAccountPayment,
  readAgentAccess,
  ruleAllows,
  type AccountRule,
} from './smart-account.js';
import {
  LedgerError,
  ensureVaultDeployed,
  explorerTxUrl,
  orderVaultPayment,
  parseTransferEnvelope,
  prepareVaultPayment,
  readConfirmedTransfer,
  readTokenBalance,
  withVaultLock,
  type AgentVault,
} from './testnet.js';

export interface SignTransactionContext {
  protocol: 'x402' | 'mpp';
  paymentRequired?: PaymentRequiredV2;
  accepted?: X402AcceptOption;
  challenge?: MppChallenge;
  intent: string;
  payer?: string;
  network: string;
  amount: string;
  payTo: string;
  asset: string;
}

export interface VetoX402ClientConfig {
  guard?: VetoGuardClient;
  artifactsDir?: string;
  modelPath?: string;
  vocabPath?: string;
  tokenizerConfigPath?: string;
  labelsPath?: string;
  payer?: string;
  webUrl?: string;
  rpcUrl?: string;
  /** What x402 calls the network, for example `stellar:pubnet`. Default: where the account is. */
  network?: string;
  allowedNetworks?: string[];
  maxAmountStroops?: bigint | number | string;
  riskSigner?: MldsaSigner;
  /**
   * Pays from this vault with real Testnet assets (see `openAgentVault`). The vault is funded
   * with XLM and deployed on its first payment. Ignored when `signTransaction` is set.
   */
  testnetVault?: AgentVault;
  /**
   * Pays from an OpenZeppelin smart account that already exists (see `openAgentAccount`). Ignored
   * when `signTransaction` is set.
   */
  smartAccount?: PayingAccount;
  signTransaction?: (
    ctx?: SignTransactionContext
  ) => Promise<string | { transaction: string; paymentSignature?: string }>;
  fetchImpl?: typeof fetch;
}

export interface PayX402Options {
  intent?: string;
  prompt?: string;
  payer?: string;
  /** HTTP method of the paid request. Default: GET. */
  method?: string;
  headers?: Record<string, string>;
  /** Request body, for methods that have one. */
  body?: string;
}

export interface OnChainOutcome {
  /** True only when this client saw the payment succeed on the ledger itself. */
  settledOnChain: boolean;
  explorerUrl?: string;
}

/** What was signed, with the amount in the smallest unit of the asset. */
export interface SignedPayment {
  payTo: string;
  asset: string;
  amount: string;
}

export interface PayX402Result extends OnChainOutcome {
  status: number;
  success: boolean;
  ok: boolean;
  paymentResponseHeader?: string;
  settlement?: SettlementResponseV2;
  /** Why the merchant or its facilitator refused the payment, if they said so. */
  errorReason?: string;
  payment: SignedPayment;
  transaction?: string;
  network?: string;
  payer?: string;
  risk: CheckRiskResult;
  data?: unknown;
}

export interface PayMppResult extends OnChainOutcome {
  status: number;
  success: boolean;
  ok: boolean;
  receiptHeader?: string;
  receipt?: Record<string, unknown>;
  /** Why the merchant refused the payment, if it said so. */
  errorReason?: string;
  payment: SignedPayment;
  transaction?: string;
  /** Missing if a guard on another machine has paid, because it gives its signature to nobody. */
  authorizationHeader?: string;
  risk: CheckRiskResult;
  data?: unknown;
}

function buildDefaultEphemeralTestnetXdr(network?: string): {
  xdr: string;
  source: string;
} {
  const kp = Keypair.random();
  const { passphrase } = NETWORKS[networkById(network) ?? 'testnet'];
  const tx = new TransactionBuilder(new Account(kp.publicKey(), '1'), {
    fee: '100000',
    networkPassphrase: passphrase,
  })
    .addOperation(Operation.setOptions({ homeDomain: 'veto402.local' }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  return { xdr: tx.toXDR(), source: kp.publicKey() };
}

function buildNeutralX402Intent(
  accept: X402AcceptOption,
  url: string
): string {
  return `Pay ${formatForNeutralIntent(accept.amount, accept.asset)} (${accept.amount} stroops) to ${accept.payTo} on ${accept.network} for ${url}`;
}

/**
 * Where to send the payment after the 402 probe. A site often redirects between its bare and
 * "www." address; paying the old address would lose the Authorization header on the way. Any
 * other redirect keeps the requested URL, so the guard still sees that the hosts differ.
 */
function payableUrl(requested: string, probe: Response): string {
  if (!probe.url || !URL.canParse(requested)) return requested;
  const from = new URL(requested);
  const to = new URL(probe.url);
  const sameSite = from.host.replace(/^www\./, '') === to.host.replace(/^www\./, '');
  const notDowngraded = to.protocol === from.protocol || to.protocol === 'https:';
  return sameSite && notDowngraded ? probe.url : requested;
}

/** Headers that a guard on another machine sends for the agent. */
const SHARED_HEADERS = ['accept', 'content-type'];

/** The request that a guard on another machine sends. Other headers can hold secrets, so they stay here. */
function purchaseOf(url: string, { method, headers, body }: PayX402Options): PaidRequest {
  const own = Object.keys(headers ?? {}).find((name) => !SHARED_HEADERS.includes(name.toLowerCase()));
  if (own) {
    throw new Error(
      `The guard on the other machine buys for this agent, and gets no headers that could hold a secret, such as "${own}". Pay without it, or run the guard on this machine`
    );
  }
  const given = new Headers(headers);
  const [accept, contentType] = SHARED_HEADERS.map((name) => given.get(name) ?? undefined);
  return { url, method, contentType, accept, body };
}

function extractTransaction(paymentSignature: string): string | undefined {
  try {
    const decoded = decodeBase64Json<{ payload?: { transaction?: string } }>(paymentSignature);
    return decoded.payload?.transaction;
  } catch {
    return undefined;
  }
}

async function tryParseJsonBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The options that the account has enough money for. */
async function affordable(
  { contractId, network }: PayingAccount,
  options: X402AcceptOption[]
): Promise<X402AcceptOption[]> {
  const balances = await Promise.all(
    options.map(({ asset }) => readTokenBalance(contractId, asset, network).catch(() => 0))
  );
  return options.filter(({ amount }, i) => BigInt(balances[i]!) >= BigInt(amount));
}

/** Why a merchant refused a payment: from its new challenge, or else from the body it answered. */
function refusalReason(res: Response, body: unknown): string | undefined {
  const header = res.headers.get('payment-required');
  let challenge: { error?: unknown } = {};
  try {
    if (header) challenge = decodeBase64Json(header);
  } catch {
    // An unreadable header gives no reason.
  }
  const { errorReason, error } = Object(body);
  return [challenge.error, errorReason, error].find((reason) => typeof reason === 'string');
}

const ANSWER_LOST =
  'The payment went through, but the connection broke before the shop answered. Ask the shop for the purchase instead of paying again';
const UNKNOWN_IF_PAID =
  'The payment can still go through within a minute, so look at the wallet before you pay again';

/** A shop that wants a payment first. */
interface Shop {
  /** Where to send the payment. */
  url: string;
  /** The site that has named the price, for example `api.example.com`. */
  site: string;
  headers: Headers;
}

/** What came back for a payment. */
interface Paid {
  res: Response;
  /** The shop refuses the payment, but only because it has it already and its first answer got lost. */
  answerLost: boolean;
  /** The payment as the ledger shows it, if this client knows it. */
  transfer?: TransferDetails;
}

const isJson = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function checkPayer(account: PayingAccount, { network }: X402AcceptOption, payer?: string): void {
  const { contractId } = account;
  if (payer && payer !== contractId) {
    throw new LedgerError(
      `This client holds no keys for ${payer}. It can only pay from ${contractId}`
    );
  }
  const { id, title } = NETWORKS[account.network];
  if (network !== id) {
    throw new LedgerError(`${contractId} is on ${title} and cannot pay on ${network}`);
  }
}

/** Adds to an error what was going to be bought, so that the owner can be asked about it. */
function explain(err: unknown, payload: PaymentRequiredV2, site: string): unknown {
  if (!(err instanceof LedgerError)) return err;
  const { payTo, asset, amount } = payload.accepts[0]!;
  const { description: item, path } = readOffer(payload);
  err.payment ??= { payTo, asset, amount, site, item, path };
  return err;
}

const isRemote = (account?: PayingAccount): account is PayingAccount & { remoteGuard: object } =>
  account?.remoteGuard !== undefined;

export class VetoX402Client {
  private guardInstance?: VetoGuardClient;
  private readonly config: VetoX402ClientConfig;
  private readonly allowedNetworks: string[];
  private readonly maxAmountStroops?: bigint;
  private readonly fetchImpl: typeof fetch;

  constructor(config: VetoX402ClientConfig = {}) {
    this.config = config;
    this.guardInstance = config.guard;
    const own: NetworkName = this.payingAccount?.network ?? 'testnet';
    this.allowedNetworks = config.allowedNetworks ?? [config.network ?? NETWORKS[own].id];
    this.maxAmountStroops =
      config.maxAmountStroops !== undefined
        ? BigInt(config.maxAmountStroops)
        : undefined;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private getGuard(): VetoGuardClient {
    if (!this.guardInstance) {
      if (
        this.config.modelPath &&
        this.config.vocabPath &&
        this.config.tokenizerConfigPath &&
        this.config.labelsPath
      ) {
        this.guardInstance = new VetoGuardClient({
          modelPath: this.config.modelPath,
          vocabPath: this.config.vocabPath,
          tokenizerConfigPath: this.config.tokenizerConfigPath,
          labelsPath: this.config.labelsPath,
          riskSigner: this.config.riskSigner,
        });
      } else {
        this.guardInstance = new VetoGuardClient({
          artifactsDir: this.config.artifactsDir,
          riskSigner: this.config.riskSigner,
        });
      }
    }
    return this.guardInstance;
  }

  parsePaymentRequired(headerVal: string): PaymentRequiredV2 {
    return parsePaymentRequired(headerVal, {
      allowedNetworks: this.allowedNetworks,
      maxAmountStroops: this.maxAmountStroops,
    });
  }

  parseMppChallenge(headerVal: string): MppChallenge {
    return parseWwwAuthenticatePayment(headerVal, {
      allowedNetworks: this.allowedNetworks,
      maxAmountStroops: this.maxAmountStroops,
    });
  }

  /** The vault or smart account that pays, unless the caller signs payments itself. */
  private get payingAccount(): PayingAccount | undefined {
    if (this.config.signTransaction) return undefined;
    return this.config.smartAccount ?? this.config.testnetVault;
  }

  /**
   * Reads the challenge and picks the option this client can pay. Merchants often list other
   * networks first. The guard only ever sees the option that will be signed, so a harmless first
   * option cannot hide a different one behind it.
   */
  private async readChallenge(header: string): Promise<PaymentRequiredV2> {
    const offered = decodeBase64Json<PaymentRequiredV2>(header);
    const payable = (Array.isArray(offered?.accepts) ? offered.accepts : []).filter(
      (option) =>
        option?.scheme === 'exact' &&
        this.allowedNetworks.includes(option.network) &&
        /^\d+$/.test(option.amount)
    );
    const account = this.payingAccount;
    if (!payable[0] || (!account && payable[0] === offered.accepts[0])) {
      return this.parsePaymentRequired(header);
    }
    const choice = (account && (await this.chooseOption(account, payable))) ?? payable[0];
    return this.parsePaymentRequired(encodeBase64Json({ ...offered, accepts: [choice] }));
  }

  /** What the owner allows already, or else the best option to ask them for. XLM comes first. */
  private async chooseOption(account: PayingAccount, options: X402AcceptOption[]) {
    const best = (some: X402AcceptOption[]) =>
      some.find(({ asset }) => assetName(asset) === 'XLM') ?? some[0];
    // A vault needs no extra permission for XLM.
    if (account !== this.config.smartAccount || options.length === 1) return best(options);
    const { guarded } = await readAgentAccess(account);
    const matching = (test: (rule: AccountRule, option: X402AcceptOption) => boolean) =>
      best(options.filter((option) => guarded.some((rule) => test(rule, option))));
    return (
      matching(ruleAllows) ??
      matching((rule, { asset }) => rule.contract === asset) ??
      best(await affordable(account, options)) ??
      best(options)
    );
  }

  /** Signs a payment on this machine, which has the guard's key as well. */
  private async signPayment(
    account: PayingAccount,
    payload: PaymentRequiredV2,
    intent: string,
    site: string,
    sponsor: Pick<PaymentOptions, 'feesSponsored' | 'source'>
  ): Promise<string> {
    const accept = payload.accepts[0]!;
    const coSign: GuardedCoSigner = async (digest, allowed) => {
      const known = allowed?.sites?.[accept.payTo];
      if (known !== undefined && !isKnownSite(site, [known])) {
        throw new LedgerError(`${accept.payTo} belongs to ${known}, but this purchase is from ${site}`);
      }
      const purpose = purposeOf(allowed, site, payload);
      const res = await this.getGuard().coSignIfSafe({
        intent,
        payload,
        txDigest: digest,
        signer: account.riskSigner,
        purpose,
      });
      if (res.label === 'OFF_PURPOSE' || res.label === 'UNSURE') {
        throw new PurposeError(purpose!, res.label === 'UNSURE');
      }
      return res.sigData ?? null;
    };
    const opts: PaymentOptions = {
      asset: accept.asset,
      maxTimeoutSeconds: accept.maxTimeoutSeconds,
      ...sponsor,
    };
    const prepared = await withVaultLock(account.contractId, async () => {
      const { testnetVault } = this.config;
      if (account !== testnetVault) {
        return prepareAccountPayment(account, accept.payTo, accept.amount, coSign, opts);
      }
      await ensureVaultDeployed(testnetVault);
      return prepareVaultPayment(testnetVault, accept.payTo, accept.amount, coSign, opts);
    });
    if (!prepared) throw new Error('Blocked by VetoGuard: co-signature withheld');
    return prepared.xdr;
  }

  /** Lets the guard on another machine buy, and returns what the shop has answered it. */
  private async buyThrough(
    account: PayingAccount & { remoteGuard: object },
    payload: PaymentRequiredV2,
    intent: string,
    purchase: PaidRequest
  ): Promise<Paid> {
    const { payTo, asset, amount, maxTimeoutSeconds } = payload.accepts[0]!;
    const item = readOffer(payload).description;
    let transfer: TransferDetails | undefined;
    const send = (order: AgentOrder) => {
      const { vault: from, nonce } = order.terms;
      transfer = { txHash: '', asset, from, to: payTo, amount: BigInt(amount), nonce };
      return buyThroughGuard(account.remoteGuard!, { intent, purchase, item, ...order });
    };
    const payment = { payTo, asset, amount };
    const { testnetVault } = this.config;
    try {
      const { res, attempts } = await (account === testnetVault
        ? orderVaultPayment(testnetVault, payment, send, maxTimeoutSeconds)
        : orderAccountPayment(account, payment, send, maxTimeoutSeconds));
      const answerLost = attempts > 1 && !res.ok && (await this.isPaid(transfer));
      return { res, answerLost, transfer };
    } catch (err) {
      if (!(err instanceof AnswerLostError)) throw err;
      const cause = err;
      if (await this.isPaid(transfer)) throw new Error(ANSWER_LOST, { cause });
      throw new Error(`${err.message}. ${UNKNOWN_IF_PAID}`, { cause });
    }
  }

  /**
   * Checks the ledger instead of trusting the merchant's word that the payment settled. A
   * facilitator sends the payment in a transaction of its own, so the hash it reports counts
   * only if that transaction really contains this account's payment.
   */
  private async confirmOnChain(
    transfer?: TransferDetails,
    reportedHash?: string
  ): Promise<OnChainOutcome> {
    const network = this.payingAccount?.network;
    if (!transfer || !network) {
      return { settledOnChain: false };
    }
    const reported = reportedHash && /^[0-9a-f]{64}$/i.test(reportedHash) ? reportedHash : '';
    const hashes = new Set([transfer.txHash, reported.toLowerCase()].filter(Boolean));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await sleep(1500);
      for (const hash of hashes) {
        const paid = await readConfirmedTransfer(hash, network).catch(() => null);
        if (
          paid &&
          paid.from === transfer.from &&
          paid.to === transfer.to &&
          paid.asset === transfer.asset &&
          paid.amount === transfer.amount
        ) {
          return { settledOnChain: true, explorerUrl: explorerTxUrl(hash, network) };
        }
      }
    }
    // Not every shop says in which transaction it took the money.
    return { settledOnChain: await this.isPaid(transfer) };
  }

  /**
   * Sends a request with its payment. If the connection breaks, nobody knows whether the shop has
   * received it, so the same request is sent again. That cannot pay twice: the ledger accepts the
   * signatures only once.
   */
  private async sendPaid(
    url: string,
    { method = 'GET', body }: PayX402Options,
    headers: Record<string, string>,
    signedXdr = ''
  ): Promise<Paid> {
    const network = this.payingAccount?.network;
    const transfer = network ? parseTransferEnvelope(signedXdr, network)! : undefined;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const res = await this.fetchImpl(url, { method, headers, body });
        const answerLost = attempt > 1 && !res.ok && (await this.isPaid(transfer));
        return { res, answerLost, transfer };
      } catch (cause) {
        if (attempt < PAY_ATTEMPTS) {
          await sleep(attempt * 1000);
          continue;
        }
        if (await this.isPaid(transfer)) throw new Error(ANSWER_LOST, { cause });
        const { host } = new URL(url);
        throw new Error(`The connection to ${host} broke while paying. ${UNKNOWN_IF_PAID}`, { cause });
      }
    }
  }

  private async isPaid(transfer?: TransferDetails): Promise<boolean> {
    const network = this.payingAccount?.network;
    if (!transfer || !network) return false;
    return isPaymentUsed(transfer, network).catch(() => false);
  }

  /** The header that pays for an x402 offer. */
  private async signX402(
    pr: PaymentRequiredV2,
    intent: string,
    site: string,
    payer?: string
  ): Promise<string> {
    const accept = pr.accepts[0]!;
    if (this.config.signTransaction) {
      const signed = await this.config.signTransaction({
        protocol: 'x402',
        paymentRequired: pr,
        accepted: accept,
        intent,
        payer,
        network: accept.network,
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
      });
      if (typeof signed === 'string') {
        try {
          const decoded = decodeBase64Json<Record<string, unknown>>(signed);
          if (decoded && typeof decoded === 'object') {
            if (decoded.x402Version === 2 && decoded.payload) {
              return signed;
            }
            const innerPayload =
              typeof decoded.payload === 'object' && decoded.payload !== null
                ? (decoded.payload as Record<string, unknown>)
                : { transaction: signed };
            return encodeBase64Json({
              x402Version: 2,
              accepted: accept,
              payload: {
                amount: accept.amount,
                payTo: accept.payTo,
                asset: accept.asset,
                ...innerPayload,
              },
            });
          }
        } catch {
          // Raw transaction XDR string
        }
        return encodeBase64Json({
          x402Version: 2,
          accepted: accept,
          payload: {
            transaction: signed,
            amount: accept.amount,
            payTo: accept.payTo,
            asset: accept.asset,
          },
        });
      }
      if (signed.paymentSignature) {
        return signed.paymentSignature;
      }
      return encodeBase64Json({
        x402Version: 2,
        accepted: accept,
        payload: {
          transaction: signed.transaction,
          amount: accept.amount,
          payTo: accept.payTo,
          asset: accept.asset,
        },
      });
    }

    const account = this.payingAccount;
    if (account) {
      const xdr = await this.signPayment(account, pr, intent, site, {
        feesSponsored: accept.extra?.areFeesSponsored === true,
      });
      return x402Payment(pr, xdr, payer ?? account.contractId);
    }
    const { xdr, source } = buildDefaultEphemeralTestnetXdr(accept.network);
    return x402Payment(pr, xdr, payer ?? source);
  }

  /** Looks for attacks before anything else happens. What the owner allows is checked later. */
  private async checkOffer(intent: string, payload: PaymentRequiredV2): Promise<CheckRiskResult> {
    const risk = await this.getGuard().checkRisk({ intent, payload });
    if (!risk.allowed || risk.label !== 'SAFE') {
      throw new Error(`Blocked by VetoGuard (${risk.label}): payment refused prior to signing`);
    }
    return risk;
  }

  private async completeX402Challenge(
    { url, site, headers }: Shop,
    opts: PayX402Options
  ): Promise<PayX402Result> {
    const pr = await this.readChallenge(headers.get('payment-required')!);
    const accept = pr.accepts[0]!;
    const intent = opts.intent ?? opts.prompt ?? buildNeutralX402Intent(accept, url);
    const account = this.payingAccount;
    const payer = opts.payer ?? this.config.payer;
    if (account) checkPayer(account, accept, payer);
    const risk = await this.checkOffer(intent, pr);

    const pay = async (): Promise<Paid> => {
      if (isRemote(account)) return this.buyThrough(account, pr, intent, purchaseOf(url, opts));
      const signature = await this.signX402(pr, intent, site, payer);
      const paidHeaders = { ...opts.headers, 'PAYMENT-SIGNATURE': signature };
      return this.sendPaid(url, opts, paidHeaders, extractTransaction(signature));
    };
    const { res, answerLost, transfer } = await pay().catch((err) => {
      throw explain(err, pr, site);
    });

    const paymentResponseHeader = res.headers.get('payment-response') ?? undefined;
    const settlement = paymentResponseHeader
      ? parsePaymentResponse(paymentResponseHeader)
      : undefined;
    const data = await this.readAnswer(res, transfer);
    const reported = isJson(data) && typeof data.transaction === 'string' ? data.transaction : undefined;
    const ok = settlement ? settlement.success && res.ok : res.ok;
    const refusal = answerLost ? ANSWER_LOST : (settlement?.errorReason ?? refusalReason(res, data));
    return {
      ...(await this.confirmOnChain(transfer, settlement?.transaction)),
      status: res.status,
      success: ok,
      ok,
      paymentResponseHeader,
      settlement,
      errorReason: ok ? undefined : refusal,
      payment: { payTo: accept.payTo, asset: accept.asset, amount: accept.amount },
      transaction: settlement?.transaction ?? reported,
      network: settlement?.network ?? accept.network,
      payer: settlement?.payer ?? payer,
      risk,
      data,
    };
  }

  private async signMpp(
    challenge: MppChallenge,
    offer: PaymentRequiredV2,
    intent: string,
    site: string,
    payer?: string
  ): Promise<{ transaction: string; source: string }> {
    const accept = offer.accepts[0]!;
    if (this.config.signTransaction) {
      const signed = await this.config.signTransaction({
        protocol: 'mpp',
        challenge,
        accepted: accept,
        intent,
        payer,
        network: accept.network,
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
      });
      const transaction = typeof signed === 'string' ? signed : signed.transaction;
      return { transaction, source: payer ?? Keypair.random().publicKey() };
    }
    const account = this.payingAccount;
    if (account) {
      const feesSponsored = challenge.request.methodDetails?.feePayer === true;
      const opts = { feesSponsored, source: NOBODY };
      const transaction = await this.signPayment(account, offer, intent, site, opts);
      return { transaction, source: account.contractId };
    }
    const { xdr, source } = buildDefaultEphemeralTestnetXdr(accept.network);
    return { transaction: xdr, source: payer ?? source };
  }

  private async completeMppChallenge(
    { url, site, headers }: Shop,
    opts: PayX402Options
  ): Promise<PayMppResult> {
    const challenge = this.parseMppChallenge(headers.get('www-authenticate')!);
    const network = challenge.request.methodDetails?.network ?? this.allowedNetworks[0]!;
    const offer = canonicalizeMppAsX402(challenge, network, url);
    const accept = offer.accepts[0]!;
    const intent = opts.intent ?? opts.prompt ?? buildNeutralX402Intent(accept, url);
    const account = this.payingAccount;
    const payer = opts.payer ?? this.config.payer;
    if (account) checkPayer(account, accept, payer);
    const risk = await this.checkOffer(intent, offer);

    let authorizationHeader: string | undefined;
    const pay = async (): Promise<Paid> => {
      if (isRemote(account)) return this.buyThrough(account, offer, intent, purchaseOf(url, opts));
      const { transaction, source } = await this.signMpp(challenge, offer, intent, site, payer);
      authorizationHeader = mppPayment(challenge, transaction, network, source);
      const paidHeaders = { ...opts.headers, Authorization: authorizationHeader };
      return this.sendPaid(url, opts, paidHeaders, transaction);
    };
    const { res, answerLost, transfer } = await pay().catch((err) => {
      throw explain(err, offer, site);
    });

    const receiptHeader = res.headers.get('payment-receipt') ?? undefined;
    const receipt = receiptHeader
      ? decodeBase64UrlNoPad<Record<string, unknown>>(receiptHeader)
      : undefined;
    const data = await this.readAnswer(res, transfer);
    // The specification calls it `reference`.
    const transaction = [receipt?.transaction, receipt?.reference].find(
      (hash) => typeof hash === 'string'
    ) as string | undefined;
    return {
      ...(await this.confirmOnChain(transfer, transaction)),
      status: res.status,
      success: res.ok,
      ok: res.ok,
      receiptHeader,
      receipt,
      errorReason: res.ok ? undefined : answerLost ? ANSWER_LOST : refusalReason(res, data),
      payment: { payTo: accept.payTo, asset: accept.asset, amount: accept.amount },
      transaction,
      authorizationHeader,
      risk,
      data,
    };
  }

  /** Reads what the agent has bought. By now it is paid for, so a broken connection needs an explanation. */
  private async readAnswer(res: Response, transfer?: TransferDetails): Promise<unknown> {
    try {
      return await tryParseJsonBody(res);
    } catch (cause) {
      throw new Error((await this.isPaid(transfer)) ? ANSWER_LOST : UNKNOWN_IF_PAID, { cause });
    }
  }

  /** Asks a shop for its price. */
  private async askPrice(url: string, opts: PayX402Options): Promise<Shop> {
    const res = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
    });
    if (res.status !== 402) {
      const data = await tryParseJsonBody(res);
      throw new Error(
        `Expected HTTP 402 Payment Required from ${url}, got ${res.status} (${JSON.stringify(data)})`
      );
    }
    const answered = res.url || url;
    const site = URL.canParse(answered) ? new URL(answered).host : answered;
    return { url: payableUrl(url, res), site, headers: res.headers };
  }

  async payX402(url: string, opts: PayX402Options = {}): Promise<PayX402Result> {
    const shop = await this.askPrice(url, opts);
    if (!shop.headers.has('payment-required')) {
      throw new Error(`HTTP 402 from ${url} missing PAYMENT-REQUIRED header`);
    }
    return this.completeX402Challenge(shop, opts);
  }

  async payMpp(url: string, opts: PayX402Options = {}): Promise<PayMppResult> {
    const shop = await this.askPrice(url, opts);
    if (!shop.headers.has('www-authenticate')) {
      throw new Error(
        `HTTP 402 from ${url} missing WWW-Authenticate Payment challenge header`
      );
    }
    return this.completeMppChallenge(shop, opts);
  }

  async pay(
    url: string,
    opts: PayX402Options = {}
  ): Promise<PayX402Result | PayMppResult> {
    const shop = await this.askPrice(url, opts);
    if (shop.headers.has('payment-required')) return this.completeX402Challenge(shop, opts);
    if (/^Payment\s+/i.test(shop.headers.get('www-authenticate')?.trim() ?? '')) {
      return this.completeMppChallenge(shop, opts);
    }
    throw new Error(
      `HTTP 402 from ${url} missing both PAYMENT-REQUIRED and WWW-Authenticate: Payment headers`
    );
  }

  async fetchWithPayment(
    url: string,
    opts: PayX402Options = {}
  ): Promise<PayX402Result | PayMppResult> {
    return this.pay(url, opts);
  }
}
