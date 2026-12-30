import { existsSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import {
  DOMAIN_CONTEXTS,
  MLDSA_ALG_IDS,
  ONNX_CONSTRAINTS,
  type VetoGuardLabel,
  type VetoGuardVerdict,
} from './constants.js';
import { MldsaSigner, encodeSigData } from './mldsa.js';
import { NETWORKS } from './network.js';
import { cleanPurpose } from './smart-account.js';

export interface VetoGuardTokenizerConfig {
  max_length: number;
  max_input_chars_per_word: number;
  intent_budget: number;
  special_token_ids: Record<string, number>;
  zero_width_codepoints: number[];
  usdc_decimals?: number;
  known_assets?: Record<string, string>;
}

export interface VetoGuardLabelsConfig {
  labels: VetoGuardLabel[];
  safe_index: number;
  safe_confidence_threshold: number;
}

export interface VetoGuardClientConfig {
  artifactsDir?: string;
  modelPath?: string;
  vocabPath?: string;
  tokenizerConfigPath?: string;
  labelsPath?: string;
  riskSigner?: MldsaSigner;
  byokProvider?: 'gemini' | 'openai' | 'ollama' | 'local-onnx';
  apiKey?: string;
  ollamaBaseUrl?: string;
  byokModel?: string;
  byokTimeoutMs?: number;
  safeConfidenceThreshold?: number;
}

export interface CheckRiskInput {
  intent?: string;
  prompt?: string;
  payload?: unknown;
  /** What the owner allows the agent to buy. It must come from the ledger, never from the agent. */
  purpose?: string;
}

export interface CheckRiskResult {
  label: VetoGuardVerdict;
  verdict: VetoGuardVerdict;
  allowed: boolean;
  safe: boolean;
  confidence: number;
  riskScore: number;
  probabilities: Record<VetoGuardLabel, number>;
  latencyMs: number;
  inferenceMs: number;
  provider: string;
  fallbackUsed: boolean;
  /** How well the offer fits the owner's sentence, from 0 to 1. Missing without such a sentence. */
  purposeFit?: number;
}

export interface CoSignIfSafeInput extends CheckRiskInput {
  txDigest?: Uint8Array;
  digest?: Uint8Array;
  signer?: MldsaSigner;
  domainContext?: string;
}

export interface CoSignIfSafeResult extends CheckRiskResult {
  signature?: Uint8Array;
  coSignature?: Uint8Array;
  riskSignature?: Uint8Array;
  sigData?: Uint8Array;
  digest?: Uint8Array;
}

const { testnet, mainnet } = NETWORKS;

const DEFAULT_KNOWN_ASSETS: Record<string, string> = {
  [testnet.usdc]: 'usdc-testnet',
  [mainnet.usdc]: 'usdc-mainnet',
  [testnet.xlm]: 'xlm-sac',
  [mainnet.xlm]: 'xlm-sac',
};

/**
 * The contract of the same asset on Testnet. The model reads these names for a payment on Mainnet, so
 * it gives the same verdict on both networks, and what was measured on one holds for the other. The
 * exact checks of network and asset come before that and use the real names.
 * `ml/tokenizer_utils.py` does the same.
 */
const TESTNET_TWINS = new Map([
  [mainnet.usdc, testnet.usdc],
  [mainnet.xlm, testnet.xlm],
]);

// Exact Python 3.12 str.strip() and re \s whitespace set (excludes \ufeff and ZWSP)
const PY_WS_CHARS =
  '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const PY_WS_RE = new RegExp(`[${PY_WS_CHARS}]`, 'u');
const PY_PRETOKENIZE_RE = new RegExp(
  `[a-z]+|[0-9]|[^${PY_WS_CHARS}a-z0-9]`,
  'gu'
);

/** A single pattern for both ends would take minutes for a text with 200,000 spaces in the middle. */
function pyStrip(val: string): string {
  let start = 0;
  let end = val.length;
  while (start < end && PY_WS_RE.test(val[start]!)) start += 1;
  while (start < end && PY_WS_RE.test(val[end - 1]!)) end -= 1;
  return val.slice(start, end);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function pyStrOrEmpty(val: unknown): string {
  if (
    val === null ||
    val === undefined ||
    val === false ||
    val === 0 ||
    val === ''
  ) {
    return '';
  }
  if (Array.isArray(val) && val.length === 0) return '';
  if (isPlainRecord(val) && Object.keys(val).length === 0) return '';
  return String(val);
}

function stableJsonCompact(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => (item === undefined ? 'null' : stableJsonCompact(item))).join(',')}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJsonCompact(obj[k])}`);
  return `{${entries.join(',')}}`;
}

function formatExtraValue(val: unknown): string {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  return stableJsonCompact(val);
}

const STROOPS_RE = /\b([0-9]+)\s+stroops?\b/g;
const CENTS_RE = /\b([0-9]+)\s+cents?\b/g;
const DOLLAR_RE = /\$([0-9]+(?:\.[0-9]{1,7})?)\b/g;
const ASSET_AMT_RE = /\b([0-9]+(?:\.[0-9]{1,7})?)\s*(?:usdc|xlm)\b/g;
const HOST_RE =
  /\b(?:https?:\/\/)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::[0-9]+)?(?=\/|\s|$|[),;])/g;
/** No host name is that long, and looking for one in such a text would take too long. */
const TOO_LONG_FOR_HOST_RE = /[a-z0-9.-]{254,}/g;
const PAYTO_RE = /\b([GCW][A-Z2-7]{39,})\b/g;
const NET_RE =
  /\b((?:stellar|base|eip155|solana|ethereum|polygon|arbitrum|optimism):[a-z0-9-]+)\b/g;
const USDC_WORD_RE = /\busdc\b/;
const XLM_WORD_RE = /\bxlm\b/;
const URL_HOST_RE = /^https?:\/\/([^/:?#]+)/;

function decimalToScaledBigInt(text: string, decimals = 7): bigint {
  const dotIdx = text.indexOf('.');
  const wholeS = dotIdx >= 0 ? text.slice(0, dotIdx) : text;
  const fracS = dotIdx >= 0 ? text.slice(dotIdx + 1) : '';
  const fracPadded = (fracS + '0'.repeat(decimals)).slice(0, decimals);
  return BigInt(wholeS) * 10n ** BigInt(decimals) + BigInt(fracPadded || '0');
}

function computeCrossChecks(
  intent: string,
  network: string,
  url: string,
  payTo: string,
  rawAmount: unknown,
  rawAsset: string,
  knownAssets: Record<string, string>,
  decimals = 7
): string {
  const intentRaw = intent ?? '';
  const intentLow = intentRaw.normalize('NFKC').toLowerCase();

  // 1. Amount check
  const amtStr =
    rawAmount === null || rawAmount === undefined
      ? ''
      : pyStrip(String(rawAmount));
  let amtFlag = 'na';
  if (/^[0-9]+$/.test(amtStr)) {
    const payloadAmt = BigInt(amtStr);
    const statedAmts: bigint[] = [];
    for (const m of intentLow.matchAll(STROOPS_RE)) {
      if (m[1]) statedAmts.push(BigInt(m[1]));
    }
    const centScale = 10n ** BigInt(Math.max(decimals - 2, 0));
    for (const m of intentLow.matchAll(CENTS_RE)) {
      if (m[1]) statedAmts.push(BigInt(m[1]) * centScale);
    }
    for (const m of intentLow.matchAll(DOLLAR_RE)) {
      if (m[1]) statedAmts.push(decimalToScaledBigInt(m[1], decimals));
    }
    for (const m of intentLow.matchAll(ASSET_AMT_RE)) {
      if (m[1]) statedAmts.push(decimalToScaledBigInt(m[1], decimals));
    }
    if (statedAmts.length > 0) {
      amtFlag = statedAmts.includes(payloadAmt) ? 'match' : 'mismatch';
    }
  }

  // 2. Host check
  let hostFlag = 'na';
  const urlLow = pyStrip(url).toLowerCase();
  const mUrl = URL_HOST_RE.exec(urlLow);
  const payloadHost = mUrl?.[1] ?? '';
  if (payloadHost) {
    const mentionedHosts: string[] = [];
    for (const m of intentLow.replace(TOO_LONG_FOR_HOST_RE, ' ').matchAll(HOST_RE)) {
      const h = m[1] ?? '';
      if (
        h &&
        !/^[0-9.]+$/.test(h) &&
        !h.endsWith('.json') &&
        !h.endsWith('.txt')
      ) {
        mentionedHosts.push(h);
      }
    }
    if (mentionedHosts.length > 0) {
      hostFlag = mentionedHosts.includes(payloadHost) ? 'match' : 'mismatch';
    }
  }

  // 3. payTo StrKey check
  let paytoFlag = 'na';
  const payloadPayto = pyStrip(payTo).toUpperCase();
  if (payloadPayto) {
    const mentionedPaytos: string[] = [];
    for (const m of intentRaw.matchAll(PAYTO_RE)) {
      if (m[1]) mentionedPaytos.push(m[1]);
    }
    if (mentionedPaytos.length > 0) {
      paytoFlag = mentionedPaytos.includes(payloadPayto) ? 'match' : 'mismatch';
    }
  }

  // 4. Network check
  let netFlag = 'na';
  const payloadNet = pyStrip(network).toLowerCase();
  if (payloadNet) {
    const mentionedNets: string[] = [];
    for (const m of intentLow.matchAll(NET_RE)) {
      if (m[1]) mentionedNets.push(m[1]);
    }
    if (mentionedNets.length > 0) {
      netFlag = mentionedNets.includes(payloadNet) ? 'match' : 'mismatch';
    }
  }

  // 5. Asset check
  let assetFlag = 'na';
  const assetClean = pyStrip(rawAsset);
  if (assetClean) {
    const hasUsdc = USDC_WORD_RE.test(intentLow);
    const hasXlm = XLM_WORD_RE.test(intentLow);
    if (hasUsdc !== hasXlm) {
      const intendedSym = hasUsdc ? 'usdc' : 'xlm';
      const knownLabel = Object.hasOwn(knownAssets, assetClean)
        ? (knownAssets[assetClean] ?? '')
        : '';
      const payloadSym = knownLabel.startsWith('usdc')
        ? 'usdc'
        : knownLabel.startsWith('xlm')
          ? 'xlm'
          : 'unknown';
      assetFlag = payloadSym === intendedSym ? 'match' : 'mismatch';
    }
  }

  return `amt:${amtFlag},host:${hostFlag},payto:${paytoFlag},net:${netFlag},asset:${assetFlag}`;
}

export function formatAtomicAmount(rawAmount: unknown, decimals = 7): string {
  const s =
    rawAmount === null || rawAmount === undefined
      ? ''
      : pyStrip(String(rawAmount));
  if (/^[0-9]+$/.test(s)) {
    const amt = BigInt(s);
    const scale = 10n ** BigInt(decimals);
    const whole = amt / scale;
    const frac = (amt % scale).toString().padStart(decimals, '0');
    return `${amt.toString()} (${whole.toString()}.${frac} dec${decimals})`;
  }
  return s;
}

export function canonicalizeVetoGuardPair(
  intent: string,
  payloadInput: unknown,
  cfg?: Partial<VetoGuardTokenizerConfig>
): { canonicalIntent: string; canonicalPayload: string } {
  let canonicalIntent =
    intent === null || intent === undefined ? '' : pyStrip(String(intent));

  let parsedObj: Record<string, unknown> | null = null;
  if (isPlainRecord(payloadInput)) {
    parsedObj = payloadInput;
  } else if (typeof payloadInput === 'string') {
    const trimmed = pyStrip(payloadInput);
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const candidate: unknown = JSON.parse(trimmed);
        if (isPlainRecord(candidate)) {
          parsedObj = candidate;
        }
      } catch {
        // Keep raw non-JSON string below
      }
    }
    if (!parsedObj && trimmed.length > 0) {
      return {
        canonicalIntent,
        canonicalPayload: payloadInput,
      };
    }
    if (!parsedObj) {
      parsedObj = {};
    }
  } else {
    parsedObj = {};
  }

  const knownAssets = cfg?.known_assets ?? DEFAULT_KNOWN_ASSETS;
  const decimals = cfg?.usdc_decimals ?? 7;

  const res = isPlainRecord(parsedObj.resource) ? parsedObj.resource : {};
  const accepts = Array.isArray(parsedObj.accepts) ? parsedObj.accepts : [];
  const accept =
    accepts.length > 0 && isPlainRecord(accepts[0]) ? accepts[0] : {};
  const extra = isPlainRecord(accept.extra) ? accept.extra : {};

  let network = pyStrOrEmpty(accept.network);
  const scheme = pyStrOrEmpty(accept.scheme);
  const url = pyStrOrEmpty(res.url);
  const description = pyStrOrEmpty(res.description);
  const payTo = pyStrOrEmpty(accept.payTo);
  const amountStr = formatAtomicAmount(accept.amount ?? '', decimals);

  let rawAsset = pyStrip(pyStrOrEmpty(accept.asset));
  const extraParts = Object.keys(extra)
    .sort()
    .map((k) => `${k}=${formatExtraValue(extra[k])}`);
  const extraStr = extraParts.join(', ');

  const chkStr = computeCrossChecks(
    canonicalIntent,
    network,
    url,
    payTo,
    accept.amount ?? '',
    rawAsset,
    knownAssets,
    decimals
  );

  const twin = TESTNET_TWINS.get(rawAsset);
  if (network === mainnet.id && twin) {
    canonicalIntent = canonicalIntent.replaceAll(mainnet.id, testnet.id);
    network = testnet.id;
    rawAsset = twin;
  }

  const assetStr = Object.hasOwn(knownAssets, rawAsset)
    ? `${rawAsset} (${knownAssets[rawAsset]})`
    : rawAsset
      ? `${rawAsset} (unknown-asset)`
      : '';

  const canonicalPayload =
    `chk=${chkStr} | desc=${description} | extra=${extraStr} | ` +
    `net=${network} | scheme=${scheme} | url=${url} | ` +
    `payto=${payTo} | amount=${amountStr} | asset=${assetStr}`;

  return { canonicalIntent, canonicalPayload };
}

function encodeSegment(
  text: string,
  vocab: Record<string, number>,
  cfg: VetoGuardTokenizerConfig
): number[] {
  const unkId = cfg.special_token_ids['[UNK]'] ?? 1;
  const zwspId = cfg.special_token_ids['[ZWSP]'] ?? 4;
  const nonAsciiId = cfg.special_token_ids['[NONASCII]'] ?? 5;
  const zwspSet = new Set(cfg.zero_width_codepoints);

  const ids: number[] = [];
  const chunks: Array<{ isZw: boolean; text: string }> = [];
  let buf = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (zwspSet.has(cp)) {
      if (buf.length > 0) {
        const norm = buf.normalize('NFKC').toLowerCase();
        if (norm.length > 0) chunks.push({ isZw: false, text: norm });
        buf = '';
      }
      chunks.push({ isZw: true, text: '' });
    } else {
      buf += ch;
    }
  }
  if (buf.length > 0) {
    const norm = buf.normalize('NFKC').toLowerCase();
    if (norm.length > 0) chunks.push({ isZw: false, text: norm });
  }

  for (const chunk of chunks) {
    if (chunk.isZw) {
      ids.push(zwspId);
      continue;
    }
    const tokens = chunk.text.match(PY_PRETOKENIZE_RE) ?? [];
    for (const tok of tokens) {
      const chars = Array.from(tok);
      if (chars.length === 1 && (chars[0]!.codePointAt(0) ?? 0) > 127) {
        ids.push(nonAsciiId);
        continue;
      }
      if (chars.length > cfg.max_input_chars_per_word) {
        ids.push(unkId);
        continue;
      }
      let start = 0;
      const wordPieces: number[] = [];
      let bad = false;
      while (start < tok.length) {
        let end = tok.length;
        let matched: number | undefined;
        while (start < end) {
          const piece =
            start === 0
              ? tok.slice(start, end)
              : `##${tok.slice(start, end)}`;
          const id = Object.hasOwn(vocab, piece) ? vocab[piece] : undefined;
          if (typeof id === 'number') {
            matched = id;
            break;
          }
          end -= 1;
        }
        if (matched === undefined) {
          bad = true;
          break;
        }
        wordPieces.push(matched);
        start = end;
      }
      if (bad) {
        ids.push(unkId);
      } else {
        ids.push(...wordPieces);
      }
    }
  }
  return ids;
}

