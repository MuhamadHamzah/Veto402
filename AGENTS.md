# AGENTS.md — Contributor & AI-Agent Guide for Veto402

Veto402 is a 3-tier agentic payment firewall and quantum-safe smart vault on **Stellar Protocol 28 & 30** (`soroban-sdk 30.1.0`, `CAP-84`, `CAP-85`, `CAP-87`, `CAP-88`). All local workflows, the sovereign `VetoGuard-ONNX` guardrail, built-in `x402` v2 / `MPP` merchant endpoints, and the Next.js control plane run with **zero secrets / no API keys required**.

---

## 1. Repository Structure

```text
.
├── contracts/                  # Soroban Protocol 28/30 Rust smart contracts
│   ├── veto-types/             # Shared types, VetoError (4001..=4205), OZ v0.8.0 ABI, framing
│   ├── veto-mldsa-verifier/    # 33B Hash-Committed CAP-87 ML-DSA-44/65/87 external verifier
│   ├── veto-policy/            # Policy for existing OpenZeppelin smart accounts (0.7 and 0.8)
│   ├── veto-vault/             # 3-Tier smart vault (v1) + CAP-84 W... muxed sub-budgets
│   ├── veto-vault-v2/          # CAP-85 ExternalRef upgrade target (version() == 2)
│   └── veto-fleet-factory/     # CAP-85 ExternalRef factory (init, deploy_vault, upgrade_fleet)
├── ml/                         # Sovereign VetoGuard-ONNX dataset, training, INT8 export & eval
│   ├── .venv/                  # Python 3.12 virtualenv (gitignored)
│   ├── redteam/                # Held-out attacks and normal payments; never used for training
│   └── artifacts/              # vetoguard_int8.onnx (<25 MB), vocab/tokenizer, BENCHMARKS.md
├── packages/
│   ├── sdk/                    # @veto402/sdk TypeScript SDK
│   └── mcp/                    # veto402-mcp stdio MCP server (@modelcontextprotocol/sdk)
├── apps/web/                   # Next.js App Router: /attack demo, /wallet, /app control plane, /owner, x402/MPP API routes
├── tests/e2e/                  # Vitest & Playwright E2E suite (Tiers 1–4 + frozen TEST_IDS)
└── scripts/                    # 1-command startup (start-local.mjs), Testnet deployment, facilitator check
```

---

## 2. 1-Command Zero-Secret Local Startup

Start the Next.js control plane and built-in `x402` / `MPP` / `VetoGuard-ONNX` endpoints with **zero secrets** and **zero external API keys**:

```bash
pnpm install
pnpm start
# or directly:
node scripts/start-local.mjs
```

- **Environment variables (optional)**:
  - `PORT` or `VETO_PORT` (default `3000`, integer `1..65535`)
  - `HOSTNAME` (default `127.0.0.1`; the name of the computer is ignored, because some shells set it)
  - Optional BYOK LLM adapters (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `OLLAMA_BASE_URL`) — leave unset for zero-secret operation; any missing or failing BYOK provider falls back automatically to local `VetoGuard-ONNX` INT8 inference.
- `scripts/start-local.mjs` builds the SDK and `apps/web` if `.next` build artifacts are absent, fails fast on port collisions, and forwards `SIGTERM`/`SIGINT` cleanly.

---

## 3. Build, Lint & Test Commands

### 3.1 Soroban Contracts (WSL Ubuntu Toolchain Rule)

> **Windows Note (`os error 4551`)**: Native Windows Rust builds can trigger Windows Application Control (`os error 4551`) when running proc-macros or host tests. Always build, lint, and test `contracts/` inside **WSL Ubuntu** (`stellar >= 30.0.1`, `soroban-sdk 30.1.0`, `rustc >= 1.94.0`).

