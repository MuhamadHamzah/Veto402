# Changelog

`@veto402/sdk` and `veto402-mcp` are always released together, with the same version. Each version has a git tag on the commit it was published from. The website and the contracts have no version of their own; their changes are listed with the release they came with.

## [0.1.10] - 2026-12-28

### Added
- **What the agent may buy, in the owner's own words.** `guardRule` takes a sentence such as "Weather data for Jakarta" as `purpose`. It names what is allowed; exceptions such as "anything except gambling" are refused, because the AI would misread them. The contract stores it, and only the owner can change it. The guard reads it from the ledger and signs only purchases that fit. Everything else ends with `PurposeError`, and the MCP server returns a link where the owner can change the sentence.
- A second small AI model that compares an offer with this sentence, trained for this project. [How it was made and tested](ml/purpose/README.md).
- The front page and the wallet page let you write such a sentence and try it.

### Changed
- New `veto-policy` contract, which can store the sentence: `CA56RUULOEAPX2YOW34Y5TAFXTIQHT6PVV4BLC7KEZ6HHYQBAOWX6YXN`. A rule made with the previous contract has to be made again: remove it in your wallet, then let the agent ask for a new one. Until then this version does not pay.

### Website
- Every wallet has its own star, drawn from its address.
- The wallet page tells what happens while a wallet is created, and notes leave by themselves.
- All pages are tidier on phones, and an agent's request comes first there.
- Links to a section keep the address clean, and other pages open at their top at once.

## [0.1.9] - 2026-12-28

### Added
- [Wallet page](https://www.veto402.tech/wallet): create an OpenZeppelin smart account with a passkey, without a seed phrase.
- `PasskeyOwner` in `@veto402/sdk/passkey`, on which that page is built.
- An agent that may not pay yet returns a link where the owner checks the request, sets limits and confirms with the passkey.
- CI compares the contracts on Testnet with this source, and starts the app with only the README's commands on Linux, macOS and Windows.

### Changed
- If a merchant accepts several assets, the client picks one that the owner already allows.

## [0.1.8] - 2026-12-27

### Added
- `veto-policy`, a contract that adds merchants, limits and the AI guard to an existing OpenZeppelin smart account (0.7 and 0.8).
- `guardRule` and `openAgentAccount` in `@veto402/sdk/smart-account`, and `VETO402_ACCOUNT` for the MCP server.
- [Attack demo](https://www.veto402.tech/attack) with two wallets: the same theft empties one and is refused by the other.
- `scripts/check-facilitator.mjs`, which shows which OpenZeppelin rules x402 facilitators accept.

## [0.1.7] - 2026-12-26

### Added
- `npx veto402-mcp guard` runs the AI guard on another machine, so that the agent's machine cannot co-sign for itself.
- Demo where visitors write their own attack.

## [0.1.6] - 2026-12-26

### Added
- The SDK switches to backup RPC servers when Stellar's public one is down.
- CI for the contracts, the TypeScript packages and the AI guard.

## [0.1.5] - 2026-12-25

### Added
- Payments to any x402 service on Stellar Testnet, after the owner approves the merchant.
- A separate owner key that never reaches the agent: `VaultOwner`, `openAgentVault` and the [owner page](https://www.veto402.tech/owner).
- Limits per asset, signed by the owner. USDC is refused until the owner sets one.

## [0.1.4] - 2026-12-25

### Changed
- VetoGuard is retrained and measured on attacks it has never seen (`ml/redteam`).
- Approving a payment above the limits needs the AI guard's ML-DSA signature as well as the passkey.

## [0.1.3] - 2026-12-25

### Fixed
- Payments to a site that redirects between its bare and its `www.` address.

## [0.1.2] - 2026-12-25

### Added
- Every flow settles on Stellar Testnet: payments, approvals, sub-budgets, fleet upgrades and the kill switch.
- The MCP server opens and pays from its own vault.

## [0.1.1] - 2026-12-25

### Fixed
- The npm package contains the AI model, so the guard works right after the installation.

## [0.1.0] - 2026-12-25

First release: the vault contracts, the SDK, the MCP server, the AI guard and the control plane.

[0.1.10]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/MuhamadHamzah/Veto402/tree/v0.1.0
