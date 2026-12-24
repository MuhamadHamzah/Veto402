use soroban_sdk::{token, Address, Bytes, BytesN, Env, IntoVal};
use veto_types::{
    is_tier2_alg, parse_sig_data, VerifierClient, VetoError, KILLSWITCH_CONTEXT,
};

use crate::events::QuantumKillSwitchTriggered;
use crate::storage;
use crate::types::KillSwitchPreimage;

pub fn build_kill_switch_digest(
    env: &Env,
    pq_nonce: u64,
    sweep_to: &Address,
    asset: &Address,
) -> BytesN<32> {
    KillSwitchPreimage {
        domain: Bytes::from_slice(env, KILLSWITCH_CONTEXT),
        network_id: env.ledger().network_id(),
        vault: env.current_contract_address(),
        pq_nonce,
        sweep_to: sweep_to.clone(),
        asset: asset.clone(),
    }
    .digest(env)
}

pub fn trigger_kill_switch(
    env: &Env,
    sweep_to: Address,
    asset: Address,
    pq_sig_data: Bytes,
) -> Result<(), VetoError> {
    let mut state = storage::get_state(env)?;
    let self_addr = env.current_contract_address();
    if sweep_to == self_addr {
        return Err(VetoError::InvalidSignerConfig);
    }

    let parsed = parse_sig_data(&pq_sig_data)?;
    if !is_tier2_alg(parsed.alg_id) {
        return Err(VetoError::InvalidTierAuthority);
    }
    if parsed.context != Bytes::from_slice(env, KILLSWITCH_CONTEXT) {
        return Err(VetoError::InvalidDomainContext);
    }

    let pq_nonce = storage::get_nonce(env);
    let digest = build_kill_switch_digest(env, pq_nonce, &sweep_to, &asset);

    let ok = VerifierClient::new(env, &state.verifier_contract).verify(
        &digest.into(),
        &state.owner_pq_key.into_val(env),
        &pq_sig_data.into_val(env),
    );
    if !ok {
        return Err(VetoError::InvalidTierAuthority);
    }

    let next_nonce = pq_nonce.checked_add(1).ok_or(VetoError::MathOverflow)?;
    state.quantum_lockdown = true;
    state.sweep_target = Some(sweep_to.clone());

    // CEI: persist lockdown state and nonce BEFORE sweeping token balance
    storage::set_state(env, &state);
    storage::set_nonce(env, next_nonce);
    storage::extend_instance(env);

    let token_client = token::Client::new(env, &asset);
    let balance = token_client.balance(&self_addr);
    if balance > 0 {
        token_client.transfer(&self_addr, &sweep_to, &balance);
    }

    QuantumKillSwitchTriggered {
        vault: self_addr,
        sweep_to,
        asset,
        swept_amount: balance,
        pq_nonce: next_nonce,
    }
    .publish(env);

    Ok(())
}