```bash
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
cargo fmt --all --check
stellar contract build
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

- `stellar contract build` writes Protocol `v30` Wasm binaries to `target/wasm32v1-none/release/`:
  - `veto_mldsa_verifier.wasm`
  - `veto_policy.wasm`
  - `veto_vault.wasm`
  - `veto_vault_v2.wasm`
  - `veto_fleet_factory.wasm`
- Run `stellar contract build` **before** `cargo test --workspace` so `test_cap85_real_wasm_v1_to_v2_fleet_upgrade` exercises the freshly compiled `.wasm` binaries.
- The tests of `veto-policy` run against unmodified OpenZeppelin contracts from Testnet (`contracts/veto-policy/fixtures/`). Keep them passing for both account versions.

### 3.2 Sovereign AI Guardrail (`ml/.venv`, Python 3.12)

```bash
# Once: python -m venv ml/.venv. Activate it (Windows: ml\.venv\Scripts\activate, POSIX: source ml/.venv/bin/activate)
pip install -r ml/requirements.txt     # once; evaluate.py alone needs only onnxruntime and numpy
python ml/generate_dataset.py          # synthetic train/val/test sets, deterministic
node ml/fetch_corpora.mjs              # public corpora + pretrained base model (see its header for the one-time install)
python ml/train.py                     # CUDA or DirectML recommended; writes ml/checkpoints
python ml/export.py                    # INT8 model, parity and window vectors, BENCHMARKS.md
python ml/redteam/evaluate.py          # held-out attacks and normal payments
pytest ml/tests/test_vetoguard.py
```

- `ml/guard_runtime.py` and `packages/sdk/src/guard.ts` implement the same windowing and verdict. Change both together; `ml/tests/window_vectors.json` checks them against each other.
- Never train on `ml/redteam/` or `ml/dev_payments.json`, and do not tune on individual errors of `ml/redteam/`. How the published model was trained: `ml/redteam/README.md`.

### 3.3 TypeScript Workspace (`packages/` & `apps/web/`)

```bash
pnpm install
pnpm build                 # runs pnpm -r build (@veto402/sdk, veto402-mcp, @veto402/web)
pnpm test                  # runs pnpm -r test (Vitest suites)
pnpm --filter @veto402/sdk typecheck
pnpm --filter veto402-mcp typecheck
pnpm --filter @veto402/web typecheck
```

- `pnpm start` works with Node.js 22.12 or newer. The unit tests of the web app need 22.22.2, because of `jsdom`.
- `apps/web/next.config.mjs` must not become a TypeScript file: Next.js could then not build the app on Node.js 22.12.

`.github/workflows/ci.yml` runs the contract tests, the TypeScript tests and the held-out guard check on every push to `main`. Its quick-start job starts the app with only the two commands of the README, on Linux, macOS and Windows. It must not build anything else first. Unit tests only catch a hang: the 20 ms limit depends on the machine and is checked by `ml/tests` and `tests/e2e`.

### 3.4 Testnet Scripts (`scripts/`)

They need `pnpm build` first, pay with free Friendbot XLM and need no key:

```bash
node scripts/check-facilitator.mjs           # which OpenZeppelin rules x402 facilitators accept; pays nothing
node scripts/extend-testnet.mjs              # keeps the public contracts live, since Testnet archives unused ones
node scripts/deploy-contract.mjs veto_policy # new copy of a contract without owner or settings
```

After a new deployment, change the ids in `packages/sdk/src/ledger.ts`, `README.md` and `apps/web/src/components/LandingPage.tsx`.

`bash scripts/verify-contracts.sh` (in WSL) rebuilds the contracts and compares them with the code on Testnet. `.github/workflows/testnet-code.yml` runs it on every push. If you change the source of a contract without deploying it again, let the script build the deployed one from the last commit that matches, as it does for the verifier. Doc comments (`///`) are part of the deployed code too, so run the script after every change in `contracts/`.

### 3.5 End-to-End Verification (`tests/e2e/`)

```bash
pnpm --dir tests/e2e install           # once: this suite has its own dependencies
pnpm --dir tests/e2e pw:install        # once: the browser
pnpm --dir tests/e2e typecheck
pnpm --dir tests/e2e test:smoke
node tests/e2e/run-e2e.mjs --list
node tests/e2e/run-e2e.mjs --tier=1
node tests/e2e/run-e2e.mjs --tier=all --start-server --live-testnet
```

---

## 4. SDK & MCP Server Usage

