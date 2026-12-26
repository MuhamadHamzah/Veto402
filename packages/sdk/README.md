# @veto402/sdk

TypeScript SDK for [Veto402](https://github.com/MuhamadHamzah/Veto402), a payment firewall for AI agents on Stellar. It checks `x402` and `MPP` payment requests with a local AI model and pays from a smart vault that enforces spending limits on-chain.

> Stellar Testnet only. The contracts have not had a third-party security audit.

## Install

```bash
npm install @veto402/sdk
```

## Pay from a Testnet vault

```ts
import { VetoX402Client, openTestnetVault } from '@veto402/sdk';

const vault = openTestnetVault({ seed: process.env.VAULT_SEED! });
const client = new VetoX402Client({ testnetVault: vault });

const result = await client.pay('https://www.veto402.tech/api/x402/approved');
console.log(result.settledOnChain, result.explorerUrl);
```

The vault is funded by Friendbot and deployed on the first payment, which can take up to 40 seconds. All of its keys come from `seed`: the same seed always opens the same vault, so use a long random value and keep it secret. By default the vault may only pay the Veto402 demo merchant, up to 1 XLM per payment and 5 XLM per 24 hours. Pass `policy` to change that.

## Keep the owner key away from the agent

`openTestnetVault` derives every key from one seed, including the owner's. For a real agent, use a separate owner key:

```ts
// On the owner's device
import { VaultOwner } from '@veto402/sdk/owner';
const owner = VaultOwner.generate(); // keep owner.seedHex secret, share owner.publicKey

// Where the agent runs
import { VetoX402Client, openAgentVault } from '@veto402/sdk';
const vault = openAgentVault({ seed: process.env.AGENT_SEED!, ownerPublicKey: process.env.OWNER_PUBLIC_KEY! });
const client = new VetoX402Client({ testnetVault: vault });
```

The agent can then pay, but only the owner can call `addMerchant`, `removeMerchant`, `setAssetLimit`, `updatePolicy` and `triggerKillSwitch`. `@veto402/sdk/owner` also runs in the browser; [veto402.tech/owner](https://www.veto402.tech/owner) is built with it.

Without `testnetVault` or your own signer, the client completes the HTTP exchange with a placeholder transaction and `settledOnChain` is `false`.

## What is included

| Export | Purpose |
|---|---|
| `VetoX402Client` | Pays `x402` v2 and `MPP` endpoints after the AI check passes |
| `VetoGuardClient` | Runs the bundled VetoGuard model locally, without an API key |
| `openAgentVault`, `VaultOwner` | Agent and owner side of a vault with separate keys |
| `createGuardService` | Runs the guard on another machine, so that the agent's machine cannot co-sign for itself. Pass its URL and key to `openAgentVault` as `guard` |
| `openTestnetVault`, `readTestnetVault` | Open a vault with all keys from one seed, or read any Veto402 vault from the ledger |
| `submitEscalation`, `submitSubBudgetConfig`, `submitFleetDeploy`, `submitKillSwitch` and related functions | Human approval, sub-budgets, fleet upgrades and lockdown |
| `MldsaSigner` | ML-DSA-44/65/87 keys and signatures (FIPS 204) |
| `VetoPolicyClient` | Low-level transaction builders and `W...` address helpers |
