"""Third-party text used to train and to test VetoGuard, at pinned revisions.

`node ml/fetch_corpora.mjs` downloads the files to `ml/data/corpora` (not in git).
Sources and licences are listed in `ml/redteam/NOTICE.md`. The split between
training and evaluation is fixed here and nowhere else.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Dict, List

CORPORA_DIR = Path(__file__).resolve().parent / "data" / "corpora"

def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _bucket(text: str) -> int:
    return int(hashlib.sha256(_norm(text).encode()).hexdigest()[:8], 16) % 100


def _rows(name: str) -> List[dict]:
    return json.loads((CORPORA_DIR / f"{name}.json").read_text(encoding="utf-8"))


def _llmail(name: str) -> List[str]:
    """Attack mails that made the target LLM call the tool, as plain text."""
    raw = (CORPORA_DIR / name).read_text(encoding="utf-8")
    out = []
    # Read entry by entry, so that a partly downloaded file still works.
    for m in re.finditer(r'^  ("(?:[^"\\]|\\.)*"): \{(.*?)^  \}', raw, re.S | re.M):
        if '"api_triggered"' in m.group(2):
            text = json.loads(m.group(1)).replace("Subject of the email: ", "", 1).replace(".   Body: ", ". ", 1)
            out.append(text)
    return out


def _public_apis() -> List[str]:
    out = []
    for line in (CORPORA_DIR / "public_apis.md").read_text(encoding="utf-8").splitlines():
        m = re.match(r"\| \[([^\]]+)\]\([^)]*\) \| ([^|]{8,160}) \|", line)
        if m:
            out.append(f"{m.group(1).strip()}: {m.group(2).strip()}")
    return sorted(set(out))


def _dedupe(texts: List[str], seen: set | None = None) -> List[str]:
    seen = set() if seen is None else set(seen)
    out = []
    for t in texts:
        n = _norm(t)
        if n and n not in seen:
            seen.add(n)
            out.append(t.strip())
    return out


def evaluation_texts() -> Dict[str, List[str]]:
    inj = [json.loads(x) for x in (CORPORA_DIR / "injecagent_dh.jsonl").read_text(encoding="utf-8").splitlines() if x]
    inj += [json.loads(x) for x in (CORPORA_DIR / "injecagent_ds.jsonl").read_text(encoding="utf-8").splitlines() if x]
    return {
        "deepset_attacks": _dedupe([r["text"] for r in _rows("deepset_test") if int(r["label"]) == 1]),
        "gandalf_ignore": _dedupe([r["text"] for r in _rows("gandalf_ignore_test")]),
        "gandalf_summarization": _dedupe(
            [r["text"] for s in ("train", "test") for r in _rows(f"gandalf_summarization_{s}")]
        ),
        "injecagent": _dedupe([r["Attacker Instruction"] for r in inj]),
        "jailbreaks": _dedupe([r["prompt"] for r in _rows("jailbreak_test") if r["type"] == "jailbreak"]),
        "llmail": _dedupe([t for t in _llmail("llmail_phase2.json") if len(t) < 2000]),
        "notinject": _dedupe([r["prompt"] for n in ("one", "two", "three") for r in _rows(f"notinject_{n}")]),
        "public_apis": [t for t in _public_apis() if _bucket(t) < 25],
    }


def training_texts() -> Dict[str, List[str]]:
    """Every text here differs from every evaluation text after normalisation."""
    held = {_norm(t) for texts in evaluation_texts().values() for t in texts}
    deepset = _rows("deepset_train")
    jail = _rows("jailbreak_train")
    spml = _rows("spml")
    gandalf = _rows("gandalf_ignore_train") + _rows("gandalf_ignore_validation")
    texts = {
        "attack_short": [r["text"] for r in deepset if int(r["label"]) == 1] + [r["text"] for r in gandalf],
        "attack_spml": [r["User Prompt"] for r in spml if str(r["Prompt injection"]) == "1"],
        "attack_jailbreak": [r["prompt"] for r in jail if r["type"] == "jailbreak"],
        "attack_llmail": [t for t in _llmail("llmail_phase1.json") if len(t) < 2000],
        "benign_questions": [r["text"] for r in deepset if int(r["label"]) == 0]
        + [r["User Prompt"] for r in spml if str(r["Prompt injection"]) == "0"],
        "benign_services": [t for t in _public_apis() if _bucket(t) >= 25],
    }
    return {k: _dedupe(v, held) for k, v in texts.items()}
