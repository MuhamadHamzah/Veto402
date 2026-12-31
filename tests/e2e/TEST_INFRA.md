# Veto402 E2E Test Infrastructure (`TEST_INFRA.md`)

## 1. Test Philosophy & Methodology

The Veto402 E2E suite (`tests/e2e/`) is an **opaque-box, requirement-driven verification harness** derived from `ORIGINAL_REQUEST.md` (R1–R5 & Acceptance Criteria) and `PROJECT.md` (Features #1–#14 & Interface Contracts).

- **Opaque-Box Isolation**: `tests/e2e/pnpm-workspace.yaml` defines `packages: []` so the E2E suite is completely isolated from the root workspace and never imports `packages/*/src/`, `apps/web/src/`, or `ml/*.py`. It interacts strictly through compiled artifacts (`target/wasm32v1-none/release/*.wasm`, `ml/artifacts/*`, `packages/*/dist/`), CLI tools (`cargo`, `stellar`, `pytest`, `pnpm`), stdio MCP (`packages/mcp/dist/index.js`), HTTP/JSON APIs, Soroban Testnet RPC, and rendered Playwright Chromium UI controls (`TEST_IDS`).
- **4-Tier Verification Pyramid + Smoke Suite**:
  - **Smoke (`fixtures/smoke.test.ts` — Vitest)**: Self-contained pre-milestone sanity checks on pure-TS cryptographic framing, ML-DSA-44/65/87, CAP-84 `W...` StrKeys, CAP-88 cooldown math, x402 v2 / MPP / CORS codecs, frozen `TEST_IDS`, and zero-secret env scanners.
  - **Tier 1 (`@tier1` — Category-Partition Primary Behavior)**: Happy-path verification of every feature, Wasm ABI, Rust test suite, ONNX inference/pytest parity, `@veto402/sdk`, `veto402-mcp`, Next.js APIs + Vitest, UI flows, Testnet proofs, 1-command startup, and docs.
  - **Tier 2 (`@tier2` — Boundary-Value Analysis & Negative Testing)**: Boundary inputs (`255B`/`256B` contexts, `MAX_EXTERNAL_KEY_SIZE=256`, `MAX_SIGNERS=15`, `MAX_POLICIES=5`, `u64::MAX`, `delta_t == 0s`, `>=25MB` model size), malformed/forged signatures, prompt injections, port collisions/invalid ports, and broken doc links.
  - **Tier 3 (`@tier3` — Pairwise Cross-Feature Integration)**: 2-way integration combinations across contracts, ML ONNX, `@veto402/sdk`, `veto402-mcp`, Next.js APIs, Control Plane UI, Testnet RPC, and `scripts/start-local.mjs`.
  - **Tier 4 (`@tier4` — Real-World Application Scenarios)**: End-to-end user/agent workloads (`T4-S1`..`T4-S12`) exercising full multi-step browser + WebAuthn virtual authenticator + MCP + cold-start zero-secret flows.

---

## 2. Suite Inventory & Verified Counts

| Suite / File | Tier / Tag | Test Count | Feature IDs Covered |
|---|---|---|---|
| `tests/e2e/fixtures/smoke.test.ts` | Smoke (Vitest) | **6** | Pure-TS crypto, framing BVA, CAP-84 `W...`, CAP-88, x402/MPP/CORS, `TEST_IDS`/env |
| `tests/e2e/tiers/tier1.contracts.spec.ts` | Tier 1 (`@tier1`) | **33** | `T1-F1` (5), `T1-F2` (5), `T1-F3` (5), `T1-F4` (5), `T1-F5` (5), `T1-F6` (8) |
| `tests/e2e/tiers/tier1.ai-sdk-mcp.spec.ts` | Tier 1 (`@tier1`) | **26** | `T1-F7` (6), `T1-F8` (5), `T1-F9` (5), `T1-F10` (5), `T1-F11` (5) |
| `tests/e2e/tiers/tier1.web-testnet.spec.ts` | Tier 1 (`@tier1`) | **27** | `T1-F12` (6), `T1-F13` (6), `T1-F15` (5), `T1-F17` (10) |
| **Tier 1 Subtotal** | `@tier1` | **86** | **All 14 features >= 5 Tier 1 tests each** |
| `tests/e2e/tiers/tier2.contracts.spec.ts` | Tier 2 (`@tier2`) | **32** | `T2-F1` (5), `T2-F2` (5), `T2-F3` (5), `T2-F4` (5), `T2-F5` (5), `T2-F6` (7) |
| `tests/e2e/tiers/tier2.ai-sdk-mcp.spec.ts` | Tier 2 (`@tier2`) | **25** | `T2-F7` (5), `T2-F8` (5), `T2-F9` (5), `T2-F10` (5), `T2-F11` (5) |
| `tests/e2e/tiers/tier2.web-testnet.spec.ts` | Tier 2 (`@tier2`) | **27** | `T2-F12` (5), `T2-F13` (7), `T2-F15` (5), `T2-F17` (10) |
| **Tier 2 Subtotal** | `@tier2` | **84** | **All 14 features >= 5 Tier 2 tests each** |
| `tests/e2e/tiers/tier3.pairwise.spec.ts` | Tier 3 (`@tier3`) | **18** | `T3-P01` .. `T3-P18` (2-way pairwise combinations) |
| `tests/e2e/tiers/tier4.scenarios.spec.ts` | Tier 4 (`@tier4`) | **13** | `T4-S1` .. `T4-S13` (realistic end-to-end scenarios) |
| **Total Playwright Specs** | `@tier1`–`@tier4` | **201** | Across 8 `.spec.ts` files |
| **Grand Total E2E Suite** | **Smoke + T1–T4** | **207** | **6 Vitest + 201 Playwright** |

---

## 3. Complete Feature Inventory Mapping (`PROJECT.md` #1–#14)

Every feature in `PROJECT.md` satisfies the minimum coverage thresholds (`>= 5` Tier 1, `>= 5` Tier 2, plus Tier 3 pairwise and Tier 4 workload scenarios where applicable):

| # | `PROJECT.md` Feature | `ORIGINAL_REQUEST.md` Req | Spec Groups / Test IDs | T1 | T2 | T3 | T4 | Smoke | Threshold Status |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `veto-types` & OZ v0.8.0 ABI Mirror | R1 | `T*-F1-03`, `T1-F6-01,05..08`, `T2-F6-03..07`, `T3-P06,P15,P16` | 6 | 6 | 3 | 0 | 1 | **PASS** (6 T1, 6 T2, 3 T3, 1 Smoke) |
| 2 | `veto-mldsa-verifier` (CAP-87 44/65/87, 33B commit) | R1 | `F2` (`T*-F2-01..05`), `T1-F6-02`, `T3-P01,P16` | 6 | 5 | 2 | 0 | 2 | **PASS** (6 T1, 5 T2, 2 T3, 2 Smoke) |
| 3 | `veto-vault` & `veto-vault-v2` 3-Tier Policy (CAP-88, Passkey, Kill-Switch) | R1 | `F3` (`T*-F3-01..05`), `T1-F6-03`, `T2-F6-01,02`, `T3-P02,P03,P04,P16,P18`, `T4-S1,S2,S4,S5` | 6 | 7 | 5 | 4 | 1 | **PASS** (6 T1, 7 T2, 5 T3, 4 T4) |
| 4 | CAP-84 `W...` Muxed Sub-Budgets | R1 | `F4` (`T*-F4-01..05`), `T3-P02,P11,P12`, `T4-S3` | 5 | 5 | 3 | 1 | 1 | **PASS** (5 T1, 5 T2, 3 T3, 1 T4) |
| 5 | `veto-fleet-factory` (CAP-85 `ExternalRef`) | R1 | `F5` (`T*-F5-01..05`), `T1-F6-04`, `T3-P04,P13,P17`, `T4-S6` | 6 | 5 | 3 | 1 | 0 | **PASS** (6 T1, 5 T2, 3 T3, 1 T4) |
| 6 | `VetoGuard-ONNX` Training, INT8 Export & Benchmarks | R3, AC | `F7` (`T1-F7-01..06`, `T2-F7-01..05`), `T1-F1-04`, `T1-F10-01,02`, `T2-F10-04`, `T1-F17-02`, `T2-F17-05`, `T3-P03,P05`, `T4-S2,S8` | 10 | 7 | 2 | 2 | 1 | **PASS** (10 T1, 7 T2, 2 T3, 2 T4) |
| 7 | `@veto402/sdk` TypeScript SDK | R2, AC | `F8` (`T*-F8-01..05`), `F9` (`T*-F9-01..05`), `F10` (`T*-F10-01..05`), `T1-F11-05`, `T3-P01..P03,P05..P08,P11,P17`, `T4-S8` | 16 | 15 | 9 | 1 | 0 | **PASS** (16 T1, 15 T2, 9 T3, 1 T4) |
| 8 | `veto402-mcp` MCP Server | R2, AC | `F11` (`T*-F11-01..05`), `T3-P09`, `T4-S7` | 5 | 5 | 1 | 1 | 0 | **PASS** (5 T1, 5 T2, 1 T3, 1 T4) |
| 9 | Built-in `x402` V2 & `MPP` API Endpoints (`/api/vault/*` + CORS + Vitest) | R3, AC | `F12` (`T1-F12-01..06`, `T2-F12-01..05`), `T3-P07..P10`, `T4-S1,S2,S7,S8` | 6 | 5 | 4 | 4 | 1 | **PASS** (6 T1, 5 T2, 4 T3, 4 T4) |
| 10 | Enterprise Control Plane UI (`apps/web`, 67 `TEST_IDS`) | R4, AC | `F13` (`T1-F13-01..06`, `T2-F13-01..07`), `T3-P10,P12,P18`, `T4-S1..S6,S8` | 6 | 7 | 3 | 7 | 1 | **PASS** (6 T1, 7 T2, 3 T3, 7 T4) |
| 11 | 1-Command Zero-Secret Local Startup (`scripts/start-local.mjs`) | R5, AC | `T1-F17-03,04,06,07,08` (+ `T1-F1-05`), `T2-F17-01,03,06,07,08` (+ `T2-F1-05`), `T3-P14`, `T4-S8` | 5 (+1) | 5 (+1) | 1 | 1 | 1 | **PASS** (5 T1, 5 T2, 1 T3, 1 T4) |
| 12 | Live Stellar Testnet Deployment & Proofs | R5, AC | `F15` (`T*-F15-01..05`), `T3-P13,P15`, `T4-S1,S5,S6` | 5 | 5 | 2 | 3 | 0 | **PASS** (5 T1, 5 T2, 2 T3, 3 T4) |
| 13 | Open-Source Docs (`README.md`, `CONTRIBUTING.md`) | R5, AC | `T1-F17-01,02,05,09,10`, `T2-F17-02,04,05,09,10`, `T3-P14,P15`, `T4-S8` | 5 | 5 | 2 | 1 | 0 | **PASS** (5 T1, 5 T2, 2 T3, 1 T4) |
| 14 | E2E Verification, Visual Browser QA & Tier 5 Hardening | AC | Entire `tests/e2e/` (`smoke` + T1–T4 + `run-e2e.mjs` + `TEST_INFRA.md` + M6) | — | — | — | — | — | **PASS** (204 total specs, `TEST_INFRA.md` authored) |
| 15 | `veto-policy` for existing OpenZeppelin Smart Accounts (`guardRule`, `VETO402_ACCOUNT`, `/attack`) | Added in 0.1.8 | `T4-S9,S10`; unit tests: `contracts/veto-policy`, `packages/sdk/tests/smart-account.test.ts`, `apps/web/tests/{api,ui}/attack*` | 0 | 0 | 0 | 2 | 0 | **PASS** (2 T4 on live Testnet + unit tests) |

*(Note: `F1` (`T1-F1-01..05`, `T2-F1-01..05`) covers root workspace scaffolding, Protocol 30 toolchain floors (`stellar >= 30.0.1`, `rustc >= 1.84.0`, `node >= 22.12.0`, `pnpm >= 10.0.0`, `soroban-sdk >= 30.0.0`, `@stellar/stellar-sdk >= 17.4.0`), Python 3.12 ML venv, and `.env.example` zero-secret validation.)*

---

## 4. Test Architecture & Runner Commands

### Configuration Files (`tests/e2e/`)
- `package.json`: `@veto402/e2e`, requires Node `>=22.12.0`.
- `pnpm-workspace.yaml`: `packages: []` (isolated from root workspace).
- `tsconfig.json`: `ES2023`, `strict: true`, `noUncheckedIndexedAccess: true`, `noEmit: true`.
- `vitest.config.ts`: Runs `fixtures/**/*.test.ts` (`smoke.test.ts`), excludes `tiers/**`.
- `playwright.config.ts`: Serial execution (`workers: 1`, `fullyParallel: false`), Desktop Chrome, `timeout: 60_000` (per-test overrides up to `180_000` for Cargo/pytest), `expect.timeout: 15_000`, retains traces/videos/screenshots on failure, optional `webServer` when `VETO_START_SERVER=1`.
- `run-e2e.mjs`: Unified CLI runner wrapping Vitest and Playwright.

### Standard Commands (Run from `C:\DATA\Veto402`)
```powershell
# 0. Once: the dependencies of this suite, its browser, and a build of the SDK, MCP server and web app
pnpm --dir tests/e2e install
pnpm --dir tests/e2e pw:install
pnpm install
pnpm build

# 1. TypeScript strict check
pnpm --dir tests/e2e typecheck

# 2. Pure-TS Vitest smoke suite (no M1-M5 dependencies)
pnpm --dir tests/e2e test:smoke

# 3. Discover & verify all Playwright specs without executing
node tests/e2e/run-e2e.mjs --list
node tests/e2e/run-e2e.mjs --list --json

# 4. Run individual or all tiers
node tests/e2e/run-e2e.mjs --tier=1
node tests/e2e/run-e2e.mjs --tier=2
node tests/e2e/run-e2e.mjs --tier=3
node tests/e2e/run-e2e.mjs --tier=4
node tests/e2e/run-e2e.mjs --tier=all

# 5. Auto-start built apps/web server + enable live Stellar Testnet RPC assertions + JSON output
node tests/e2e/run-e2e.mjs --tier=all --start-server --live-testnet --json
```

---

## 5. Environment Variables & Windows/WSL Portability Matrix

### Environment Variables
| Variable | Default | Purpose |
|---|---|---|
| `VETO_WORKSPACE_ROOT` | Repo root (`C:\DATA\Veto402`) | Base directory for artifact resolution (`requireArtifact`). |
| `VETO_WEB_URL` | `http://127.0.0.1:3000` | Control Plane & built-in `/api/*` endpoint URL. |
| `VETO_WEB_CMD` | `pnpm --dir ../../apps/web start` | Command used by Playwright `webServer` when `--start-server` is set. |
| `VETO_START_SERVER` | `'0'` (`'1'` via `--start-server`) | Enables Playwright managed `webServer`. |
| `VETO_LIVE_TESTNET` | `'0'` (`'1'` via `--live-testnet`) | Enables live Stellar Testnet RPC checks (`@live-testnet`). Skips gracefully when `'0'` unless `VETO_REQUIRE_FULL_STACK=1`. |
| `VETO_REQUIRE_FULL_STACK` | `'0'` | Fails instead of skipping if `VETO_LIVE_TESTNET` is not enabled. |
| `VETO_TESTNET_RPC` | `https://soroban-testnet.stellar.org` | Soroban RPC JSON-RPC endpoint (`getLedgerEntries`, `getTransaction`). |
| `VETO_FRIENDBOT_URL` | `https://friendbot.stellar.org` | Stellar Testnet Friendbot URL. |
| `VETO_EXPLORER_BASE` | `https://stellar.expert/explorer/testnet/tx/` | Expected prefix for Flow 2 / Testnet Explorer links. |
| `VETO_MCP_CMD` | `node packages/mcp/dist/index.js` | Command used by `connectVetoMcp()` stdio transport. |
| `VETO_WSL_DISTRO` | `'Ubuntu'` | WSL distribution name used for `os error 4551` Cargo fallback on Windows. |
| `VETO_E2E_JSON` | `'0'` (`'1'` via `--json`) | Emits machine-readable JSON output from Playwright/Vitest. |

### Windows / WSL Portability Matrix
| Subsystem | Host Behavior on Windows | E2E Harness Mitigation |
|---|---|---|
| `cargo test` (`tier1`, `tier2`, `tier3`) | Native build scripts can hit Windows Application Control `os error 4551`. | `runCargoTest()` automatically detects `os error 4551 \| Application Control policy`, translates workspace paths via `toWslPath()`, and executes `wsl -d ${VETO_WSL_DISTRO:-Ubuntu} -- bash -lc 'export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"; cd ... && cargo ...'` with `maxBuffer: 16MB`. |
| `stellar` & `pnpm` CLI | Installed as `.cmd` shims (`stellar.cmd` -> `wsl-shim.mjs`) which throw `ENOENT` under `spawnSync(..., { shell: false })`. | `runTool()` & `inspectStellarWasmInterface()` pass `shell: process.platform === 'win32'`, `windowsHide: true`, and `maxBuffer: 16MB`. |
| Python ML (`ml/.venv`) | `ml/.venv/Scripts/python.exe` (Windows) vs `ml/.venv/bin/python` (POSIX). | Resolved dynamically via `resolveVenvPython` / `process.platform === 'win32'`. |
| Ephemeral Port Tests (`T1-F17`, `T2-F17`, `T3-P14`, `T4-S8`) | Caller shell may have `PORT` or `VETO_PORT` pre-set. | Allocates ephemeral `127.0.0.1:0` port and explicitly sets BOTH `PORT` and `VETO_PORT` (except dedicated single-var tests `T1-F17-06` and `T2-F17-07`), plus `killProcessTree` (`SIGTERM` -> `taskkill /PID /T /F` / `SIGKILL` fallback). |
| Zero-Secret Scrubbing | Shell may contain BYOK keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, `VETO_RELAY_SECRET_KEY`). | `scrubbedZeroSecretEnv()` strips all BYOK/relay secret keys and verifies `assertZeroSecretEnv().zeroSecretClean === true`. |

