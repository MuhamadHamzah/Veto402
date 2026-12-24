#![no_std]
//! # `veto-vault`
//!
//! Veto402 3-Tier Smart Account Firewall (`CustomAccountInterface::__check_auth`),
//! WebAuthn `secp256r1` Escalation Queue, ML-DSA-65/87 Quantum Kill-Switch,
//! CAP-84 `W...` Muxed Sub-Budgets, and CAP-88 Dual-Window Velocity Cooldown.

pub const VAULT_VERSION: u32 = 1;

mod auth;
mod escalation;
mod events;
mod killswitch;
mod policy;
mod storage;
mod strkey;
mod sub_budget;
pub mod types;
mod webauthn;

include!("contract_api.rs");

#[cfg(test)]
mod tests;
