use soroban_sdk::{token, Address, Bytes, BytesN, Env, IntoVal, MuxedAddress};
use veto_types::{
    is_tier2_alg, parse_sig_data, SubBudget, VerifierClient, VetoError, ALG_ML_DSA_44,
    POLICY_UPDATE_CONTEXT, RISK_OK_CONTEXT,
};

use crate::events::{SubBudgetConfigured, SubBudgetDeposited, SubBudgetSpent};
use crate::policy;
use crate::storage;
use crate::types::{
    SubBudgetConfigPreimage, SubBudgetSpendPreimage, SUB_BUDGET_CONFIG_DOMAIN,
    SUB_BUDGET_SPEND_DOMAIN,
};

pub fn build_sub_budget_config_digest(
    env: &Env,
    pq_nonce: u64,
    sub_id: u64,
    agent: &Address,
    asset: &Address,
    cap: i128,
    active: bool,
) -> BytesN<32> {
    SubBudgetConfigPreimage {
        domain: Bytes::from_slice(env, SUB_BUDGET_CONFIG_DOMAIN),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        pq_nonce,
        sub_id,
        agent: agent.clone(),
        asset: asset.clone(),
        cap,
        active,
    }
    .digest(env)
}

pub fn build_sub_budget_spend_digest(
    env: &Env,
    pq_nonce: u64,
    sub_id: u64,
    asset: &Address,
    merchant: &Address,
    amount: i128,
) -> BytesN<32> {
    SubBudgetSpendPreimage {
        domain: Bytes::from_slice(env, SUB_BUDGET_SPEND_DOMAIN),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        pq_nonce,
        sub_id,
        asset: asset.clone(),
        merchant: merchant.clone(),
        amount,
    }
    .digest(env)
}

pub fn configure_sub_budget(
    env: &Env,
    sub_id: u64,
    agent: Address,
    asset: Address,
    cap: i128,
    active: bool,
    pq_sig_data: Bytes,
) -> Result<(), VetoError> {
    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    if cap < 0 || (active && cap <= 0) {
        return Err(VetoError::InvalidAmount);
    }

    let self_addr = env.current_contract_address();
    if agent == self_addr {
        return Err(VetoError::SelfDelegatedSigner);
    }

    let parsed = parse_sig_data(&pq_sig_data)?;
    if !is_tier2_alg(parsed.alg_id) {
        return Err(VetoError::InvalidTierAuthority);
    }
    if parsed.context != Bytes::from_slice(env, POLICY_UPDATE_CONTEXT) {
        return Err(VetoError::InvalidDomainContext);
    }

    let pq_nonce = storage::get_nonce(env);
    let digest =
        build_sub_budget_config_digest(env, pq_nonce, sub_id, &agent, &asset, cap, active);

    let ok = VerifierClient::new(env, &state.verifier_contract).verify(
        &digest.into(),
        &state.owner_pq_key.into_val(env),
        &pq_sig_data.into_val(env),
    );
    if !ok {
        return Err(VetoError::InvalidTierAuthority);
    }

    let (deposited, spent) = match storage::get_sub_budget(env, &self_addr, sub_id)? {
        Some(existing) => {
            if existing.deposited > 0 && existing.asset != asset {
                return Err(VetoError::InvalidSignerConfig);
            }
            (existing.deposited, existing.spent)
        }
        None => (0, 0),
    };

    let next_nonce = pq_nonce.checked_add(1).ok_or(VetoError::MathOverflow)?;
    let sub = SubBudget {
        sub_id,
        agent: agent.clone(),
        asset: asset.clone(),
        cap,
        deposited,
        spent,
        active,
    };

    storage::set_nonce(env, next_nonce);
    storage::set_sub_budget(env, &self_addr, sub_id, &sub);
    storage::extend_instance(env);

    SubBudgetConfigured {
        sub_id,
        agent,
        asset,
        cap,
        active,
    }
    .publish(env);

    Ok(())
}

