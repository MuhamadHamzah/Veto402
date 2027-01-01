# veto402-mcp

MCP server that lets an AI agent pay `x402` and `MPP` endpoints on Stellar, from an OpenZeppelin wallet or a [Veto402](https://github.com/MuhamadHamzah/Veto402) vault. You write in one sentence what the agent may buy. An AI guard signs only payments that fit and asks you when it is not sure, and the contract refuses all others and everything over your limits.

**[Documentation](https://docs.veto402.tech/guides/connect-agent)** · [Tools and settings](https://docs.veto402.tech/reference/mcp)

> It uses Stellar Testnet unless you [choose Mainnet](#use-real-money). We [audited the contracts ourselves](https://github.com/MuhamadHamzah/Veto402/blob/main/SECURITY.md#our-own-audit), but nobody outside has yet, so keep the amounts on Mainnet small.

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

The first start downloads about 180 MB, mostly the runtime of the AI model. If your client gives up waiting, run `npm install -g veto402-mcp` once. `npx` then uses that copy. On Linux, put `ONNXRUNTIME_NODE_INSTALL=skip` in front of the command, or npm also downloads 245 MB of GPU files that this server does not use.

Without further settings, the server creates a vault that may only pay the Veto402 demo merchant. To pay other services, create a wallet, use the one you have, or open a vault with an owner key.

## Create a wallet with your fingerprint

1. Create a wallet at [veto402.tech/wallet](https://www.veto402.tech/wallet). Your passkey is its only owner.
2. Choose **Connect your own** and copy the configuration. It sets `VETO402_ACCOUNT` to the address of your wallet and names our guard, which runs in an Intel enclave and buys for your agent. The page says so if that guard is off; your agent's machine then runs its own.
3. Ask your agent to pay an `x402` service on Stellar Testnet, for example `https://stellar.org/x402-demo/api/protected/testnet`. The agent shows you a link where you can check the request, set limits and confirm with your passkey. Then ask it again.

## Use the wallet you have

This works with OpenZeppelin smart accounts, for example passkey wallets made with Stellar's [Smart Account Kit](https://github.com/stellar/smart-account-kit).

1. Add `"env": { "VETO402_ACCOUNT": "C..." }` with the address of your wallet to the configuration above, and ask your agent for its policy. It shows two public keys: its own and that of its AI guard.
2. Add the rule for these two keys in your wallet. `guardRule()` from [`@veto402/sdk/smart-account`](https://www.npmjs.com/package/@veto402/sdk) creates it, with the merchants and limits that you choose and a sentence (`purpose`) that says what the agent may buy.
3. Ask your agent to pay. If a rule or a limit is missing, or the purchase does not clearly fit your sentence, its answer says what you have to allow.

The server cannot change your wallet: it only holds the agent's key and, unless the guard runs elsewhere, the guard's key. It refuses to pay while another rule lets the agent pay without the guard.

## Use real money

1. Open [veto402.tech/wallet](https://www.veto402.tech/wallet?network=mainnet), choose **Mainnet** and create a wallet. Send about 10 XLM to the address that the page shows. It can change them to USDC, which most shops ask for.
2. Copy the configuration. It has two settings:

   ```json
   "env": { "VETO402_NETWORK": "mainnet", "VETO402_ACCOUNT": "C..." }
   ```

3. Ask your agent to pay `https://stellar.org/x402-demo/api/protected/mainnet`, which costs 0.01 USDC. The agent shows you the link where you can allow it.

The agent gets a new key for Mainnet, not the one that it uses on Testnet. This key needs no money, as long as the shop pays the network fee, as x402 shops on Stellar usually do. Without `VETO402_ACCOUNT` the server refuses to start paying: on Mainnet it never makes a wallet of its own.

## Open a vault with an owner key

1. Create an owner key at [veto402.tech/owner](https://www.veto402.tech/owner). It stays in your browser; the agent only gets the public key.
2. Copy the configuration from that page. It sets `VETO402_OWNER_KEY`, which opens a new vault that belongs to your key.
3. Ask your agent to pay an `x402` service on Stellar Testnet, for example `https://stellar.org/x402-demo/api/protected/testnet`. If the vault refuses, the agent shows you a link where you can approve the merchant and set a limit.

## Run the guard on another machine

By default this server also holds the key of the AI guard, which has to sign every payment. Whoever takes over the machine then has both keys: your shops and limits still hold, your sentence does not. To close that gap, run the guard somewhere else:

```bash
npx veto402-mcp guard --host 0.0.0.0
```

It prints `VETO402_GUARD_URL` and `VETO402_GUARD_KEY`. Add both to the `env` of this server. They open a new vault that only this guard can sign for. In your own wallet, add a rule with this guard's key instead. Stopping the guard stops every payment. The connection is plain HTTP, so use a private network or an HTTPS proxy.

This guard buys for the agent. The agent only says what it wants and signs that. The guard asks the shop itself what it sells and what it charges, compares that with your sentence on the ledger, and sends the payment to nobody but that shop. The agent gets the answer of the shop, never the guard's signature. So whoever controls the agent's machine cannot lie to the guard about a purchase, nor swap it afterwards.

- The guard pays an address only for what one site offers. The wallet page stores that site when you allow a shop. For an address without one, the guard notes the site of the first purchase in `guard-shops.json`. If such a shop moves, change the file and restart the guard.
- It talks only to shops on the public internet, over HTTPS. For shops in your own network, add `--private-shops`.
- The shop has to pay the network fee (`areFeesSponsored` in x402, `feePayer` in MPP), because the guard has no money. In x402 on Stellar that is the normal case.
- A wallet can place 30 orders a minute, four of them at the same time.
- Both machines need version 0.4.0 or newer.

Whoever runs that machine still has the key of the guard. With `veto402-mcp guard --enclave` in an Intel TDX enclave, nobody has it: the guard makes its key there, and a contract on Stellar checks the proof of the chip. `VETO402_GUARD_KEY` is then the identity of the program instead of a key. [How that works](https://docs.veto402.tech/trust/enclave) and [how to run one](https://github.com/MuhamadHamzah/Veto402/tree/main/deploy/enclave).

## Tools

| Tool | What it does |
|---|---|
| `veto402_get_policy` | Reads the agent's rules in your wallet, or the limits, approved merchants and lockdown status of a vault, from the ledger. Returns an error if there is no contract at the address |
| `veto402_check_risk` | Runs the AI check on a payment request |
| `veto402_pay_x402` | Buys something, then returns the answer of the shop and the explorer link of the payment. If the owner has to do something first, it returns `ownerAction`, and `ownerUrl` with the page where they can do it, for example allow just this item |

## The server's vault

The first payment creates a vault funded by Friendbot, which can take up to 40 seconds. It starts with one approved merchant, the Veto402 demo, and limits of 1 XLM per payment and 5 XLM per 24 hours. USDC is refused until the owner sets a limit for it.

| Variable | Effect |
|---|---|
| `VETO402_NETWORK` | `mainnet` for real money. Default: `testnet` |
| `VETO402_HOME` | Folder for the seed files, `testnet-vault-seed` and `mainnet-agent-seed`, and for the shops that a guard knows. Default: `~/.veto402` |
| `VETO402_ACCOUNT` | Address (`C...`) of your OpenZeppelin wallet. The server then pays from it and does not create a vault |
| `VETO402_OWNER_KEY` | Public key of the vault's owner, from the owner page. Not secret. A different key opens a different vault |
| `VETO402_GUARD_URL`, `VETO402_GUARD_KEY` | Address and public key of a guard on another machine. Set both or neither |
| `VETO_GUARD_SEED` | For the `guard` command: uses this seed instead of the file `guard-seed`. Keep it secret |
| `VETO_OWNER_URL` | Address of the owner page, if you host the website yourself. Links to the wallet page then go to `/wallet` on the same site |
| `VETO_VAULT_SEED` | Uses this seed instead of the file. Keep it secret |
| `VETO_TESTNET_RPC`, `VETO_MAINNET_RPC` | Your own Stellar RPC servers, separated by commas. By default, backup servers are used when the first public one is down |
| `VETO_LIVE_TESTNET=0` | Stays offline. Payments are then not settled |
