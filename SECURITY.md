# Security Policy

Veto402 runs on Stellar Mainnet and Testnet. We [audited its contracts ourselves](#our-own-audit), but nobody outside has yet. On Mainnet, keep only small amounts in a wallet that an agent uses, and set limits that you can afford to lose.

## Our own audit

On 1 January 2027, we read the three contracts on Mainnet line by line, about 1,500 lines without the tests, and looked for a way to get money out of a wallet that its owner did not allow. **We found none.** We also wrote this code, so this does not replace an audit by somebody else.

| Somebody tries to | Why it fails | Tests |
|---|---|---|
| pay without the guard, or sign in its place | The policy wants a signature from everybody whom the rule names, and the account refuses all others | `the_guard_cannot_be_left_out`, `nobody_else_can_sign_in_place_of_the_guard` |
| pay another shop or too much, with both signatures | The policy allows only a `transfer` to an approved shop, within the limits | `a_fooled_guard_does_not_help_a_thief` |
| change the limits or the sentence | Only the owner of the wallet can | `only_the_owner_changes_the_limits`, `a_fooled_agent_cannot_change_what_it_may_buy` |
| use up, change or remove the limits of another wallet | Everything that the policy writes needs the permission of that wallet | `a_stranger_cannot_use_up_or_change_another_accounts_limits` |
| forge a signature of the guard | The contract checks the key, and Stellar itself the signature | `rejects_official_nist_acvp_invalid_vectors` |
| forge the proof of an enclave | Four signatures have to lead to Intel's root key, which nobody can change in the contract | `a_perfect_forgery_only_lacks_intels_signature` |
| use the proof of another program, key or date | The contract keeps program, key and date together, and a signature counts only if all three fit | `another_program_cannot_sign_and_cannot_disturb_the_guard`, `a_proof_only_counts_for_the_key_and_the_date_in_it` |

The payments in these tests go through unmodified accounts of OpenZeppelin, versions 0.7 and 0.8. `cargo test --workspace` runs all of them, and so does GitHub on every change.

What an owner should know:

- **Two daily limits at once.** The 24 hours start with a payment, so up to two daily limits can be spent within a short time.
- **A rule without signers.** It needs no signature, so anybody could pay your approved shops with your money, within your limits. The wallet page and the SDK always name the agent and the guard. Take care if you write such a rule yourself.

On that day, no package in the contracts had a known weakness at [osv.dev](https://osv.dev). You can check yourself [that the contracts on the ledger are this code](https://docs.veto402.tech/reference/contracts#is-this-really-our-code). We did not check OpenZeppelin's account contract, Stellar itself or Intel's chips. The vaults are on Testnet only and not part of this audit.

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
