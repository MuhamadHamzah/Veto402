use soroban_sdk::{contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env};
use veto_types::VaultPolicyConfig;

pub const ASSET_LIMIT_DOMAIN: &[u8] = b"veto402:asset-limit:v1";
pub const ESCALATION_DOMAIN: &[u8] = b"veto402:escalation:v1";
pub const SUB_BUDGET_CONFIG_DOMAIN: &[u8] = b"veto402:sub-budget-cfg:v1";
pub const SUB_BUDGET_SPEND_DOMAIN: &[u8] = b"veto402:sub-budget-spend:v1";

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EscalationApprovalPreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub tx_id: u64,
    pub asset: Address,
    pub merchant: Address,
    pub amount: i128,
    pub created_ledger: u32,
    pub expires_ledger: u32,
}

impl EscalationApprovalPreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PolicyUpdatePreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub pq_nonce: u64,
    pub new_policy: VaultPolicyConfig,
}

impl PolicyUpdatePreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetLimitPreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub pq_nonce: u64,
    pub asset: Address,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
}

impl AssetLimitPreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KillSwitchPreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub pq_nonce: u64,
    pub sweep_to: Address,
    pub asset: Address,
}

impl KillSwitchPreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudgetConfigPreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub pq_nonce: u64,
    pub sub_id: u64,
    pub agent: Address,
    pub asset: Address,
    pub cap: i128,
    pub active: bool,
}

impl SubBudgetConfigPreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SubBudgetSpendPreimage {
    pub domain: Bytes,
    pub network_id: BytesN<32>,
    pub vault: Address,
    pub pq_nonce: u64,
    pub sub_id: u64,
    pub asset: Address,
    pub merchant: Address,
    pub amount: i128,
}

impl SubBudgetSpendPreimage {
    pub fn digest(&self, env: &Env) -> BytesN<32> {
        env.crypto().sha256(&self.clone().to_xdr(env)).to_bytes()
    }
}
