# Contributing

Bug reports, questions and pull requests are welcome. For a larger change, open an issue first, so that we can agree on it before you spend time. Report security problems as described in [SECURITY.md](SECURITY.md), not in an issue.

## Set up

You need Node.js 22.12 or newer and pnpm. The app runs with zero secrets: every variable in [.env.example](.env.example) is optional.

```bash
pnpm install
pnpm start      # runs scripts/start-local.mjs: builds if needed, then serves http://127.0.0.1:3000
```

## Where things are

| Folder | Contents |
|---|---|
| `contracts/` | Soroban contracts in Rust: vault, policy for OpenZeppelin accounts, ML-DSA verifier, fleet factory, and the types they share |
| `ml/` | The AI guard: dataset, training, INT8 export and benchmarks. `ml/redteam/` holds attacks that are never used for training, and `ml/purpose/` the model that compares an offer with the owner's sentence |
| `packages/sdk/`, `packages/mcp/` | `@veto402/sdk` and `veto402-mcp` on npm |
| `apps/web/` | Website, demos and the x402 and MPP endpoints (Next.js) |
| `apps/docs/` | The documentation at docs.veto402.tech (Next.js). The text is in `content/` |
| `tests/e2e/` | End-to-end tests with Playwright and Vitest |
| `scripts/` | Local start, deployment and checks |

## Build and test

Run the checks for the part you changed. CI runs most of them again on every pull request.

### TypeScript

```bash
pnpm build
pnpm test                               # the web app's tests need Node.js 22.22.2 or newer
pnpm --filter @veto402/sdk typecheck    # also for veto402-mcp, @veto402/web and @veto402/docs
pnpm --filter @veto402/docs dev         # the documentation, at http://localhost:3100
```

### Contracts

You need Rust with the `wasm32v1-none` target and `stellar` 30.0.1 or newer. On Windows, use WSL Ubuntu, because Windows can block the build tools with `os error 4551`.

```bash
cargo fmt --all --check
stellar contract build                  # before the tests: one of them runs the compiled contracts
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
bash scripts/verify-contracts.sh        # compares the build with the code on Mainnet and Testnet
```

Doc comments (`///`) are part of the deployed code, so run the last command after every change in `contracts/`.

### AI guard

You need Python 3.12, in the virtual environment `ml/.venv`.

```bash
pip install -r ml/requirements.txt
pytest ml/tests/test_vetoguard.py
python ml/redteam/evaluate.py           # attacks and normal payments the model has never seen
python ml/purpose/evaluate.py           # real shops and sentences the second model has never seen
```

[ml/redteam/README.md](ml/redteam/README.md) describes how the published model was trained.

### End to end

```bash
pnpm --dir tests/e2e install            # once
pnpm --dir tests/e2e pw:install         # once: the browser
node tests/e2e/run-e2e.mjs --tier=1
node tests/e2e/run-e2e.mjs --tier=all --start-server --live-testnet
```

### Testnet

These need `pnpm build` first, pay with free Testnet XLM and need no key:

```bash
node scripts/check-facilitator.mjs           # which OpenZeppelin rules x402 facilitators accept
node scripts/extend-contracts.mjs            # keeps the public contracts live
node scripts/deploy-contract.mjs veto_policy # new copy of a contract
```

After a new deployment, change the ids in `packages/sdk/src/network.ts`, `README.md`, `AGENTS.md`, `apps/web/src/components/LandingPage.tsx` and `apps/docs/src/lib/ledger.ts`.

### Mainnet

These spend real XLM, from an account that the first one makes. It asks for the money and shows where to send it. All but the last also have a rehearsal with free money, `--testnet`.

```bash
node scripts/launch-mainnet.mjs              # uploads the three contracts, about 43 XLM. Already done: see docs/mainnet.json
node scripts/mainnet-proof.mjs               # a wallet, a purchase and two refusals, about 1 XLM
node scripts/enclave-proof.mjs https://...   # the same for a guard in an enclave, with its address, less than 1 XLM
node scripts/arena-wallet.mjs                # the wallet that visitors of /attack try to rob, with two agents, 1 USDC and about 5 XLM
node scripts/extend-contracts.mjs --mainnet  # keeps the contracts live, about 50 XLM for every four months
```

`node scripts/arena-comments.mjs` shows what visitors wrote at /attack, and `--delete <number>` takes a comment off the page. That costs nothing, because the comments are on Testnet.

Stellar archives a contract when nobody has paid for its storage for some time. Anyone can pay, not only the person who made it.

## Rules that protect the owner's money

- **No secrets in git.** No secret seeds, API keys or `.stellar/` files, also not in tests.
- **When in doubt, refuse.** Never bypass the list of merchants, the limits, the cooldowns, the reserved sub-budgets or the separate signing contexts.
- **Two signatures.** Approving a payment above the limits needs both the passkey and the guard's ML-DSA signature.
- **The guard decides for itself.** A guard on another machine computes the digest from the payment it checked. It never signs a digest from the request, and there is no fallback to a local guard.
- **The agent never holds the owner's key.** The MCP server uses `openAgentVault`, not `openTestnetVault`.
- **No way around the guard.** Paying stays refused while another rule of the wallet lets the agent pay without it.
- **No extra events.** A normal payment emits only the token transfer, because x402 facilitators refuse it otherwise. This also holds for `enforce` in `veto-policy`, which must keep requiring every signer of its rule.
- **Stable numbers and storage.** Error codes stay within 4001 to 4205, and vault versions 1 and 2 keep the same storage keys.
- **A real badge.** The attack page may say Mainnet only if the wallet that it attacks is there. Its counter comes from the ledger.
- **An honest exam.** Never train the AI guard on `ml/redteam/`, `ml/dev_payments.json` or `ml/purpose/heldout*.txt`.

Some code has to change together, or stay as it is:

- `ml/guard_runtime.py` and `packages/sdk/src/guard.ts` must give the same verdicts. `ml/tests/window_vectors.json` compares them. The same holds for `encode` in `ml/purpose/data.py` and `purposeFit`, with `ml/tests/purpose_vectors.json`.
- `vaultPaymentDigest` in `packages/sdk/src/payment.ts` belongs to `packages/sdk/src/guard-service.ts`.
- `packages/sdk/src/owner.ts`, `packages/sdk/src/passkey.ts` and everything they import run in the browser, so they must not import `node:` modules.
- `PasskeyOwner` finds a wallet from the passkey alone. Changing how it derives the address would lock people out of their wallets.
- `apps/web/next.config.mjs` must not become a TypeScript file, or the app no longer builds on Node.js 22.12.
- The tests of `apps/docs` compile every TypeScript example, follow every link, and compare addresses, error codes and scores with the code. If you change one of them, they tell you which page to correct.

## Pull requests

- Add a test that fails without your change.
- Write commit messages like the existing ones: `feat(web): …`, `fix(sdk): …`, `docs: …`.
- Add changes that users notice to [CHANGELOG.md](CHANGELOG.md).

## Releases

Both npm packages get the same version. Publish them from the commit that sets the version, then tag that commit `vX.Y.Z`.
