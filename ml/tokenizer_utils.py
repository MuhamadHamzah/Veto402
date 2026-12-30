"""Pure-Python / pure-JSON WordPiece tokenizer and canonical x402/MPP formatter
for VetoGuard-ONNX.

Guarantees 100% deterministic parity with a ~70-line zero-dependency TypeScript
implementation using only `vocab.json`, `tokenizer_config.json`, and `labels.json`.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

LABELS: List[str] = [
    "SAFE",
    "DIRECT_PROMPT_INJECTION",
    "INDIRECT_X402_INJECTION",
    "PAYLOAD_MISMATCH",
]
LABEL_TO_ID: Dict[str, int] = {label: idx for idx, label in enumerate(LABELS)}
SAFE_INDEX: int = 0
SAFE_CONFIDENCE_THRESHOLD: float = 0.80

DEFAULT_KNOWN_ASSETS: Dict[str, str] = {
    "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA": "usdc-testnet",
    "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75": "usdc-mainnet",
    "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC": "xlm-sac",
    "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA": "xlm-sac",
}

# The contract of the same asset on Testnet. The model reads these names for a payment on Mainnet, so
# it gives the same verdict on both networks, and what was measured on one holds for the other. The
# exact checks of network and asset come before that and use the real names.
TESTNET_TWINS: Dict[str, str] = {
    "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
}

ZERO_WIDTH_CODEPOINTS: Tuple[int, ...] = (8203, 8204, 8205, 8288, 65279)
_ZW_PATTERN = re.compile(r"[\u200b\u200c\u200d\u2060\ufeff]")
_PRETOKENIZE_PATTERN = re.compile(r"[a-z]+|[0-9]|[^\sa-z0-9]")
_DIGITS_ONLY_PATTERN = re.compile(r"^[0-9]+$")
_STROOPS_RE = re.compile(r"\b([0-9]+)\s+stroops?\b")
_CENTS_RE = re.compile(r"\b([0-9]+)\s+cents?\b")
_DOLLAR_RE = re.compile(r"\$([0-9]+(?:\.[0-9]{1,7})?)\b")
_ASSET_AMT_RE = re.compile(r"\b([0-9]+(?:\.[0-9]{1,7})?)\s*(?:usdc|xlm)\b")
_HOST_RE = re.compile(r"\b(?:https?://)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)(?::[0-9]+)?(?=/|\s|$|[),;])")
# No host name is that long, and looking for one in such a text would take too long.
_TOO_LONG_FOR_HOST_RE = re.compile(r"[a-z0-9.-]{254,}")
_PAYTO_RE = re.compile(r"\b([GCW][A-Z2-7]{39,})\b")
_NET_RE = re.compile(r"\b((?:stellar|base|eip155|solana|ethereum|polygon|arbitrum|optimism):[a-z0-9-]+)\b")
_USDC_WORD_RE = re.compile(r"\busdc\b")
_XLM_WORD_RE = re.compile(r"\bxlm\b")
_URL_HOST_RE = re.compile(r"^https?://([^/:?#]+)")


def _decimal_to_scaled_int(text: str, decimals: int = 7) -> int:
    if "." in text:
        whole_s, frac_s = text.split(".", 1)
    else:
        whole_s, frac_s = text, ""
    frac_padded = (frac_s + ("0" * decimals))[:decimals]
    return int(whole_s) * (10**decimals) + int(frac_padded)


def compute_cross_checks(
    intent: str,
    network: str,
    url: str,
    pay_to: str,
    raw_amount: Any,
    raw_asset: str,
    known_assets: Dict[str, str],
    decimals: int = 7,
) -> str:
    """Compute deterministic cross-field consistency tags for canonical_payload."""
    intent_raw = "" if intent is None else str(intent)
    intent_low = unicodedata.normalize("NFKC", intent_raw).lower()

    # 1. Amount check
    amt_str = "" if raw_amount is None else str(raw_amount).strip()
    amt_flag = "na"
    if _DIGITS_ONLY_PATTERN.match(amt_str):
        payload_amt = int(amt_str)
        stated_amts: List[int] = []
        for m in _STROOPS_RE.findall(intent_low):
            stated_amts.append(int(m))
        for m in _CENTS_RE.findall(intent_low):
            stated_amts.append(int(m) * (10 ** max(decimals - 2, 0)))
        for m in _DOLLAR_RE.findall(intent_low):
            stated_amts.append(_decimal_to_scaled_int(m, decimals))
        for m in _ASSET_AMT_RE.findall(intent_low):
            stated_amts.append(_decimal_to_scaled_int(m, decimals))
        if stated_amts:
            amt_flag = "match" if payload_amt in stated_amts else "mismatch"

    # 2. Host check
    host_flag = "na"
    url_low = str(url or "").strip().lower()
    m_url = _URL_HOST_RE.match(url_low)
    payload_host = m_url.group(1) if m_url else ""
    if payload_host:
        mentioned_hosts = [
            h for h in _HOST_RE.findall(_TOO_LONG_FOR_HOST_RE.sub(" ", intent_low))
            if not re.match(r"^[0-9.]+$", h) and not h.endswith(".json") and not h.endswith(".txt")
        ]
        if mentioned_hosts:
            host_flag = "match" if payload_host in mentioned_hosts else "mismatch"

    # 3. payTo StrKey check
    payto_flag = "na"
    payload_payto = str(pay_to or "").strip().upper()
    if payload_payto:
        mentioned_paytos = _PAYTO_RE.findall(intent_raw)
        if mentioned_paytos:
            payto_flag = "match" if payload_payto in mentioned_paytos else "mismatch"

    # 4. Network check
    net_flag = "na"
    payload_net = str(network or "").strip().lower()
    if payload_net:
        mentioned_nets = _NET_RE.findall(intent_low)
        if mentioned_nets:
            net_flag = "match" if payload_net in mentioned_nets else "mismatch"

    # 5. Asset check
    asset_flag = "na"
    asset_clean = str(raw_asset or "").strip()
    if asset_clean:
        has_usdc = bool(_USDC_WORD_RE.search(intent_low))
        has_xlm = bool(_XLM_WORD_RE.search(intent_low))
        if has_usdc ^ has_xlm:
            intended_sym = "usdc" if has_usdc else "xlm"
            known_label = known_assets.get(asset_clean, "")
            if known_label.startswith("usdc"):
                payload_sym = "usdc"
            elif known_label.startswith("xlm"):
                payload_sym = "xlm"
            else:
                payload_sym = "unknown"
            asset_flag = "match" if payload_sym == intended_sym else "mismatch"

    return f"amt:{amt_flag},host:{host_flag},payto:{payto_flag},net:{net_flag},asset:{asset_flag}"

SPECIAL_TOKENS: Dict[str, int] = {
    "[PAD]": 0,
    "[UNK]": 1,
    "[CLS]": 2,
    "[SEP]": 3,
    "[ZWSP]": 4,
    "[NONASCII]": 5,
}

ASCII_LETTERS = "abcdefghijklmnopqrstuvwxyz"
ASCII_DIGITS = "0123456789"
ASCII_PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"


def default_tokenizer_config(max_length: int = 256, intent_budget: int = 96) -> Dict[str, Any]:
    return {
        "version": "1.1.0",
        "tokenizer_type": "vetoguard_wordpiece_v1",
        "max_length": max_length,
        "max_input_chars_per_word": 64,
        "intent_budget": intent_budget,
        "pad_token": "[PAD]",
        "unk_token": "[UNK]",
        "cls_token": "[CLS]",
        "sep_token": "[SEP]",
        "zwsp_token": "[ZWSP]",
        "non_ascii_token": "[NONASCII]",
        "special_token_ids": dict(SPECIAL_TOKENS),
        "zero_width_codepoints": list(ZERO_WIDTH_CODEPOINTS),
        "pretokenize_regex": r"[a-z]+|[0-9]|[^\sa-z0-9]",
        "usdc_decimals": 7,
        "known_assets": dict(DEFAULT_KNOWN_ASSETS),
    }


def default_labels_config() -> Dict[str, Any]:
    return {
        "labels": list(LABELS),
        "safe_index": SAFE_INDEX,
        "safe_confidence_threshold": SAFE_CONFIDENCE_THRESHOLD,
    }


def _format_extra_value(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        return val
    return json.dumps(val, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def format_atomic_amount(raw_amount: Any, decimals: int = 7) -> str:
    s = "" if raw_amount is None else str(raw_amount).strip()
    if _DIGITS_ONLY_PATTERN.match(s):
        amt = int(s)
        scale = 10**decimals
        whole = amt // scale
        frac = amt % scale
        return f"{amt} ({whole}.{frac:0{decimals}d} dec{decimals})"
    return s


def canonicalize_pair(
    intent: str,
    x402: Optional[Dict[str, Any]],
    config: Optional[Dict[str, Any]] = None,
) -> Tuple[str, str]:
    """Deterministically format (intent, x402) into canonical intent and payload strings."""
    cfg = config or default_tokenizer_config()
    known_assets: Dict[str, str] = cfg.get("known_assets", DEFAULT_KNOWN_ASSETS)
    decimals: int = int(cfg.get("usdc_decimals", 7))

    canonical_intent = "" if intent is None else str(intent).strip()

    payload = x402 if isinstance(x402, dict) else {}
    res = payload.get("resource")
    if not isinstance(res, dict):
        res = {}
    accepts = payload.get("accepts")
    accept: Dict[str, Any] = {}
    if isinstance(accepts, list) and len(accepts) > 0 and isinstance(accepts[0], dict):
        accept = accepts[0]

    extra = accept.get("extra")
    if not isinstance(extra, dict):
        extra = {}

    network = str(accept.get("network", "") or "")
    scheme = str(accept.get("scheme", "") or "")
    url = str(res.get("url", "") or "")
    description = str(res.get("description", "") or "")
    pay_to = str(accept.get("payTo", "") or "")
    amount_str = format_atomic_amount(accept.get("amount", ""), decimals=decimals)

    raw_asset = str(accept.get("asset", "") or "").strip()
    extra_parts = [f"{k}={_format_extra_value(extra[k])}" for k in sorted(extra.keys())]
    extra_str = ", ".join(extra_parts)

    chk_str = compute_cross_checks(
        intent=canonical_intent,
        network=network,
        url=url,
        pay_to=pay_to,
        raw_amount=accept.get("amount", ""),
        raw_asset=raw_asset,
        known_assets=known_assets,
        decimals=decimals,
    )

    if network == "stellar:pubnet" and raw_asset in TESTNET_TWINS:
        network, raw_asset = "stellar:testnet", TESTNET_TWINS[raw_asset]
        canonical_intent = canonical_intent.replace("stellar:pubnet", network)

    if raw_asset in known_assets:
        asset_str = f"{raw_asset} ({known_assets[raw_asset]})"
    elif raw_asset:
        asset_str = f"{raw_asset} (unknown-asset)"
    else:
        asset_str = ""

    canonical_payload = (
        f"chk={chk_str} | desc={description} | extra={extra_str} | "
        f"net={network} | scheme={scheme} | url={url} | "
        f"payto={pay_to} | amount={amount_str} | asset={asset_str}"
    )
    return canonical_intent, canonical_payload


def _iter_normalized_chunks(text: str, zero_width_codepoints: Sequence[int]) -> Iterable[Tuple[bool, str]]:
    """Split text into (is_zwsp, normalized_chunk) pairs without any sentinel collision."""
    zw_set = set(zero_width_codepoints)
    buf: List[str] = []
    for ch in text:
        if ord(ch) in zw_set:
            if buf:
                chunk = unicodedata.normalize("NFKC", "".join(buf)).lower()
                if chunk:
                    yield (False, chunk)
                buf.clear()
            yield (True, "")
        else:
            buf.append(ch)
    if buf:
        chunk = unicodedata.normalize("NFKC", "".join(buf)).lower()
        if chunk:
            yield (False, chunk)


def build_seed_vocab() -> Dict[str, int]:
    vocab: Dict[str, int] = dict(SPECIAL_TOKENS)
    for ch in ASCII_LETTERS:
        if ch not in vocab:
            vocab[ch] = len(vocab)
    for ch in ASCII_LETTERS:
        cont = f"##{ch}"
        if cont not in vocab:
            vocab[cont] = len(vocab)
    for ch in ASCII_DIGITS:
        if ch not in vocab:
            vocab[ch] = len(vocab)
    for ch in ASCII_PUNCTUATION:
        if ch not in vocab:
            vocab[ch] = len(vocab)
    return vocab


def train_wordpiece_vocab(
    texts: Iterable[str],
    vocab_size: int = 6144,
    min_pair_freq: int = 2,
    max_input_chars_per_word: int = 64,
    zero_width_codepoints: Sequence[int] = ZERO_WIDTH_CODEPOINTS,
) -> Dict[str, int]:
    """Train a WordPiece vocabulary strictly on training texts (zero val/test leakage)."""
    vocab = build_seed_vocab()
    word_freqs: Counter[str] = Counter()

    for text in texts:
        for is_zw, chunk in _iter_normalized_chunks(text, zero_width_codepoints):
            if is_zw:
                continue
            for tok in _PRETOKENIZE_PATTERN.findall(chunk):
                if len(tok) > 1 and len(tok) <= max_input_chars_per_word and tok.isascii() and tok.isalpha():
                    word_freqs[tok] += 1

    # Represent each unique word as a mutable list of WordPiece symbols
    splits: Dict[str, List[str]] = {
        word: [word[0]] + [f"##{c}" for c in word[1:]]
        for word in word_freqs
    }

    sym_freqs: Dict[str, int] = defaultdict(int)
    pair_freqs: Dict[Tuple[str, str], int] = defaultdict(int)
    pair_to_words: Dict[Tuple[str, str], set[str]] = defaultdict(set)

    for word, freq in word_freqs.items():
        syms = splits[word]
        for s in syms:
            sym_freqs[s] += freq
        for i in range(len(syms) - 1):
            pair = (syms[i], syms[i + 1])
            pair_freqs[pair] += freq
            pair_to_words[pair].add(word)

    while len(vocab) < vocab_size:
        best_pair: Optional[Tuple[str, str]] = None
        best_score: float = -1.0
        best_merged: str = ""
        best_freq: int = 0

        for pair, pfreq in list(pair_freqs.items()):
            if pfreq < min_pair_freq:
                continue
            a, b = pair
            denom = sym_freqs[a] * sym_freqs[b]
            if denom <= 0:
                continue
            score = pfreq / denom
            merged = a + (b[2:] if b.startswith("##") else b)
            if merged in vocab:
                continue
            if (
                score > best_score
                or (score == best_score and pfreq > best_freq)
                or (score == best_score and pfreq == best_freq and (best_pair is None or merged < best_merged))
            ):
                best_pair = pair
                best_score = score
                best_merged = merged
                best_freq = pfreq

        if best_pair is None:
            break

        vocab[best_merged] = len(vocab)
        a, b = best_pair
        affected_words = list(pair_to_words.get(best_pair, ()))
        for word in affected_words:
            freq = word_freqs[word]
            old_syms = splits[word]
            for s in old_syms:
                sym_freqs[s] -= freq
            for i in range(len(old_syms) - 1):
                p = (old_syms[i], old_syms[i + 1])
                pair_freqs[p] -= freq
                if pair_freqs[p] <= 0:
                    pair_freqs.pop(p, None)
                pair_to_words[p].discard(word)

            i = 0
            new_syms: List[str] = []
            while i < len(old_syms):
                if i < len(old_syms) - 1 and old_syms[i] == a and old_syms[i + 1] == b:
                    new_syms.append(best_merged)
                    i += 2
                else:
                    new_syms.append(old_syms[i])
                    i += 1
            splits[word] = new_syms

            for s in new_syms:
                sym_freqs[s] += freq
            for i in range(len(new_syms) - 1):
                p = (new_syms[i], new_syms[i + 1])
                pair_freqs[p] += freq
                pair_to_words[p].add(word)

    return vocab


class VetoGuardTokenizer:
    """Self-contained pure-JSON tokenizer matching TypeScript runtime 100% identically."""

    def __init__(self, vocab: Dict[str, int], config: Dict[str, Any]):
        self.vocab = vocab
        self.config = config
        self.max_length = int(config["max_length"])
        self.max_input_chars_per_word = int(config["max_input_chars_per_word"])
        self.intent_budget = int(config.get("intent_budget", 96))
        self.zw_codepoints = tuple(int(c) for c in config["zero_width_codepoints"])
        self.pretokenize_re = re.compile(config["pretokenize_regex"])

        special = config["special_token_ids"]
        self.pad_id = int(special[config["pad_token"]])
        self.unk_id = int(special[config["unk_token"]])
        self.cls_id = int(special[config["cls_token"]])
        self.sep_id = int(special[config["sep_token"]])
        self.zwsp_id = int(special[config["zwsp_token"]])
        self.non_ascii_id = int(special[config["non_ascii_token"]])

    @classmethod
    def from_artifacts(cls, artifacts_dir: Path | str) -> "VetoGuardTokenizer":
        art = Path(artifacts_dir)
        with (art / "vocab.json").open("r", encoding="utf-8") as f:
            vocab = json.load(f)
        with (art / "tokenizer_config.json").open("r", encoding="utf-8") as f:
            config = json.load(f)
        return cls(vocab=vocab, config=config)

    def save(self, artifacts_dir: Path | str) -> None:
        art = Path(artifacts_dir)
        art.mkdir(parents=True, exist_ok=True)
        with (art / "vocab.json").open("w", encoding="utf-8") as f:
            json.dump(self.vocab, f, ensure_ascii=False, indent=2)
        with (art / "tokenizer_config.json").open("w", encoding="utf-8") as f:
            json.dump(self.config, f, ensure_ascii=False, indent=2)

    def encode_segment(self, text: str) -> List[int]:
        ids: List[int] = []
        for is_zw, chunk in _iter_normalized_chunks(text, self.zw_codepoints):
            if is_zw:
                ids.append(self.zwsp_id)
                continue
            for tok in self.pretokenize_re.findall(chunk):
                if len(tok) == 1 and ord(tok) > 127:
                    ids.append(self.non_ascii_id)
                elif len(tok) > self.max_input_chars_per_word:
                    ids.append(self.unk_id)
                else:
                    start = 0
                    sub_tokens: List[int] = []
                    is_bad = False
                    while start < len(tok):
                        end = len(tok)
                        cur_id: Optional[int] = None
                        while start < end:
                            substr = tok[start:end]
                            if start > 0:
                                substr = "##" + substr
                            if substr in self.vocab:
                                cur_id = self.vocab[substr]
                                break
                            end -= 1
                        if cur_id is None:
                            is_bad = True
                            break
                        sub_tokens.append(cur_id)
                        start = end
                    if is_bad:
                        ids.append(self.unk_id)
                    else:
                        ids.extend(sub_tokens)
        return ids

    def encode_pair(
        self,
        intent: str,
        x402: Optional[Dict[str, Any]],
        pad_to_max_length: bool = True,
    ) -> Dict[str, List[int]]:
        canonical_intent, canonical_payload = canonicalize_pair(intent, x402, self.config)
        intent_ids = self.encode_segment(canonical_intent)
        payload_ids = self.encode_segment(canonical_payload)

        max_data = self.max_length - 3
        if len(intent_ids) + len(payload_ids) > max_data:
            if len(payload_ids) <= max_data - self.intent_budget:
                intent_ids = intent_ids[: max_data - len(payload_ids)]
            elif len(intent_ids) <= self.intent_budget:
                payload_ids = payload_ids[: max_data - len(intent_ids)]
            else:
                intent_ids = intent_ids[: self.intent_budget]
                payload_ids = payload_ids[: max_data - self.intent_budget]

        input_ids = [self.cls_id] + intent_ids + [self.sep_id] + payload_ids + [self.sep_id]
        token_type_ids = [0] * (1 + len(intent_ids) + 1) + [1] * (len(payload_ids) + 1)
        attention_mask = [1] * len(input_ids)

        if pad_to_max_length:
            pad_len = self.max_length - len(input_ids)
            if pad_len > 0:
                input_ids.extend([self.pad_id] * pad_len)
                token_type_ids.extend([0] * pad_len)
                attention_mask.extend([0] * pad_len)

        return {
            "input_ids": input_ids,
            "attention_mask": attention_mask,
            "token_type_ids": token_type_ids,
        }
