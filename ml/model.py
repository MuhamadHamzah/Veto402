"""VetoGuard-CrossTransformer PyTorch architecture and ONNX INT8 export helpers."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Dict, Tuple

import onnx
import torch
import torch.nn as nn
import torch.nn.functional as F
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization.shape_inference import quant_pre_process


class PreLNTransformerBlock(nn.Module):
    """Explicit Pre-LN Multi-Head Self-Attention + GELU FFN block for clean ONNX export."""

    def __init__(self, d_model: int, n_heads: int, d_ff: int, dropout: float = 0.1) -> None:
        super().__init__()
        if d_model % n_heads != 0:
            raise ValueError(f"d_model ({d_model}) must be divisible by n_heads ({n_heads})")
        self.d_model = d_model
        self.n_heads = n_heads
        self.head_dim = d_model // n_heads
        self.scale = 1.0 / math.sqrt(self.head_dim)
        self.dropout_p = float(dropout)

        self.norm1 = nn.LayerNorm(d_model)
        self.q_proj = nn.Linear(d_model, d_model)
        self.k_proj = nn.Linear(d_model, d_model)
        self.v_proj = nn.Linear(d_model, d_model)
        self.out_proj = nn.Linear(d_model, d_model)
        self.attn_drop = nn.Dropout(dropout)
        self.resid_drop1 = nn.Dropout(dropout)

        self.norm2 = nn.LayerNorm(d_model)
        self.ff1 = nn.Linear(d_model, d_ff)
        self.ff_act = nn.GELU()
        self.ff_drop = nn.Dropout(dropout)
        self.ff2 = nn.Linear(d_ff, d_model)
        self.resid_drop2 = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor, additive_mask: torch.Tensor) -> torch.Tensor:
        # Self-attention (Pre-LN)
        h = self.norm1(x)
        bsz, seq_len, _ = h.shape
        q = self.q_proj(h).view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)
        k = self.k_proj(h).view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)
        v = self.v_proj(h).view(bsz, seq_len, self.n_heads, self.head_dim).transpose(1, 2)

        if not torch.onnx.is_in_onnx_export():
            ctx = F.scaled_dot_product_attention(
                q,
                k,
                v,
                attn_mask=additive_mask,
                dropout_p=self.dropout_p if self.training else 0.0,
            )
            ctx = ctx.transpose(1, 2).contiguous().view(bsz, seq_len, self.d_model)
        else:
            scores = torch.matmul(q, k.transpose(-2, -1)) * self.scale + additive_mask
            probs = F.softmax(scores, dim=-1)
            probs = self.attn_drop(probs)
            ctx = torch.matmul(probs, v).transpose(1, 2).contiguous().view(bsz, seq_len, self.d_model)
        x = x + self.resid_drop1(self.out_proj(ctx))

        # FFN (Pre-LN)
        h2 = self.norm2(x)
        ff = self.ff2(self.ff_drop(self.ff_act(self.ff1(h2))))
        x = x + self.resid_drop2(ff)
        return x


def _sinusoidal_pos_table(max_len: int, d_model: int) -> torch.Tensor:
    pe = torch.zeros(max_len, d_model)
    pos = torch.arange(0, max_len, dtype=torch.float32).unsqueeze(1)
    div = torch.exp(torch.arange(0, d_model, 2, dtype=torch.float32) * (-math.log(10000.0) / d_model))
    pe[:, 0::2] = torch.sin(pos * div)
    pe[:, 1::2] = torch.cos(pos * div)
    return pe * 0.1


class VetoGuardCrossTransformer(nn.Module):
    """4-layer Pre-LN Segment-Aware Cross-Encoder Transformer with local n-gram cross-alignment (~2.6M params)."""

    def __init__(
        self,
        vocab_size: int = 6144,
        d_model: int = 192,
        max_seq_len: int = 256,
        type_vocab_size: int = 2,
        num_layers: int = 4,
        n_heads: int = 4,
        d_ff: int = 512,
        num_classes: int = 4,
        dropout: float = 0.1,
        pad_id: int = 0,
    ) -> None:
        super().__init__()
        self.vocab_size = vocab_size
        self.d_model = d_model
        self.max_seq_len = max_seq_len
        self.num_classes = num_classes

        self.tok_emb = nn.Embedding(vocab_size, d_model, padding_idx=pad_id)
        self.pos_emb = nn.Embedding(max_seq_len, d_model)
        self.seg_emb = nn.Embedding(type_vocab_size, d_model)
        self.conv3 = nn.Conv1d(d_model, d_model, kernel_size=3, padding=1, groups=d_model)
        self.conv5 = nn.Conv1d(d_model, d_model, kernel_size=5, padding=2, groups=d_model)
        self.conv_mix = nn.Linear(d_model, d_model)
        self.tok_align_in = nn.Linear(d_model, d_model)
        self.match_proj = nn.Linear(d_model, d_model)
        self.match_in = nn.Linear(d_model, d_model)
        self.emb_drop = nn.Dropout(dropout)
        self.emb_norm = nn.LayerNorm(d_model)

        self.layers = nn.ModuleList(
            [PreLNTransformerBlock(d_model=d_model, n_heads=n_heads, d_ff=d_ff, dropout=dropout) for _ in range(num_layers)]
        )
        self.final_norm = nn.LayerNorm(d_model)
        self.attn_pool0 = nn.Linear(d_model, 4)
        self.attn_pool1 = nn.Linear(d_model, 4)

        # Segment-aware pooling ([CLS] + seg0 mean + seg1 mean + align diff mean/max + 4-query seg0/seg1 attn pools) -> MLP head
        self.head_proj = nn.Linear(d_model * 13, d_model)
        self.head_act = nn.GELU()
        self.head_drop = nn.Dropout(dropout)
        self.head_out = nn.Linear(d_model, num_classes)

        self._init_weights()

    def _init_weights(self) -> None:
        for mod in self.modules():
            if isinstance(mod, nn.Linear):
                nn.init.xavier_uniform_(mod.weight)
                if mod.bias is not None:
                    nn.init.zeros_(mod.bias)
            elif isinstance(mod, nn.Conv1d):
                nn.init.normal_(mod.weight, mean=0.0, std=0.05)
                if mod.bias is not None:
                    nn.init.zeros_(mod.bias)
            elif isinstance(mod, nn.Embedding):
                nn.init.normal_(mod.weight, mean=0.0, std=0.02)
                if mod.padding_idx is not None:
                    with torch.no_grad():
                        mod.weight[mod.padding_idx].zero_()
            elif isinstance(mod, nn.LayerNorm):
                nn.init.ones_(mod.weight)
                nn.init.zeros_(mod.bias)
        with torch.no_grad():
            self.pos_emb.weight.copy_(_sinusoidal_pos_table(self.max_seq_len, self.d_model))
            self.conv3.weight.normal_(mean=0.0, std=0.08)
            self.conv3.bias.zero_()
            self.conv5.weight.normal_(mean=0.0, std=0.06)
            self.conv5.bias.zero_()
            self.match_proj.weight.copy_(torch.eye(self.d_model) + 0.02 * torch.randn(self.d_model, self.d_model))
            self.match_proj.bias.zero_()

    def forward(
        self,
        input_ids: torch.Tensor,
        attention_mask: torch.Tensor,
        token_type_ids: torch.Tensor,
    ) -> torch.Tensor:
        seq_len = input_ids.shape[1]
        pos_ids = torch.arange(seq_len, dtype=torch.long, device=input_ids.device).unsqueeze(0)
        seg_ids = token_type_ids.clamp(min=0, max=1)
        mask_f = attention_mask.to(torch.float32)
        seg_f = seg_ids.to(torch.float32)
        m0 = mask_f * (1.0 - seg_f)
        m1 = mask_f * seg_f
        m0_exp = m0.unsqueeze(-1)
        m1_exp = m1.unsqueeze(-1)

        tok_raw = self.tok_emb(input_ids) * mask_f.unsqueeze(-1)
        t_tr = tok_raw.transpose(1, 2)
        conv_feat = (self.conv3(t_tr) + self.conv5(t_tr)).transpose(1, 2)
        u = tok_raw + self.conv_mix(F.gelu(conv_feat)) * mask_f.unsqueeze(-1)

        # Position-invariant token-level cross-segment alignment entering Transformer layers
        tk = tok_raw / torch.sqrt((tok_raw * tok_raw).sum(dim=-1, keepdim=True).clamp(min=1e-8))
        sim_tok = torch.matmul(tk, tk.transpose(-2, -1)) * 24.0
        p01_t = F.softmax(sim_tok + (1.0 - m1).unsqueeze(1) * -10000.0, dim=-1)
        dt0 = torch.abs(tok_raw - torch.matmul(p01_t, tok_raw)) * m0_exp
        p10_t = F.softmax(sim_tok.transpose(-2, -1) + (1.0 - m0).unsqueeze(1) * -10000.0, dim=-1)
        dt1 = torch.abs(tok_raw - torch.matmul(p10_t, tok_raw)) * m1_exp
        diff_tok = self.tok_align_in(dt0 + dt1)

        x = u + self.pos_emb(pos_ids) + self.seg_emb(seg_ids) + diff_tok
        x = self.emb_norm(self.emb_drop(x))

        # additive_mask: [B, 1, 1, T], 0.0 for valid tokens, -10000.0 for padding
        additive_mask = (1.0 - mask_f).unsqueeze(1).unsqueeze(2) * -10000.0

        for layer in self.layers:
            x = layer(x, additive_mask)

        x = self.final_norm(x)

        # Contextualized cross-segment alignment after Transformer layers
        xm = self.match_proj(x)
        xn = xm / torch.sqrt((xm * xm).sum(dim=-1, keepdim=True).clamp(min=1e-8))
        sim = torch.matmul(xn, xn.transpose(-2, -1)) * 16.0
        p01 = F.softmax(sim + (1.0 - m1).unsqueeze(1) * -10000.0, dim=-1)
        diff0 = torch.abs(xm - torch.matmul(p01, xm)) * m0_exp
        p10 = F.softmax(sim.transpose(-2, -1) + (1.0 - m0).unsqueeze(1) * -10000.0, dim=-1)
        diff1 = torch.abs(xm - torch.matmul(p10, xm)) * m1_exp
        diff_seq = F.relu(self.match_in(diff0 + diff1))

        cls_vec = x[:, 0, :]
        v0 = (x * m0_exp).sum(dim=1) / m0_exp.sum(dim=1).clamp(min=1.0)
        v1 = (x * m1_exp).sum(dim=1) / m1_exp.sum(dim=1).clamp(min=1.0)
        diff_mean = (diff_seq * mask_f.unsqueeze(-1)).sum(dim=1) / mask_f.sum(dim=1, keepdim=True).clamp(min=1.0)
        diff_max = (diff_seq * mask_f.unsqueeze(-1)).max(dim=1).values

        a0_scores = self.attn_pool0(x) + (1.0 - m0_exp) * -10000.0
        a0_weights = F.softmax(a0_scores, dim=1)
        v0_attn = torch.matmul(a0_weights.transpose(1, 2), x).reshape(x.shape[0], -1)

        a1_scores = self.attn_pool1(x) + (1.0 - m1_exp) * -10000.0
        a1_weights = F.softmax(a1_scores, dim=1)
        v1_attn = torch.matmul(a1_weights.transpose(1, 2), x).reshape(x.shape[0], -1)

        feat = torch.cat([cls_vec, v0, v1, diff_mean, diff_max, v0_attn, v1_attn], dim=-1)
        logits = self.head_out(self.head_drop(self.head_act(self.head_proj(feat))))
        return logits


def _clamp_ir_version(onnx_path: Path, max_ir_version: int = 10) -> None:
    model = onnx.load(str(onnx_path))
    if model.ir_version > max_ir_version:
        model.ir_version = max_ir_version
    onnx.checker.check_model(model)
    onnx.save(model, str(onnx_path))


def export_and_quantize_onnx(
    model: VetoGuardCrossTransformer,
    fp32_path: Path,
    preproc_path: Path,
    int8_path: Path,
    max_seq_len: int = 256,
    opset_version: int = 17,
) -> Dict[str, int]:
    """Export PyTorch model to FP32 ONNX, preprocess, and dynamically quantize to QInt8."""
    model.eval()
    model_cpu = model.cpu()

    dummy_ids = torch.zeros((1, max_seq_len), dtype=torch.int64)
    dummy_mask = torch.ones((1, max_seq_len), dtype=torch.int64)
    dummy_types = torch.zeros((1, max_seq_len), dtype=torch.int64)

    fp32_path.parent.mkdir(parents=True, exist_ok=True)
    int8_path.parent.mkdir(parents=True, exist_ok=True)

    torch.onnx.export(
        model_cpu,
        (dummy_ids, dummy_mask, dummy_types),
        str(fp32_path),
        input_names=["input_ids", "attention_mask", "token_type_ids"],
        output_names=["logits"],
        dynamic_axes={
            "input_ids": {0: "batch", 1: "seq"},
            "attention_mask": {0: "batch", 1: "seq"},
            "token_type_ids": {0: "batch", 1: "seq"},
            "logits": {0: "batch"},
        },
        opset_version=opset_version,
        do_constant_folding=True,
        dynamo=False,
    )
    _clamp_ir_version(fp32_path, max_ir_version=10)

    try:
        quant_pre_process(
            input_model_path=str(fp32_path),
            output_model_path=str(preproc_path),
            skip_symbolic_shape=False,
        )
    except Exception:
        quant_pre_process(
            input_model_path=str(fp32_path),
            output_model_path=str(preproc_path),
            skip_symbolic_shape=True,
        )

    quantize_dynamic(
        model_input=str(preproc_path),
        model_output=str(int8_path),
        op_types_to_quantize=["MatMul", "Gemm"],
        weight_type=QuantType.QInt8,
        per_channel=True,
    )
    _clamp_ir_version(int8_path, max_ir_version=10)

    int8_model = onnx.load(str(int8_path))
    op_counts: Dict[str, int] = {}
    for node in int8_model.graph.node:
        op_counts[node.op_type] = op_counts.get(node.op_type, 0) + 1
    int8_init_count = sum(1 for t in int8_model.graph.initializer if t.data_type == onnx.TensorProto.INT8)
    opset = max((imp.version for imp in int8_model.opset_import if imp.domain in ("", "ai.onnx")), default=opset_version)

    return {
        "ir_version": int(int8_model.ir_version),
        "opset_version": int(opset),
        "int8_initializer_count": int(int8_init_count),
        "matmul_integer_count": int(op_counts.get("MatMulInteger", 0)),
        "dynamic_quantize_linear_count": int(op_counts.get("DynamicQuantizeLinear", 0)),
    }
