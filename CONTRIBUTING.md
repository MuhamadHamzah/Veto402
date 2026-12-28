# Contributing

Bug reports, questions and pull requests are welcome. For a larger change, open an issue first, so that we can agree on it before you spend time. Report security problems as described in [SECURITY.md](SECURITY.md), not in an issue.

## Set up

```bash
pnpm install
pnpm start
```

You need Node.js 22.12 or newer and pnpm. No keys or secrets are needed. [AGENTS.md](AGENTS.md) describes the structure of the repository and every build and test command.

## Before you open a pull request

Run the checks for the part you changed:

| Part | Checks |
|---|---|
| `packages/`, `apps/web/` | `pnpm build`, `pnpm test`, and `pnpm --filter <package> typecheck` |
| `contracts/` | `cargo fmt --all --check`, `stellar contract build`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace` |
| `ml/` | `pytest ml/tests/test_vetoguard.py` and `python ml/redteam/evaluate.py` |

- Add a test that fails without your change.
- Keep the rules in [section 5 of AGENTS.md](AGENTS.md#5-security--integrity-invariants-for-agents). They protect the owner's money.
- Never train the AI guard on `ml/redteam/`. It is the exam.
- Write commit messages like the existing ones: `feat(web): …`, `fix(sdk): …`, `docs: …`.
- Add changes that users notice to [CHANGELOG.md](CHANGELOG.md).

## Releases

Both npm packages get the same version. Publish them from the commit that sets the version, then tag that commit `vX.Y.Z`.
