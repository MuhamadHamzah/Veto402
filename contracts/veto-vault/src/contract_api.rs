use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    Address, Bytes, BytesN, Env, MuxedAddress, String, Vec,
};
use veto_types::{
    AuthPayload, EscalationProposal, SubBudget, VaultPolicyConfig, VaultState, VetoError,
};

#[contract]
pub struct VetoVault;

#[contractimpl]
impl VetoVault {
    pub fn init(
        env: Env,
        owner_pq_key: Bytes,
        ai_agent_key: Address,
        risk_cosigner_key: Bytes,
        passkey_pk: Bytes,
        verifier_contract: Address,
        policy: VaultPolicyConfig,
    ) -> Result<(), VetoError> {
        policy::init_vault(
            &env,
            owner_pq_key,
            ai_agent_key,
            risk_cosigner_key,
            passkey_pk,
            verifier_contract,
            policy,
            VAULT_VERSION,
        )
    }

    pub fn version(_env: Env) -> u32 {
        VAULT_VERSION
    }

    pub fn get_state(env: Env) -> Result<VaultState, VetoError> {
        storage::get_state(&env)
    }

    pub fn get_policy(env: Env) -> Result<VaultPolicyConfig, VetoError> {
        storage::get_policy(&env)
    }

    pub fn get_tx_count(env: Env) -> u64 {
        storage::get_tx_count(&env)
    }

    pub fn get_nonce(env: Env) -> u64 {
        storage::get_nonce(&env)
    }

    pub fn get_sub_budget(env: Env, sub_id: u64) -> Result<Option<SubBudget>, VetoError> {
        storage::get_sub_budget(&env, &env.current_contract_address(), sub_id)
    }

    pub fn get_escalation(env: Env, tx_id: u64) -> Result<Option<EscalationProposal>, VetoError> {
        storage::get_escalation(&env, tx_id)
    }

    pub fn get_escalation_digest(env: Env, tx_id: u64) -> Result<BytesN<32>, VetoError> {
        let proposal =
            storage::get_escalation(&env, tx_id)?.ok_or(VetoError::EscalationNotFound)?;
        Ok(escalation::build_escalation_digest(&env, &proposal))
    }

    pub fn get_policy_update_digest(
        env: Env,
        new_policy: VaultPolicyConfig,
    ) -> Result<BytesN<32>, VetoError> {
        let _ = storage::get_state(&env)?;
        let pq_nonce = storage::get_nonce(&env);
        Ok(policy::build_policy_update_digest(&env, pq_nonce, &new_policy))
    }

    pub fn get_kill_switch_digest(
        env: Env,
        sweep_to: Address,
        asset: Address,
    ) -> Result<BytesN<32>, VetoError> {
        let _ = storage::get_state(&env)?;
        let pq_nonce = storage::get_nonce(&env);
        Ok(killswitch::build_kill_switch_digest(
            &env, pq_nonce, &sweep_to, &asset,
        ))
    }

    pub fn get_sub_budget_config_digest(
        env: Env,
        sub_id: u64,
        agent: Address,
        asset: Address,
        cap: i128,
        active: bool,
    ) -> Result<BytesN<32>, VetoError> {
        let _ = storage::get_state(&env)?;
        let pq_nonce = storage::get_nonce(&env);
        Ok(sub_budget::build_sub_budget_config_digest(
            &env, pq_nonce, sub_id, &agent, &asset, cap, active,
        ))
    }

    pub fn get_sub_budget_spend_digest(
        env: Env,
        sub_id: u64,
        asset: Address,
        merchant: Address,
        amount: i128,
    ) -> Result<BytesN<32>, VetoError> {
        let _ = storage::get_state(&env)?;
        let pq_nonce = storage::get_nonce(&env);
        Ok(sub_budget::build_sub_budget_spend_digest(
            &env, pq_nonce, sub_id, &asset, &merchant, amount,
        ))
    }

    pub fn propose_escalation(
        env: Env,
        proposer: Address,
        asset: Address,
        merchant: Address,
        amount: i128,
        reason: String,
        ttl_ledgers: u32,
    ) -> Result<u64, VetoError> {
        escalation::propose_escalation(&env, proposer, asset, merchant, amount, reason, ttl_ledgers)
    }

    pub fn approve_escalation(
        env: Env,
        tx_id: u64,
        webauthn_sig_data: Bytes,
        risk_sig_data: Bytes,
    ) -> Result<(), VetoError> {
        escalation::approve_escalation(&env, tx_id, webauthn_sig_data, risk_sig_data)
    }

    pub fn cancel_escalation(env: Env, tx_id: u64, caller: Address) -> Result<(), VetoError> {
        escalation::cancel_escalation(&env, tx_id, caller)
    }

    pub fn update_policy(
        env: Env,
        new_policy: VaultPolicyConfig,
        pq_sig_data: Bytes,
    ) -> Result<(), VetoError> {
        policy::update_policy(&env, new_policy, pq_sig_data)
    }

    pub fn trigger_kill_switch(
        env: Env,
        sweep_to: Address,
        asset: Address,
        pq_sig_data: Bytes,
    ) -> Result<(), VetoError> {
        killswitch::trigger_kill_switch(&env, sweep_to, asset, pq_sig_data)
    }

    pub fn configure_sub_budget(
        env: Env,
        sub_id: u64,
        agent: Address,
        asset: Address,
        cap: i128,
        active: bool,
        pq_sig_data: Bytes,
    ) -> Result<(), VetoError> {
        sub_budget::configure_sub_budget(&env, sub_id, agent, asset, cap, active, pq_sig_data)
    }

    pub fn deposit_sub_budget(
        env: Env,
        from: Address,
        to: MuxedAddress,
        asset: Address,
        amount: i128,
    ) -> Result<(), VetoError> {
        sub_budget::deposit_sub_budget(&env, from, to, asset, amount)
    }

    pub fn spend_sub_budget(
        env: Env,
        sub_id: u64,
        asset: Address,
        merchant: Address,
        amount: i128,
        risk_sig_data: Bytes,
    ) -> Result<(), VetoError> {
        sub_budget::spend_sub_budget(&env, sub_id, asset, merchant, amount, risk_sig_data)
    }
}

#[contractimpl]
impl CustomAccountInterface for VetoVault {
    type Signature = AuthPayload;
    type Error = VetoError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Self::Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        auth::check_auth(env, signature_payload, signatures, auth_contexts)
    }
}
