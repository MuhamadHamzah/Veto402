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

## Pay other services

Without an owner key, the vault may only pay the Veto402 demo merchant. To approve other merchants:

1. Create an owner key at [veto402.tech/owner](https://www.veto402.tech/owner). It stays in your browser; the agent only gets the public key.
2. Copy the configuration from that page. It sets `VETO402_OWNER_KEY`, which opens a new vault that belongs to your key.
3. Ask your agent to pay an `x402` service on Stellar Testnet, for example `https://stellar.org/x402-demo/api/protected/testnet`. If the vault refuses, the agent shows you a link where you can approve the merchant and set a limit.

## Run the guard on another machine

By default this server also holds the key of the AI guard, which has to co-sign every payment. To keep that key away from the agent's machine, run this somewhere else:

```bash
npx veto402-mcp guard --host 0.0.0.0
```

It prints `VETO402_GUARD_URL` and `VETO402_GUARD_KEY`. Add both to the `env` of this server. They open a new vault that only this guard can co-sign for. Stopping the guard stops every payment. The connection is plain HTTP, so use a private network or an HTTPS proxy.

## Tools

| Tool | What it does |
|---|---|
| `veto402_get_policy` | Reads a vault's XLM and USDC limits, allowlist and lockdown status from the Testnet ledger. Returns an error if there is no vault at the address |
| `veto402_check_risk` | Runs the AI check on a payment request |
| `veto402_pay_x402` | Checks, co-signs and settles a payment, then returns its explorer link. If the owner has to approve something first, it returns `ownerUrl` |

## The server's vault

The first payment creates a vault funded by Friendbot, which can take up to 40 seconds. It starts with one approved merchant, the Veto402 demo, and limits of 1 XLM per payment and 5 XLM per 24 hours. USDC is refused until the owner sets a limit for it.

| Variable | Effect |
|---|---|
| `VETO402_HOME` | Folder for the vault's seed file, `testnet-vault-seed`. Default: `~/.veto402` |
| `VETO402_OWNER_KEY` | Public key of the owner, from the owner page. Not secret. A different key opens a different vault |
| `VETO402_GUARD_URL`, `VETO402_GUARD_KEY` | Address and public key of a guard on another machine. Set both or neither |
| `VETO_GUARD_SEED` | For the `guard` command: uses this seed instead of the file `guard-seed`. Keep it secret |
| `VETO_OWNER_URL` | Address of the owner page, if you host it yourself |
| `VETO_VAULT_SEED` | Uses this seed instead of the file. Keep it secret |
| `VETO_TESTNET_RPC` | Your own Stellar RPC servers, separated by commas. By default, two backup servers are used when Stellar's public one is down |
| `VETO_LIVE_TESTNET=0` | Stays offline. Payments are then not settled |
