//! Veto402 Vault and Fleet Factory shared XDR contract types.

use soroban_sdk::{contracttype, Address, Bytes, String, Vec};

/// CAP-84 `W...` muxed sub-budget storage key (`(base_account, mux_id)`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MuxedBudgetKey {
    pub account: Address,
    pub sub_id: u64,
}

/// Tier 0 AI Agent firewall policy parameters.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultPolicyConfig {
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    pub min_ledger_cooldown: u32,
    pub min_sec_cooldown: u64,
    pub allowlist: Vec<Address>,
    pub require_risk_cosig: bool,
}

/// Per-agent CAP-84 `W...` muxed sub-budget ledger record.
/// Limits and 24-hour usage of one asset. XLM keeps its limits in `VaultPolicyConfig` and its
/// usage in `VaultState`; every other asset has its own record and is refused without one.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetBudget {
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    pub window_start_ts: u64,
    pub window_spent: i128,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudget {
    pub sub_id: u64,
    pub agent: Address,
    pub asset: Address,
    pub cap: i128,
    pub deposited: i128,
    pub spent: i128,
    pub active: bool,
}

/// Lifecycle state of a Tier 1 Human Passkey escalation proposal.
#[contracttype]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum EscalationStatus {
    Pending = 0,
    Approved = 1,
    Executed = 2,
    Cancelled = 3,
}

/// Tier 1 Human Passkey (`secp256r1`) escalation proposal.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscalationProposal {
    pub id: u64,
    pub proposer: Address,
    pub asset: Address,
    pub merchant: Address,
    pub amount: i128,
    pub reason: String,
    pub created_ledger: u32,
    pub expires_ledger: u32,
    pub status: EscalationStatus,
}

/// Persistent vault security & rolling-window state.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultState {
    pub owner_pq_key: Bytes,
    pub ai_agent_key: Address,
    pub risk_cosigner_key: Bytes,
    pub passkey_pk: Bytes,
    pub verifier_contract: Address,
    pub quantum_lockdown: bool,
    pub window_start_ts: u64,
    pub window_spent: i128,
    pub last_spend_ledger: u32,
    pub last_spend_ts: u64,
    pub sweep_target: Option<Address>,
}
