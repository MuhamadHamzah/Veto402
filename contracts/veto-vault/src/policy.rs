use soroban_sdk::{Address, Bytes, BytesN, Env, IntoVal};
use veto_types::{
    is_tier2_alg, parse_committed_key, parse_sig_data, VaultPolicyConfig, VaultState,
    VerifierClient, VetoError, ALG_ML_DSA_44, DAY_SECONDS, PASSKEY_PK_LEN,
    POLICY_UPDATE_CONTEXT,
};

use crate::events::{PolicyUpdated, VaultInitialized};
use crate::storage;
use crate::types::PolicyUpdatePreimage;

pub fn validate_policy_config(policy: &VaultPolicyConfig) -> Result<(), VetoError> {
    if policy.per_tx_cap < 0 || policy.daily_cap < policy.per_tx_cap {
        return Err(VetoError::InvalidAmount);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn init_vault(
    env: &Env,
    owner_pq_key: Bytes,
    ai_agent_key: Address,
    risk_cosigner_key: Bytes,
    passkey_pk: Bytes,
    verifier_contract: Address,
    policy: VaultPolicyConfig,
    version: u32,
) -> Result<(), VetoError> {
    if storage::is_initialized(env) {
        return Err(VetoError::AlreadyInitialized);
    }

    let self_addr = env.current_contract_address();
    if ai_agent_key == self_addr {
        return Err(VetoError::SelfDelegatedSigner);
    }
    if verifier_contract == self_addr {
        return Err(VetoError::InvalidSignerConfig);
    }

    let parsed_owner = parse_committed_key(&owner_pq_key)?;
    if !is_tier2_alg(parsed_owner.alg_id) {
        return Err(VetoError::InvalidTierAuthority);
    }

    let parsed_risk = parse_committed_key(&risk_cosigner_key)?;
    if parsed_risk.alg_id != ALG_ML_DSA_44 {
        return Err(VetoError::InvalidSignerConfig);
    }

    if passkey_pk.len() != PASSKEY_PK_LEN {
        return Err(VetoError::InvalidPasskeyLength);
    }
    if passkey_pk.get_unchecked(0) != 0x04 {
        return Err(VetoError::InvalidSignerConfig);
    }

    validate_policy_config(&policy)?;

    let state = VaultState {
        owner_pq_key,
        ai_agent_key: ai_agent_key.clone(),
        risk_cosigner_key,
        passkey_pk,
        verifier_contract,
        quantum_lockdown: false,
        window_start_ts: env.ledger().timestamp(),
        window_spent: 0,
        last_spend_ledger: 0,
        last_spend_ts: 0,
        sweep_target: None,
    };

    storage::set_state(env, &state);
    storage::set_policy(env, &policy);
    storage::set_tx_count(env, 0);
    storage::set_nonce(env, 0);
    storage::set_next_escalation_id(env, 1);
    storage::set_initialized(env);
    storage::extend_instance(env);

    VaultInitialized {
        vault: self_addr,
        ai_agent: ai_agent_key,
        version,
    }
    .publish(env);

    Ok(())
}

/// Validates rolling 24h daily cap and CAP-88 dual-window velocity cooldown,
/// mutating `state` in memory without persisting yet.
pub fn compute_tier0_spend_update(
    env: &Env,
    state: &mut VaultState,
    policy: &VaultPolicyConfig,
    tx_count: u64,
    amount: i128,
) -> Result<u64, VetoError> {
    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }

    let now_ts = env.ledger().timestamp();
    let seq = env.ledger().sequence();

    if now_ts.saturating_sub(state.window_start_ts) >= DAY_SECONDS {
        state.window_start_ts = now_ts;
        state.window_spent = 0;
    }

    let new_window_spent = state
        .window_spent
        .checked_add(amount)
        .ok_or(VetoError::MathOverflow)?;
    if new_window_spent > policy.daily_cap {
        return Err(VetoError::DailyCapExceeded);
    }

    if tx_count > 0 {
        let ledger_delta = seq.saturating_sub(state.last_spend_ledger);
        let sec_delta = now_ts.saturating_sub(state.last_spend_ts);
        if ledger_delta < policy.min_ledger_cooldown || sec_delta < policy.min_sec_cooldown {
            return Err(VetoError::VelocityCooldownActive);
        }
    }

    let new_tx_count = tx_count.checked_add(1).ok_or(VetoError::MathOverflow)?;
    state.window_spent = new_window_spent;
    state.last_spend_ledger = seq;
    state.last_spend_ts = now_ts;

    Ok(new_tx_count)
}

pub fn enforce_and_record_tier0_spend(
    env: &Env,
    state: &mut VaultState,
    policy: &VaultPolicyConfig,
    tx_count: u64,
    amount: i128,
) -> Result<u64, VetoError> {
    let new_tx_count = compute_tier0_spend_update(env, state, policy, tx_count, amount)?;
    storage::set_state(env, state);
    storage::set_tx_count(env, new_tx_count);
    storage::extend_instance(env);
    Ok(new_tx_count)
}

pub fn build_policy_update_digest(
    env: &Env,
    pq_nonce: u64,
    new_policy: &VaultPolicyConfig,
) -> BytesN<32> {
    PolicyUpdatePreimage {
        domain: Bytes::from_slice(env, POLICY_UPDATE_CONTEXT),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        pq_nonce,
        new_policy: new_policy.clone(),
    }
    .digest(env)
}

pub fn update_policy(
    env: &Env,
    new_policy: VaultPolicyConfig,
    pq_sig_data: Bytes,
) -> Result<(), VetoError> {
    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    validate_policy_config(&new_policy)?;

    let parsed = parse_sig_data(&pq_sig_data)?;
    if !is_tier2_alg(parsed.alg_id) {
        return Err(VetoError::InvalidTierAuthority);
    }
    if parsed.context != Bytes::from_slice(env, POLICY_UPDATE_CONTEXT) {
        return Err(VetoError::InvalidDomainContext);
    }

    let pq_nonce = storage::get_nonce(env);
    let digest = build_policy_update_digest(env, pq_nonce, &new_policy);

    let ok = VerifierClient::new(env, &state.verifier_contract).verify(
        &digest.into(),
        &state.owner_pq_key.into_val(env),
        &pq_sig_data.into_val(env),
    );
    if !ok {
        return Err(VetoError::InvalidTierAuthority);
    }

    let next_nonce = pq_nonce.checked_add(1).ok_or(VetoError::MathOverflow)?;
    storage::set_nonce(env, next_nonce);
    storage::set_policy(env, &new_policy);
    storage::extend_instance(env);

    PolicyUpdated {
        vault: env.current_contract_address(),
        per_tx_cap: new_policy.per_tx_cap,
        daily_cap: new_policy.daily_cap,
        pq_nonce: next_nonce,
    }
    .publish(env);

    Ok(())
}
