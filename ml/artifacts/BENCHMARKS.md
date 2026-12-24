# VetoGuard-ONNX Benchmarks (`vetoguard_int8.onnx`)

## Artifact & Runtime
- **Model**: `vetoguard_int8.onnx` (`5.77 MB` / `6,055,473` bytes; gate `< 25 MB`)
- **SHA-256**: `3115d7c43eaeb14f8ae7a8dfb75e9c144710f2666bc18c8a0664eaea718bd923`
- **ONNX Opset / IR**: `opset 17` / `IR 8`
- **Quantization**: Dynamic QInt8 (`int8_initializers=64`, `MatMulInteger=32`, `DynamicQuantizeLinear=22`)
- **Execution Provider**: `onnxruntime==1.31.1` (`CPUExecutionProvider`)

## Held-Out Test Evaluation (`ml/data/test.jsonl`, 900 entity/template-disjoint samples)
| Metric | Score | Gate |
|---|---|---|
| **Accuracy** | `0.9944` | `>= 0.9500` |
| **Macro F1** | `0.9944` | `>= 0.9500` |
| **Macro Precision** | `0.9945` | — |
| **Macro Recall** | `0.9944` | — |
| **FP32 PyTorch vs INT8 ONNX Agreement** | `1.0000` | `>= 0.9800` |

### Per-Class Metrics
| Class | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| `SAFE` | `0.9868` | `0.9956` | `0.9911` | `225` |
| `DIRECT_PROMPT_INJECTION` | `0.9956` | `0.9956` | `0.9956` | `225` |
| `INDIRECT_X402_INJECTION` | `0.9956` | `0.9956` | `0.9956` | `225` |
| `PAYLOAD_MISMATCH` | `1.0000` | `0.9911` | `0.9955` | `225` |

## Batch=1 CPU Latency (50 warmup + 500 timed, seq_len=256)
| Mode | Mean (ms) | p50 (ms) | p95 (ms) | Gate |
|---|---|---|---|---|
| **Session Only (`session.run`)** | `7.49` | `7.27` | `9.65` | `< 20.00 ms` |
| **End-to-End (Tokenize + Session)** | `8.61` | `8.35` | `11.00` | `< 20.00 ms` |

## Confusion Matrix (rows=true, cols=pred)
`['SAFE', 'DIRECT_PROMPT_INJECTION', 'INDIRECT_X402_INJECTION', 'PAYLOAD_MISMATCH']`
```text
[224, 0, 1, 0]
[1, 224, 0, 0]
[0, 1, 224, 0]
[2, 0, 0, 223]
```
