# @veto402/sdk

TypeScript SDK for **Veto402** — Stellar Protocol 28 & 30 ML-DSA (FIPS 204), CAP-84/85 policy helpers, local `VetoGuard-ONNX` inference, and autonomous `x402` / `MPP` payments.

## Install

```bash
npm install @veto402/sdk
# or
pnpm add @veto402/sdk
```

## Includes

- `MldsaSigner` — 33-byte hash-committed CAP-87 ML-DSA-44/65/87 signer helpers.
- `VetoPolicyClient` — Soroban smart vault policy & CAP-84 `W...` sub-budget helpers.
- `VetoGuardClient` — Local INT8 ONNX prompt-injection guardrail runner.
- `VetoX402Client` — HTTP `402 PAYMENT-REQUIRED` & `PAYMENT-SIGNATURE` client helpers.

Repository: https://github.com/MuhamadHamzah/Veto402
