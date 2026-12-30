# Security Policy

Veto402 runs on Stellar Mainnet and Testnet, but no third party has audited it yet. On Mainnet, keep only small amounts in a wallet that an agent uses, and set limits that you can afford to lose.

## Report a vulnerability

Please [report it privately on GitHub](https://github.com/MuhamadHamzah/Veto402/security/advisories/new) instead of opening an issue. Describe what an attacker can do and how to reproduce it. A Testnet transaction helps. Please do not try it on somebody else's money.

These would matter most:

- an agent that pays a merchant the owner did not approve, or more than the limits
- a payment without the AI guard's signature where the owner requires it
- a forged proof that `veto-enclave-verifier` accepts, or a way to get a key out of the enclave
- a guard that compares a purchase with anything but the owner's sentence on the ledger
- a change to a wallet or vault that its owner did not sign
- a secret key that reaches the agent, the website or a log

A payment request that fools only the AI guard is expected now and then, because the contract still enforces the limits. Please report it as a normal issue: it helps to improve the model.

Known limits are listed in the [README](README.md#scope-and-license).

## Supported versions

Only the latest version of `@veto402/sdk` and `veto402-mcp` gets fixes.

## What `npm audit` reports

For `@veto402/sdk` and `veto402-mcp`, `npm audit` lists three findings. All of them are `axios`, which the official Stellar SDK brings in at a fixed version. Until Stellar moves to a newer one, you can choose it yourself in your `package.json`. Veto402 works with it:

```json
"overrides": { "axios": "^1.23.0" }
```
