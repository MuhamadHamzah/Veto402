use soroban_sdk::{token, Address, Bytes, BytesN, Env, String};
use veto_types::{
    EscalationProposal, EscalationStatus, VetoError, DAY_IN_LEDGERS,
};

use crate::auth;
use crate::events::{EscalationCancelled, EscalationExecuted, EscalationProposed};
use crate::policy;
use crate::storage;
use crate::types::{EscalationApprovalPreimage, ESCALATION_DOMAIN};
use crate::webauthn;

pub fn build_escalation_digest(env: &Env, proposal: &EscalationProposal) -> BytesN<32> {
    EscalationApprovalPreimage {
        domain: Bytes::from_slice(env, ESCALATION_DOMAIN),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        tx_id: proposal.id,
        asset: proposal.asset.clone(),
        merchant: proposal.merchant.clone(),
        amount: proposal.amount,
        created_ledger: proposal.created_ledger,
        expires_ledger: proposal.expires_ledger,
    }
    .digest(env)
}

pub fn propose_escalation(
    env: &Env,
    proposer: Address,
    asset: Address,
    merchant: Address,
    amount: i128,
    reason: String,
    ttl_ledgers: u32,
) -> Result<u64, VetoError> {
    proposer.require_auth();

    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }
    if amount <= 0 {
        return Err(VetoError::InvalidAmount);
    }

    let created_ledger = env.ledger().sequence();
    let effective_ttl = if ttl_ledgers == 0 {
        DAY_IN_LEDGERS
    } else {
        ttl_ledgers
    };
    let expires_ledger = created_ledger
        .checked_add(effective_ttl)
        .ok_or(VetoError::MathOverflow)?;

    let tx_id = storage::get_next_escalation_id(env);
    let next_id = tx_id.checked_add(1).ok_or(VetoError::MathOverflow)?;

    let proposal = EscalationProposal {
        id: tx_id,
        proposer: proposer.clone(),
        asset: asset.clone(),
        merchant: merchant.clone(),
        amount,
        reason,
        created_ledger,
        expires_ledger,
        status: EscalationStatus::Pending,
    };

    storage::set_escalation(env, tx_id, &proposal);
    storage::set_next_escalation_id(env, next_id);
    storage::extend_instance(env);

    EscalationProposed {
        tx_id,
        proposer,
        merchant,
        asset,
        amount,
        expires_ledger,
    }
    .publish(env);

    Ok(tx_id)
}

pub fn approve_escalation(
    env: &Env,
    tx_id: u64,
    webauthn_sig_data: Bytes,
    risk_sig_data: Bytes,
) -> Result<(), VetoError> {
    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    let mut proposal =
        storage::get_escalation(env, tx_id)?.ok_or(VetoError::EscalationNotFound)?;
    if proposal.status != EscalationStatus::Pending {
        return Err(VetoError::EscalationAlreadyResolved);
    }

    let seq = env.ledger().sequence();
    if seq > proposal.expires_ledger {
        return Err(VetoError::EscalationExpired);
    }

    let digest = build_escalation_digest(env, &proposal);
    webauthn::verify_passkey_assertion(env, &state.passkey_pk, &digest, &webauthn_sig_data)?;
    // P-256 alone is not quantum-safe, and an escalation has no cap or allowlist. The ML-DSA-44
    // signature is therefore required here even when `require_risk_cosig` is off.
    auth::verify_risk_cosignature(env, &state, &digest.into(), &risk_sig_data)?;

    let self_addr = env.current_contract_address();
    let reserved = storage::get_reserved_sub_budget(env, &proposal.asset);
    if reserved > 0 {
        let balance = token::Client::new(env, &proposal.asset).balance(&self_addr);
        let available = balance.saturating_sub(reserved);
        if proposal.amount > available {
            return Err(VetoError::SubBudgetCapExceeded);
        }
    }

    // CEI: persist Executed status before external SAC transfer
    proposal.status = EscalationStatus::Executed;
    storage::set_escalation(env, tx_id, &proposal);
    storage::extend_instance(env);

    token::Client::new(env, &proposal.asset).transfer(
        &env.current_contract_address(),
        &proposal.merchant,
        &proposal.amount,
    );
    if reserved > 0 {
        policy::refresh_available(env, &proposal.asset);
    }

    EscalationExecuted {
        tx_id,
        merchant: proposal.merchant,
        asset: proposal.asset,
        amount: proposal.amount,
    }
    .publish(env);

    Ok(())
}

pub fn cancel_escalation(env: &Env, tx_id: u64, caller: Address) -> Result<(), VetoError> {
    caller.require_auth();

    let state = storage::get_state(env)?;
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    let mut proposal =
        storage::get_escalation(env, tx_id)?.ok_or(VetoError::EscalationNotFound)?;
    if caller != proposal.proposer && caller != state.ai_agent_key {
        return Err(VetoError::UnauthorizedSigner);
    }
    if proposal.status != EscalationStatus::Pending {
        return Err(VetoError::EscalationAlreadyResolved);
    }

    proposal.status = EscalationStatus::Cancelled;
    storage::set_escalation(env, tx_id, &proposal);
    storage::extend_instance(env);

    EscalationCancelled { tx_id, caller }.publish(env);

    Ok(())
}
