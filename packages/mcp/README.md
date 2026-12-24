# veto402-mcp

Model Context Protocol (MCP) stdio server for **Veto402**, exposing policy inspection, local `VetoGuard-ONNX` risk scoring, and autonomous `x402` payment tools to AI agents.

## Install

```bash
npm install -g veto402-mcp
# or run with npx
npx veto402-mcp
```

## Exposed Tools

- `veto402_get_policy` — Read active vault limits, allowlists, and cooldown settings.
- `veto402_check_risk` — Score an intent vs HTTP 402 payload locally with `VetoGuard-ONNX`.
- `veto402_pay_x402` — Assemble and submit a co-signed x402 payment.

Repository: https://github.com/MuhamadHamzah/Veto402
