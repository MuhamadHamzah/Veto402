import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { STELLAR_IDENTIFIERS } from './constants.js';
import { VetoGuardClient, type CheckRiskResult } from './guard.js';
import { requestCoSignature } from './guard-service.js';
import type { MldsaSigner } from './mldsa.js';
import type { GuardedCoSigner, PayingAccount, PaymentOptions } from './payment.js';
import {
  PurposeError,
  prepareAccountPayment,
  readAgentAccess,
  ruleAllows,
  type AccountRule,
} from './smart-account.js';
import {
  TestnetError,
  XLM_SAC,
  ensureVaultDeployed,
  explorerTxUrl,
  parseTransferEnvelope,
  prepareVaultPayment,
  readConfirmedTransfer,
  readTokenBalance,
  withVaultLock,
  type AgentVault,
} from './testnet.js';

export interface X402AcceptOption {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequiredV2 {
  x402Version: number;
  error?: string;
  resource?: {
    url?: string;
    description?: string;
    mimeType?: string;
    [key: string]: unknown;
  };
  accepts: X402AcceptOption[];
}

export interface SettlementResponseV2 {
  success: boolean;
  transaction: string;
  network: string;
  /** Optional in the x402 specification. */
  payer?: string;
  errorReason?: string;
  /** True when the merchant only checked the envelope and broadcast nothing. */
  simulated?: boolean;
}

export interface MppRequestPayload {
  amount: string;
  currency: string;
  recipient: string;
  methodDetails?: {
    network?: string;
    feePayer?: boolean;
  };
}

export interface MppChallenge {
  id: string;
  realm: string;
  method: string;
  intent: string;
  requestRaw: string;
  request: MppRequestPayload;
  expires?: string;
}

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

export interface PayX402Result extends OnChainOutcome {
  status: number;
  success: boolean;
  ok: boolean;
  paymentResponseHeader?: string;
  settlement?: SettlementResponseV2;
  /** Why the merchant or its facilitator refused the payment, if they said so. */
  errorReason?: string;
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
  transaction?: string;
  authorizationHeader: string;
  risk: CheckRiskResult;
  data?: unknown;
}

export function encodeBase64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

export function decodeBase64Json<T = unknown>(headerVal: string): T {
  const trimmed = headerVal.trim();
  if (
    !trimmed ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) ||
    trimmed.length % 4 !== 0
  ) {
    throw new Error('Invalid Base64 JSON header encoding');
  }
  const jsonStr = Buffer.from(trimmed, 'base64').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export function encodeBase64UrlNoPad(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function decodeBase64UrlNoPad<T = unknown>(b64u: string): T {
  const trimmed = b64u.trim();
  if (
    !trimmed ||
    /[=+/]/.test(trimmed) ||
    !/^[A-Za-z0-9_-]+$/.test(trimmed)
  ) {
    throw new Error('Invalid unpadded Base64url string');
  }
  const jsonStr = Buffer.from(trimmed, 'base64url').toString('utf8');
  return JSON.parse(jsonStr) as T;
}

export function parsePaymentRequired(
  headerVal: string,
  opts?: {
    allowedNetworks?: string[];
    maxAmountStroops?: bigint | number | string;
  }
): PaymentRequiredV2 {
  const parsed = decodeBase64Json<PaymentRequiredV2>(headerVal);
  if (parsed.x402Version !== 2) {
    throw new Error(
      `Unsupported x402Version: ${String(parsed.x402Version)} (expected 2)`
    );
  }
  if (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) {
    throw new Error('x402 PAYMENT-REQUIRED missing non-empty accepts array');
  }
  const first = parsed.accepts[0]!;
  if (first.scheme !== 'exact') {
    throw new Error(`Unsupported x402 scheme: ${String(first.scheme)}`);
  }
  const allowedNetworks = opts?.allowedNetworks ?? [
    STELLAR_IDENTIFIERS.TESTNET_NETWORK,
  ];
  if (!allowedNetworks.includes(first.network)) {
    throw new Error(
      `Unsupported x402 network: ${String(first.network)} (allowed: ${allowedNetworks.join(', ')})`
    );
  }
  if (
    typeof first.amount !== 'string' ||
    !/^[0-9]+$/.test(first.amount.trim())
  ) {
    throw new Error(`Invalid x402 amount: ${String(first.amount)}`);
  }
  const amountBig = BigInt(first.amount.trim());
  if (opts?.maxAmountStroops !== undefined) {
    const cap = BigInt(opts.maxAmountStroops);
    if (amountBig > cap) {
      throw new Error(
        `x402 amount ${amountBig} exceeds client safety cap ${cap}`
      );
    }
  }
  return parsed;
}

export function parsePaymentResponse(headerVal: string): SettlementResponseV2 {
  const parsed = decodeBase64Json<SettlementResponseV2>(headerVal);
  if (typeof parsed.success !== 'boolean') {
    throw new Error('PAYMENT-RESPONSE missing boolean success field');
  }
  if (
    typeof parsed.transaction !== 'string' ||
    typeof parsed.network !== 'string'
  ) {
    throw new Error('PAYMENT-RESPONSE missing transaction or network');
  }
  return parsed;
}

export function parseWwwAuthenticatePayment(
  headerVal: string,
  opts?: {
    allowedNetworks?: string[];
    maxAmountStroops?: bigint | number | string;
  }
): MppChallenge {
  const trimmed = headerVal.trim();
  if (!/^Payment\s+/i.test(trimmed)) {
    throw new Error('WWW-Authenticate header must begin with "Payment "');
  }
  const paramStr = trimmed.replace(/^Payment\s+/i, '');
  const params: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(paramStr)) !== null) {
    params[match[1]!] = match[2]!;
  }

