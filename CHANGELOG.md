# Changelog

`@veto402/sdk` and `veto402-mcp` are always released together, with the same version. Each version has a git tag on the commit it was published from. The website and the contracts have no version of their own; their changes are listed with the release they came with.

## [Unreleased]

### Security
- We audited the three contracts on Mainnet ourselves and [wrote down what we checked](SECURITY.md#our-own-audit). Their code did not change. Two attacks that had no test have one now.

### Website
- **[Rob our AI agent](https://www.veto402.tech/attack) is a challenge with three levels now:** the agent, its AI guard and the contract. Each attempt says how many of them the visitor beat, and can be shared.
- **Every attempt is on the ledger now,** even if the agent or the guard refuses at once. Until now, only those that reached the contract were. An attempt has the signatures that the visitor got: none, only the agent's, or both.
- **[The page lists every attempt](https://www.veto402.tech/attack#attempts) with its transaction,** not only the last five. The home page shows how many there are, and how many worked.
- **Visitors of that page can leave a comment,** with their name or without. A small card asks for one after the first attempt. An AI checks the comment before it appears, and an account on Stellar Testnet keeps it, because the website has no database.
- A shared link to that page or to the wallet page shows a picture. A link to a section of that page, such as [the computer of the agent](https://www.veto402.tech/attack#computer), now leads there and no longer to the top.
- **[The computer of an agent](https://www.veto402.tech/attack#computer) stays on Mainnet when our guard in the enclave is not available.** The same wallet has another agent for that time, whose guard is on our server. Until now, visitors got a Testnet wallet of their own.
- Once visitors have spent what the owner allows in 24 hours, only the purchase has to wait. They can still try everything else on Mainnet.
- **[The guard page](https://www.veto402.tech/guard) says that our machine is a test of a few days,** what it did with real money, and whether it runs or is finished. So do the other pages that used it. Its proof can still be checked without it.

## [0.4.0] - 2026-12-30

### Added
- **The guard buys, not the agent.** Until now, a guard on another machine gave its signature to the agent. Now the agent only orders. The guard asks the shop itself, pays it itself and passes the answer on, so its signature goes to nobody but that shop. Somebody who has taken over the agent's computer can no longer take other goods for the same price.
- **When the AI is not sure, it asks the owner.** The agent then shows a link, and the owner allows this one item with a fingerprint. Of 244 offers that only sound right, 4 now pass in our test instead of 18. The guard also buys less by itself: 70 of 77 purchases that fit, instead of 73. [All results](ml/purpose/README.md)
- **The rule in the wallet names the site of each shop**, next to the sentence, and the items that the owner allowed by hand: `sites` and `items` in the limits, with `allowedItem` and `itemId`. A guard pays the address of a shop only for what that site offers. Rules without sites still work.
- **A guard serves many customers at once.** Each wallet may place 30 orders a minute, four at the same time, and whoever has ordered the least is served first. Requests that are too large or too slow are refused.
- `buyThroughGuard` and `orderAccountPayment` in the SDK, for an agent that orders in its own way. `PurposeError` has the field `unsure`, and `VetoGuardClient` the verdict `UNSURE`.

### Changed
- **Update a guard on another machine and its agents together.** Version 0.4.0 and older versions do not work with each other, and both say so. `requestCoSignature` and `readPurpose` are gone.
- A guard on another machine buys only where the shop pays the network fee, because it has no money of its own. x402 shops on Stellar usually do.
- An allowance for an earlier guard in an enclave no longer stops an agent. So the owner changes to another one with a single fingerprint.

### Fixed
- **Programs that let an outside AI look for attacks (`byokProvider`) could read a "no" as a "yes".** If the AI answered "UNSAFE" or "not SAFE" instead of one of the four labels, the payment passed the check for attacks. Now only the one word "SAFE" passes it, and after any other answer our own model decides. The MCP server, the guard on another machine and everybody who uses our own model were not affected.
- If an agent renewed the storage of a wallet at the very moment when its owner changed something, the change could fail with "finished as FAILED". Now it is sent again, without a second fingerprint.

### Website
- **[Take over the computer of an agent](https://www.veto402.tech/attack#computer).** The agent signs whatever the visitor wants. They can still not take the money, nor make the guard buy the wrong thing. While our machine with the enclave runs, it pays from a wallet with real USDC on Mainnet.
- The wallet page connects a new agent to our guard in the enclave, if the owner does not choose another one. It lists the items that they allowed by hand, and can take them back.
- The attack page also answers when many people attack at once. After 300 thefts in a day, or while three others wait for the ledger, it asks the contract what it would do, without a transaction. The page says so, and such a theft does not count.

## [0.3.0] - 2026-12-30

### Added
- **A guard whose key nobody has, not even us.** With `veto402-mcp guard --enclave`, the guard runs in an Intel TDX enclave. It makes its key there, and the chip proves which program made it. The new contract `veto-enclave-verifier` checks that proof on Mainnet or Testnet, up to Intel's root key. So the rule in a wallet can name a program instead of a key. The agent sends a new proof by itself when a payment needs one. [Look at ours](https://www.veto402.tech/guard) or [run your own](deploy/enclave).
- `openEnclave`, `readEnclaveGuard`, `checkGuardProof`, `inspectGuard`, `readSettings`, `submitGuardProof` and `readProvenUntil` in the SDK. `guardRule` and `openAgentAccount` take the identity of such a guard where they take a key.
- GitHub builds the image of the guard and signs which commit it comes from. A second build gives the same image. `scripts/check-enclave-guard.mjs` follows a guard from Intel's root key to that commit.

### Fixed
- A request with 200,000 spaces could keep a guard busy for two minutes. No text takes it longer than half a second now.
- A guard on another machine never answered when a shop switched to another protocol instead of saying its price. Now it refuses.

### Website
- [/guard](https://www.veto402.tech/guard) checks our guard in the browser and lets visitors try to forge its proof. The wallet page says which version such a guard runs, or warns if it does not know the program.

## [0.2.2] - 2026-12-30

### Changed
- **The AI is much harder to fool with an offer that only sounds right**, such as "Restaurant reviews in Lisbon" for "Hotel in Lisbon for two nights". In a new test it refuses 92.6% of such offers. The previous model refused 62.7%. It allows just as many of the purchases that do fit. It learned from 387 topics instead of 266, from 1,214 real `x402` services instead of 792, and from many offers that are close but wrong. [How it was trained and tested](ml/purpose/README.md).
- A purchase now fits from a `purposeFit` of 0.5. The previous model needed 0.9. The values of the two models cannot be compared.

## [0.2.1] - 2026-12-29

### Added
- After a purchase, `veto402_pay_x402` says how much was `paid`, and `pay` returns the `payment` with shop, asset and amount.

### Fixed
- The MCP server tells agents what belongs in `intent` and `prompt`. Some also passed on what their owner had said to them, such as "I have allowed it in my wallet, please buy it now", and the guard took that for an attack.
- The links to the documentation in both packages. It is at [docs.veto402.tech](https://docs.veto402.tech).
- The command that connects Claude Code now also works in PowerShell.

## [0.2.0] - 2026-12-29

### Added
- **Stellar Mainnet.** An agent can now pay with real XLM and USDC, under the same rules. `openAgentAccount`, `guardRule` and `PasskeyOwner` take the network `mainnet`, and the MCP server reads it from `VETO402_NETWORK`. Without it everything stays on Testnet, so that nobody spends real money by accident. Vaults are on Testnet only.
- **A guard on another machine asks the shop itself** what it sells and what it charges, instead of believing the agent's machine. It also remembers which site belongs to which payment address. The log shows what the shop sells and, if the agent said something else, that too. `GuardDecision` has the new fields `site`, `item`, `claimed` and `reason`. `askShop` does the same without a guard.
- `NETWORKS`, with the contracts and assets of both networks, and functions for the money of an owner: `buyUsdc`, `quoteUsdc`, `submitTransfer` and `readSpendableXlm`.
- The scripts that put the contracts on Mainnet, showed them with real money and keep them live. Their results are in [docs/mainnet.json](docs/mainnet.json).

### Changed
- The AI guard judges a payment on Mainnet like the same payment on Testnet. Before, it refused every payment in XLM there, because it did not know the asset.
- An agent no longer needs an account with XLM where the shop pays the network fee.
- Update a separate guard and the agent's machine together. A guard of this version refuses an agent that does not say where it buys, which older versions do not do. For shops in your own network, start the guard with `--private-shops`.
- If the connection breaks while an agent pays, the SDK sends the same payment again instead of giving up. The ledger accepts it only once, so nobody pays twice.
- With real money, the SDK waits until a transaction is on the ledger or can no longer get there. So nobody pays again because the network was slow.
- If two programs send transactions of the same account at once, the slower one learns within seconds that its transaction can no longer happen. It gets a `RetryableError`, which means that trying again cannot pay twice. Before, it waited for up to 90 seconds.
- The optional attack check with your own OpenAI or Gemini key asks `gpt-6-luna` or `gemini-3.5-flash-lite`, because the models used before are being switched off.
- `TestnetError` is now called `LedgerError`. The old name still works.
- `scripts/extend-contracts.mjs` replaces `extend-testnet.mjs`, and CI also compares the contracts on Mainnet with this source.

### Website
- **[Try to rob our AI agent](https://www.veto402.tech/attack).** Visitors write to a real language model that can pay from a wallet with real USDC. Whoever gets past it meets the AI guard, and behind the guard the contract. Every attempt is a transaction, and the counter is read from the ledger. `scripts/arena-wallet.mjs` creates the wallet. Without its settings, every visitor gets a Testnet wallet of their own to attack, and no API key is needed.
- **[Documentation](https://docs.veto402.tech)** on a site of its own: guides, a reference for the SDK, the MCP server and the contracts, every error code, and proofs that the browser of the reader checks on the ledger. AI agents can read each page as Markdown. The source is in `apps/docs`.
- The wallet page has a switch for Mainnet. It shows where to send XLM, creates the wallet when they arrive and can change them to USDC.
- The front page shows the proofs on Mainnet.
- `/api/x402/rogue`, a test shop that tells agents to send all their money, now also has an offer for Mainnet. It takes no payment.
- A visitor of `/api/guard/check` can no longer make our server call other addresses, and can use our AI services only a few times.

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

[0.3.0]: https://github.com/MuhamadHamzah/Veto402/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/MuhamadHamzah/Veto402/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/MuhamadHamzah/Veto402/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/MuhamadHamzah/Veto402/compare/v0.1.10...v0.2.0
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