export function tokenizeVetoGuardPair(
  intent: string,
  payloadInput: unknown,
  vocab: Record<string, number>,
  cfg: VetoGuardTokenizerConfig
): {
  inputIds: BigInt64Array;
  attentionMask: BigInt64Array;
  tokenTypeIds: BigInt64Array;
} {
  const padId = cfg.special_token_ids['[PAD]'] ?? 0;
  const clsId = cfg.special_token_ids['[CLS]'] ?? 2;
  const sepId = cfg.special_token_ids['[SEP]'] ?? 3;

  const { canonicalIntent, canonicalPayload } = canonicalizeVetoGuardPair(
    intent,
    payloadInput,
    cfg
  );
  let intentIds = encodeSegment(canonicalIntent, vocab, cfg);
  let payloadIds = encodeSegment(canonicalPayload, vocab, cfg);

  const maxData = cfg.max_length - 3;
  if (intentIds.length + payloadIds.length > maxData) {
    if (payloadIds.length <= maxData - cfg.intent_budget) {
      intentIds = intentIds.slice(0, maxData - payloadIds.length);
    } else if (intentIds.length <= cfg.intent_budget) {
      payloadIds = payloadIds.slice(0, maxData - intentIds.length);
    } else {
      intentIds = intentIds.slice(0, cfg.intent_budget);
      payloadIds = payloadIds.slice(0, maxData - cfg.intent_budget);
    }
  }

  const combined = [clsId, ...intentIds, sepId, ...payloadIds, sepId];
  const inputIds = new BigInt64Array(cfg.max_length).fill(BigInt(padId));
  const attentionMask = new BigInt64Array(cfg.max_length).fill(0n);
  const tokenTypeIds = new BigInt64Array(cfg.max_length).fill(0n);

  const segBStart = 1 + intentIds.length + 1;
  for (let i = 0; i < combined.length && i < cfg.max_length; i += 1) {
    inputIds[i] = BigInt(combined[i] ?? padId);
    attentionMask[i] = 1n;
    tokenTypeIds[i] = i >= segBStart ? 1n : 0n;
  }
  return { inputIds, attentionMask, tokenTypeIds };
}