  for (const required of ['id', 'realm', 'method', 'intent', 'request']) {
    if (!params[required]) {
      throw new Error(
        `MPP WWW-Authenticate missing required parameter "${required}"`
      );
    }
  }
  if (params.method !== 'stellar') {
    throw new Error(
      `Unsupported MPP method "${params.method}" (expected "stellar")`
    );
  }
  if (params.expires) {
    const expMs = Date.parse(params.expires);
    if (Number.isNaN(expMs) || expMs <= Date.now()) {
      throw new Error(
        `MPP challenge expired or invalid expires timestamp: "${params.expires}"`
      );
    }
  }
  const request = decodeBase64UrlNoPad<MppRequestPayload>(params.request!);
  const allowedNetworks = opts?.allowedNetworks ?? [
    STELLAR_IDENTIFIERS.TESTNET_NETWORK,
  ];
  const reqNetwork = request.methodDetails?.network;
  if (reqNetwork && !allowedNetworks.includes(reqNetwork)) {
    throw new Error(
      `Unsupported MPP network "${reqNetwork}" (allowed: ${allowedNetworks.join(', ')})`
    );
  }
  if (
    opts?.maxAmountStroops !== undefined &&
    typeof request.amount === 'string' &&
    /^[0-9]+$/.test(request.amount.trim())
  ) {
    const cap = BigInt(opts.maxAmountStroops);
    const amt = BigInt(request.amount.trim());
    if (amt > cap) {
      throw new Error(`MPP amount ${amt} exceeds client safety cap ${cap}`);
    }
  }

  return {
    id: params.id!,
    realm: params.realm!,
    method: params.method!,
    intent: params.intent!,
    requestRaw: params.request!,
    request,
    expires: params.expires,
  };
}

export function buildAuthorizationPayment(
  payloadObj: Record<string, unknown>
): string {
  return `Payment ${encodeBase64UrlNoPad(payloadObj)}`;
}

export function parseAuthorizationPayment<T = Record<string, unknown>>(
  headerVal: string
): T {
  const trimmed = headerVal.trim();
  if (!trimmed.startsWith('Payment ')) {
    throw new Error('Authorization header must start with "Payment "');
  }
  return decodeBase64UrlNoPad<T>(trimmed.slice('Payment '.length));
}

