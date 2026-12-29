import { Account, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  buildAuthorizationPayment,
  canonicalizeMppAsX402,
  decodeBase64Json,
  decodeBase64UrlNoPad,
  encodeBase64Json,
  formatForNeutralIntent,
  parsePaymentRequired,
  parsePaymentResponse,
  parseWwwAuthenticatePayment,
  resolveMppAsset,
  type MppChallenge,
  type PaymentRequiredV2,
  type SettlementResponseV2,
  type X402AcceptOption,
} from './challenge.js';
import { VetoGuardClient, type CheckRiskResult } from './guard.js';
import { requestCoSignature } from './guard-service.js';
import { isPaymentUsed, sleep } from './ledger.js';
import type { MldsaSigner } from './mldsa.js';
import { NETWORKS, assetName, networkById, type NetworkName } from './network.js';
import type { GuardedCoSigner, PayingAccount, PaymentOptions } from './payment.js';
import type { PaidRequest } from './shop.js';
import {
  PurposeError,
  prepareAccountPayment,
  readAgentAccess,
  ruleAllows,
  type AccountRule,
} from './smart-account.js';
import {
  LedgerError,
  ensureVaultDeployed,
  explorerTxUrl,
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
  authorizationHeader: string;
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

/**
 * What a guard on another machine needs to ask the shop itself. Headers other than the content type
 * can hold secrets, so they stay on this machine.
 */
function purchaseOf(url: string, { method, headers, body }: PayX402Options): PaidRequest {
  const contentType = new Headers(headers).get('content-type') ?? undefined;
  return { url, method, contentType, body };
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

/** How often a request with a payment is sent while the connection to the shop breaks. */
const SEND_ATTEMPTS = 3;
const ANSWER_LOST =
  'The payment went through, but the connection broke before the shop answered. Ask the shop for the purchase instead of paying again';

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

  private async signPayment(
    account: PayingAccount,
    payload: PaymentRequiredV2,
    intent: string,
    purchase: PaidRequest,
    payer?: string
  ): Promise<string> {
    const accept = payload.accepts[0]!;
    if (payer && payer !== account.contractId) {
      throw new LedgerError(
        `This client holds no keys for ${payer}. It can only pay from ${account.contractId}`
      );
    }
    const { id, title } = NETWORKS[account.network];
    if (accept.network !== id) {
      throw new LedgerError(
        `${account.contractId} is on ${title} and cannot pay on ${accept.network}`
      );
    }
    const coSign: GuardedCoSigner = async (digest, terms, purpose) => {
      if (account.remoteGuard) {
        const { vault, nonce, signatureExpirationLedger, contextRuleId, accountVersion } = terms!;
        return requestCoSignature(account.remoteGuard, {
          intent,
          purchase,
          payload,
          vault,
          nonce,
          signatureExpirationLedger,
          contextRuleId,
          accountVersion,
        });
      }
      const res = await this.getGuard().coSignIfSafe({
        intent,
        payload,
        txDigest: digest,
        signer: account.riskSigner,
        purpose,
      });
      if (res.label === 'OFF_PURPOSE') throw new PurposeError(purpose!);
      return res.sigData ?? null;
    };
    const opts: PaymentOptions = {
      asset: accept.asset,
      maxTimeoutSeconds: accept.maxTimeoutSeconds,
      feesSponsored: accept.extra?.areFeesSponsored === true,
    };
    const prepare = async () => {
      const { testnetVault } = this.config;
      if (account !== testnetVault) {
        return prepareAccountPayment(account, accept.payTo, accept.amount, coSign, opts);
      }
      await ensureVaultDeployed(testnetVault);
      return prepareVaultPayment(testnetVault, accept.payTo, accept.amount, coSign, opts);
    };
    return withVaultLock(account.contractId, async () => {
      const prepared = await prepare().catch((err: unknown) => {
        if (err instanceof LedgerError) {
          err.payment = {
            payTo: accept.payTo,
            asset: accept.asset,
            amount: accept.amount,
            item: payload.resource?.description,
          };
        }
        throw err;
      });
      if (!prepared) throw new Error('Blocked by VetoGuard: co-signature withheld');
      return prepared.xdr;
    });
  }

  /**
   * Checks the ledger instead of trusting the merchant's word that the payment settled. A
   * facilitator sends the payment in a transaction of its own, so the hash it reports counts
   * only if that transaction really contains this account's payment.
   */
  private async confirmOnChain(signedXdr?: string, reportedHash?: string): Promise<OnChainOutcome> {
    const network = this.payingAccount?.network;
    if (!signedXdr || !network) {
      return { settledOnChain: false };
    }
    const signed = parseTransferEnvelope(signedXdr, network)!;
    const reported = reportedHash && /^[0-9a-f]{64}$/i.test(reportedHash) ? reportedHash : '';
    const hashes = new Set([signed.txHash, reported.toLowerCase()].filter(Boolean));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
      for (const hash of hashes) {
        const paid = await readConfirmedTransfer(hash, network).catch(() => null);
        if (
          paid &&
          paid.from === signed.from &&
          paid.to === signed.to &&
          paid.asset === signed.asset &&
          paid.amount === signed.amount
        ) {
          return { settledOnChain: true, explorerUrl: explorerTxUrl(hash, network) };
        }
      }
    }
    return { settledOnChain: false };
  }

  /**
   * Sends a request with its payment. If the connection breaks, nobody knows whether the shop has
   * received it, so the same request is sent again. That cannot pay twice: the ledger accepts the
   * signatures only once.
   */
  private async sendPaid(url: string, init: RequestInit, signedXdr?: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const res = await this.fetchImpl(url, init);
        return { res, answerLost: attempt > 1 && !res.ok && (await this.isPaid(signedXdr)) };
      } catch (cause) {
        if (attempt < SEND_ATTEMPTS) {
          await sleep(attempt * 1000);
          continue;
        }
        if (await this.isPaid(signedXdr)) throw new Error(ANSWER_LOST, { cause });
        const { host } = new URL(url);
        throw new Error(
          `The connection to ${host} broke while paying. The payment can still go through within a minute, so look at the wallet before you pay again`,
          { cause }
        );
      }
    }
  }

  private async isPaid(signedXdr?: string): Promise<boolean> {
    const network = this.payingAccount?.network;
    if (!signedXdr || !network) return false;
    return isPaymentUsed(signedXdr, network).catch(() => false);
  }

  private async resolveX402PaymentSignature(
    pr: PaymentRequiredV2,
    accept: X402AcceptOption,
    intent: string,
    purchase: PaidRequest,
    payerOverride?: string
  ): Promise<string> {
    const payer = payerOverride ?? this.config.payer;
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
    const signed = account
      ? {
          xdr: await this.signPayment(account, pr, intent, purchase, payer),
          source: account.contractId,
        }
      : buildDefaultEphemeralTestnetXdr(accept.network);
    return encodeBase64Json({
      x402Version: 2,
      ...(pr.resource && { resource: pr.resource }),
      accepted: accept,
      payload: {
        transaction: signed.xdr,
        amount: accept.amount,
        payTo: accept.payTo,
        asset: accept.asset,
        payer: payer ?? signed.source,
      },
    });
  }

  private async completeX402Challenge(
    url: string,
    prHeader: string,
    opts: PayX402Options = {}
  ): Promise<PayX402Result> {
    const pr = await this.readChallenge(prHeader);
    const accept = pr.accepts[0]!;
    const explicitIntent = opts.intent ?? opts.prompt;
    const intent = explicitIntent ?? buildNeutralX402Intent(accept, url);

    const guard = this.getGuard();
    const risk = await guard.checkRisk({ intent, payload: pr });
    if (!risk.allowed || risk.label !== 'SAFE') {
      throw new Error(
        `Blocked by VetoGuard (${risk.label}): payment refused prior to signing`
      );
    }

    const paymentSignatureHeader = await this.resolveX402PaymentSignature(
      pr,
      accept,
      intent,
      purchaseOf(url, opts),
      opts.payer
    );

    const signedXdr = extractTransaction(paymentSignatureHeader);
    const { res: settleRes, answerLost } = await this.sendPaid(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { ...opts.headers, 'PAYMENT-SIGNATURE': paymentSignatureHeader },
        body: opts.body,
      },
      signedXdr
    );

    const paymentResponseHeader =
      settleRes.headers.get('payment-response') ?? undefined;
    const settlement = paymentResponseHeader
      ? parsePaymentResponse(paymentResponseHeader)
      : undefined;
    const data = await tryParseJsonBody(settleRes);

    const ok = settlement ? settlement.success && settleRes.ok : settleRes.ok;
    const outcome = await this.confirmOnChain(signedXdr, settlement?.transaction);
    const refusal = answerLost
      ? ANSWER_LOST
      : (settlement?.errorReason ?? refusalReason(settleRes, data));
    return {
      ...outcome,
      status: settleRes.status,
      success: ok,
      ok,
      paymentResponseHeader,
      settlement,
      errorReason: ok ? undefined : refusal,
      payment: { payTo: accept.payTo, asset: accept.asset, amount: accept.amount },
      transaction:
        settlement?.transaction ??
        (typeof data === 'object' &&
        data !== null &&
        typeof (data as Record<string, unknown>).transaction === 'string'
          ? ((data as Record<string, unknown>).transaction as string)
          : undefined),
      network: settlement?.network ?? accept.network,
      payer: settlement?.payer ?? opts.payer ?? this.config.payer,
      risk,
      data,
    };
  }

  private async completeMppChallenge(
    url: string,
    wwwAuthHeader: string,
    opts: PayX402Options = {}
  ): Promise<PayMppResult> {
    const challenge = this.parseMppChallenge(wwwAuthHeader);
    const network = challenge.request.methodDetails?.network ?? this.allowedNetworks[0]!;
    const asset = resolveMppAsset(challenge.request.currency, network);
    const canonicalX402 = canonicalizeMppAsX402(challenge, network, url);
    const accept = canonicalX402.accepts[0]!;
    const explicitIntent = opts.intent ?? opts.prompt;
    const intent = explicitIntent ?? buildNeutralX402Intent(accept, url);

    const guard = this.getGuard();
    const risk = await guard.checkRisk({ intent, payload: canonicalX402 });
    if (!risk.allowed || risk.label !== 'SAFE') {
      throw new Error(
        `Blocked by VetoGuard (${risk.label}): MPP payment refused prior to signing`
      );
    }

    let txXdr: string;
    let source = opts.payer ?? this.config.payer;
    if (this.config.signTransaction) {
      const signed = await this.config.signTransaction({
        protocol: 'mpp',
        challenge,
        accepted: accept,
        intent,
        payer: source,
        network,
        amount: challenge.request.amount,
        payTo: challenge.request.recipient,
        asset,
      });
      txXdr = typeof signed === 'string' ? signed : signed.transaction;
    } else if (this.payingAccount) {
      txXdr = await this.signPayment(
        this.payingAccount,
        canonicalX402,
        intent,
        purchaseOf(url, opts),
        source
      );
      source = this.payingAccount.contractId;
    } else {
      const fallback = buildDefaultEphemeralTestnetXdr(network);
      txXdr = fallback.xdr;
      source = source ?? fallback.source;
    }

    const authorizationHeader = buildAuthorizationPayment({
      id: challenge.id,
      realm: challenge.realm,
      method: 'stellar',
      intent: challenge.intent,
      challenge: { id: challenge.id, realm: challenge.realm },
      payload: { type: 'transaction', transaction: txXdr },
      source: source ?? Keypair.random().publicKey(),
    });

    const { res: settleRes, answerLost } = await this.sendPaid(
      url,
      {
        method: opts.method ?? 'GET',
        headers: { ...opts.headers, Authorization: authorizationHeader },
        body: opts.body,
      },
      txXdr
    );

    const receiptHeader =
      settleRes.headers.get('payment-receipt') ?? undefined;
    const receipt = receiptHeader
      ? decodeBase64UrlNoPad<Record<string, unknown>>(receiptHeader)
      : undefined;
    const data = await tryParseJsonBody(settleRes);
    const reported = receipt?.transaction;
    const outcome = await this.confirmOnChain(
      txXdr,
      typeof reported === 'string' ? reported : undefined
    );

    return {
      ...outcome,
      status: settleRes.status,
      success: settleRes.ok,
      ok: settleRes.ok,
      receiptHeader,
      receipt,
      errorReason: settleRes.ok
        ? undefined
        : answerLost
          ? ANSWER_LOST
          : refusalReason(settleRes, data),
      payment: { payTo: accept.payTo, asset: accept.asset, amount: accept.amount },
      transaction:
        typeof receipt?.transaction === 'string'
          ? receipt.transaction
          : undefined,
      authorizationHeader,
      risk,
      data,
    };
  }

  async payX402(url: string, opts: PayX402Options = {}): Promise<PayX402Result> {
    const probeRes = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
    });
    if (probeRes.status !== 402) {
      const data = await tryParseJsonBody(probeRes);
      throw new Error(
        `Expected HTTP 402 Payment Required from ${url}, got ${probeRes.status} (${JSON.stringify(data)})`
      );
    }
    const prHeader = probeRes.headers.get('payment-required');
    if (!prHeader) {
      throw new Error(`HTTP 402 from ${url} missing PAYMENT-REQUIRED header`);
    }
    return this.completeX402Challenge(payableUrl(url, probeRes), prHeader, opts);
  }

  async payMpp(url: string, opts: PayX402Options = {}): Promise<PayMppResult> {
    const probeRes = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
    });
    if (probeRes.status !== 402) {
      const data = await tryParseJsonBody(probeRes);
      throw new Error(
        `Expected HTTP 402 Payment Required from ${url}, got ${probeRes.status} (${JSON.stringify(data)})`
      );
    }
    const wwwAuth = probeRes.headers.get('www-authenticate');
    if (!wwwAuth) {
      throw new Error(
        `HTTP 402 from ${url} missing WWW-Authenticate Payment challenge header`
      );
    }
    return this.completeMppChallenge(payableUrl(url, probeRes), wwwAuth, opts);
  }

  async pay(
    url: string,
    opts: PayX402Options = {}
  ): Promise<PayX402Result | PayMppResult> {
    const probeRes = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
    });
    if (probeRes.status !== 402) {
      const data = await tryParseJsonBody(probeRes);
      throw new Error(
        `Expected HTTP 402 Payment Required from ${url}, got ${probeRes.status} (${JSON.stringify(data)})`
      );
    }
    const prHeader = probeRes.headers.get('payment-required');
    if (prHeader) {
      return this.completeX402Challenge(payableUrl(url, probeRes), prHeader, opts);
    }
    const wwwAuth = probeRes.headers.get('www-authenticate');
    if (wwwAuth && /^Payment\s+/i.test(wwwAuth.trim())) {
      return this.completeMppChallenge(payableUrl(url, probeRes), wwwAuth, opts);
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