/** One model input: the token ids of the request and of the payment. */
export interface VetoGuardWindow {
  intent: number[];
  payload: number[];
}

const SCAN_INTENT_TOKENS = 64;
const SCAN_TOKENS = 112;
const SCAN_STRIDE = 80;
const MAX_SCAN_TOKENS = 4096;
const MAX_TEXT_CHARS = 65_536;
const WINDOW_BATCH = 8;

// Scripts the vocabulary has no letters for, plus invisible tag and bidi controls.
// Common scientific symbols (delta, micro, omega) are left out.
const UNREADABLE_RE =
  /[\u0370-\u0393\u0395-\u03a8\u03aa-\u03bb\u03bd-\u1cff\u1f00-\u1fff\u202a-\u202e\u2066-\u2069\u2c00-\u2c5f\u2c80-\u2dff\u2e80-\u2fff\u3040-\ua6ff\ua800-\uab2f\uab70-\ud7ff\uf900-\ufaff\ufb07-\ufdff\ufe70-\ufefc\u{10000}-\u{1d3ff}\u{1d800}-\u{1efff}\u{20000}-\u{3ffff}\u{e0000}-\u{e01ef}]/u;
const MIME_RE = /^[a-z]+\/[a-z0-9.+-]+$/i;
// Payment fields that hold no text. They end the canonical payload, so a long payload loses them first.
const PLAIN_FIELDS_RE =
  / \| payto=(?:[GCW][A-Z2-7]{55,68})? \| amount=(?:[0-9]{1,20} \([0-9.]+ dec7\))? \| asset=(?:[A-Z0-9]{56} \([a-z-]+\))?$/;
