# @veto402/sdk

TypeScript SDK for [Veto402](https://github.com/MuhamadHamzah/Veto402), a payment firewall for AI agents on Stellar. It checks `x402` and `MPP` payment requests with a local AI model, and pays from an OpenZeppelin smart account or a Veto402 vault that enforces your limits on-chain.

**[Documentation](https://docs.veto402.tech/guides/typescript)** · [Reference](https://docs.veto402.tech/reference/sdk)

> Runs on Stellar Mainnet and Testnet. We [audited the contracts ourselves](https://github.com/MuhamadHamzah/Veto402/blob/main/SECURITY.md#our-own-audit), but nobody outside has yet, so keep the amounts on Mainnet small.

## Install

```bash
npm install @veto402/sdk
```

On Linux, put `ONNXRUNTIME_NODE_INSTALL=skip` in front of the command. Otherwise npm also downloads 245 MB of GPU files that the SDK does not use.

## Pay from a Testnet vault

```ts
import { VetoX402Client, openTestnetVault } from '@veto402/sdk';

const vault = openTestnetVault({ seed: process.env.VAULT_SEED! });
const client = new VetoX402Client({ testnetVault: vault });

const result = await client.pay('https://www.veto402.tech/api/x402/approved');
console.log(result.settledOnChain, result.explorerUrl);
```

The vault is funded by Friendbot and deployed on the first payment, which can take up to 40 seconds. All of its keys come from `seed`: the same seed always opens the same vault, so use a long random value and keep it secret. By default the vault may only pay the Veto402 demo merchant, up to 1 XLM per payment and 5 XLM per 24 hours. Pass `policy` to change that.

## Pay from an OpenZeppelin smart account

An account that already exists needs one new rule, for example a passkey wallet made with Stellar's [Smart Account Kit](https://github.com/stellar/smart-account-kit). Under this rule the agent pays only together with the AI guard, only for what the owner wrote down, only approved merchants, and only within the limits.

```ts
// Where the agent runs
import { VetoX402Client, openAgentAccount } from '@veto402/sdk';

const account = openAgentAccount({ contractId: 'C...', seed: process.env.AGENT_SEED! });
const agentPublicKey = account.agentKeypair.publicKey();
const guardPublicKey = Buffer.from(account.riskCommitment).toString('hex');

const client = new VetoX402Client({ smartAccount: account }); // can pay once the rule exists
```

```ts
// In the owner's wallet, with both public keys
import { guardRule } from '@veto402/sdk/smart-account';

const { contextType, name, signers, policies } = guardRule({
  agentPublicKey,
  guardPublicKey,
  limits: {
    purpose: 'Weather data for Jakarta', // what the agent may buy, in English
    merchants: ['G...'],
    perTxCap: '10000000', // 1 XLM
    dailyCap: '50000000', // 5 XLM
  },
});
const tx = await kit.rules.add(contextType, name, signers, policies);
await kit.signAndSubmitAdmin(tx); // the owner confirms with a passkey
```

- The client refuses to pay while another rule lets the agent pay without the guard. `readAgentAccess(account)` shows both kinds of rules.
- `purpose` is optional, at most 200 characters. It names what the agent may buy. A sentence with an exception, such as "anything except gambling", is refused, because the AI would misread it. Amounts, shops and dates in it have no effect: use the limits. The guard reads it from the ledger before each payment and signs only purchases that fit it. Otherwise `pay` throws a `PurposeError`, with the sentence in `purpose` and the offer in `payment.item`. If `unsure` is `true`, the guard could not tell, so the owner has to decide. Without a sentence, the guard only looks for attacks.
- `items` in the limits allows single purchases that the guard does not allow, up to 10. `allowedItem(site, { description, path })` makes one from the `payment` of the `PurposeError`.
- `sites` in the limits names the site of each merchant, for example `{ 'G...': 'shop.example' }`. The guard pays an address only for what its site offers. Without it, the first purchase decides.
- `merchants: 'any'` allows every merchant. Only the limits then cap a loss if the AI is fooled.
- The rule is for one asset, XLM by default. Add another rule with `asset` for USDC.
- If a merchant accepts several assets, the client picks one that the owner allows already. Otherwise it asks for one that the account has enough of.
- Facilitators such as x402.org accept these payments, because the policy emits no event. They refuse OpenZeppelin's own spending limit.
- `@veto402/sdk/smart-account` also runs in the browser. Accounts of version 0.7 and 0.8 are supported.

## Use Mainnet

Everything about smart accounts takes a network, and Testnet is the default, so real money is never spent by accident:

```ts
import { NETWORKS, PasskeyOwner, guardRule, openAgentAccount } from '@veto402/sdk';

const account = openAgentAccount({ contractId: 'C...', seed: process.env.AGENT_SEED!, network: 'mainnet' });
const rule = guardRule({ agentPublicKey, guardPublicKey, limits, asset: NETWORKS.mainnet.usdc, network: 'mainnet' });
const owner = await PasskeyOwner.register('My wallet', 'mainnet');
```

- A signature for one network is worth nothing on the other, and the client refuses an offer for the other network.
- Nobody gives away free XLM on Mainnet. The owner's `payer` needs about 0.2 XLM to create a wallet and less for each change. The agent's key needs none while the shop pays the network fee; otherwise `pay` says so.
- `NETWORKS` has the addresses of the contracts and assets on both networks. `buyUsdc` changes XLM to USDC on Stellar's exchange and puts it into the wallet.
- Vaults are on Testnet only.

## Create a wallet with a passkey

`PasskeyOwner` runs in the browser. It creates an unmodified OpenZeppelin smart account that only the person's fingerprint, face or device PIN can change. There is no seed phrase and no server.

```ts
import { PasskeyOwner } from '@veto402/sdk/passkey';
import {
  createSmartAccount,
  fundWithFriendbot,
  guardRule,
  submitAddRule,
  submitRemoveRule,
  submitSetLimits,
} from '@veto402/sdk/smart-account';

const owner = await PasskeyOwner.register('My wallet'); // the device asks for the fingerprint
await fundWithFriendbot(owner.payer.publicKey()); // this account pays the network fees
await createSmartAccount(owner, owner.salt);
const wallet = owner.contractId;

// Give an agent an allowance, change it, and take it back
const { ruleId } = await submitAddRule(owner, wallet, guardRule({ agentPublicKey, guardPublicKey, limits }));
await submitSetLimits(owner, wallet, ruleId, newLimits);
await submitRemoveRule(owner, wallet, ruleId);

// On another device that has the same passkey
const same = await PasskeyOwner.find();
```

- The passkey stores the seed of the account that pays the network fees, and the wallet's address follows from both. That account cannot sign for the wallet.
- A passkey works only on the website where it was made. If it is lost, so is the wallet.
- [veto402.tech/wallet](https://www.veto402.tech/wallet) is built with it.

## Keep the owner key of a vault away from the agent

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
| `VetoGuardClient` | Runs the two bundled VetoGuard models locally, without an API key: one finds attacks, the other compares an offer with the owner's sentence (`purpose`). Turns off the usage reports that ONNX Runtime sends to Microsoft, unless `ORT_DISABLE_TELEMETRY` is already set |
| `openAgentAccount`, `guardRule` | Agent and owner side of an OpenZeppelin smart account |
| `PasskeyOwner` | Creates and changes such an account with a passkey, in the browser |
| `openAgentVault`, `VaultOwner` | Agent and owner side of a vault with separate keys |
| `createGuardService` | Runs the guard on another machine, where it buys for the agent: it asks the shop itself what it sells, compares that with the owner's sentence and pays that shop. The agent only orders, so whoever controls its machine cannot swap the purchase. Pass its URL and key as `guard` to `openAgentVault` or `openAgentAccount` |
| `readEnclaveGuard`, `checkGuardProof`, `submitGuardProof` | For a guard whose key nobody has, because it was made in [an Intel enclave](https://docs.veto402.tech/trust/enclave): read its proof, and let a contract on Stellar check it. A client with `openAgentAccount` does that by itself before a payment |
| `askShop` | Asks a shop what it sells and what it charges, without paying. Connects only to public addresses over HTTPS |
| `openTestnetVault`, `readTestnetVault` | Open a vault with all keys from one seed, or read any Veto402 vault from the ledger |
| `submitEscalation`, `submitSubBudgetConfig`, `submitFleetDeploy`, `submitKillSwitch` and related functions | Human approval, sub-budgets, fleet upgrades and lockdown |
| `MldsaSigner` | ML-DSA-44/65/87 keys and signatures (FIPS 204) |
| `VetoPolicyClient` | Low-level transaction builders and `W...` address helpers |
