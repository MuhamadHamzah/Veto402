"""Fine-tune the VetoGuard encoder.

    node ml/fetch_corpora.mjs      # once: public corpora and the pretrained base model
    python ml/train.py             # writes ml/checkpoints/best_fp32.pt
    python ml/export.py            # writes ml/artifacts, parity vectors and benchmarks

Uses CUDA or DirectML when present. Model selection uses validation data only;
`ml/redteam/heldout.jsonl` is never read here.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Tuple

import torch
import torch.nn.functional as F

from corpora import CORPORA_DIR, training_texts
from encoder import VetoGuardEncoder, load_checkpoint, load_pretrained
from generate_dataset import generate_dataset
from legacy_generator import SplitCleanEpochGenerator
from tokenizer_utils import VetoGuardTokenizer, default_tokenizer_config
from training_data import Window, build_records

ML = Path(__file__).resolve().parent
Record = Tuple[Window, int]


def pick_device() -> torch.device:
    if torch.cuda.is_available():
        return torch.device("cuda")
    try:
        import torch_directml

        names = [torch_directml.device_name(i) for i in range(torch_directml.device_count())]
        best = next((i for i, n in enumerate(names) if "NVIDIA" in n), 0)
        return torch_directml.device(best)
    except ImportError:
        return torch.device("cpu")


def _jsonl(path: Path) -> List[Dict[str, Any]]:
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x]


def _make(args: Tuple[Dict[str, List[str]], Dict[str, int], int, int]) -> List[Record]:
    corpora, vocab, seed, count = args
    legacy = SplitCleanEpochGenerator(_jsonl(ML / "data" / "train.jsonl"))
    return build_records(corpora, legacy, VetoGuardTokenizer(vocab, default_tokenizer_config()), seed, count)


def batches(records: List[Record], size: int, rng: random.Random) -> List[List[Record]]:
    """Group records of similar length, then shuffle the groups."""
    order = sorted(records, key=lambda r: len(r[0][0]) + len(r[0][1]) + rng.randint(-12, 12))
    out = [order[i : i + size] for i in range(0, len(order), size)]
    rng.shuffle(out)
    return out


def tensors(batch: List[Record], device: torch.device) -> Tuple[torch.Tensor, ...]:
    longest = max(len(a) + len(b) + 3 for (a, b), _ in batch)
    size = min(256, (longest + 31) // 32 * 32)
    ids = torch.zeros((len(batch), size), dtype=torch.long)
    mask, types = torch.zeros_like(ids), torch.zeros_like(ids)
    for i, ((a, b), _) in enumerate(batch):
        row = [2, *a, 3, *b, 3]
        ids[i, : len(row)] = torch.tensor(row)
        mask[i, : len(row)] = 1
        types[i, len(a) + 2 : len(row)] = 1
    labels = torch.tensor([y for _, y in batch])
    return ids.to(device), mask.to(device), types.to(device), labels.to(device)


class AdamW:
    """Plain AdamW. The built-in one falls back to the CPU on DirectML."""

    def __init__(self, params: List[torch.nn.Parameter], decay: float) -> None:
        self.params, self.decay, self.t = params, decay, 0
        self.m = [torch.zeros_like(p) for p in params]
        self.v = [torch.zeros_like(p) for p in params]

    @torch.no_grad()
    def step(self, lr: float) -> None:
        self.t += 1
        c1, c2 = 1 - 0.9**self.t, 1 - 0.999**self.t
        for p, m, v in zip(self.params, self.m, self.v):
            if p.grad is None:
                continue
            m.mul_(0.9).add_(p.grad, alpha=0.1)
            v.mul_(0.999).add_(p.grad * p.grad, alpha=0.001)
            if p.dim() > 1:
                p.mul_(1 - lr * self.decay)
            p.sub_(lr * (m / c1) / ((v / c2).sqrt() + 1e-8))
            p.grad = None


def score(model: VetoGuardEncoder, records: List[Record], device: torch.device) -> Dict[str, float]:
    model.eval()
    blocked = attacks = passed = normal = exact = 0
    with torch.no_grad():
        for batch in batches(records, 64, random.Random(0)):
            *x, y = tensors(batch, device)
            probs = torch.softmax(model(*x), -1).cpu()
            y = y.cpu()
            allowed = (probs.argmax(-1) == 0) & (probs[:, 0] >= 0.8)
            exact += int((probs.argmax(-1) == y).sum())
            normal += int((y == 0).sum())
            attacks += int((y != 0).sum())
            passed += int((allowed & (y == 0)).sum())
            blocked += int((~allowed & (y != 0)).sum())
    model.train()
    return {"accuracy": exact / len(records), "blocked": blocked / max(attacks, 1), "allowed": passed / max(normal, 1)}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", type=Path, default=CORPORA_DIR / "xtremedistil-l6-h256-uncased")
    p.add_argument("--samples", type=int, default=64_000)
    p.add_argument("--batch-size", type=int, default=32)
    p.add_argument("--lr", type=float, default=8e-5)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--workers", type=int, default=4)
    p.add_argument("--resume", type=Path, help="continue from a checkpoint instead of the pretrained base")
    p.add_argument("--out", type=Path, default=ML / "checkpoints" / "best_fp32.pt")
    a = p.parse_args()
    random.seed(a.seed)
    torch.manual_seed(a.seed)
    if not (ML / "data" / "val.jsonl").exists():
        generate_dataset(ML / "data", seed=42)

    cache = CORPORA_DIR / "_train_cache.json"
    if not cache.exists():
        cache.write_text(json.dumps(training_texts()), encoding="utf-8")
    texts: Dict[str, List[str]] = json.loads(cache.read_text(encoding="utf-8"))
    rng = random.Random(a.seed)
    train_texts: Dict[str, List[str]] = {}
    val_texts: Dict[str, List[str]] = {}
    for k, v in texts.items():
        rng.shuffle(v)
        cut = max(20, len(v) // 20)
        val_texts[k], train_texts[k] = v[:cut], v[cut:]

    vocab, model = load_pretrained(a.base)
    if a.resume:
        model = load_checkpoint(a.resume)
    tok = VetoGuardTokenizer(vocab, default_tokenizer_config())
    t0 = time.time()
    jobs = [(train_texts, vocab, a.seed + 1 + i, a.samples // 16) for i in range(16)] + [(val_texts, vocab, 999, 4000)]
    with ProcessPoolExecutor(a.workers) as pool:
        *parts, val = pool.map(_make, jobs)
    train = [r for part in parts for r in part]
    old_val = []
    for r in _jsonl(ML / "data" / "val.jsonl"):
        enc = tok.encode_pair(r["intent"], r["x402"], pad_to_max_length=False)
        sep = enc["token_type_ids"].index(1)
        old_val.append(((enc["input_ids"][1 : sep - 1], enc["input_ids"][sep:-1]), int(r["label_id"])))
    device = pick_device()
    print(f"data: {len(train)} train, {len(val)}+{len(old_val)} validation, vocab {len(vocab)}, {time.time() - t0:.0f}s, device {device}", flush=True)

    model.to(device).train()
    params = list(model.parameters())
    head = {id(q) for m in (model.head, model.out) for q in m.parameters()}
    body_opt = AdamW([q for q in params if id(q) not in head], 0.01)
    head_opt = AdamW([q for q in params if id(q) in head], 0.01)
    plan = batches(train, a.batch_size, rng)
    warmup, best = max(1, len(plan) // 12), -1.0
    a.out.parent.mkdir(parents=True, exist_ok=True)
    t0, running = time.time(), None
    for step, batch in enumerate(plan, 1):
        *x, y = tensors(batch, device)
        loss = F.cross_entropy(model(*x), y)
        loss.backward()
        with torch.no_grad():
            norm = torch.sqrt(sum((q.grad * q.grad).sum() for q in params if q.grad is not None))
            scale = torch.clamp(1.0 / (norm + 1e-6), max=1.0)
            for q in params:
                if q.grad is not None:
                    q.grad.mul_(scale)
        lr = a.lr * min(step / warmup, 0.5 * (1 + math.cos(math.pi * max(0, step - warmup) / max(1, len(plan) - warmup))) + 0.01)
        body_opt.step(lr)
        head_opt.step(lr * 5)
        running = loss.detach() if running is None else running * 0.98 + loss.detach() * 0.02
        if step % 100 == 0:
            print(f"step {step}/{len(plan)} loss {float(running):.4f} {time.time() - t0:.0f}s", flush=True)
        if step % 500 == 0 or step == len(plan):
            new, old = score(model, val, device), score(model, old_val, device)
            value = min(new["blocked"], new["allowed"]) + new["accuracy"] + old["accuracy"]
            print("  validation", {k: round(v, 4) for k, v in new.items()}, "first dataset", {k: round(v, 4) for k, v in old.items()}, flush=True)
            if value > best:
                best = value
                torch.save({"state_dict": {k: v.cpu() for k, v in model.state_dict().items()}, "vocab_size": len(vocab), "max_length": 256}, a.out)
                (a.out.parent / "vocab.json").write_text(json.dumps(vocab, ensure_ascii=False, indent=0), encoding="utf-8")
                print("  saved", flush=True)


if __name__ == "__main__":
    main()