pub fn deposit_sub_budget(
    env: &Env,
    from: Address,
    to: MuxedAddress,
    asset: Address,
    amount: i128,
) -> Result<(), VetoError> {
    from.require_auth();

    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }
    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }

    let self_addr = env.current_contract_address();
    if from == self_addr {
        return Err(VetoError::InvalidSignerConfig);
    }
    if to.address() != self_addr {
        return Err(VetoError::SubBudgetNotFound);
    }
    let sub_id = to.id().ok_or(VetoError::SubBudgetNotFound)?;

    let mut sub =
        storage::get_sub_budget(env, &self_addr, sub_id)?.ok_or(VetoError::SubBudgetNotFound)?;
    if !sub.active {
        return Err(VetoError::SubBudgetInactive);
    }
    if sub.asset != asset {
        return Err(VetoError::InvalidSignerConfig);
    }

    sub.deposited = sub
        .deposited
        .checked_add(amount)
        .ok_or(VetoError::MathOverflow)?;
    let new_reserved = storage::get_reserved_sub_budget(env, &asset)
        .checked_add(amount)
        .ok_or(VetoError::MathOverflow)?;

    token::Client::new(env, &asset).transfer(&from, &self_addr, &amount);

    storage::set_sub_budget(env, &self_addr, sub_id, &sub);
    storage::set_reserved_sub_budget(env, &asset, new_reserved);
    storage::extend_instance(env);

    SubBudgetDeposited {
        from,
        to: to.address(),
        asset,
        amount,
        to_muxed_id: Some(sub_id),
    }
    .publish(env);

    Ok(())
}

pub fn spend_sub_budget(
    env: &Env,
    sub_id: u64,
    asset: Address,
    merchant: Address,
    amount: i128,
    risk_sig_data: Bytes,
) -> Result<(), VetoError> {
    let mut state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    let self_addr = env.current_contract_address();
    let mut sub =
        storage::get_sub_budget(env, &self_addr, sub_id)?.ok_or(VetoError::SubBudgetNotFound)?;
    if !sub.active {
        return Err(VetoError::SubBudgetInactive);
    }
    if sub.asset != asset {
        return Err(VetoError::InvalidSignerConfig);
    }

    sub.agent.require_auth();

    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }

    let new_spent = sub.spent.checked_add(amount).ok_or(VetoError::MathOverflow)?;
    if new_spent > sub.cap || new_spent > sub.deposited {
        return Err(VetoError::SubBudgetCapExceeded);
    }

    let policy_cfg = storage::get_policy(env)?;
    if !policy_cfg.allowlist.contains(&merchant) {
        return Err(VetoError::MerchantNotAllowlisted);
    }
    if amount > policy_cfg.per_tx_cap {
        return Err(VetoError::PerTxCapExceeded);
    }

    let tx_count = storage::get_tx_count(env);
    let new_tx_count =
        policy::compute_tier0_spend_update(env, &mut state, &policy_cfg, tx_count, amount)?;

    let next_nonce = if policy_cfg.require_risk_cosig {
        if risk_sig_data.is_empty() {
            return Err(VetoError::MissingRiskCoSignature);
        }
        let parsed = parse_sig_data(&risk_sig_data)?;
        if parsed.alg_id != ALG_ML_DSA_44 {
            return Err(VetoError::InvalidRiskCoSignature);
        }
        if parsed.context != Bytes::from_slice(env, RISK_OK_CONTEXT) {
            return Err(VetoError::InvalidDomainContext);
        }

        let pq_nonce = storage::get_nonce(env);
        let digest =
            build_sub_budget_spend_digest(env, pq_nonce, sub_id, &asset, &merchant, amount);
        let ok = VerifierClient::new(env, &state.verifier_contract).verify(
            &digest.into(),
            &state.risk_cosigner_key.into_val(env),
            &risk_sig_data.into_val(env),
        );
        if !ok {
            return Err(VetoError::InvalidRiskCoSignature);
        }
        Some(pq_nonce.checked_add(1).ok_or(VetoError::MathOverflow)?)
    } else {
        None
    };

    // CEI: commit sub-budget, reserved balance, vault state, tx_count, and pq_nonce BEFORE SAC transfer
    let new_reserved = storage::get_reserved_sub_budget(env, &asset).saturating_sub(amount);
    sub.spent = new_spent;
    if let Some(n) = next_nonce {
        storage::set_nonce(env, n);
    }
    storage::set_sub_budget(env, &self_addr, sub_id, &sub);
    storage::set_reserved_sub_budget(env, &asset, new_reserved);
    storage::set_state(env, &state);
    storage::set_tx_count(env, new_tx_count);
    storage::extend_instance(env);

    token::Client::new(env, &asset).transfer(&self_addr, &merchant, &amount);

    let remaining_cap = sub.cap.saturating_sub(sub.spent);
    SubBudgetSpent {
        sub_id,
        agent: sub.agent,
        merchant,
        asset,
        amount,
        remaining_cap,
    }
    .publish(env);

    Ok(())
}