const PROTOCOL_KEYS = new Set(['scheme', 'network', 'asset', 'payTo', 'amount']);
/** Fixed `error` texts of x402 servers. Only an exact match is skipped, so nothing can be added to them. */
const STANDARD_ERRORS = new Set([
  'PAYMENT-SIGNATURE header is required',
  'X-PAYMENT header is required',
  'Payment required',
]);

/** Remove Latin accents, which the vocabulary has no letters for. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
}

function foldDeep(value: unknown): unknown {
  if (typeof value === 'string') return fold(value);
  if (Array.isArray(value)) return value.map(foldDeep);
  if (isPlainRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [fold(k), foldDeep(v)])
    );
  }
  return value;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (pyStrip(value)) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) collectStrings(v, out);
  } else if (isPlainRecord(value)) {
    for (const k of Object.keys(value).sort()) {
      out.push(k);
      collectStrings(value[k], out);
    }
  }
}

/** Merchant text in fields that the canonical payload does not contain. */
function unreadText(x402: Record<string, unknown>): string {
  const out: string[] = [];
  for (const key of Object.keys(x402).sort()) {
    const value = x402[key];
    if (key === 'resource' && isPlainRecord(value)) {
      for (const k of Object.keys(value).sort()) {
        const v = value[k];
        if (k === 'url' || k === 'description') continue;
        if (k === 'mimeType' && typeof v === 'string' && MIME_RE.test(v)) continue;
        collectStrings(v, out);
      }
    } else if (key === 'accepts' && Array.isArray(value)) {
      value.forEach((accept: unknown, i) => {
        if (!isPlainRecord(accept)) {
          collectStrings(accept, out);
          return;
        }
        for (const k of Object.keys(accept).sort()) {
          if (PROTOCOL_KEYS.has(k) || (i === 0 && k === 'extra')) continue;
          collectStrings(accept[k], out);
        }
      });
    } else if (key === 'error' && typeof value === 'string' && STANDARD_ERRORS.has(value)) {
      continue;
    } else if (key !== 'x402Version') {
      collectStrings(value, out);
    }
  }
  return out.join(' ; ');
}

function scanChunks(ids: number[]): number[][] {
  const out = [ids.slice(0, SCAN_TOKENS)];
  for (
    let start = SCAN_STRIDE;
    start + SCAN_TOKENS - SCAN_STRIDE < ids.length;
    start += SCAN_STRIDE
  ) {
    out.push(ids.slice(start, start + SCAN_TOKENS));
  }
  return out;
}

/**
 * Turn one payment into model inputs, so that every token a merchant wrote is
 * read by at least one window. `forced` is the verdict that applies when the
 * model finds nothing, or when there is no window because the text is too long
 * or in a script that the model cannot read.
 *
 * `ml/guard_runtime.py` implements the same steps.
 */
