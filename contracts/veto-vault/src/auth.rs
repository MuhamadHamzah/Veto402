use soroban_sdk::{
    auth::Context, crypto::Hash, vec, Address, Bytes, BytesN, ContractExecutable, Env, IntoVal,
    MuxedAddress, Symbol, TryFromVal, Vec,
};
use veto_types::{
    is_tier2_alg, parse_sig_data, AuthDigestPreimage, AuthPayload, Signer, VaultState,
    VerifierClient, VetoError, ALG_ML_DSA_44, POLICY_UPDATE_CONTEXT, RISK_OK_CONTEXT,
};

use crate::events::{Tier0PaymentAuthorized, Tier2RootAuthorized};
use crate::policy;
use crate::storage;
use crate::strkey;

fn unpack_create_executable(exec: &ContractExecutable) {
    match exec {
        ContractExecutable::Wasm(_) => {}
        ContractExecutable::ExternalRef(_) => {}
    }
}

/// Verifies the risk guard's ML-DSA-44 signature over `digest`.
pub fn verify_risk_cosignature(
    env: &Env,
    state: &VaultState,
    digest: &Bytes,
    risk_sig_data: &Bytes,
) -> Result<(), VetoError> {
    if risk_sig_data.is_empty() {
        return Err(VetoError::MissingRiskCoSignature);
    }
    let parsed = parse_sig_data(risk_sig_data)?;
    if parsed.alg_id != ALG_ML_DSA_44 {
        return Err(VetoError::InvalidRiskCoSignature);
    }
    if parsed.context != Bytes::from_slice(env, RISK_OK_CONTEXT) {
        return Err(VetoError::InvalidDomainContext);
    }
    let ok = VerifierClient::new(env, &state.verifier_contract).verify(
        digest,
        &state.risk_cosigner_key.into_val(env),
        &risk_sig_data.into_val(env),
    );
    if !ok {
        return Err(VetoError::InvalidRiskCoSignature);
    }
    Ok(())
}

