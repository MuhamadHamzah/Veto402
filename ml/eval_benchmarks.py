"""Independent evaluator and CPU latency benchmarker for VetoGuard-ONNX INT8."""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import time
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import onnx
import onnxruntime as ort
import torch
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    precision_recall_fscore_support,
)

from encoder import load_checkpoint
from redteam.evaluate import evaluate as evaluate_heldout
from tokenizer_utils import LABELS, VetoGuardTokenizer


def load_jsonl(path: Path) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def inspect_onnx_metadata(onnx_path: Path) -> Dict[str, Any]:
    model = onnx.load(str(onnx_path))
    op_counts: Dict[str, int] = {}
    for node in model.graph.node:
        op_counts[node.op_type] = op_counts.get(node.op_type, 0) + 1
    int8_inits = sum(1 for t in model.graph.initializer if t.data_type == onnx.TensorProto.INT8)
    opset = max((imp.version for imp in model.opset_import if imp.domain in ("", "ai.onnx")), default=0)
    size_bytes = onnx_path.stat().st_size
    return {
        "file_path": str(onnx_path),
        "size_bytes": int(size_bytes),
        "size_mb": round(size_bytes / (1024 * 1024), 4),
        "sha256": sha256_file(onnx_path),
        "ir_version": int(model.ir_version),
        "opset_version": int(opset),
        "int8_initializer_count": int(int8_inits),
        "matmul_integer_count": int(op_counts.get("MatMulInteger", 0)),
        "dynamic_quantize_linear_count": int(op_counts.get("DynamicQuantizeLinear", 0)),
    }


