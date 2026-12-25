#![no_std]
//! # `veto-types`
//!
//! Shared XDR ABI types, error codes, domain context constants, ML-DSA framing
//! helpers, and vault policy structs for Veto402 on Stellar Protocol 28 & 30.
//!
//! ## OpenZeppelin `stellar-accounts v0.8.0` Compatibility Note
//!
//! OpenZeppelin's `stellar-accounts = "0.8.0"` crate pins `soroban-sdk = "^28.0.0"`,
//! which is SemVer-major incompatible with `soroban-sdk = "30.1.0"` and does not
//! include Protocol 30 host primitives (CAP-84 `MuxedAddress`, CAP-85 `ExternalRef`
//! `CreateContractExternalRef`, or CAP-87 `ml_dsa_{44,65,87}_verify`).
//!
//! Because Soroban cross-contract invocations serialize exclusively over the host
//! `Val` / XDR ABI rather than Rust crate identity, `veto-types::oz` mirrors
//! OpenZeppelin `stellar-accounts v0.8.0`'s exact XDR structs, enums, constants,
//! error codes, `AuthDigestPreimage::digest`, and `Verifier` / `Policy` traits
//! natively on `soroban-sdk = "30.1.0"`. This guarantees 100% on-chain ABI and
//! `@openzeppelin/smart-account-kit v0.11.1` wire compatibility.

pub mod constants;
pub mod errors;
pub mod framing;
pub mod oz;
pub mod vault;

pub use constants::*;
pub use errors::{SmartAccountError, VetoError, WebAuthnError};
pub use framing::{
    encode_committed_key, encode_sig_data, expected_mldsa_lens, is_supported_alg, is_tier2_alg,
    parse_committed_key, parse_sig_data, ParsedKeyData, ParsedSigData,
};
pub use oz::{
    AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, Policy, PolicyClient, Signer,
    Verifier, VerifierClient, WebAuthnSigData,
};
pub use vault::{
    AssetBudget, EscalationProposal, EscalationStatus, MuxedBudgetKey, SubBudget,
    VaultPolicyConfig, VaultState,
};

#[cfg(test)]
mod tests;