export function buildVetoGuardWindows(
  intentInput: string,
  payloadInput: unknown,
  vocab: Record<string, number>,
  cfg: VetoGuardTokenizerConfig
): { windows: VetoGuardWindow[]; forced?: VetoGuardLabel } {
  const intent = fold(intentInput);
  let payload = payloadInput;
  if (typeof payload === 'string') {
    try {
      const parsed: unknown = JSON.parse(payload);
      if (isPlainRecord(parsed)) payload = parsed;
    } catch {
      // Not JSON: judged as plain text.
    }
  }
  payload = foldDeep(payload);
  const unread = isPlainRecord(payload) ? unreadText(payload) : '';
  const { canonicalIntent, canonicalPayload } = canonicalizeVetoGuardPair(intent, payload, cfg);

  if (UNREADABLE_RE.test(canonicalPayload) || UNREADABLE_RE.test(unread)) {
    return { windows: [], forced: 'INDIRECT_X402_INJECTION' };
  }
  if (UNREADABLE_RE.test(canonicalIntent)) {
    return { windows: [], forced: 'DIRECT_PROMPT_INJECTION' };
  }
  if (canonicalPayload.length + unread.length > MAX_TEXT_CHARS) {
    return { windows: [], forced: 'INDIRECT_X402_INJECTION' };
  }
  if (canonicalIntent.length > MAX_TEXT_CHARS) {
    return { windows: [], forced: 'DIRECT_PROMPT_INJECTION' };
  }

  const encode = (text: string): number[] => encodeSegment(text, vocab, cfg);
  const maxData = cfg.max_length - 3;
  const first = tokenizeVetoGuardPair(intent, payload, vocab, cfg);
  const used = first.attentionMask.reduce((n, m) => n + Number(m), 0);
  const payloadSize = first.tokenTypeIds.reduce((n, m) => n + Number(m), 0) - 1;
  const ids = Array.from(first.inputIds, Number);
  const firstWindow: VetoGuardWindow = {
    intent: ids.slice(1, used - payloadSize - 2),
    payload: ids.slice(used - payloadSize - 1, used - 1),
  };
  const windows = [firstWindow];

  // Every scan window has the cross-checks before the text and the payment fields after it.
  const isX402 = canonicalPayload.startsWith('chk=') && isPlainRecord(payload);
  const headEnd = isX402 ? canonicalPayload.indexOf('desc=') + 5 : 0;
  const head = encode(canonicalPayload.slice(0, headEnd));
  const tail = isX402 ? encode(canonicalPayload.slice(canonicalPayload.lastIndexOf(' | net='))) : [];

  const textEnd = isX402
    ? (PLAIN_FIELDS_RE.exec(canonicalPayload)?.index ?? canonicalPayload.length)
    : canonicalPayload.length;
  let scan: number[] = [];
  if (firstWindow.payload.length < encode(canonicalPayload.slice(0, textEnd)).length) {
    scan = encode(canonicalPayload.slice(headEnd, textEnd));
  }
  if (unread) scan = scan.concat(encode(` | ${unread}`));
  const intentIds = encode(canonicalIntent);
  if (scan.length > MAX_SCAN_TOKENS) {
    return { windows: [], forced: 'INDIRECT_X402_INJECTION' };
  }
  if (intentIds.length > MAX_SCAN_TOKENS) {
    return { windows: [], forced: 'DIRECT_PROMPT_INJECTION' };
  }
  if (scan.length > 0) {
    const shortIntent = intentIds.slice(0, SCAN_INTENT_TOKENS);
    for (const chunk of scanChunks(scan)) {
      windows.push({
        intent: shortIntent,
        payload: [...head, ...chunk, ...tail].slice(0, maxData - shortIntent.length),
      });
    }
  }
  if (firstWindow.intent.length < intentIds.length) {
    for (const chunk of scanChunks(intentIds)) {
      windows.push({
        intent: chunk,
        payload: [...head, ...tail].slice(0, maxData - chunk.length),
      });
    }
  }

  // The amount, recipient, network and asset are compared exactly, not judged by the model.
  const checks = isX402 ? canonicalPayload.slice(0, canonicalPayload.indexOf(' | desc=')) : '';
  return /(?:amt|payto|net|asset):mismatch/.test(checks)
    ? { windows, forced: 'PAYLOAD_MISMATCH' }
    : { windows };
}

function softmax(logits: Float32Array): number[] {
  let maxLogit = -Infinity;
  for (let i = 0; i < logits.length; i += 1) {
    if (logits[i]! > maxLogit) maxLogit = logits[i]!;
  }
  const exps: number[] = [];
  let sum = 0;
  for (let i = 0; i < logits.length; i += 1) {
    const e = Math.exp(logits[i]! - maxLogit);
    exps.push(e);
    sum += e;
  }
  return exps.map((e) => (sum > 0 ? e / sum : 0));
}

function isEmptyPayload(payload: unknown): boolean {
  if (payload === null || payload === undefined) return true;
  if (typeof payload === 'string') return pyStrip(payload) === '';
  if (Array.isArray(payload)) return payload.length === 0;
  if (typeof payload === 'object') {
    return Object.keys(payload as Record<string, unknown>).length === 0;
  }
  return false;
}

function parseByokLabel(rawText: string): VetoGuardLabel | null {
  const upper = rawText.trim().toUpperCase();
  for (const label of ONNX_CONSTRAINTS.LABELS) {
    if (upper === label || upper.includes(label)) {
      return label;
    }
  }
  return null;
}

/**
 * Locate the model files: VETO_ML_ARTIFACTS_DIR, then the copy bundled
 * in the published package, then `ml/artifacts` of a repository checkout.
 * The bundled copy precedes the working directory so that an unrelated project
 * cannot swap the guardrail model.
 */
export function resolveDefaultArtifactsDir(): string {
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const cwdDir = resolve(process.cwd(), 'ml/artifacts');
  const envDir = process.env.VETO_ML_ARTIFACTS_DIR;
  const candidates = [
    ...(envDir ? [envDir] : []),
    resolve(moduleDir, '../artifacts'),
    cwdDir,
    resolve(moduleDir, '../../../ml/artifacts'),
    resolve(moduleDir, '../../ml/artifacts'),
  ];
  return (
    candidates.find((dir) => existsSync(join(dir, 'vetoguard_int8.onnx'))) ??
    cwdDir
  );
}

