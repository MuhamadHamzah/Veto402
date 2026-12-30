"""Turn the trained purpose model into the published one, and record what the SDK must compute.

    python ml/purpose/export.py [checkpoint.pt ...]   # several are averaged
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ML = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML))
sys.path.insert(0, str(ML / "purpose"))
from data import encode, heldout_pairs  # noqa: E402
from evaluate import onnx_scores  # noqa: E402
from model import export_and_quantize_onnx  # noqa: E402
from purpose_train import load  # noqa: E402
from tokenizer_utils import VetoGuardTokenizer  # noqa: E402


def main() -> None:
    checkpoints, int8 = ML / "checkpoints", ML / "artifacts" / "purpose_int8.onnx"
    model = load(*map(Path, sys.argv[1:]) if len(sys.argv) > 1 else [checkpoints / "purpose.pt"])
    print(export_and_quantize_onnx(model, checkpoints / "purpose.fp32.onnx", checkpoints / "purpose.preproc.onnx", int8))
    print(f"{int8.stat().st_size / 1e6:.1f} MB")

    tok = VetoGuardTokenizer.from_artifacts(ML / "artifacts")
    rng = random.Random(3)
    pairs = heldout_pairs()
    chosen = [p for kind in ("fits", "other goods", "nothing sold") for p in rng.sample([q for q in pairs if q[3] == kind], 8)]
    texts = [(p, *o.rsplit(" | ", 1)) for p, o, *_ in chosen]
    texts += [
        ("Weather data", "Hourly weather forecast. " * 60, "/v1/" + "forecast/" * 60),
        ("Weather data", "", "/api/weather?city=New York"),
        ("Wetterdaten für Zürich", "Météo à Zürich, 20 µg/m³", ""),
    ]
    scores = onnx_scores(int8, tok, [(p, f"{d} | {u}") for p, d, u in texts])
    vectors = []
    for (purpose, description, path), fit in zip(texts, scores):
        sentence, offer = encode(tok, purpose, f"{description} | {path}")
        vectors.append({"purpose": purpose, "description": description, "path": path, "sentence": sentence, "offer": offer, "fit": round(fit, 4)})
    (ML / "tests" / "purpose_vectors.json").write_text(json.dumps(vectors, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
