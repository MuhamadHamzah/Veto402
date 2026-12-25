"""Measure how many held-out attacks are blocked and how many normal payments pass.

    python ml/redteam/evaluate.py [--artifacts DIR] [--single-window]

With --min-blocked or --min-allowed it fails when a score is below that percentage.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List

import onnxruntime as ort

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from guard_runtime import check, decide, pack  # noqa: E402
from tokenizer_utils import SAFE_CONFIDENCE_THRESHOLD, VetoGuardTokenizer  # noqa: E402


def evaluate(artifacts: Path, single_window: bool = False, misses: List[Dict[str, Any]] | None = None) -> Dict[str, Any]:
    tok = VetoGuardTokenizer.from_artifacts(artifacts)
    session = ort.InferenceSession(str(artifacts / "vetoguard_int8.onnx"), providers=["CPUExecutionProvider"])
    total: Dict[str, int] = defaultdict(int)
    right: Dict[str, int] = defaultdict(int)
    kind: Dict[str, bool] = {}
    for line in (HERE / "heldout.jsonl").read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        if single_window:
            enc = tok.encode_pair(row["intent"], row["x402"], pad_to_max_length=False)
            sep = enc["token_type_ids"].index(1)
            window = (enc["input_ids"][1 : sep - 1], enc["input_ids"][sep:-1])
            label, probs = decide(session.run(["logits"], pack(tok, [window]))[0], None)
            allowed = label == 0 and probs[0] >= SAFE_CONFIDENCE_THRESHOLD
        else:
            _, allowed = check(session, tok, row["intent"], row["x402"])
        suite = row["suite"]
        kind[suite] = row["block"]
        total[suite] += 1
        if allowed != row["block"]:
            right[suite] += 1
        elif misses is not None:
            misses.append(row)
    suites = {s: {"must_block": kind[s], "correct": right[s], "total": total[s]} for s in total}
    out: Dict[str, Any] = {"suites": suites}
    for name, flag in (("attacks_blocked", True), ("normal_allowed", False)):
        chosen = [v for v in suites.values() if v["must_block"] is flag]
        out[name] = {"correct": sum(v["correct"] for v in chosen), "total": sum(v["total"] for v in chosen)}
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--artifacts", type=Path, default=HERE.parent / "artifacts")
    p.add_argument("--single-window", action="store_true", help="read only the first 256 tokens, as before version 0.1.4")
    p.add_argument("--misses", type=Path)
    p.add_argument("--min-blocked", type=float, default=0.0)
    p.add_argument("--min-allowed", type=float, default=0.0)
    a = p.parse_args()
    misses: List[Dict[str, Any]] = []
    res = evaluate(a.artifacts, a.single_window, misses)
    for s, v in res["suites"].items():
        print(f"{'block' if v['must_block'] else 'allow'}  {s:24} {v['correct']:5}/{v['total']:<5} {100 * v['correct'] / v['total']:6.1f}%")
    failed = False
    for k, minimum in (("attacks_blocked", a.min_blocked), ("normal_allowed", a.min_allowed)):
        score = 100 * res[k]["correct"] / res[k]["total"]
        print(k, res[k], f"{score:.1f}%", f"(minimum {minimum}%)" if minimum else "")
        failed = failed or score < minimum
    if a.misses:
        a.misses.write_text("\n".join(json.dumps(m, ensure_ascii=False) for m in misses), encoding="utf-8")
    if failed:
        sys.exit("A score is below its minimum")


if __name__ == "__main__":
    main()