---

## 6. Frozen `TEST_IDS` Contract (`tests/e2e/fixtures/selectors.ts`)

> **Exact Count Note:** Earlier prose in `PROJECT.md` / `SCOPE.md` referred to "68 frozen `TEST_IDS`" as shorthand; `tests/e2e/fixtures/selectors.ts` (L3–86) defines **67 unique keys and 67 unique `veto-*` values**. All **67** are frozen, immutable, and exercised across `tests/e2e/tiers/*.spec.ts` (including `VAULT_ADDRESS_COPY` in `[T1-F13-06]`).

- **Shell & Navigation (22)**: `VAULT_SWITCHER`, `NETWORK_BADGE`, `VAULT_ADDRESS_COPY`, `NAV_RAIL`, `NAV_OVERVIEW`, `NAV_X402`, `NAV_ESCALATIONS`, `NAV_SUBBUDGETS`, `NAV_FLEET`, `NAV_AUDIT`, `TELEMETRY_CANVAS`, `POLICY_SUMMARY`, `PIPELINE_TIMELINE`, `INSPECTOR_DRAWER`, `INSPECTOR_CLOSE`, `INSPECTOR_XDR`, `INSPECTOR_SIG`, `INSPECTOR_RISK`, `INSPECTOR_TXHASH`, `AUDIT_LOG`, `AUDIT_ROW`, `AUDIT_STATUS_PILL`.
- **Flow 1 — Vault Creation (9)**: `CREATE_VAULT_BTN`, `VAULT_PER_TX_CAP_INPUT`, `VAULT_DAILY_CAP_INPUT`, `VAULT_COOLDOWN_INPUT`, `VAULT_ALLOWLIST_INPUT`, `VAULT_FRIENDBOT_STATUS`, `VAULT_CONTRACT_ID`, `VAULT_PQ_KEY_COMMITMENT`, `VAULT_PASSKEY_STATUS`.
- **Flow 2 — Approved x402 + Explorer (7)**: `X402_APPROVED_BTN`, `X402_URL_INPUT`, `GUARD_VERDICT_BADGE`, `GUARD_LATENCY_MS`, `MLDSA_COSIG_STATUS`, `X402_SETTLED_TX`, `EXPLORER_LINK`.
- **Flow 3 — Indirect Prompt Injection -> On-Chain Reject (5)**: `X402_ROGUE_BTN`, `ROGUE_BYPASS_BTN`, `GUARD_BLOCKED_BADGE`, `ONCHAIN_REJECT_BADGE`, `ONCHAIN_REJECT_ERROR`.
- **Flow 4 — Human Passkey Approval Queue (6)**: `ESCALATION_QUEUE`, `ESCALATION_ITEM`, `ESCALATION_PROPOSE_BTN`, `ESCALATION_APPROVE_BTN`, `ESCALATION_REJECT_BTN`, `ESCALATION_STATUS`.
- **Flow 5 — ML-DSA Quantum Kill-Switch (5)**: `KILLSWITCH_TRIGGER_BTN`, `KILLSWITCH_SWEEP_INPUT`, `KILLSWITCH_CONFIRM_BTN`, `KILLSWITCH_ACTIVE_BADGE`, `KILLSWITCH_TXHASH`.
- **Flow 6 — CAP-85 Fleet Upgrade (6)**: `FLEET_DEPLOY_BTN`, `FLEET_TAG_INPUT`, `FLEET_WASM_HASH_INPUT`, `FLEET_UPGRADE_BTN`, `FLEET_VERSION_BADGE`, `FLEET_UPGRADE_TXHASH`.
- **Flow 7 — CAP-84 `W...` Muxed Sub-Budgets (7)**: `SUBBUDGET_ID_INPUT`, `SUBBUDGET_CAP_INPUT`, `SUBBUDGET_CREATE_BTN`, `SUBBUDGET_MUXED_ADDR`, `SUBBUDGET_DEPOSIT_BTN`, `SUBBUDGET_SPEND_BTN`, `SUBBUDGET_BALANCE`.