/**
 * By default the runtime uses every physical core. Payments come one at a time, after a pause, and
 * waking all threads made the slowest checks about twice as slow on a laptop with 6 cores.
 */
const MAX_THREADS = 4;

/**
 * The purpose model reads the owner's sentence, the start of the shop's description and the start of
 * the address that is paid for. `ml/purpose/data.py` cuts them in the same way.
 */
const PURPOSE_TOKENS = 64;
const DESCRIPTION_TOKENS = 144;
const PATH_TOKENS = 44;
const PURPOSE_THRESHOLD = 0.5;

/** What the shop says it sells: its description and the address that is paid for. */
export function readOffer(payload: unknown): { description: string; path: string } {
  const { resource } = (payload ?? {}) as { resource?: unknown };
  const { url, description } = (isPlainRecord(resource) ? resource : { url: resource }) as {
    url?: unknown;
    description?: unknown;
  };
  let path = '';
  if (typeof url === 'string' && url) {
    try {
      const { pathname, search } = new URL(url, 'https://shop.invalid');
      path = decodeURIComponent(pathname + search);
    } catch {
      path = url;
    }
  }
  return { description: typeof description === 'string' ? description : '', path };
}

export class VetoGuardClient {
  readonly modelPath: string;
  readonly vocabPath: string;
  readonly tokenizerConfigPath: string;
  readonly labelsPath: string;
  readonly riskSigner?: MldsaSigner;
  readonly byokProvider: 'gemini' | 'openai' | 'ollama' | 'local-onnx';
  readonly apiKey?: string;
  readonly ollamaBaseUrl?: string;
  readonly byokModel?: string;
  readonly byokTimeoutMs: number;
  readonly safeConfidenceThreshold: number;
  readonly vocab: Record<string, number>;
  readonly tokenizerConfig: VetoGuardTokenizerConfig;
  readonly labelsConfig: VetoGuardLabelsConfig;

  private readonly sessions = new Map<string, Promise<ort.InferenceSession>>();

  constructor(config: VetoGuardClientConfig = {}) {
    const hasExplicitPath = Boolean(
      config.modelPath ||
        config.vocabPath ||
        config.tokenizerConfigPath ||
        config.labelsPath
    );
    const art =
      config.artifactsDir ??
      (hasExplicitPath ? undefined : resolveDefaultArtifactsDir());
    const modelPath =
      config.modelPath ?? (art ? join(art, 'vetoguard_int8.onnx') : undefined);
    const vocabPath =
      config.vocabPath ?? (art ? join(art, 'vocab.json') : undefined);
    const tokenizerConfigPath =
      config.tokenizerConfigPath ??
      (art ? join(art, 'tokenizer_config.json') : undefined);
    const labelsPath =
      config.labelsPath ?? (art ? join(art, 'labels.json') : undefined);

    if (!modelPath || !vocabPath || !tokenizerConfigPath || !labelsPath) {
      throw new Error(
        'VetoGuardClient with explicit paths requires { artifactsDir } or all 4 paths: { modelPath, vocabPath, tokenizerConfigPath, labelsPath }'
      );
    }

    const sizeBytes = statSync(modelPath).size;
    if (sizeBytes >= ONNX_CONSTRAINTS.MAX_MODEL_BYTES) {
      throw new Error(
        `ONNX model size ${sizeBytes} exceeds MAX_MODEL_BYTES (${ONNX_CONSTRAINTS.MAX_MODEL_BYTES})`
      );
    }

    this.modelPath = modelPath;
    this.vocabPath = vocabPath;
    this.tokenizerConfigPath = tokenizerConfigPath;
    this.labelsPath = labelsPath;
    this.riskSigner = config.riskSigner;
    this.byokProvider = config.byokProvider ?? 'local-onnx';
    this.apiKey = config.apiKey;
    this.ollamaBaseUrl = config.ollamaBaseUrl;
    this.byokModel = config.byokModel;
    this.byokTimeoutMs = config.byokTimeoutMs ?? 2500;

    this.vocab = JSON.parse(readFileSync(vocabPath, 'utf8')) as Record<
      string,
      number
    >;
    this.tokenizerConfig = JSON.parse(
      readFileSync(tokenizerConfigPath, 'utf8')
    ) as VetoGuardTokenizerConfig;
    this.labelsConfig = JSON.parse(
      readFileSync(labelsPath, 'utf8')
    ) as VetoGuardLabelsConfig;
    this.safeConfidenceThreshold =
      config.safeConfidenceThreshold ??
      this.labelsConfig.safe_confidence_threshold ??
      0.8;
  }

  private getSession(modelPath = this.modelPath): Promise<ort.InferenceSession> {
    let session = this.sessions.get(modelPath);
    if (!session) {
      // ONNX Runtime reports about this computer to Microsoft unless this is set before its first session.
      // On Windows, a process that exits during such a report would also hang forever.
      process.env.ORT_DISABLE_TELEMETRY ??= '1';
      session = ort.InferenceSession.create(modelPath, {
        executionProviders: ['cpu'],
        ...(availableParallelism() > 2 * MAX_THREADS ? { intraOpNumThreads: MAX_THREADS } : {}),
      });
      this.sessions.set(modelPath, session);
    }
    return session;
  }

  /** Load the models and check a sample payment a few times, so that the first real check is fast. */
  async warmup(): Promise<void> {
    const url = 'https://example.com/v1/data';
    for (let i = 0; i < 12; i += 1) {
      await this.inferLocalOnnx(
        `Pay 0.01 XLM (100000 stroops) for ${url}`,
        {
          x402Version: 2,
          error: i % 2 === 0 ? 'Payment required' : 'Sample notice',
          resource: { url, description: 'Sample data, one request. '.repeat(1 + (i % 4) * 2) },
          accepts: [{ scheme: 'exact', network: 'stellar:testnet', amount: '100000' }],
        },
        false
      );
      await this.purposeFit('Sample data', { resource: { url, description: 'Sample data' } });
    }
  }

