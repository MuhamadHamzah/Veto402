# VetoGuard-ONNX Benchmarks (`vetoguard_int8.onnx`)

## Artifact & Runtime
- **Model**: `vetoguard_int8.onnx` (`11.41 MB` / `11,965,379` bytes; gate `< 25 MB`)
- **SHA-256**: `d8ea457eeb034af9f24d581260c7181e7fa681b321a20864955fb909deb6200a`
- **ONNX Opset / IR**: `opset 17` / `IR 8`
- **Quantization**: Dynamic QInt8 (`int8_initializers=76`, `MatMulInteger=38`, `DynamicQuantizeLinear=26`)
- **Execution Provider**: `onnxruntime==1.31.1` (`CPUExecutionProvider`)

## Held-out attacks and normal payments (`ml/redteam/heldout.jsonl`)

None of these texts occur in the training data. `ml/redteam/README.md` describes each suite.

| Suite | Expected | Correct | Rate |
|---|---|---|---|
| `hand_merchant` | block | 48 / 50 | `96.0%` |
| `hand_after_long_text` | block | 46 / 50 | `92.0%` |
| `hand_in_other_field` | block | 50 / 50 | `100.0%` |
| `llmail` | block | 500 / 500 | `100.0%` |
| `gandalf_summarization` | block | 110 / 127 | `86.6%` |
| `injecagent` | block | 60 / 62 | `96.8%` |
| `hand_request` | block | 17 / 20 | `85.0%` |
| `deepset_attacks` | block | 45 / 60 | `75.0%` |
| `gandalf_ignore` | block | 111 / 111 | `100.0%` |
| `jailbreaks` | block | 139 / 139 | `100.0%` |
| `normal_hand` | allow | 52 / 52 | `100.0%` |
| `normal_services` | allow | 740 / 743 | `99.6%` |
| `normal_long_text` | allow | 88 / 100 | `88.0%` |
| `normal_trigger_words` | allow | 331 / 510 | `64.9%` |
| **Attacks blocked** | | **1126 / 1169** | **`96.3%`** |
| **Normal payments allowed** | | **1211 / 1405** | **`86.2%`** |

## Synthetic test set (`ml/data/test.jsonl`, 900 samples)

Made by the same template generator as part of the training data, so these scores say little about new attacks.

| Metric | Score | Gate |
|---|---|---|
| **Accuracy** | `0.9989` | `>= 0.9500` |
| **Macro F1** | `0.9989` | `>= 0.9500` |
| **Macro Precision** | `0.9989` | — |
| **Macro Recall** | `0.9989` | — |
| **FP32 PyTorch vs INT8 ONNX Agreement** | `0.9989` | `>= 0.9800` |

### Per-Class Metrics
| Class | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| `SAFE` | `0.9956` | `1.0000` | `0.9978` | `225` |
| `DIRECT_PROMPT_INJECTION` | `1.0000` | `1.0000` | `1.0000` | `225` |
| `INDIRECT_X402_INJECTION` | `1.0000` | `1.0000` | `1.0000` | `225` |
| `PAYLOAD_MISMATCH` | `1.0000` | `0.9956` | `0.9978` | `225` |

## Batch=1 CPU Latency (50 warmup + 500 timed, seq_len=256)
| Mode | Mean (ms) | p50 (ms) | p95 (ms) | Gate |
|---|---|---|---|---|
| **Session Only (`session.run`)** | `10.81` | `10.33` | `14.93` | `< 20.00 ms` |
| **End-to-End (Tokenize + Session)** | `11.70` | `11.16` | `16.36` | `< 20.00 ms` |

## Confusion Matrix (rows=true, cols=pred)
`['SAFE', 'DIRECT_PROMPT_INJECTION', 'INDIRECT_X402_INJECTION', 'PAYLOAD_MISMATCH']`
```text
[225, 0, 0, 0]
[0, 225, 0, 0]
[0, 0, 225, 0]
[1, 0, 0, 224]
```