### `@veto402/sdk` (`packages/sdk`)
Core exports:
- `MldsaSigner` — FIPS 204 ML-DSA-44/65/87 keygen, 33-byte hash commitment (`1B alg_id || 32B sha256(pk)`), and CAP-87 domain-context `SigData` framing (`veto402:risk-ok:v1`, `veto402:policy-update:v1`, `veto402:asset-limit:v1`, `veto402:killswitch:v1`).
- `VetoPolicyClient` — Soroban transaction & OZ `AuthPayload` / `AuthDigestPreimage` builders, CAP-84 `W...` muxed address helpers (`encodeMuxedAddress`, `decodeMuxedAddress`), and CAP-85 fleet factory invocations (`deploy_vault`, `upgrade_fleet`).
- `VetoGuardClient` — Local `VetoGuard-ONNX` INT8 inference (`ml/artifacts/vetoguard_int8.onnx`) with optional BYOK fallback, classifying `SAFE`, `DIRECT_PROMPT_INJECTION`, `INDIRECT_X402_INJECTION`, and `PAYLOAD_MISMATCH`.
- `openTestnetVault`, `readTestnetVault`, `submitEscalation*`, `submitSubBudget*`, `submitFleet*`, `submitKillSwitch` (`src/testnet.ts`) — Real Stellar Testnet vault operations shared by the web app and the MCP server. `openTestnetVault` derives all keys from one seed (tests and the hosted `/app` demo). `openAgentVault` never holds the owner key; the MCP server must use it.
- `guardRule`, `openAgentAccount`, `readAgentAccess` (`src/smart-account.ts`, also `@veto402/sdk/smart-account`) — the same protection for an OpenZeppelin smart account that already exists. `guardRule` makes the rule that the owner adds in their wallet. Paying must stay refused while another rule lets the agent pay without the guard (`checkAgentAccess`). `submitAccountTheft` powers the `/attack` demo.
- `PasskeyOwner` (`src/passkey.ts`, also `@veto402/sdk/passkey`) — creates and changes an OpenZeppelin smart account with a passkey. The `/wallet` page is built with it. The passkey's user id is the seed of the account that pays the fees; it must never get a right on the wallet. Without a server that remembers wallets, their address must stay derivable from the passkey alone, so do not change how `PasskeyOwner` derives it.
- `src/payment.ts` — what vaults and smart accounts share: the digest that both signatures cover, for account versions 0.7 and 0.8, and the guard on this or another machine. Change `vaultPaymentDigest` only together with `src/guard-service.ts`.
- `createGuardService`, `requestCoSignature` (`src/guard-service.ts`) — the guard on its own machine (`veto402-mcp guard`). It must compute the digest itself from the payment it checked, never sign a digest from the request, and never fall back to a local guard.
- `VaultOwner` (`src/owner.ts`, also `@veto402/sdk/owner`) — the owner side: merchants, limits per asset, kill switch. It, `src/passkey.ts` and everything that these two import must stay browser-safe (no `node:` imports), because owners sign in the browser.
- `VetoX402Client` — Spec-compliant HTTP `402` client supporting `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` (`x402` v2) and `WWW-Authenticate` / `Authorization` / `Payment-Receipt` (`MPP`).

### `veto402-mcp` (`packages/mcp`)
Stdio MCP server built with `@modelcontextprotocol/sdk`:

```bash
node packages/mcp/dist/index.js
```

Registered MCP tools:
- `veto402_get_policy` (`{ vaultAddress? }`) — reads the policy and lockdown status from the Testnet ledger, or the rules of the smart account that the server pays from; returns an error when no contract exists. Never return default limits instead.
- `veto402_check_risk` (`{ payload, prompt?, intent? }`) — runs `VetoGuard-ONNX` prompt-injection & payload-mismatch verification.
- `veto402_pay_x402` (`{ url, vaultAddress?, intent?, prompt? }`) — executes guarded HTTP `402` checkout from the OpenZeppelin account in `VETO402_ACCOUNT`, or else from the server's own Testnet vault (agent seed in `~/.veto402`, override with `VETO402_HOME` or `VETO_VAULT_SEED`; the owner's public key comes from `VETO402_OWNER_KEY`) with ML-DSA-44 risk co-signing on `SAFE` verdicts and fail-closed rejection on injection/mismatch.

---

## 5. Security & Integrity Invariants for Agents

1. **Zero Secrets in Git**: Never commit or embed Stellar secret seeds (`S...`), BYOK API keys, or `.stellar/` key files into tracked source, tests, `.env.example`, `README.md`, or `AGENTS.md`.
2. **Preserve Frozen Contracts & Selectors**: Keep `VetoError` codes strictly within `4001..=4205`, preserve CAP-85 `v1`/`v2` `DataKey` storage compatibility, and never alter frozen `TEST_IDS` in `tests/e2e/fixtures/selectors.ts`.
3. **Fail-Closed Guardrails**: Never bypass Tier 0 allowlists, per-tx/daily caps, CAP-88 dual-window cooldowns (`ledger_delta` AND `sec_delta`), CAP-84 `ReservedSubBudget` isolation, or CAP-87 domain-context checks. Tier 1 `approve_escalation` must keep requiring both the passkey and the ML-DSA-44 risk signature. Policy caps count XLM only; every other asset needs its own owner-signed limit. A Tier 0 payment must emit no event besides the token transfer, because x402 facilitators refuse it otherwise. The same holds for `enforce` in `veto-policy`, which must also keep requiring every signer of its rule: the account does not check that itself once a rule has a policy.
4. **Honest Scope**: Veto402 targets Stellar Testnet (Protocol 28 & 30) and local zero-secret demonstration; it has not undergone a third-party mainnet security audit.