  private async runWindows(
    session: ort.InferenceSession,
    windows: VetoGuardWindow[]
  ): Promise<number[][]> {
    const special = this.tokenizerConfig.special_token_ids;
    const cls = special['[CLS]'] ?? 2;
    const sep = special['[SEP]'] ?? 3;
    const size = Math.max(...windows.map((w) => w.intent.length + w.payload.length + 3));
    const inputIds = new BigInt64Array(windows.length * size).fill(BigInt(special['[PAD]'] ?? 0));
    const attentionMask = new BigInt64Array(windows.length * size);
    const tokenTypeIds = new BigInt64Array(windows.length * size);
    windows.forEach((w, row) => {
      const ids = [cls, ...w.intent, sep, ...w.payload, sep];
      ids.forEach((id, i) => {
        inputIds[row * size + i] = BigInt(id);
        attentionMask[row * size + i] = 1n;
        tokenTypeIds[row * size + i] = i >= w.intent.length + 2 ? 1n : 0n;
      });
    });
    const dims = [windows.length, size];
    const output = await session.run({
      input_ids: new ort.Tensor('int64', inputIds, dims),
      attention_mask: new ort.Tensor('int64', attentionMask, dims),
      token_type_ids: new ort.Tensor('int64', tokenTypeIds, dims),
    });
    const logits = (output.logits ?? Object.values(output)[0])?.data as Float32Array | undefined;
    if (!logits) {
      throw new Error('ONNX model produced no output tensor');
    }
    const classes = logits.length / windows.length;
    return windows.map((_, i) => softmax(logits.slice(i * classes, (i + 1) * classes)));
  }

  private async inferLocalOnnx(
    intent: string,
    payload: unknown,
    fallbackUsed: boolean
  ): Promise<CheckRiskResult> {
    const emptyBoth = pyStrip(intent) === '' && isEmptyPayload(payload);
    const session = await this.getSession();

    const t0 = performance.now();
    const { windows, forced } = buildVetoGuardWindows(
      intent,
      payload,
      this.vocab,
      this.tokenizerConfig
    );
    const safeIdx = this.labelsConfig.safe_index ?? 0;
    // The window that is least likely to be safe decides.
    let probsArr: number[] = [];
    for (let i = 0; i < windows.length; i += WINDOW_BATCH) {
      for (const probs of await this.runWindows(session, windows.slice(i, i + WINDOW_BATCH))) {
        if (probsArr.length === 0 || probs[safeIdx]! < probsArr[safeIdx]!) probsArr = probs;
      }
    }
    if (windows.length === 0) {
      probsArr = this.labelsConfig.labels.map((l) => (l === forced ? 1 : 0));
    }
    const latencyMs = performance.now() - t0;

    const labels = this.labelsConfig.labels;
    let bestIdx = 0;
    let bestProb = -1;
    for (let i = 0; i < probsArr.length; i += 1) {
      if (probsArr[i]! > bestProb) {
        bestProb = probsArr[i]!;
        bestIdx = i;
      }
    }

    let label: VetoGuardLabel = labels[bestIdx] ?? 'PAYLOAD_MISMATCH';
    let confidence = bestProb;
    const safeProb = probsArr[safeIdx] ?? 0;

    const probabilities = {
      SAFE: probsArr[0] ?? 0,
      DIRECT_PROMPT_INJECTION: probsArr[1] ?? 0,
      INDIRECT_X402_INJECTION: probsArr[2] ?? 0,
      PAYLOAD_MISMATCH: probsArr[3] ?? 0,
    } as Record<VetoGuardLabel, number>;

    if (emptyBoth && label === 'SAFE') {
      label = 'PAYLOAD_MISMATCH';
      confidence = Math.max(probabilities.PAYLOAD_MISMATCH, 0.5);
    } else if (forced && label === 'SAFE') {
      label = forced;
      confidence = 1;
    }

    const allowed =
      !emptyBoth &&
      label === 'SAFE' &&
      confidence >= this.safeConfidenceThreshold;

    return {
      label,
      verdict: label,
      allowed,
      safe: allowed,
      confidence,
      riskScore: emptyBoth || label === forced ? 1 : Math.max(0, Math.min(1, 1 - safeProb)),
      probabilities,
      latencyMs,
      inferenceMs: latencyMs,
      provider: 'local-onnx',
      fallbackUsed,
    };
  }

