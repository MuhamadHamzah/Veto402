use soroban_sdk::{token, Address, Bytes, BytesN, Env, IntoVal};
use veto_types::{
    is_tier2_alg, parse_committed_key, parse_sig_data, AssetBudget, VaultPolicyConfig, VaultState,
    VerifierClient, VetoError, ALG_ML_DSA_44, DAY_SECONDS, PASSKEY_PK_LEN,
    POLICY_UPDATE_CONTEXT,
};

use crate::events::{AssetLimitUpdated, PolicyUpdated, VaultInitialized};
use crate::storage;
use crate::types::{AssetLimitPreimage, PolicyUpdatePreimage, ASSET_LIMIT_DOMAIN};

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

/// Address of the native XLM asset contract on this network.
fn native_asset(env: &Env) -> Address {
    // XDR of `Asset::Native` is the four-byte discriminant 0.
    env.deployer()
        .with_stellar_asset(Bytes::from_slice(env, &[0u8; 4]))
        .deployed_address()
}

/// Limits and usage of `asset`. Only XLM is covered by the vault policy itself: a cap of 100
/// means something else in another asset, so the owner has to allow each one explicitly.
pub fn asset_budget(
    env: &Env,
    state: &VaultState,
    policy: &VaultPolicyConfig,
    asset: &Address,
) -> Option<AssetBudget> {
    if *asset == native_asset(env) {
        return Some(AssetBudget {
            per_tx_cap: policy.per_tx_cap,
            daily_cap: policy.daily_cap,
            window_start_ts: state.window_start_ts,
            window_spent: state.window_spent,
        });
    }
    storage::get_asset_budget(env, asset)
}

/// Checks the asset's caps and the CAP-88 dual-window cooldown, then records the payment.
/// The cooldown is shared by all assets. Any error undoes the writes.
pub fn enforce_and_record_spend(
    env: &Env,
    state: &mut VaultState,
    policy: &VaultPolicyConfig,
    asset: &Address,
    amount: i128,
) -> Result<(), VetoError> {
    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }
    let mut budget = asset_budget(env, state, policy, asset).ok_or(VetoError::AssetNotAllowed)?;
    if amount > budget.per_tx_cap {
        return Err(VetoError::PerTxCapExceeded);
    }

    let now_ts = env.ledger().timestamp();
    let seq = env.ledger().sequence();

    if now_ts.saturating_sub(budget.window_start_ts) >= DAY_SECONDS {
        budget.window_start_ts = now_ts;
        budget.window_spent = 0;
    }
    budget.window_spent = budget
        .window_spent
        .checked_add(amount)
        .ok_or(VetoError::MathOverflow)?;
    if budget.window_spent > budget.daily_cap {
        return Err(VetoError::DailyCapExceeded);
    }

    let tx_count = storage::get_tx_count(env);
    if tx_count > 0 {
        let ledger_delta = seq.saturating_sub(state.last_spend_ledger);
        let sec_delta = now_ts.saturating_sub(state.last_spend_ts);
        if ledger_delta < policy.min_ledger_cooldown || sec_delta < policy.min_sec_cooldown {
            return Err(VetoError::VelocityCooldownActive);
        }
    }

    if *asset == native_asset(env) {
        state.window_start_ts = budget.window_start_ts;
        state.window_spent = budget.window_spent;
    } else {
        storage::set_asset_budget(env, asset, &budget);
    }
    state.last_spend_ledger = seq;
    state.last_spend_ts = now_ts;
    storage::set_state(env, state);
    storage::set_tx_count(env, tx_count.checked_add(1).ok_or(VetoError::MathOverflow)?);
    storage::extend_instance(env);
    Ok(())
}

/// Takes a Tier 0 payment out of the balance that is not reserved for sub-budgets.
///
/// `__check_auth` runs inside the asset's own `transfer`, and Soroban does not let it call back
/// for the balance. The vault therefore keeps a measured figure, see `refresh_available`.
pub fn spend_available(env: &Env, asset: &Address, amount: i128) -> Result<(), VetoError> {
    if storage::get_reserved_sub_budget(env, asset) == 0 {
        return Ok(());
    }
    let left = storage::get_available_balance(env, asset).saturating_sub(amount);
    if left < 0 {
        return Err(VetoError::SubBudgetCapExceeded);
    }
    storage::set_available_balance(env, asset, left);
    Ok(())
}

