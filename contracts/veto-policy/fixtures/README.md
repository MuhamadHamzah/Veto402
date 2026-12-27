# Test fixtures

Unmodified OpenZeppelin contracts, downloaded from Stellar Testnet. The tests run them to check that `veto-policy` works with accounts that already exist. The hashes are checked when the tests are compiled.

| File | What it is | SHA-256 (network Wasm hash) |
|---|---|---|
| `oz_smart_account_0_8.wasm` | Smart account, `stellar-accounts` 0.8.0. [Smart Account Kit](https://github.com/stellar/smart-account-kit) uses it for new wallets | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| `oz_smart_account_0_7.wasm` | Smart account of older wallets | `1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a` |
| `oz_ed25519_verifier.wasm` | Ed25519 verifier for both | `60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477` |

They were built from [OpenZeppelin/stellar-contracts](https://github.com/OpenZeppelin/stellar-contracts) (MIT license, Copyright (c) 2024 OpenZeppelin): the first one from [v0.8.0](https://github.com/OpenZeppelin/stellar-contracts/tree/v0.8.0), the others from commit [1e513890](https://github.com/OpenZeppelin/stellar-contracts/commit/1e513890ecf79833c9d6e7ef38a9358001c0b111).
