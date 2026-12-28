# veto402-mcp

MCP server that lets an AI agent pay `x402` and `MPP` endpoints on Stellar Testnet, from an OpenZeppelin wallet or a [Veto402](https://github.com/MuhamadHamzah/Veto402) vault. You write in one sentence what the agent may buy. A local AI guard signs only payments that fit, and the contract refuses all others and everything over your limits.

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

The first start downloads about 140 MB, mostly the runtime of the AI model. If your client gives up waiting, run `npm install -g veto402-mcp` once. `npx` then uses that copy. On Linux, put `ONNXRUNTIME_NODE_INSTALL=skip` in front of the command, or npm also downloads 245 MB of GPU files that this server does not use.

Without further settings, the server creates a vault that may only pay the Veto402 demo merchant. To pay other services, create a wallet, use the one you have, or open a vault with an owner key.

## Create a wallet with your fingerprint

1. Create a wallet at [veto402.tech/wallet](https://www.veto402.tech/wallet). Your passkey is its only owner.
2. Choose **Connect your own** and copy the configuration. It sets `VETO402_ACCOUNT` to the address of your wallet.
3. Ask your agent to pay an `x402` service on Stellar Testnet, for example `https://stellar.org/x402-demo/api/protected/testnet`. The agent shows you a link where you can check the request, set limits and confirm with your passkey. Then ask it again.

## Use the wallet you have

This works with OpenZeppelin smart accounts, for example passkey wallets made with Stellar's [Smart Account Kit](https://github.com/stellar/smart-account-kit).

1. Add `"env": { "VETO402_ACCOUNT": "C..." }` with the address of your wallet to the configuration above, and ask your agent for its policy. It shows two public keys: its own and that of its AI guard.
2. Add the rule for these two keys in your wallet. `guardRule()` from [`@veto402/sdk/smart-account`](https://www.npmjs.com/package/@veto402/sdk) creates it, with the merchants and limits that you choose and a sentence (`purpose`) that says what the agent may buy.
3. Ask your agent to pay. If a rule or a limit is missing, or the purchase does not fit your sentence, its answer says what you have to change.

The server cannot change your wallet: it only holds the agent's key and, unless the guard runs elsewhere, the guard's key. It refuses to pay while another rule lets the agent pay without the guard.

## Open a vault with an owner key

1. Create an owner key at [veto402.tech/owner](https://www.veto402.tech/owner). It stays in your browser; the agent only gets the public key.
2. Copy the configuration from that page. It sets `VETO402_OWNER_KEY`, which opens a new vault that belongs to your key.
3. Ask your agent to pay an `x402` service on Stellar Testnet, for example `https://stellar.org/x402-demo/api/protected/testnet`. If the vault refuses, the agent shows you a link where you can approve the merchant and set a limit.

## Run the guard on another machine

By default this server also holds the key of the AI guard, which has to co-sign every payment. To keep that key away from the agent's machine, run this somewhere else:

```bash
npx veto402-mcp guard --host 0.0.0.0
```

It prints `VETO402_GUARD_URL` and `VETO402_GUARD_KEY`. Add both to the `env` of this server. They open a new vault that only this guard can co-sign for. In your own wallet, add a rule with this guard's key instead. Stopping the guard stops every payment. The connection is plain HTTP, so use a private network or an HTTPS proxy.

## Tools

| Tool | What it does |
|---|---|
| `veto402_get_policy` | Reads the limits, approved merchants and lockdown status of a vault, or the agent's rules in your wallet, from the Testnet ledger. Returns an error if there is no contract at the address |
| `veto402_check_risk` | Runs the AI check on a payment request |
| `veto402_pay_x402` | Checks, co-signs and settles a payment, then returns its explorer link. If the owner has to do something first, it returns `ownerAction`, and `ownerUrl` with the page where they can do it |

## The server's vault

The first payment creates a vault funded by Friendbot, which can take up to 40 seconds. It starts with one approved merchant, the Veto402 demo, and limits of 1 XLM per payment and 5 XLM per 24 hours. USDC is refused until the owner sets a limit for it.

| Variable | Effect |
|---|---|
| `VETO402_HOME` | Folder for the vault's seed file, `testnet-vault-seed`. Default: `~/.veto402` |
| `VETO402_ACCOUNT` | Address (`C...`) of your OpenZeppelin wallet. The server then pays from it and does not create a vault |
| `VETO402_OWNER_KEY` | Public key of the vault's owner, from the owner page. Not secret. A different key opens a different vault |
| `VETO402_GUARD_URL`, `VETO402_GUARD_KEY` | Address and public key of a guard on another machine. Set both or neither |
| `VETO_GUARD_SEED` | For the `guard` command: uses this seed instead of the file `guard-seed`. Keep it secret |
| `VETO_OWNER_URL` | Address of the owner page, if you host the website yourself. Links to the wallet page then go to `/wallet` on the same site |
| `VETO_VAULT_SEED` | Uses this seed instead of the file. Keep it secret |
| `VETO_TESTNET_RPC` | Your own Stellar RPC servers, separated by commas. By default, two backup servers are used when Stellar's public one is down |
| `VETO_LIVE_TESTNET=0` | Stays offline. Payments are then not settled |