/// Measures how much of `asset` the vault holds beyond its sub-budgets.
pub fn refresh_available(env: &Env, asset: &Address) -> i128 {
    let balance = token::Client::new(env, asset).balance(&env.current_contract_address());
    let reserved = storage::get_reserved_sub_budget(env, asset);
    if reserved == 0 {
        storage::clear_available_balance(env, asset);
        return balance;
    }
    let available = balance.saturating_sub(reserved).max(0);
    storage::set_available_balance(env, asset, available);
    available
}

pub fn build_asset_limit_digest(
    env: &Env,
    pq_nonce: u64,
    asset: &Address,
    per_tx_cap: i128,
    daily_cap: i128,
) -> BytesN<32> {
    AssetLimitPreimage {
        domain: Bytes::from_slice(env, ASSET_LIMIT_DOMAIN),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        pq_nonce,
        asset: asset.clone(),
        per_tx_cap,
        daily_cap,
    }
    .digest(env)
}

/// Allows payments in `asset` up to the given caps. Caps of zero stop them again.
pub fn set_asset_limit(
    env: &Env,
    asset: Address,
    per_tx_cap: i128,
    daily_cap: i128,
    pq_sig_data: Bytes,
) -> Result<(), VetoError> {
    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }
    if per_tx_cap < 0 || daily_cap < per_tx_cap {
        return Err(VetoError::InvalidAmount);
    }
    // The limits for XLM are part of the policy. A second place for them could contradict it.
    if asset == native_asset(env) {
        return Err(VetoError::InvalidSignerConfig);
    }

    let pq_nonce = storage::get_nonce(env);
    let digest = build_asset_limit_digest(env, pq_nonce, &asset, per_tx_cap, daily_cap);
    verify_owner_signature(env, &state, &digest, &pq_sig_data)?;

    let (window_start_ts, window_spent) = match storage::get_asset_budget(env, &asset) {
        Some(existing) => (existing.window_start_ts, existing.window_spent),
        None => (env.ledger().timestamp(), 0),
    };
    let next_nonce = pq_nonce.checked_add(1).ok_or(VetoError::MathOverflow)?;
    storage::set_nonce(env, next_nonce);
    storage::set_asset_budget(
        env,
        &asset,
        &AssetBudget {
            per_tx_cap,
            daily_cap,
            window_start_ts,
            window_spent,
        },
    );
    storage::extend_instance(env);

    AssetLimitUpdated {
        vault: env.current_contract_address(),
        asset,
        per_tx_cap,
        daily_cap,
        pq_nonce: next_nonce,
    }
    .publish(env);

    Ok(())
}

/// Verifies the owner's ML-DSA-65/87 signature over a settings change.
fn verify_owner_signature(
    env: &Env,
    state: &VaultState,
    digest: &BytesN<32>,
    pq_sig_data: &Bytes,
) -> Result<(), VetoError> {
    let parsed = parse_sig_data(pq_sig_data)?;
    if !is_tier2_alg(parsed.alg_id) {
        return Err(VetoError::InvalidTierAuthority);
    }
    if parsed.context != Bytes::from_slice(env, POLICY_UPDATE_CONTEXT) {
        return Err(VetoError::InvalidDomainContext);
    }
    let ok = VerifierClient::new(env, &state.verifier_contract).verify(
        &digest.clone().into(),
        &state.owner_pq_key.into_val(env),
        &pq_sig_data.into_val(env),
    );
    if !ok {
        return Err(VetoError::InvalidTierAuthority);
    }
    Ok(())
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

    let pq_nonce = storage::get_nonce(env);
    let digest = build_policy_update_digest(env, pq_nonce, &new_policy);
    verify_owner_signature(env, &state, &digest, &pq_sig_data)?;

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