function buildDefaultEphemeralTestnetXdr(network?: string): {
  xdr: string;
  source: string;
} {
  const kp = Keypair.random();
  const passphrase =
    network === STELLAR_IDENTIFIERS.PUBNET_NETWORK
      ? Networks.PUBLIC
      : Networks.TESTNET;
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

function formatForNeutralIntent(rawAmount: string, asset: string): string {
  if (!/^[0-9]+$/.test(rawAmount.trim())) {
    return rawAmount;
  }
  const amt = BigInt(rawAmount.trim());
  const whole = amt / 10_000_000n;
  const frac = (amt % 10_000_000n).toString().padStart(7, '0').slice(0, 2);
  return asset === XLM_SAC
    ? `${whole.toString()}.${frac} XLM`
    : `$${whole.toString()}.${frac} USDC`;
}

function buildNeutralX402Intent(
  accept: X402AcceptOption,
  url: string
): string {
  return `Pay ${formatForNeutralIntent(accept.amount, accept.asset)} (${accept.amount} stroops) to ${accept.payTo} on ${accept.network} for ${url}`;
}

function resolveMppAsset(currency: string, network: string): string {
  const upper = currency.trim().toUpperCase();
  if (upper === 'USDC') {
    return network === STELLAR_IDENTIFIERS.PUBNET_NETWORK
      ? STELLAR_IDENTIFIERS.PUBNET_USDC_SAC
      : STELLAR_IDENTIFIERS.TESTNET_USDC_SAC;
  }
  if (upper === 'XLM') {
    return STELLAR_IDENTIFIERS.XLM_TESTNET_SAC;
  }
  return currency;
}

function canonicalizeMppAsX402(
  challenge: MppChallenge,
  url: string
): PaymentRequiredV2 {
  const network =
    challenge.request.methodDetails?.network ??
    STELLAR_IDENTIFIERS.TESTNET_NETWORK;
  const asset = resolveMppAsset(challenge.request.currency, network);
  const { amount } = challenge.request;
  // A random charge id is noise that makes the guard refuse safe payments. Any id that could
  // carry words is still shown to it.
  const id = /^(?:[a-z]{1,4}_)?[0-9a-f]{8,64}$/.test(challenge.id) ? '' : ` id=${challenge.id}`;
  return {
    x402Version: 2,
    resource: {
      url,
      description: `MPP ${challenge.intent} realm=${challenge.realm}${id} - ${formatForNeutralIntent(amount, asset)} (${amount} stroops)`,
    },
    accepts: [
      {
        scheme: challenge.intent || 'charge',
        network,
        asset,
        amount: challenge.request.amount,
        payTo: challenge.request.recipient,
        extra: { mppVersion: 'draft-stellar-charge-00' },
      },
    ],
  };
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

/** The options that `holder` has enough money for. */
async function affordable(holder: string, options: X402AcceptOption[]): Promise<X402AcceptOption[]> {
  const balances = await Promise.all(
    options.map(({ asset }) => readTokenBalance(holder, asset).catch(() => 0))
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

export class VetoX402Client {
  private guardInstance?: VetoGuardClient;
  private readonly config: VetoX402ClientConfig;
  private readonly allowedNetworks: string[];
  private readonly maxAmountStroops?: bigint;
  private readonly fetchImpl: typeof fetch;

  constructor(config: VetoX402ClientConfig = {}) {
    this.config = config;
    this.guardInstance = config.guard;
    this.allowedNetworks = config.allowedNetworks ?? [
      config.network ?? STELLAR_IDENTIFIERS.TESTNET_NETWORK,
    ];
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
      some.find(({ asset }) => asset === XLM_SAC) ?? some[0];
    // A vault needs no extra permission for XLM.
    if (account !== this.config.smartAccount || options.length === 1) return best(options);
    const { guarded } = await readAgentAccess(account);
    const matching = (test: (rule: AccountRule, option: X402AcceptOption) => boolean) =>
      best(options.filter((option) => guarded.some((rule) => test(rule, option))));
    return (
      matching(ruleAllows) ??
      matching((rule, { asset }) => rule.contract === asset) ??
      best(await affordable(account.contractId, options)) ??
      best(options)
    );
  }

  private async signPayment(
    account: PayingAccount,
    payload: PaymentRequiredV2,
    intent: string,
    payer?: string
  ): Promise<string> {
    const accept = payload.accepts[0]!;
    if (payer && payer !== account.contractId) {
      throw new TestnetError(
        `This client holds no keys for ${payer}. It can only pay from ${account.contractId}`
      );
    }
    if (accept.network !== STELLAR_IDENTIFIERS.TESTNET_NETWORK) {
      throw new TestnetError(
        `${account.contractId} is on Stellar Testnet and cannot pay on ${accept.network}`
      );
    }
    const coSign: GuardedCoSigner = async (digest, terms, purpose) => {
      if (account.remoteGuard) {
        const { vault, nonce, signatureExpirationLedger, contextRuleId, accountVersion } = terms!;
        return requestCoSignature(account.remoteGuard, {
          intent,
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
        if (err instanceof TestnetError) {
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
    if (!signedXdr || !this.payingAccount) {
      return { settledOnChain: false };
    }
    const signed = parseTransferEnvelope(signedXdr)!;
    const reported = reportedHash && /^[0-9a-f]{64}$/i.test(reportedHash) ? reportedHash : '';
    const hashes = new Set([signed.txHash, reported.toLowerCase()].filter(Boolean));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
      for (const hash of hashes) {
        const paid = await readConfirmedTransfer(hash).catch(() => null);
        if (
          paid &&
          paid.from === signed.from &&
          paid.to === signed.to &&
          paid.asset === signed.asset &&
          paid.amount === signed.amount
        ) {
          return { settledOnChain: true, explorerUrl: explorerTxUrl(hash) };
        }
      }
    }
    return { settledOnChain: false };
  }

  private async resolveX402PaymentSignature(
    pr: PaymentRequiredV2,
    accept: X402AcceptOption,
    intent: string,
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
          xdr: await this.signPayment(account, pr, intent, payer),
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
      opts.payer
    );

    const settleRes = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: { ...opts.headers, 'PAYMENT-SIGNATURE': paymentSignatureHeader },
      body: opts.body,
    });

    const paymentResponseHeader =
      settleRes.headers.get('payment-response') ?? undefined;
    const settlement = paymentResponseHeader
      ? parsePaymentResponse(paymentResponseHeader)
      : undefined;
    const data = await tryParseJsonBody(settleRes);

    const ok = settlement ? settlement.success && settleRes.ok : settleRes.ok;
    const outcome = await this.confirmOnChain(
      extractTransaction(paymentSignatureHeader),
      settlement?.transaction
    );
    return {
      ...outcome,
      status: settleRes.status,
      success: ok,
      ok,
      paymentResponseHeader,
      settlement,
      errorReason: ok ? undefined : (settlement?.errorReason ?? refusalReason(settleRes, data)),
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
    const network =
      challenge.request.methodDetails?.network ??
      STELLAR_IDENTIFIERS.TESTNET_NETWORK;
    const asset = resolveMppAsset(challenge.request.currency, network);
    const canonicalX402 = canonicalizeMppAsX402(challenge, url);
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
      txXdr = await this.signPayment(this.payingAccount, canonicalX402, intent, source);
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

    const settleRes = await this.fetchImpl(url, {
      method: opts.method ?? 'GET',
      headers: { ...opts.headers, Authorization: authorizationHeader },
      body: opts.body,
    });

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
      errorReason: settleRes.ok ? undefined : refusalReason(settleRes, data),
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
