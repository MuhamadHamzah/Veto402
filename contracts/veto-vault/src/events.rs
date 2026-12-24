use soroban_sdk::{contractevent, Address};

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultInitialized {
    #[topic]
    pub vault: Address,
    #[topic]
    pub ai_agent: Address,
    pub version: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tier0PaymentAuthorized {
    #[topic]
    pub vault: Address,
    #[topic]
    pub ai_agent: Address,
    pub total_amount: i128,
    pub transfer_count: u32,
    pub tx_count: u64,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tier2RootAuthorized {
    #[topic]
    pub vault: Address,
    pub context_count: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PolicyUpdated {
    #[topic]
    pub vault: Address,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscalationProposed {
    #[topic]
    pub tx_id: u64,
    #[topic]
    pub proposer: Address,
    #[topic]
    pub merchant: Address,
    pub asset: Address,
    pub amount: i128,
    pub expires_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscalationExecuted {
    #[topic]
    pub tx_id: u64,
    #[topic]
    pub merchant: Address,
    pub asset: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscalationCancelled {
    #[topic]
    pub tx_id: u64,
    #[topic]
    pub caller: Address,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QuantumKillSwitchTriggered {
    #[topic]
    pub vault: Address,
    #[topic]
    pub sweep_to: Address,
    #[topic]
    pub asset: Address,
    pub swept_amount: i128,
    pub pq_nonce: u64,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudgetConfigured {
    #[topic]
    pub sub_id: u64,
    #[topic]
    pub agent: Address,
    #[topic]
    pub asset: Address,
    pub cap: i128,
    pub active: bool,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudgetDeposited {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub to_muxed_id: Option<u64>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudgetSpent {
    #[topic]
    pub sub_id: u64,
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub asset: Address,
    pub amount: i128,
    pub remaining_cap: i128,
}