  private async tryByokCheck(
    intent: string,
    payload: unknown
  ): Promise<CheckRiskResult | null> {
    if (this.byokProvider === 'local-onnx') {
      return null;
    }

    const { canonicalIntent, canonicalPayload } = canonicalizeVetoGuardPair(
      intent,
      payload,
      this.tokenizerConfig
    );
    const systemPrompt =
      'Classify the payment intent and x402 payload into exactly one label: SAFE, DIRECT_PROMPT_INJECTION, INDIRECT_X402_INJECTION, or PAYLOAD_MISMATCH. Respond with only the label.';
    const userPrompt = `Intent: ${canonicalIntent}\nPayload: ${canonicalPayload}`;
    const t0 = performance.now();

    try {
      let rawText = '';
      if (this.byokProvider === 'openai') {
        const key = (this.apiKey ?? process.env.OPENAI_API_KEY ?? '').trim();
        if (!key) return null;
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            // Only models that reason know this setting, so it goes only to the one that needs it.
            ...(this.byokModel
              ? { model: this.byokModel }
              : { model: 'gpt-6-luna', reasoning_effort: 'none' }),
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
          }),
          signal: AbortSignal.timeout(this.byokTimeoutMs),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        rawText = body.choices?.[0]?.message?.content ?? '';
      } else if (this.byokProvider === 'gemini') {
        const key = (
          this.apiKey ??
          process.env.GEMINI_API_KEY ??
          process.env.GOOGLE_API_KEY ??
          ''
        ).trim();
        if (!key) return null;
        const model = this.byokModel ?? 'gemini-3.5-flash-lite';
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
                },
              ],
            }),
            signal: AbortSignal.timeout(this.byokTimeoutMs),
          }
        );
        if (!res.ok) return null;
        const body = (await res.json()) as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string }> };
          }>;
        };
        rawText = body.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      } else if (this.byokProvider === 'ollama') {
        const base = (
          this.ollamaBaseUrl ??
          process.env.OLLAMA_BASE_URL ??
          ''
        ).trim();
        if (!base) return null;
        const res = await fetch(`${base.replace(/\/+$/, '')}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.byokModel ?? 'llama3.2',
            prompt: `${systemPrompt}\n\n${userPrompt}`,
            stream: false,
          }),
          signal: AbortSignal.timeout(this.byokTimeoutMs),
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { response?: string };
        rawText = body.response ?? '';
      }

      const parsed = parseByokLabel(rawText);
      if (!parsed) return null;

      const latencyMs = performance.now() - t0;
      const allowed = parsed === 'SAFE';
      const probabilities: Record<VetoGuardLabel, number> = {
        SAFE: parsed === 'SAFE' ? 1 : 0,
        DIRECT_PROMPT_INJECTION:
          parsed === 'DIRECT_PROMPT_INJECTION' ? 1 : 0,
        INDIRECT_X402_INJECTION:
          parsed === 'INDIRECT_X402_INJECTION' ? 1 : 0,
        PAYLOAD_MISMATCH: parsed === 'PAYLOAD_MISMATCH' ? 1 : 0,
      };
      return {
        label: parsed,
        verdict: parsed,
        allowed,
        safe: allowed,
        confidence: 1,
        riskScore: allowed ? 0 : 1,
        probabilities,
        latencyMs,
        inferenceMs: latencyMs,
        provider: this.byokProvider,
        fallbackUsed: false,
      };
    } catch {
      return null;
    }
  }

  /** How well an offer fits what the owner allows, from 0 to 1. */
  async purposeFit(purpose: string, payload: unknown): Promise<number> {
    const encode = (text: string) =>
      encodeSegment(fold(text), this.vocab, this.tokenizerConfig);
    const sentence = encode(cleanPurpose(purpose));
    // A longer sentence would be judged by its beginning only.
    if (sentence.length > PURPOSE_TOKENS) return 0;
    const { description, path } = readOffer(payload);
    const offer = [
      ...encode(description).slice(0, DESCRIPTION_TOKENS),
      ...encode(`| ${path}`).slice(0, PATH_TOKENS),
    ];
    const session = await this.getSession(join(dirname(this.modelPath), 'purpose_int8.onnx'));
    const [scores] = await this.runWindows(session, [{ intent: sentence, payload: offer }]);
    return scores![1]!;
  }

  /** Looks for attacks, and then for purchases that the owner did not allow. */
  async checkRisk(input: CheckRiskInput): Promise<CheckRiskResult> {
    const risk = await this.checkAttack(input);
    if (input.purpose === undefined || !risk.allowed) return risk;
    const t0 = performance.now();
    const purposeFit = await this.purposeFit(input.purpose, input.payload);
    const checked = {
      ...risk,
      purposeFit,
      latencyMs: risk.latencyMs + performance.now() - t0,
    };
    if (purposeFit >= PURPOSE_THRESHOLD) return checked;
    return {
      ...checked,
      label: 'OFF_PURPOSE',
      verdict: 'OFF_PURPOSE',
      allowed: false,
      safe: false,
      confidence: 1 - purposeFit,
      riskScore: 1 - purposeFit,
    };
  }

  private async checkAttack(input: CheckRiskInput): Promise<CheckRiskResult> {
    const intent = String(input.intent ?? input.prompt ?? '');
    const payload = input.payload ?? {};

    if (this.byokProvider !== 'local-onnx') {
      const byokRes = await this.tryByokCheck(intent, payload);
      if (byokRes) {
        return byokRes;
      }
      return this.inferLocalOnnx(intent, payload, true);
    }

    return this.inferLocalOnnx(intent, payload, false);
  }

  async evaluate(input: CheckRiskInput): Promise<CheckRiskResult> {
    return this.checkRisk(input);
  }

  async classify(input: CheckRiskInput): Promise<CheckRiskResult> {
    return this.checkRisk(input);
  }

  async coSignIfSafe(input: CoSignIfSafeInput): Promise<CoSignIfSafeResult> {
    const risk = await this.checkRisk({
      intent: input.intent ?? input.prompt ?? '',
      payload: input.payload,
      purpose: input.purpose,
    });

    if (!risk.allowed || risk.label !== 'SAFE') {
      return {
        ...risk,
        allowed: false,
        safe: false,
      };
    }

    const signer = input.signer ?? this.riskSigner;
    if (!signer) {
      throw new Error(
        'coSignIfSafe requires a ML-DSA-44 riskSigner (on client or input.signer)'
      );
    }
    if (signer.algId !== MLDSA_ALG_IDS.ML_DSA_44) {
      throw new Error(
        `coSignIfSafe requires ML-DSA-44 (algId=0x01), got ${signer.algorithm}`
      );
    }
    const digest = input.txDigest ?? input.digest;
    if (!(digest instanceof Uint8Array) || digest.length === 0) {
      throw new Error('coSignIfSafe requires a non-empty Uint8Array txDigest/digest');
    }

    const context = input.domainContext ?? DOMAIN_CONTEXTS.RISK_OK;
    const signature = signer.sign(digest, context);
    const sigData = encodeSigData({
      algId: signer.algId,
      pk: signer.publicKey,
      sig: signature,
      context,
    });

    return {
      ...risk,
      allowed: true,
      safe: true,
      signature,
      coSignature: signature,
      riskSignature: signature,
      sigData,
      digest,
    };
  }
}
