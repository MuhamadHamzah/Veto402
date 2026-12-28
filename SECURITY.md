# Security Policy

Veto402 runs on Stellar Testnet and has not had a third-party audit. Do not protect real funds with it.

## Report a vulnerability

Please [report it privately on GitHub](https://github.com/MuhamadHamzah/Veto402/security/advisories/new) instead of opening an issue. Describe what an attacker can do and how to reproduce it. A Testnet transaction helps.

These would matter most:

- an agent that pays a merchant the owner did not approve, or more than the limits
- a payment without the AI guard's signature where the owner requires it
- a guard that compares a purchase with anything but the owner's sentence on the ledger
- a change to a wallet or vault that its owner did not sign
- a secret key that reaches the agent, the website or a log

A payment request that fools only the AI guard is expected now and then, because the contract still enforces the limits. Please report it as a normal issue: it helps to improve the model.

Known limits are listed in the [README](README.md#scope-and-license).

## Supported versions

Only the latest version of `@veto402/sdk` and `veto402-mcp` gets fixes.
