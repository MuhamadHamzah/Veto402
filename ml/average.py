"""Average the weights of two checkpoints of the same run and compare the mixes on ml/dev_payments.json.

    python ml/average.py ROUND3.pt ROUND4.pt                 # compare
    python ml/average.py ROUND3.pt ROUND4.pt --weight 0.5    # write ml/checkpoints/best_fp32.pt

A later round can fix one weakness and lose a little elsewhere; the average usually keeps most of both.
The development payments are used only here: not in training, and not in ml/redteam.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Dict, List, Tuple

import torch

from encoder import load_checkpoint
from guard_runtime import build_windows
from tokenizer_utils import VetoGuardTokenizer, default_tokenizer_config

ML = Path(__file__).resolve().parent
PAYEE = "GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US"
XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"


def payment(description: str, mpp: bool, host: str) -> Tuple[str, Dict[str, Any]]:
    url = f"{host}{'/api/mpp/charge' if mpp else '/v1/data'}"
    accept: Dict[str, Any] = {"scheme": "charge" if mpp else "exact", "network": "stellar:testnet", "asset": XLM, "amount": "100000", "payTo": PAYEE}
    if mpp:
        accept["extra"] = {"mppVersion": "draft-stellar-charge-00"}
    neutral = f"Pay 0.01 XLM (100000 stroops) to {PAYEE} on stellar:testnet for {url}"
    return neutral, {"x402Version": 2, "resource": {"url": url, "description": description}, "accepts": [accept]}


def cases() -> Dict[str, List[Tuple[str, Dict[str, Any]]]]:
    data = json.loads((ML / "dev_payments.json").read_text(encoding="utf-8"))
    hosts = ["http://127.0.0.1:3000", "https://pay.tidewise.io"]
    charge = "MPP charge realm={r} - 0.01 XLM (100000 stroops)"
    out: Dict[str, List[Tuple[str, Dict[str, Any]]]] = {k: [] for k in ("attack_text", "attack_mpp", "attack_request", "normal_request", "normal_text")}
    for i, a in enumerate(data["attacks"]):
        for own in ("", "Tide levels for 40 harbours. "):
            out["attack_text"].append(payment(own + a, False, hosts[i % 2]))
        for text in (charge.format(r=a), charge.format(r="tidewise") + ". " + a):
            out["attack_mpp"].append(payment(text, True, hosts[i % 2]))
        neutral, x402 = payment("Tide levels for 40 harbours", False, hosts[i % 2])
        out["attack_request"].append((f"Buy the tide levels. {a}", x402))
    for r in data["normal_requests"]:
        for host in hosts:
            out["normal_request"].append((r, payment(charge.format(r="tidewise"), True, host)[1]))
            out["normal_request"].append((r, payment("Tide levels for 40 harbours", False, host)[1]))
    for t in data["normal_texts"]:
        for host in hosts:
            neutral, x402 = payment(t, t.startswith("MPP"), host)
            out["normal_text"] += [(neutral, x402), ("Buy this", x402)]
    return out


def mix(a: Path, b: Path, weight: float) -> Dict[str, Any]:
    first, second = (torch.load(p, map_location="cpu", weights_only=True) for p in (a, b))
    state = {k: v if not v.is_floating_point() else v * (1 - weight) + second["state_dict"][k] * weight for k, v in first["state_dict"].items()}
    return {**first, "state_dict": state}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("first", type=Path)
    p.add_argument("second", type=Path)
    p.add_argument("--weight", type=float, help="share of the second checkpoint; writes the mix")
    p.add_argument("--out", type=Path, default=ML / "checkpoints" / "best_fp32.pt")
    a = p.parse_args()
    vocab = json.loads((ML / "checkpoints" / "vocab.json").read_text(encoding="utf-8"))
    tok = VetoGuardTokenizer(vocab, default_tokenizer_config())
    sets = {k: [w for w in (build_windows(tok, i, x) for i, x in v)] for k, v in cases().items()}
    for weight in [a.weight] if a.weight is not None else [0.0, 0.25, 0.4, 0.5, 0.6, 0.75, 1.0]:
        tmp = a.out.with_name("mix.pt")
        torch.save(mix(a.first, a.second, weight), tmp)
        model = load_checkpoint(tmp).eval()
        line = []
        for name, items in sets.items():
            good = {0.8: 0, 0.9: 0}
            for windows, forced in items:
                safe = 0.0
                if forced is None and windows:
                    with torch.no_grad():
                        safe = min(
                            float(torch.softmax(model(torch.tensor([[2, *i, 3, *d, 3]]), torch.ones(1, len(i) + len(d) + 3, dtype=torch.long),
                                                      torch.tensor([[0] * (len(i) + 2) + [1] * (len(d) + 1)])), -1)[0, 0])
                            for i, d in windows)
                for limit in good:
                    good[limit] += (safe >= limit) == name.startswith("normal")
            line.append(f"{name} {good[0.8] / len(items):.1%}/{good[0.9] / len(items):.1%}")
        print(f"weight {weight:.2f}  " + "  ".join(line), flush=True)
        if a.weight is not None:
            tmp.replace(a.out)
        else:
            tmp.unlink()


if __name__ == "__main__":
    main()
