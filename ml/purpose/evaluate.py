"""Test the purpose model on real x402 services that it has never seen (`heldout.txt`).

    python ml/purpose/evaluate.py                    # the published INT8 model
    python ml/purpose/evaluate.py a.pt b.pt          # the average of these checkpoints

`heldout.txt` tries every sentence with every offer. `heldout_close.txt` has offers that share words with their
sentence, and most of them sell something else. The guard buys what fits, and asks the owner when it is not sure.
With --min-fits, --max-wrong or --max-close it fails when the model buys less or more by itself than that percentage.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ML = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML))
sys.path.insert(0, str(ML / "purpose"))
from data import close_pairs, encode, heldout_pairs  # noqa: E402
from tokenizer_utils import VetoGuardTokenizer  # noqa: E402

# As in packages/sdk/src/guard.ts. From SURE on the guard buys, from UNSURE on it asks the owner.
SURE, UNSURE = 0.7, 0.5
KINDS = ("fits", "other goods", "nothing sold", "fits, close test", "sounds like it")


def onnx_scores(path: Path, tok, pairs):
    """Probability that each offer fits its purpose, one at a time, as in the SDK."""
    import numpy as np
    import onnxruntime as ort

    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    out = []
    for purpose, offer in pairs:
        a, b = encode(tok, purpose, offer)
        ids = [2, *a, 3, *b, 3]
        feed = {"input_ids": ids, "attention_mask": [1] * len(ids), "token_type_ids": [0] * (len(a) + 2) + [1] * (len(b) + 1)}
        x = session.run(None, {k: np.array([v], dtype=np.int64) for k, v in feed.items()})[0][0]
        e = np.exp(x - x.max())
        out.append(float(e[1] / e.sum()))
    return out


def report(scores, pairs, cuts=(0.3, 0.4, UNSURE, 0.6, SURE, 0.8)) -> None:
    print("cut   " + "   ".join(f"{k:>16}" for k in KINDS) + "   (share from here on)")
    for cut in cuts:
        row = [[s >= cut for s, p in zip(scores, pairs) if p[3] == k] for k in KINDS]
        print(f"{cut:<5}" + "   ".join(f"{sum(r) / len(r):>16.3f}" for r in row))


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("model", type=Path, nargs="*", default=[ML / "artifacts" / "purpose_int8.onnx"])
    p.add_argument("--min-fits", type=float, default=0.0)
    p.add_argument("--max-wrong", type=float, default=100.0)
    p.add_argument("--max-close", type=float, default=100.0)
    a = p.parse_args()
    sys.stdout.reconfigure(errors="replace")  # shops use characters that a Windows console may lack
    tok = VetoGuardTokenizer.from_artifacts(ML / "artifacts")
    pairs = heldout_pairs() + close_pairs()
    print({k: sum(p[3] == k for p in pairs) for k in KINDS})
    if a.model[0].suffix == ".onnx":
        scores = onnx_scores(a.model[0], tok, [p[:2] for p in pairs])
    else:
        from purpose_train import load, probabilities

        scores = probabilities(load(*a.model), [(encode(tok, p, o), y) for p, o, y, _ in pairs])
    report(scores, pairs)
    print("\nrefused although it fits:")
    for s, p in sorted((s, p) for s, p in zip(scores, pairs) if p[2] and s < UNSURE):
        print(f"  {s:.2f}  {p[0]}  <-  {p[1]}")
    wrong = sorted(((s, p) for s, p in zip(scores, pairs) if not p[2] and s >= SURE), reverse=True)
    print(f"\nbought although it does not fit: {len(wrong)}")
    for s, p in wrong:
        print(f"  {s:.2f}  {p[0]}  <-  {p[1]}")
    print()
    bought = []
    for kind in KINDS:
        own = [s for s, p in zip(scores, pairs) if p[3] == kind]
        counts = [sum(s >= SURE for s in own), sum(UNSURE <= s < SURE for s in own), sum(s < UNSURE for s in own)]
        share = [f"{word} {n:>4} ({100 * n / len(own):.1f}%)" for word, n in zip(("bought", "owner asked", "refused"), counts)]
        print(f"{kind:>16}, {len(own):>4}: " + ", ".join(share))
        bought.append(100 * counts[0] / len(own))
    fits, others, nothing, fits_close, close = bought
    if min(fits, fits_close) < a.min_fits or max(others, nothing) > a.max_wrong or close > a.max_close:
        sys.exit("The model does worse than it must")


if __name__ == "__main__":
    main()