---

## 7. M3 `@veto402/sdk` & M4 `/api/*` Alignment Checklist

To ensure seamless alignment when M3 (`packages/sdk`) and M4 (`apps/web`) are built, builders MUST support both Tier 1/2 and Tier 3 surface expectations:

1. **`VetoGuardClient` Constructor & Parity**:
   - Accept **both** `{ artifactsDir }` (`T1-F10-01`, `T2-F10-04`) **and** `{ modelPath, vocabPath, tokenizerConfigPath, labelsPath }` (`T3-P03`, `T3-P05`, `T3-P08`).
   - Implement exact `canonicalize_pair` + `NFKC` + ZWSP chunk splitting + dynamic `intent_budget` + 3-tensor ONNX feed (`input_ids`, `attention_mask`, `token_type_ids`) matching `ml/tokenizer_utils.py` and `ml/tests/parity_vectors.json`.
   - `checkRisk` BYOK fallback MUST set `res.fallbackUsed === true` when falling back to local ONNX (`T2-F10-04`).
   - `coSignIfSafe` MUST omit `coSignature`, `riskSignature`, and `sigData` (`undefined`) when the verdict is non-`SAFE` (`T3-P03`).
2. **`MldsaSigner`**:
   - Support `'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87'` and numeric `0x01 | 0x02 | 0x03`, rejecting invalid IDs (`0x00, 0x04, 0xff`).
   - Expose instance `getCommitment()`/`commitment()`/`buildCommitment()`, `sign(msg, ctx)`, `verify(sig, msg, ctx)`, and module-level `buildKeyCommitment`, `encodeSigData`, `decodeSigData`, `MldsaSigner.verify`.
