use soroban_sdk::{contracttype, Address, Env};
use veto_types::{
    AssetBudget, EscalationProposal, MuxedBudgetKey, SubBudget, VaultPolicyConfig, VaultState, VetoError,
    SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Initialized,
    State,
    Policy,
    TxCount,
    PqNonce,
    NextEscalationId,
    Escalation(u64),
    SubBudget(MuxedBudgetKey),
    ReservedSubBudget(Address),
    // Added after the first release. Older vaults simply have no such entries.
    AssetBudget(Address),
    AvailableBalance(Address),
}

#[inline]
pub fn is_initialized(env: &Env) -> bool {
    env.storage()
        .instance()
        .get::<DataKey, bool>(&DataKey::Initialized)
        .unwrap_or(false)
}

pub fn set_initialized(env: &Env) {
    env.storage().instance().set(&DataKey::Initialized, &true);
}

pub fn get_state(env: &Env) -> Result<VaultState, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::NotInitialized);
    }
    env.storage()
        .instance()
        .get(&DataKey::State)
        .ok_or(VetoError::NotInitialized)
}

pub fn set_state(env: &Env, state: &VaultState) {
    env.storage().instance().set(&DataKey::State, state);
}

pub fn get_policy(env: &Env) -> Result<VaultPolicyConfig, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::NotInitialized);
    }
    env.storage()
        .instance()
        .get(&DataKey::Policy)
        .ok_or(VetoError::NotInitialized)
}

pub fn set_policy(env: &Env, policy: &VaultPolicyConfig) {
    env.storage().instance().set(&DataKey::Policy, policy);
}

pub fn get_tx_count(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::TxCount).unwrap_or(0)
}

pub fn set_tx_count(env: &Env, count: u64) {
    env.storage().instance().set(&DataKey::TxCount, &count);
}

pub fn get_nonce(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::PqNonce).unwrap_or(0)
}

pub fn set_nonce(env: &Env, nonce: u64) {
    env.storage().instance().set(&DataKey::PqNonce, &nonce);
}

pub fn get_next_escalation_id(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::NextEscalationId)
        .unwrap_or(1)
}

pub fn set_next_escalation_id(env: &Env, id: u64) {
    env.storage()
        .instance()
        .set(&DataKey::NextEscalationId, &id);
}

pub fn get_escalation(env: &Env, tx_id: u64) -> Result<Option<EscalationProposal>, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::NotInitialized);
    }
    Ok(env
        .storage()
        .persistent()
        .get(&DataKey::Escalation(tx_id)))
}

pub fn set_escalation(env: &Env, tx_id: u64, proposal: &EscalationProposal) {
    let key = DataKey::Escalation(tx_id);
    env.storage().persistent().set(&key, proposal);
    extend_persistent(env, &key);
}

pub fn get_sub_budget(
    env: &Env,
    vault: &Address,
    sub_id: u64,
) -> Result<Option<SubBudget>, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::NotInitialized);
    }
    let key = DataKey::SubBudget(MuxedBudgetKey {
        account: vault.clone(),
        sub_id,
    });
    Ok(env.storage().persistent().get(&key))
}

pub fn set_sub_budget(env: &Env, vault: &Address, sub_id: u64, sub: &SubBudget) {
    let key = DataKey::SubBudget(MuxedBudgetKey {
        account: vault.clone(),
        sub_id,
    });
    env.storage().persistent().set(&key, sub);
    extend_persistent(env, &key);
}

pub fn get_reserved_sub_budget(env: &Env, asset: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::ReservedSubBudget(asset.clone()))
        .unwrap_or(0)
}

pub fn set_reserved_sub_budget(env: &Env, asset: &Address, amount: i128) {
    let key = DataKey::ReservedSubBudget(asset.clone());
    env.storage().persistent().set(&key, &amount);
    extend_persistent(env, &key);
}

pub fn get_asset_budget(env: &Env, asset: &Address) -> Option<AssetBudget> {
    env.storage()
        .persistent()
        .get(&DataKey::AssetBudget(asset.clone()))
}

pub fn set_asset_budget(env: &Env, asset: &Address, budget: &AssetBudget) {
    let key = DataKey::AssetBudget(asset.clone());
    env.storage().persistent().set(&key, budget);
    extend_persistent(env, &key);
}

/// What the main agent may still spend while sub-budgets hold part of the vault's balance.
/// A missing record counts as zero, so a vault that never measured it refuses the payment.
pub fn get_available_balance(env: &Env, asset: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::AvailableBalance(asset.clone()))
        .unwrap_or(0)
}

pub fn set_available_balance(env: &Env, asset: &Address, amount: i128) {
    let key = DataKey::AvailableBalance(asset.clone());
    env.storage().persistent().set(&key, &amount);
    extend_persistent(env, &key);
}

pub fn clear_available_balance(env: &Env, asset: &Address) {
    env.storage()
        .persistent()
        .remove(&DataKey::AvailableBalance(asset.clone()));
}

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(SMART_ACCOUNT_TTL_THRESHOLD, SMART_ACCOUNT_EXTEND_AMOUNT);
}

pub fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, SMART_ACCOUNT_TTL_THRESHOLD, SMART_ACCOUNT_EXTEND_AMOUNT);
}
