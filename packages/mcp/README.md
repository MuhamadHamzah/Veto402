# veto402-mcp

MCP server that lets an AI agent pay `x402` and `MPP` endpoints on Stellar Testnet through a [Veto402](https://github.com/MuhamadHamzah/Veto402) vault. Each payment is checked by a local AI model, and the vault contract enforces the spending limits.

> Stellar Testnet only. The contracts have not had a third-party security audit.

## Setup

Add it to your MCP client's configuration:

```json
{
  "mcpServers": {
    "veto402": { "command": "npx", "args": ["-y", "veto402-mcp"] }
  }
}
```

Then ask your agent to pay `https://www.veto402.tech/api/x402/approved`.

## Tools

| Tool | What it does |
|---|---|
| `veto402_get_policy` | Reads a vault's limits, allowlist and lockdown status from the Testnet ledger. Returns an error if there is no vault at the address |
| `veto402_check_risk` | Runs the AI check on a payment request |
| `veto402_pay_x402` | Checks, co-signs and settles a payment, then returns its explorer link |

## The server's vault

The first payment creates a vault funded by Friendbot, which can take up to 40 seconds. It may only pay the Veto402 demo merchant, up to 1 XLM per payment and 5 XLM per 24 hours.

| Variable | Effect |
|---|---|
| `VETO402_HOME` | Folder for the vault's seed file, `testnet-vault-seed`. Default: `~/.veto402` |
| `VETO_VAULT_SEED` | Uses this seed instead of the file. Keep it secret |
| `VETO_TESTNET_RPC` | Stellar RPC endpoint |
| `VETO_LIVE_TESTNET=0` | Stays offline. Payments are then not settled |