pub fn check_auth(
    env: Env,
    signature_payload: Hash<32>,
    signatures: AuthPayload,
    auth_contexts: Vec<Context>,
) -> Result<(), VetoError> {
    let mut state = storage::get_state(&env)?;
    let policy_cfg = storage::get_policy(&env)?;

    if auth_contexts.is_empty() {
        return Err(VetoError::UnvalidatedContext);
    }
    if signatures.context_rule_ids.len() != auth_contexts.len() {
        return Err(VetoError::ContextRuleIdsLengthMismatch);
    }

    let self_addr = env.current_contract_address();
    let auth_digest = AuthDigestPreimage {
        account: self_addr.clone(),
        signature_payload: signature_payload.to_bytes(),
        context_rule_ids: signatures.context_rule_ids.clone(),
    }
    .digest(&env);
    let auth_digest_bytes: Bytes = auth_digest.into();

    // Path A: Tier 2 Quantum Root (ML-DSA-65/87)
    let owner_signer = Signer::External(
        state.verifier_contract.clone(),
        state.owner_pq_key.clone(),
    );
    if let Some(pq_sig) = signatures.signers.get(owner_signer) {
        let parsed = parse_sig_data(&pq_sig)?;
        if !is_tier2_alg(parsed.alg_id) {
            return Err(VetoError::InvalidTierAuthority);
        }
        if parsed.context != Bytes::from_slice(&env, POLICY_UPDATE_CONTEXT) {
            return Err(VetoError::InvalidDomainContext);
        }

        let ok = VerifierClient::new(&env, &state.verifier_contract).verify(
            &auth_digest_bytes,
            &state.owner_pq_key.into_val(&env),
            &pq_sig.into_val(&env),
        );
        if !ok {
            return Err(VetoError::InvalidTierAuthority);
        }

        for ctx in auth_contexts.iter() {
            match ctx {
                Context::Contract(_) => {}
                Context::CreateContractHostFn(c) => unpack_create_executable(&c.executable),
                Context::CreateContractWithCtorHostFn(c) => {
                    unpack_create_executable(&c.executable)
                }
            }
        }

        storage::extend_instance(&env);
        Tier2RootAuthorized {
            vault: self_addr,
            context_count: auth_contexts.len(),
        }
        .publish(&env);

        return Ok(());
    }

    // Path B: Tier 0 AI Agent + ML-DSA-44 Risk Co-Signer
    if state.quantum_lockdown {
        return Err(VetoError::QuantumLockdownActive);
    }

    let agent_signer = Signer::Delegated(state.ai_agent_key.clone());
    let agent_sig = signatures
        .signers
        .get(agent_signer)
        .ok_or(VetoError::UnauthorizedSigner)?;

    if agent_sig.len() == 64 {
        let pk32 = strkey::decode_ed25519_strkey(&env, &state.ai_agent_key)?;
        let sig64 =
            BytesN::<64>::try_from(agent_sig).map_err(|_| VetoError::UnauthorizedSigner)?;
        env.crypto()
            .ed25519_verify(&pk32, &auth_digest_bytes, &sig64);
    } else if agent_sig.is_empty() {
        if env
            .custom_account()
            .get_delegated_signers()
            .contains(&state.ai_agent_key)
        {
            env.custom_account().delegate_auth(&state.ai_agent_key);
        } else {
            state
                .ai_agent_key
                .require_auth_for_args(vec![&env, signature_payload.to_val()]);
        }
    } else {
        return Err(VetoError::UnauthorizedSigner);
    }

    if policy_cfg.require_risk_cosig {
        let risk_signer = Signer::External(
            state.verifier_contract.clone(),
            state.risk_cosigner_key.clone(),
        );
        let risk_sig = signatures
            .signers
            .get(risk_signer)
            .ok_or(VetoError::MissingRiskCoSignature)?;

        verify_risk_cosignature(&env, &state, &auth_digest_bytes, &risk_sig)?;
    }

    let transfer_sym = Symbol::new(&env, "transfer");
    let mut batch_total: i128 = 0;
    let mut transfer_count: u32 = 0;

    for ctx in auth_contexts.iter() {
        match ctx {
            Context::CreateContractHostFn(c) => {
                unpack_create_executable(&c.executable);
                return Err(VetoError::UnvalidatedContext);
            }
            Context::CreateContractWithCtorHostFn(c) => {
                unpack_create_executable(&c.executable);
                return Err(VetoError::UnvalidatedContext);
            }
            Context::Contract(c) => {
                if c.fn_name != transfer_sym || c.args.len() != 3 {
                    return Err(VetoError::UnvalidatedContext);
                }

                let from = Address::try_from_val(&env, &c.args.get_unchecked(0))
                    .map_err(|_| VetoError::UnvalidatedContext)?;
                if from != self_addr {
                    return Err(VetoError::UnvalidatedContext);
                }

                let to_muxed = MuxedAddress::try_from_val(&env, &c.args.get_unchecked(1))
                    .map_err(|_| VetoError::UnvalidatedContext)?;
                let merchant = to_muxed.address();

                let amount = i128::try_from_val(&env, &c.args.get_unchecked(2))
                    .map_err(|_| VetoError::InvalidAmount)?;
                if amount <= 0 {
                    return Err(VetoError::InvalidAmount);
                }

                if !policy_cfg.allowlist.contains(&merchant) {
                    return Err(VetoError::MerchantNotAllowlisted);
                }
                if amount > policy_cfg.per_tx_cap {
                    return Err(VetoError::PerTxCapExceeded);
                }

                batch_total = batch_total
                    .checked_add(amount)
                    .ok_or(VetoError::MathOverflow)?;
                if batch_total > policy_cfg.per_tx_cap {
                    return Err(VetoError::PerTxCapExceeded);
                }

                transfer_count += 1;
            }
        }
    }

    if transfer_count == 0 {
        return Err(VetoError::UnvalidatedContext);
    }
    // Note: SAC.transfer invokes vault.__check_auth with the SAC contract on the call stack;
    // Soroban forbids re-entering SAC.balance() here (Error(Context, InvalidAction)).
    // ReservedSubBudget is enforced on Tier 1 approve_escalation and CAP-84 spend_sub_budget.

    let tx_count = storage::get_tx_count(&env);
    let new_tx_count = policy::enforce_and_record_tier0_spend(
        &env,
        &mut state,
        &policy_cfg,
        tx_count,
        batch_total,
    )?;

    Tier0PaymentAuthorized {
        vault: self_addr,
        ai_agent: state.ai_agent_key,
        total_amount: batch_total,
        transfer_count,
        tx_count: new_tx_count,
    }
    .publish(&env);

    Ok(())
}