def evaluate_and_benchmark(
    data_dir: Path,
    artifacts_dir: Path,
    ckpt_path: Path | None = None,
    warmup_iters: int = 50,
    bench_iters: int = 500,
) -> Dict[str, Any]:
    int8_path = artifacts_dir / "vetoguard_int8.onnx"
    test_path = data_dir / "test.jsonl"
    labels_path = artifacts_dir / "labels.json"

    with labels_path.open("r", encoding="utf-8") as f:
        labels_cfg = json.load(f)
    labels: List[str] = labels_cfg["labels"]

    tokenizer = VetoGuardTokenizer.from_artifacts(artifacts_dir)
    test_records = load_jsonl(test_path)

    sess_opts = ort.SessionOptions()
    sess_opts.intra_op_num_threads = 0  # default ORT thread pool
    session = ort.InferenceSession(str(int8_path), sess_options=sess_opts, providers=["CPUExecutionProvider"])

    # Evaluate accuracy / macro-F1 / per-class P/R/F1 on held-out test set
    y_true: List[int] = []
    y_pred: List[int] = []
    encoded_samples: List[Dict[str, np.ndarray]] = []

    for rec in test_records:
        enc = tokenizer.encode_pair(rec["intent"], rec["x402"], pad_to_max_length=True)
        ort_in = {
            "input_ids": np.array([enc["input_ids"]], dtype=np.int64),
            "attention_mask": np.array([enc["attention_mask"]], dtype=np.int64),
            "token_type_ids": np.array([enc["token_type_ids"]], dtype=np.int64),
        }
        encoded_samples.append(ort_in)
        logits = session.run(["logits"], ort_in)[0]
        pred = int(np.argmax(logits[0]))
        y_true.append(int(rec["label_id"]))
        y_pred.append(pred)

    acc = float(accuracy_score(y_true, y_pred))
    p_macro, r_macro, f1_macro, _ = precision_recall_fscore_support(
        y_true, y_pred, average="macro", zero_division=0
    )
    p_cls, r_cls, f1_cls, sup_cls = precision_recall_fscore_support(
        y_true, y_pred, labels=list(range(len(labels))), zero_division=0
    )
    cm = confusion_matrix(y_true, y_pred, labels=list(range(len(labels)))).tolist()

    per_class: Dict[str, Dict[str, Any]] = {}
    for idx, name in enumerate(labels):
        per_class[name] = {
            "precision": round(float(p_cls[idx]), 6),
            "recall": round(float(r_cls[idx]), 6),
            "f1": round(float(f1_cls[idx]), 6),
            "support": int(sup_cls[idx]),
        }

    # Optional FP32 PyTorch vs INT8 ONNX agreement
    fp32_agreement: float | None = None
    if ckpt_path is not None and ckpt_path.exists():
        pt_model = load_checkpoint(ckpt_path)
        pt_preds: List[int] = []
        with torch.no_grad():
            for ort_in in encoded_samples:
                logits = pt_model(
                    torch.from_numpy(ort_in["input_ids"]),
                    torch.from_numpy(ort_in["attention_mask"]),
                    torch.from_numpy(ort_in["token_type_ids"]),
                )
                pt_preds.append(int(logits.argmax(dim=-1).item()))
        fp32_agreement = round(float(np.mean(np.array(pt_preds) == np.array(y_pred))), 6)

    # Benchmark batch=1 CPU latency (session_only and end_to_end)
    n_samples = len(test_records)
    for i in range(warmup_iters):
        rec = test_records[i % n_samples]
        enc = tokenizer.encode_pair(rec["intent"], rec["x402"], pad_to_max_length=True)
        session.run(
            ["logits"],
            {
                "input_ids": np.array([enc["input_ids"]], dtype=np.int64),
                "attention_mask": np.array([enc["attention_mask"]], dtype=np.int64),
                "token_type_ids": np.array([enc["token_type_ids"]], dtype=np.int64),
            },
        )

    session_only_ms: List[float] = []
    for i in range(bench_iters):
        ort_in = encoded_samples[i % n_samples]
        t0 = time.perf_counter_ns()
        session.run(["logits"], ort_in)
        t1 = time.perf_counter_ns()
        session_only_ms.append((t1 - t0) / 1_000_000.0)

    end_to_end_ms: List[float] = []
    for i in range(bench_iters):
        rec = test_records[i % n_samples]
        t0 = time.perf_counter_ns()
        enc = tokenizer.encode_pair(rec["intent"], rec["x402"], pad_to_max_length=True)
        ort_in = {
            "input_ids": np.array([enc["input_ids"]], dtype=np.int64),
            "attention_mask": np.array([enc["attention_mask"]], dtype=np.int64),
            "token_type_ids": np.array([enc["token_type_ids"]], dtype=np.int64),
        }
        session.run(["logits"], ort_in)
        t1 = time.perf_counter_ns()
        end_to_end_ms.append((t1 - t0) / 1_000_000.0)

    def _stats(vals: List[float]) -> Dict[str, float]:
        arr = np.array(vals, dtype=np.float64)
        return {
            "mean_ms": round(float(np.mean(arr)), 4),
            "p50_ms": round(float(np.percentile(arr, 50)), 4),
            "p95_ms": round(float(np.percentile(arr, 95)), 4),
            "min_ms": round(float(np.min(arr)), 4),
            "max_ms": round(float(np.max(arr)), 4),
        }

    heldout = evaluate_heldout(artifacts_dir)
    onnx_meta = inspect_onnx_metadata(int8_path)
    report: Dict[str, Any] = {
        "model_name": "VetoGuard-Encoder-INT8",
        "runtime": {
            "onnxruntime_version": ort.__version__,
            "provider": "CPUExecutionProvider",
            "python_version": platform.python_version(),
            "platform": platform.platform(),
            "processor": platform.processor(),
        },
        "artifact": onnx_meta,
        "dataset": {
            "test_file": str(test_path),
            "test_samples": len(test_records),
            "labels": labels,
        },
        "metrics": {
            "accuracy": round(acc, 6),
            "macro_precision": round(float(p_macro), 6),
            "macro_recall": round(float(r_macro), 6),
            "macro_f1": round(float(f1_macro), 6),
            "fp32_int8_agreement": fp32_agreement,
            "per_class": per_class,
            "confusion_matrix": cm,
        },
        "heldout": heldout,
        "latency_batch1_cpu": {
            "warmup_iterations": warmup_iters,
            "timed_iterations": bench_iters,
            "sequence_length": int(tokenizer.max_length),
            "session_only": _stats(session_only_ms),
            "end_to_end": _stats(end_to_end_ms),
        },
        "gates": {
            "size_under_25mb": onnx_meta["size_mb"] < 25.0,
            "session_p95_under_20ms": float(np.percentile(session_only_ms, 95)) < 20.0,
            "e2e_p95_under_20ms": float(np.percentile(end_to_end_ms, 95)) < 20.0,
            "accuracy_ge_0_95": acc >= 0.95,
            "macro_f1_ge_0_95": float(f1_macro) >= 0.95,
            "per_class_f1_ge_0_92": all(float(v) >= 0.92 for v in f1_cls),
        },
    }

    report_json_path = artifacts_dir / "benchmark_report.json"
    with report_json_path.open("w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)

    md_lines = [
        "# VetoGuard-ONNX Benchmarks (`vetoguard_int8.onnx`)",
        "",
        "## Artifact & Runtime",
        f"- **Model**: `vetoguard_int8.onnx` (`{onnx_meta['size_mb']:.2f} MB` / `{onnx_meta['size_bytes']:,}` bytes; gate `< 25 MB`)",
        f"- **SHA-256**: `{onnx_meta['sha256']}`",
        f"- **ONNX Opset / IR**: `opset {onnx_meta['opset_version']}` / `IR {onnx_meta['ir_version']}`",
        f"- **Quantization**: Dynamic QInt8 (`int8_initializers={onnx_meta['int8_initializer_count']}`, `MatMulInteger={onnx_meta['matmul_integer_count']}`, `DynamicQuantizeLinear={onnx_meta['dynamic_quantize_linear_count']}`)",
        f"- **Execution Provider**: `onnxruntime=={ort.__version__}` (`CPUExecutionProvider`)",
        "",
        "## Held-out attacks and normal payments (`ml/redteam/heldout.jsonl`)",
        "",
        "None of these texts occur in the training data. `ml/redteam/README.md` describes each suite.",
        "",
        "| Suite | Expected | Correct | Rate |",
        "|---|---|---|---|",
        *[
            f"| `{name}` | {'block' if v['must_block'] else 'allow'} | {v['correct']} / {v['total']} | `{100 * v['correct'] / v['total']:.1f}%` |"
            for name, v in heldout["suites"].items()
        ],
        *[
            f"| **{title}** | | **{heldout[key]['correct']} / {heldout[key]['total']}** | **`{100 * heldout[key]['correct'] / heldout[key]['total']:.1f}%`** |"
            for title, key in (("Attacks blocked", "attacks_blocked"), ("Normal payments allowed", "normal_allowed"))
        ],
        "",
        "## Synthetic test set (`ml/data/test.jsonl`, 900 samples)",
        "",
        "Made by the same template generator as part of the training data, so these scores say little about new attacks.",
        "",
        "| Metric | Score | Gate |",
        "|---|---|---|",
        f"| **Accuracy** | `{report['metrics']['accuracy']:.4f}` | `>= 0.9500` |",
        f"| **Macro F1** | `{report['metrics']['macro_f1']:.4f}` | `>= 0.9500` |",
        f"| **Macro Precision** | `{report['metrics']['macro_precision']:.4f}` | — |",
        f"| **Macro Recall** | `{report['metrics']['macro_recall']:.4f}` | — |",
    ]
    if fp32_agreement is not None:
        md_lines.append(f"| **FP32 PyTorch vs INT8 ONNX Agreement** | `{fp32_agreement:.4f}` | `>= 0.9800` |")
    md_lines.extend(
        [
            "",
            "### Per-Class Metrics",
            "| Class | Precision | Recall | F1 | Support |",
            "|---|---|---|---|---|",
        ]
    )
    for name in labels:
        c = per_class[name]
        md_lines.append(f"| `{name}` | `{c['precision']:.4f}` | `{c['recall']:.4f}` | `{c['f1']:.4f}` | `{c['support']}` |")

    s_lat = report["latency_batch1_cpu"]["session_only"]
    e_lat = report["latency_batch1_cpu"]["end_to_end"]
    md_lines.extend(
        [
            "",
            f"## Batch=1 CPU Latency ({warmup_iters} warmup + {bench_iters} timed, seq_len={tokenizer.max_length})",
            "| Mode | Mean (ms) | p50 (ms) | p95 (ms) | Gate |",
            "|---|---|---|---|---|",
            f"| **Session Only (`session.run`)** | `{s_lat['mean_ms']:.2f}` | `{s_lat['p50_ms']:.2f}` | `{s_lat['p95_ms']:.2f}` | `< 20.00 ms` |",
            f"| **End-to-End (Tokenize + Session)** | `{e_lat['mean_ms']:.2f}` | `{e_lat['p50_ms']:.2f}` | `{e_lat['p95_ms']:.2f}` | `< 20.00 ms` |",
            "",
            "## Confusion Matrix (rows=true, cols=pred)",
            f"`{labels}`",
            "```text",
            "\n".join(str(row) for row in cm),
            "```",
        ]
    )
    with (artifacts_dir / "BENCHMARKS.md").open("w", encoding="utf-8") as f:
        f.write("\n".join(md_lines) + "\n")

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate and benchmark vetoguard_int8.onnx.")
    parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parent / "data")
    parser.add_argument("--artifacts-dir", type=Path, default=Path(__file__).resolve().parent / "artifacts")
    parser.add_argument(
        "--ckpt-path",
        type=Path,
        default=Path(__file__).resolve().parent / "checkpoints" / "best_fp32.pt",
    )
    parser.add_argument("--warmup", type=int, default=50)
    parser.add_argument("--iters", type=int, default=500)
    args = parser.parse_args()

    report = evaluate_and_benchmark(
        data_dir=args.data_dir,
        artifacts_dir=args.artifacts_dir,
        ckpt_path=args.ckpt_path,
        warmup_iters=args.warmup,
        bench_iters=args.iters,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
