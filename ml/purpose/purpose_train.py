"""Fine-tune the purpose model, which decides whether an offer fits what the owner allows.

    node ml/fetch_corpora.mjs            # once: public API descriptions and the pretrained base
    python ml/purpose/purpose_train.py   # writes ml/checkpoints/purpose.pt

36 topics are kept out of training and choose the model and its threshold. Only `evaluate.py` reads the
held-out texts. The published model is the average of three trainings with different seeds.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys
import time
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F

ML = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML))
from data import VALIDATION, encode, make_close_pairs, make_exact_pairs, make_pairs, make_public_pairs, read_public_apis, read_topics  # noqa: E402
from encoder import CONFIG, VetoGuardEncoder, load_pretrained  # noqa: E402
from tokenizer_utils import VetoGuardTokenizer, default_tokenizer_config  # noqa: E402
from train import AdamW, batches, pick_device, tensors  # noqa: E402


def probabilities(model, records):
    """Probability that each record fits, in the order of `records`."""
    model.eval()
    device = next(model.parameters()).device
    order = sorted(range(len(records)), key=lambda i: len(records[i][0][0]) + len(records[i][0][1]))
    out = [0.0] * len(records)
    with torch.no_grad():
        for i in range(0, len(order), 128):
            idx = order[i : i + 128]
            *x, _ = tensors([records[j] for j in idx], device)
            for j, v in zip(idx, torch.softmax(model(*x), -1)[:, 1].cpu().tolist()):
                out[j] = v
    model.train()
    return out


def load(*paths: Path) -> VetoGuardEncoder:
    """A trained model, or the average of the weights of several."""
    first, *others = (torch.load(str(path), map_location="cpu", weights_only=True) for path in paths)
    CONFIG.update(first["config"])
    model = VetoGuardEncoder(int(first["vocab_size"]))
    model.out = nn.Linear(CONFIG["d_model"], 2)
    state = first["state_dict"]
    model.load_state_dict({k: (v + sum(o["state_dict"][k] for o in others)) / len(paths) for k, v in state.items()})
    return model.eval()


def use_size_of(base: Path) -> None:
    """Give the encoder the size of a BERT checkpoint."""
    c = json.loads((base / "config.json").read_text(encoding="utf-8"))
    CONFIG.update(d_model=c["hidden_size"], layers=c["num_hidden_layers"], heads=c["num_attention_heads"], d_ff=c["intermediate_size"])


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", type=Path, default=ML / "data" / "corpora" / "ms-marco-MiniLM-L6-v2")
    p.add_argument("--pairs", type=int, default=170_000)
    p.add_argument("--public-pairs", type=int, default=40_000, help="further pairs from ToolACE and ESCI")
    p.add_argument("--close-pairs", type=int, default=55_000, help="further pairs that are close, but mostly wrong")
    p.add_argument("--exact-pairs", type=int, default=50_000, help="further pairs from exact.txt and the sentences of real services")
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--all-topics", action="store_true", help="also train on the 36 validation topics")
    p.add_argument("--out", type=Path, default=ML / "checkpoints" / "purpose.pt")
    a = p.parse_args()
    random.seed(a.seed)
    torch.manual_seed(a.seed)

    topics = read_topics()
    real = read_public_apis()
    for t in topics.values():
        t.near &= set(topics)
    seen = {n: t for n, t in topics.items() if a.all_topics or n not in VALIDATION}
    unseen = {n: t for n, t in topics.items() if n in VALIDATION}
    real_seen = [r for r in real if a.all_topics or not VALIDATION & set(r[1])]
    real_unseen = [r for r in real if VALIDATION & set(r[1])]
    use_size_of(a.base)
    vocab, model = load_pretrained(a.base)
    model.out = nn.Linear(CONFIG["d_model"], 2)
    model.float()
    tok = VetoGuardTokenizer(vocab, default_tokenizer_config())
    pairs = make_pairs(seen, real_seen, a.pairs, a.seed) + make_public_pairs(a.public_pairs, a.seed)
    pairs += make_close_pairs(seen, a.close_pairs, a.seed)
    pairs += make_exact_pairs(a.exact_pairs, a.seed, set() if a.all_topics else VALIDATION)
    train = [(encode(tok, p, o), y) for p, o, y in pairs]
    val = [(encode(tok, p, o), y) for p, o, y in make_pairs(unseen, real_unseen, 3000, 99)]
    device = pick_device()
    print(f"{len(seen)} topics, {len(real_seen)} real descriptions, {len(train)} pairs, device {device}", flush=True)

    model.to(device).train()
    params = list(model.parameters())
    head = {id(q) for m in (model.head, model.out) for q in m.parameters()}
    body_opt = AdamW([q for q in params if id(q) not in head], 0.01)
    head_opt = AdamW([q for q in params if id(q) in head], 0.01)
    plan = batches(train, 32, random.Random(a.seed))
    warmup, t0, running = len(plan) // 12, time.time(), 0.7
    for step, batch in enumerate(plan, 1):
        data = tensors(batch, device)
        # Long texts go in halves, so that 4 GB of graphics memory are enough.
        parts = 2 if data[0].shape[1] > 96 else 1
        total = 0.0
        for *x, y in zip(*(t.chunk(parts) for t in data)):
            loss = F.cross_entropy(model(*x), y, label_smoothing=0.05) * len(y) / len(batch)
            loss.backward()
            total = total + loss.detach()
        with torch.no_grad():
            # `clip_grad_norm_` falls back to the CPU on DirectML.
            scale = torch.clamp(1.0 / (torch.sqrt(sum((q.grad * q.grad).sum() for q in params)) + 1e-6), max=1.0)
            for q in params:
                q.grad.mul_(scale)
        lr = a.lr * min(step / warmup, 0.5 * (1 + math.cos(math.pi * max(0, step - warmup) / (len(plan) - warmup))) + 0.01)
        body_opt.step(lr)
        head_opt.step(lr * 5)
        running = running * 0.98 + total * 0.02
        if step % 100 == 0 or step == len(plan):
            msg = f"step {step}/{len(plan)} loss {float(running):.3f} {time.time() - t0:.0f}s"
            if step % 500 == 0 or step == len(plan):
                s, y = probabilities(model, val), [r[1] for r in val]
                for cut in (0.5, 0.7, 0.8, 0.9):
                    fits = [v >= cut for v, k in zip(s, y) if k]
                    wrong = [v >= cut for v, k in zip(s, y) if not k]
                    msg += f"\n   new topics, cut {cut}: allows {sum(fits) / len(fits):.3f} of what fits, {sum(wrong) / len(wrong):.3f} of the rest"
            print(msg, flush=True)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    state = {k: v.cpu() for k, v in model.state_dict().items()}
    torch.save({"state_dict": state, "vocab_size": len(vocab), "config": CONFIG}, a.out)


if __name__ == "__main__":
    main()
