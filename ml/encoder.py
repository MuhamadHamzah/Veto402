"""VetoGuard encoder: a 6-layer BERT-type network that starts from pretrained weights."""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Dict, Tuple

import torch
import torch.nn as nn

from tokenizer_utils import SPECIAL_TOKENS

CONFIG = {"d_model": 256, "layers": 6, "heads": 8, "d_ff": 1024, "max_length": 256, "classes": 4}


class EncoderLayer(nn.Module):
    def __init__(self, d: int, heads: int, d_ff: int, dropout: float) -> None:
        super().__init__()
        self.heads = heads
        self.scale = 1.0 / math.sqrt(d // heads)
        self.query, self.key, self.value, self.attn_out = (nn.Linear(d, d) for _ in range(4))
        self.attn_norm = nn.LayerNorm(d, eps=1e-12)
        self.inter = nn.Linear(d, d_ff)
        self.out = nn.Linear(d_ff, d)
        self.out_norm = nn.LayerNorm(d, eps=1e-12)
        self.act = nn.GELU()
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        b, t, d = x.shape
        q, k, v = (f(x).view(b, t, self.heads, -1).transpose(1, 2) for f in (self.query, self.key, self.value))
        weights = self.drop(torch.softmax(torch.matmul(q, k.transpose(-1, -2)) * self.scale + mask, dim=-1))
        mixed = torch.matmul(weights, v).transpose(1, 2).reshape(b, t, d)
        x = self.attn_norm(x + self.drop(self.attn_out(mixed)))
        return self.out_norm(x + self.drop(self.out(self.act(self.inter(x)))))


class VetoGuardEncoder(nn.Module):
    def __init__(self, vocab_size: int, dropout: float = 0.1) -> None:
        super().__init__()
        d = CONFIG["d_model"]
        self.word = nn.Embedding(vocab_size, d)
        self.pos = nn.Embedding(CONFIG["max_length"], d)
        self.seg = nn.Embedding(2, d)
        self.norm = nn.LayerNorm(d, eps=1e-12)
        self.layers = nn.ModuleList(EncoderLayer(d, CONFIG["heads"], CONFIG["d_ff"], dropout) for _ in range(CONFIG["layers"]))
        self.head = nn.Linear(2 * d, d)
        self.out = nn.Linear(d, CONFIG["classes"])
        self.drop = nn.Dropout(dropout)

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor, token_type_ids: torch.Tensor) -> torch.Tensor:
        positions = torch.arange(input_ids.shape[1], device=input_ids.device).unsqueeze(0)
        x = self.drop(self.norm(self.word(input_ids) + self.pos(positions) + self.seg(token_type_ids)))
        keep = attention_mask.to(torch.float32)
        mask = (1.0 - keep).unsqueeze(1).unsqueeze(2) * -10000.0
        for layer in self.layers:
            x = layer(x, mask)
        mean = (x * keep.unsqueeze(-1)).sum(1) / keep.sum(1, keepdim=True)
        return self.out(self.drop(torch.tanh(self.head(torch.cat([x[:, 0], mean], dim=-1)))))


def load_pretrained(directory: Path) -> Tuple[Dict[str, int], VetoGuardEncoder]:
    """Build VetoGuard's vocabulary and encoder from a BERT checkpoint directory.

    Only tokens that the VetoGuard tokenizer can produce are kept: lowercase words and
    word pieces, single digits and ASCII punctuation.
    """
    tokens = (directory / "vocab.txt").read_text(encoding="utf-8").splitlines()
    source = {t: i for i, t in enumerate(tokens)}
    vocab = dict(SPECIAL_TOKENS)
    # [ZWSP] and [NONASCII] have no counterpart; they start as [UNK].
    rows = [source["[PAD]"], source["[UNK]"], source["[CLS]"], source["[SEP]"], source["[UNK]"], source["[UNK]"]]
    for token, i in source.items():
        if re.fullmatch(r"(##)?[a-z]+|[0-9]|[!-/:-@\[-`{-~]", token):
            vocab[token] = len(vocab)
            rows.append(i)
    state = torch.load(str(directory / "pytorch_model.bin"), map_location="cpu", weights_only=True)
    state = {re.sub(r"^bert\.", "", k): v for k, v in state.items()}
    names = {
        "word": state["embeddings.word_embeddings.weight"][rows],
        "pos": state["embeddings.position_embeddings.weight"][: CONFIG["max_length"]],
        "seg": state["embeddings.token_type_embeddings.weight"][:2],
    }
    new = {f"{k}.weight": v for k, v in names.items()}
    for kind in ("weight", "bias"):
        new[f"norm.{kind}"] = state[f"embeddings.LayerNorm.{kind}"]
        for n in range(CONFIG["layers"]):
            old = f"encoder.layer.{n}."
            for mine, theirs in {
                "query": "attention.self.query", "key": "attention.self.key", "value": "attention.self.value",
                "attn_out": "attention.output.dense", "attn_norm": "attention.output.LayerNorm",
                "inter": "intermediate.dense", "out": "output.dense", "out_norm": "output.LayerNorm",
            }.items():
                new[f"layers.{n}.{mine}.{kind}"] = state[f"{old}{theirs}.{kind}"]
    model = VetoGuardEncoder(len(vocab))
    missing, unexpected = model.load_state_dict(new, strict=False)
    assert not unexpected and all(m.startswith(("head.", "out.")) for m in missing), (missing, unexpected)
    return vocab, model


def load_checkpoint(path: Path) -> VetoGuardEncoder:
    ckpt = torch.load(str(path), map_location="cpu", weights_only=True)
    model = VetoGuardEncoder(int(ckpt["vocab_size"]))
    model.load_state_dict(ckpt["state_dict"])
    return model.eval()