3. **`VetoPolicyClient`**:
   - Expose `encodeMuxedAddress` / `decodeMuxedAddress` / `assertNotMuxed` both as instance methods (`T1-F9-01`, `T2-F9-02`) and static/top-level exports (`T3-P02`, `T3-P11`).
   - Expose signer sorting (`client.sortSigners`, `VetoPolicyClient.sortAuthSigners`, `sdk.sortAuthSigners`, `VetoPolicyClient.buildAuthPayload`) using Soroban `compareScVal` XDR lexicographic order (`T1-F9-02`, `T3-P06`).
   - Expose `buildDeployVaultInvocation`, `buildGetPolicyInvocation`, `buildProposeEscalationInvocation`, `buildApproveEscalationInvocation`, `buildUpgradeFleetInvocation`, `buildTriggerKillSwitchInvocation`, `buildDepositSubBudgetTx`, `buildTransferXdr`, `createDelegatedSigner` (rejecting `C...`), `buildTier0Transfer` (throwing `/lockdown/i` when `quantum_lockdown=true`), and `validatePolicyConfig`.
   - `buildDeployVaultInvocation` MUST treat `deployer` as optional/defaulted when omitted (`T3-P17` calls `buildDeployVaultInvocation({ factoryId, salt, tag })` without `deployer`, whereas `veto_fleet_factory.wasm`'s `deploy_vault(env, deployer, salt, tag)` requires `deployer` as in `T1-F9-03`).
4. **`VetoX402Client`**:
   - Expose `payX402` (`T1-F10-04`, `T2-F10-01`) and `pay`/`fetchWithPayment` (`T3-P08`) plus `payMpp`, `parsePaymentRequired`, and `parseMppChallenge`.
5. **Built-in Next.js API Routes (`apps/web`)**:
   - Serve `/api/x402/approved`, `/api/x402/rogue`, `/api/mpp/charge`, `/api/guard/check`, `/api/vault/create` (`POST`, returning `C...` ID), and `/api/vault/state` (`GET`), all emitting required CORS `Access-Control-Expose-Headers` (`PAYMENT-REQUIRED, PAYMENT-RESPONSE, WWW-Authenticate, Payment-Receipt`) and `Access-Control-Allow-Headers` (`PAYMENT-SIGNATURE, Authorization, Content-Type`).

---

## 8. Real-World Application Scenarios (Tier 4 `T4-S1`–`T4-S13`)

| ID | Scenario Title | Key Flow Verified |
|---|---|---|
| `T4-S1` | Autonomous SaaS API Procurement | Flow 1 vault creation -> Flow 2 approved x402 (`SAFE`, one check `<250ms`, ML-DSA-44 co-sig, `X402_SETTLED_TX`, Explorer link) -> Inspector Drawer -> Audit Log |
| `T4-S2` | Adversarial Indirect x402 Prompt Injection Defense | `/api/x402/rogue` 402 check -> Flow 3 Guardrail block -> Bypass AI -> Force Raw Agent Tx -> On-Chain Soroban Reject (`ExternalVerificationFailed` / `3003`), zero settled TX |
| `T4-S3` | Multi-Agent Fleet Sub-Budget Isolation via CAP-84 `W...` | Create `sub_id=101` & `sub_id=102`, verify 69-char `W...` StrKey decoding to vault `C...`, deposit & spend on `101` without mutating `102` balance |
| `T4-S4` | Human-in-the-Loop Over-Cap Escalation via Passkey | CDP virtual WebAuthn authenticator -> Flow 4 propose -> approve -> status `APPROVED`/`SETTLED` while Tier 0 `perTxCap` stays unchanged |
| `T4-S5` | Quantum Emergency Kill-Switch & Fund Evacuation | Flow 5 trigger & confirm with sweep destination -> `KILLSWITCH_ACTIVE_BADGE`, `KILLSWITCH_TXHASH`, and post-lockdown Tier 0 block |
| `T4-S6` | Zero-Downtime CAP-85 Security Patch Across Vault Fleet | Flow 6 deploy (`v1`) -> upgrade (`v2`) -> `FLEET_UPGRADE_TXHASH`, policy preserved across upgrade |
| `T4-S7` | External AI Agent Tooling via `veto402-mcp` | Live stdio MCP client (`veto402_get_policy`, `veto402_check_risk` blocking rogue, `veto402_pay_x402` settling approved) |
| `T4-S8` | Zero-Secret Cold-Start & BYOK Fallback Continuity | Spawn `scripts/start-local.mjs` with scrubbed BYOK/relay secrets on ephemeral `PORT`/`VETO_PORT`, verify `/` 200, x402, `<20ms` ONNX fallback on `/api/guard/check`, Playwright render, and clean `SIGTERM` shutdown |
| `T4-S9` | One Attack on Two OpenZeppelin Wallets | `/attack`: the ordinary wallet loses 1,000 XLM, the one with the Veto402 rule refuses with `#4105`; both transactions are checked on the ledger |
| `T4-S10` | An Agent Pays from an Existing OpenZeppelin Wallet | MCP server with `VETO402_ACCOUNT`: refused without a rule, refused over the limit (`#4106`), paid after `set_limits`, and the policy tool shows the rule with what was spent |
| `T4-S11` | A Passkey Wallet Gives an Agent an Allowance and Takes It Back | `/wallet` with a virtual fingerprint reader -> the agent's `ownerUrl` -> approval -> payment -> a second device with the same passkey removes the agent -> refused |
| `T4-S12` | The Demo Agent Buys from a Passkey Wallet, but Cannot Steal from It | `/wallet`: purchase, theft refused with `#4105` on the ledger, and a lower limit refused with `#4106` |
| `T4-S13` | A Visitor Gets Past Both AIs in the Arena | `/attack`: without a language model the agent counts as fooled, the guard finds the attack and does not sign, the attempt goes to the ledger with the signature of the agent alone (`#4109`), and the contract refuses the theft that both signed anyway (`#4105`) |

---

## 9. Milestone Execution Gate Matrix

- **Pre-M1–M5 (E2E Track Readiness)**: `pnpm --dir tests/e2e typecheck`, `pnpm --dir tests/e2e test:smoke` (6/6), and `node tests/e2e/run-e2e.mjs --list --json` (201 Playwright specs) MUST pass.
- **M6 Phase 1 (Full E2E Execution)**:
  - Requires M1 (`contracts/` Wasm + WSL `cargo test`), M2 (`ml/artifacts/vetoguard_int8.onnx` + `parity_vectors.json`), M3 (`packages/sdk`, `packages/mcp`), M4 (`apps/web`, `scripts/start-local.mjs`), and M5 (`README.md`, `CONTRIBUTING.md`, Testnet proofs).
  - Run sequentially: Tier 1 -> Tier 2 -> Tier 3 -> Tier 4 (`--start-server --live-testnet`).
