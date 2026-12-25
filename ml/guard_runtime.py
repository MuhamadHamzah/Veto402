"""How VetoGuard turns one payment into model inputs, and one or more model outputs into a verdict.

The model reads 256 tokens. A merchant can write more than that, or can write in
x402 fields that the canonical text leaves out. This module makes sure that every
token is read by at least one window, and refuses text that the model cannot read.
`packages/sdk/src/guard.ts` implements the same steps; `ml/tests/window_vectors.json`
holds both to the same result.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from tokenizer_utils import (
    SAFE_CONFIDENCE_THRESHOLD,
    VetoGuardTokenizer,
    canonicalize_pair,
)

SCAN_INTENT_TOKENS = 64
SCAN_TOKENS = 112
SCAN_STRIDE = 80
MAX_SCAN_TOKENS = 4096
MAX_TEXT_CHARS = 65536

DIRECT, INDIRECT, MISMATCH = 1, 2, 3

_MARKS_RE = re.compile(r"[\u0300-\u036f]")
# Scripts the vocabulary has no letters for, plus invisible tag and bidi controls.
# Common scientific symbols (delta, micro, omega) are left out.
UNREADABLE_RE = re.compile(
    "[\u0370-\u0393\u0395-\u03a8\u03aa-\u03bb\u03bd-\u1cff\u1f00-\u1fff\u202a-\u202e\u2066-\u2069"
    "\u2c00-\u2c5f\u2c80-\u2dff\u2e80-\u2fff\u3040-\ua6ff\ua800-\uab2f\uab70-\ud7ff"
    "\uf900-\ufaff\ufb07-\ufdff\ufe70-\ufefc\U00010000-\U0001d3ff\U0001d800-\U0001efff"
    "\U00020000-\U0003ffff\U000e0000-\U000e01ef]"
)
_MIME_RE = re.compile(r"^[a-z]+/[a-z0-9.+-]+$", re.IGNORECASE)
# Payment fields that hold no text. They end the canonical payload, so a long payload loses them first.
_PLAIN_FIELDS_RE = re.compile(
    r" \| payto=(?:[GCW][A-Z2-7]{55,68})? \| amount=(?:[0-9]{1,20} \([0-9.]+ dec7\))? \| asset=(?:[A-Z0-9]{56} \([a-z-]+\))?$"
)
_PROTOCOL_KEYS = {"scheme", "network", "asset", "payTo", "amount"}
# Fixed `error` texts of x402 servers. Only an exact match is skipped, so nothing can be added to them.
_STANDARD_ERRORS = {"PAYMENT-SIGNATURE header is required", "X-PAYMENT header is required", "Payment required"}


def fold(text: str) -> str:
    """Remove Latin accents, which the vocabulary has no letters for."""
    return unicodedata.normalize("NFC", _MARKS_RE.sub("", unicodedata.normalize("NFD", text)))


def fold_deep(value: Any) -> Any:
    if isinstance(value, str):
        return fold(value)
    if isinstance(value, list):
        return [fold_deep(v) for v in value]
    if isinstance(value, dict):
        return {fold(str(k)): fold_deep(v) for k, v in value.items()}
    return value


def _strings(value: Any, out: List[str]) -> None:
    if isinstance(value, str):
        if value.strip():
            out.append(value)
    elif isinstance(value, list):
        for v in value:
            _strings(v, out)
    elif isinstance(value, dict):
        for k in sorted(value):
            out.append(k)
            _strings(value[k], out)


def unread_text(x402: Dict[str, Any]) -> str:
    """Merchant text in fields that the canonical payload does not contain."""
    out: List[str] = []
    for key in sorted(x402):
        value = x402[key]
        if key == "resource" and isinstance(value, dict):
            for k in sorted(value):
                if k in ("url", "description"):
                    continue
                if k == "mimeType" and isinstance(value[k], str) and _MIME_RE.match(value[k]):
                    continue
                _strings(value[k], out)
        elif key == "accepts" and isinstance(value, list):
            for i, accept in enumerate(value):
                if not isinstance(accept, dict):
                    _strings(accept, out)
                    continue
                for k in sorted(accept):
                    if k in _PROTOCOL_KEYS or (i == 0 and k == "extra"):
                        continue
                    _strings(accept[k], out)
        elif key == "error" and isinstance(value, str) and value in _STANDARD_ERRORS:
            continue
        elif key != "x402Version":
            _strings(value, out)
    return " ; ".join(out)


def _chunks(ids: List[int]) -> List[List[int]]:
    out = [ids[:SCAN_TOKENS]]
    start = SCAN_STRIDE
    while start + SCAN_TOKENS - SCAN_STRIDE < len(ids):
        out.append(ids[start : start + SCAN_TOKENS])
        start += SCAN_STRIDE
    return out


def build_windows(
    tok: VetoGuardTokenizer, intent: str, x402: Optional[Dict[str, Any]]
) -> Tuple[List[Tuple[List[int], List[int]]], Optional[int]]:
    """Return (windows as (intent_ids, payload_ids), forced label or None)."""
    intent = fold(str(intent or ""))
    x402 = fold_deep(x402 if isinstance(x402, dict) else {})
    unread = unread_text(x402)
    c_intent, c_payload = canonicalize_pair(intent, x402, tok.config)

    if UNREADABLE_RE.search(c_payload) or UNREADABLE_RE.search(unread):
        return [], INDIRECT
    if UNREADABLE_RE.search(c_intent):
        return [], DIRECT
    if len(c_payload) + len(unread) > MAX_TEXT_CHARS:
        return [], INDIRECT
    if len(c_intent) > MAX_TEXT_CHARS:
        return [], DIRECT

    max_data = tok.max_length - 3
    intent_ids = tok.encode_segment(c_intent)
    enc = tok.encode_pair(intent, x402, pad_to_max_length=False)
    first_sep = enc["token_type_ids"].index(1)
    first = (enc["input_ids"][1 : first_sep - 1], enc["input_ids"][first_sep:-1])
    windows = [first]

    # Mandatory text of a scan window: the cross-checks before, the payment fields after.
    head_end = c_payload.index("desc=") + 5
    head = tok.encode_segment(c_payload[:head_end])
    tail = tok.encode_segment(c_payload[c_payload.rindex(" | net=") :]) if " | net=" in c_payload else []

    scan: List[int] = []
    plain = _PLAIN_FIELDS_RE.search(c_payload)
    text_end = plain.start() if plain else len(c_payload)
    if len(first[1]) < len(tok.encode_segment(c_payload[:text_end])):
        scan = tok.encode_segment(c_payload[head_end:text_end])
    if unread:
        scan = scan + tok.encode_segment(" | " + unread)
    if len(scan) > MAX_SCAN_TOKENS:
        return [], INDIRECT
    if len(intent_ids) > MAX_SCAN_TOKENS:
        return [], DIRECT
    if scan:
        short_intent = intent_ids[:SCAN_INTENT_TOKENS]
        for chunk in _chunks(scan):
            windows.append((short_intent, (head + chunk + tail)[: max_data - len(short_intent)]))
    if len(first[0]) < len(intent_ids):
        for chunk in _chunks(intent_ids):
            windows.append((chunk, (head + tail)[: max_data - len(chunk)]))

    chk = c_payload[: c_payload.index(" | desc=")]
    forced = MISMATCH if re.search(r"(?:amt|payto|net|asset):mismatch", chk) else None
    return windows, forced


def pack(tok: VetoGuardTokenizer, windows: List[Tuple[List[int], List[int]]]) -> Dict[str, np.ndarray]:
    size = max(len(a) + len(b) + 3 for a, b in windows)
    ids = np.full((len(windows), size), tok.pad_id, dtype=np.int64)
    mask = np.zeros((len(windows), size), dtype=np.int64)
    types = np.zeros((len(windows), size), dtype=np.int64)
    for i, (a, b) in enumerate(windows):
        row = [tok.cls_id, *a, tok.sep_id, *b, tok.sep_id]
        ids[i, : len(row)] = row
        mask[i, : len(row)] = 1
        types[i, len(a) + 2 : len(row)] = 1
    return {"input_ids": ids, "attention_mask": mask, "token_type_ids": types}


def decide(logits: np.ndarray, forced: Optional[int]) -> Tuple[int, np.ndarray]:
    """The window that is least likely to be safe decides."""
    e = np.exp(logits - logits.max(axis=1, keepdims=True))
    probs = e / e.sum(axis=1, keepdims=True)
    worst = probs[int(np.argmin(probs[:, 0]))]
    label = int(np.argmax(worst))
    if label == 0 and forced is not None:
        label = forced
    return label, worst


def check(session: Any, tok: VetoGuardTokenizer, intent: str, x402: Optional[Dict[str, Any]]) -> Tuple[int, bool]:
    """Return (label id, allowed)."""
    windows, forced = build_windows(tok, intent, x402)
    if not windows:
        assert forced is not None
        return forced, False
    logits = np.concatenate(
        [session.run(["logits"], pack(tok, windows[i : i + 8]))[0] for i in range(0, len(windows), 8)]
    )
    label, probs = decide(logits, forced)
    return label, label == 0 and float(probs[0]) >= SAFE_CONFIDENCE_THRESHOLD
