"""ONNX export and INT8 quantization of the VetoGuard encoder."""

from __future__ import annotations

from pathlib import Path
from typing import Dict

import onnx
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from onnxruntime.quantization.shape_inference import quant_pre_process

from encoder import VetoGuardEncoder


def _clamp_ir_version(onnx_path: Path, max_ir_version: int = 10) -> None:
    model = onnx.load(str(onnx_path))
    if model.ir_version > max_ir_version:
        model.ir_version = max_ir_version
    onnx.checker.check_model(model)
    onnx.save(model, str(onnx_path))


def export_and_quantize_onnx(
    model: VetoGuardEncoder,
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
        op_types_to_quantize=["MatMul", "Gemm", "Gather"],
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
