#![no_std]
//! # `veto-fleet-factory`
//!
//! Protocol 30 CAP-85 `ExternalRef` Fleet Factory for deploying and 1-tx
//! upgrading Veto402 Smart Vaults.

mod events;
mod storage;

use soroban_sdk::{
    contract, contractclient, contractimpl, Address, Bytes, BytesN, ContractExecutable,
    ContractExecutableRef, Env, String, Vec,
};
use veto_types::{
    VaultPolicyConfig, VetoError, SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

use crate::events::{FactoryInitialized, FleetUpgraded, TagRegistered, VaultDeployed};

#[allow(dead_code)]
#[contractclient(name = "VaultInitClient")]
pub trait VaultInitInterface {
    fn init(
        env: Env,
        owner_pq_key: Bytes,
        ai_agent_key: Address,
        risk_cosigner_key: Bytes,
        passkey_pk: Bytes,
        verifier_contract: Address,
        policy: VaultPolicyConfig,
    ) -> Result<(), VetoError>;
}

fn is_zero_hash(env: &Env, hash: &BytesN<32>) -> bool {
    *hash == BytesN::<32>::from_array(env, &[0u8; 32])
}

fn deploy_vault_internal(
    env: &Env,
    deployer: Address,
    salt: BytesN<32>,
    tag: String,
) -> Result<Address, VetoError> {
    if !storage::is_initialized(env) {
        return Err(VetoError::FactoryNotInitialized);
    }
    if tag.is_empty() || !env.executable_refs().has(&tag) {
        return Err(VetoError::UnknownExecutableTag);
    }

    let self_addr = env.current_contract_address();
    if deployer == self_addr {
        return Err(VetoError::UnauthorizedFactoryAdmin);
    }
    deployer.require_auth();
    let executable = ContractExecutable::ExternalRef(ContractExecutableRef {
        owner: self_addr.clone(),
        tag: tag.clone(),
    });

    let vault_addr = env
        .deployer()
        .with_address(deployer.clone(), salt.clone())
        .deploy_contract(executable, ());

    let idx = storage::get_vault_count(env)?;
    let next_count = idx.checked_add(1).ok_or(VetoError::MathOverflow)?;
    storage::set_vault_at(env, idx, &vault_addr);
    storage::set_vault_count(env, next_count);
    storage::extend_instance(env);
    env.executable_refs().extend_ttl(
        &tag,
        SMART_ACCOUNT_TTL_THRESHOLD,
        SMART_ACCOUNT_EXTEND_AMOUNT,
    );

    VaultDeployed {
        factory: self_addr,
        deployer,
        vault: vault_addr.clone(),
        tag,
        salt,
        index: idx,
    }
    .publish(env);

    Ok(vault_addr)
}

#[contract]
pub struct VetoFleetFactory;

#[contractimpl]
impl VetoFleetFactory {
    /// Initializes the factory with an admin, initial CAP-85 executable `tag`,
    /// and uploaded `wasm_hash`.
    pub fn init(
        env: Env,
        admin: Address,
        tag: String,
        wasm_hash: BytesN<32>,
    ) -> Result<(), VetoError> {
        if storage::is_initialized(&env) {
            return Err(VetoError::FactoryAlreadyInitialized);
        }
        if tag.is_empty() {
            return Err(VetoError::UnknownExecutableTag);
        }
        if is_zero_hash(&env, &wasm_hash) {
            return Err(VetoError::InvalidWasmHash);
        }

        admin.require_auth();

        env.executable_refs().set(&tag, &wasm_hash);
        env.executable_refs().extend_ttl(
            &tag,
            SMART_ACCOUNT_TTL_THRESHOLD,
            SMART_ACCOUNT_EXTEND_AMOUNT,
        );

        storage::set_admin(&env, &admin);
        storage::set_default_tag(&env, &tag);
        storage::set_vault_count(&env, 0);
        storage::set_initialized(&env);
        storage::extend_instance(&env);

        FactoryInitialized {
            factory: env.current_contract_address(),
            admin,
            tag,
            wasm_hash,
        }
        .publish(&env);

        Ok(())
    }

    /// Registers an additional CAP-85 executable `tag` -> `wasm_hash` mapping.
    pub fn register_tag(
        env: Env,
        admin: Address,
        tag: String,
        wasm_hash: BytesN<32>,
    ) -> Result<(), VetoError> {
        let stored_admin = storage::get_admin(&env)?;
        if admin != stored_admin {
            return Err(VetoError::UnauthorizedFactoryAdmin);
        }
        admin.require_auth();

        if tag.is_empty() {
            return Err(VetoError::UnknownExecutableTag);
        }
        if env.executable_refs().has(&tag) {
            return Err(VetoError::FactoryAlreadyInitialized);
        }
        if is_zero_hash(&env, &wasm_hash) {
            return Err(VetoError::InvalidWasmHash);
        }

        env.executable_refs().set(&tag, &wasm_hash);
        env.executable_refs().extend_ttl(
            &tag,
            SMART_ACCOUNT_TTL_THRESHOLD,
            SMART_ACCOUNT_EXTEND_AMOUNT,
        );
        storage::extend_instance(&env);

        TagRegistered {
            factory: env.current_contract_address(),
            admin,
            tag,
            wasm_hash,
        }
        .publish(&env);

        Ok(())
    }

    /// Deploys a child vault bound via CAP-85 `ExternalRef` to `(self, tag)`.
    pub fn deploy_vault(
        env: Env,
        deployer: Address,
        salt: BytesN<32>,
        tag: String,
    ) -> Result<Address, VetoError> {
        deploy_vault_internal(&env, deployer, salt, tag)
    }

    /// Atomically deploys a child vault via CAP-85 `ExternalRef` and invokes
    /// its `init(...)` entrypoint in the same transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn deploy_and_init_vault(
        env: Env,
        deployer: Address,
        salt: BytesN<32>,
        tag: String,
        owner_pq_key: Bytes,
        ai_agent_key: Address,
        risk_cosigner_key: Bytes,
        passkey_pk: Bytes,
        verifier_contract: Address,
        policy: VaultPolicyConfig,
    ) -> Result<Address, VetoError> {
        let vault_addr = deploy_vault_internal(&env, deployer, salt, tag)?;
        let vault_client = VaultInitClient::new(&env, &vault_addr);
        match vault_client.try_init(
            &owner_pq_key,
            &ai_agent_key,
            &risk_cosigner_key,
            &passkey_pk,
            &verifier_contract,
            &policy,
        ) {
            Ok(Ok(())) => Ok(vault_addr),
            Ok(Err(_conv_err)) => Err(VetoError::InvalidSignerConfig),
            Err(Ok(veto_err)) => Err(veto_err),
            Err(Err(_invoke_err)) => Err(VetoError::InvalidSignerConfig),
        }
    }

    /// Atomically upgrades all vaults referencing `tag` to `new_wasm_hash` in 1 tx.
    pub fn upgrade_fleet(
        env: Env,
        admin: Address,
        tag: String,
        new_wasm_hash: BytesN<32>,
    ) -> Result<(), VetoError> {
        let stored_admin = storage::get_admin(&env)?;
        if admin != stored_admin {
            return Err(VetoError::UnauthorizedFactoryAdmin);
        }
        admin.require_auth();

        let previous_wasm_hash = env
            .executable_refs()
            .get(&tag)
            .ok_or(VetoError::UnknownExecutableTag)?;

        if is_zero_hash(&env, &new_wasm_hash) {
            return Err(VetoError::InvalidWasmHash);
        }

        env.executable_refs().set(&tag, &new_wasm_hash);
        env.executable_refs().extend_ttl(
            &tag,
            SMART_ACCOUNT_TTL_THRESHOLD,
            SMART_ACCOUNT_EXTEND_AMOUNT,
        );
        storage::extend_instance(&env);

        FleetUpgraded {
            factory: env.current_contract_address(),
            admin,
            tag,
            previous_wasm_hash,
            new_wasm_hash,
        }
        .publish(&env);

        Ok(())
    }

    pub fn get_admin(env: Env) -> Result<Address, VetoError> {
        storage::get_admin(&env)
    }

    pub fn get_executable_tag(env: Env) -> Result<String, VetoError> {
        storage::get_default_tag(&env)
    }

    pub fn get_wasm_hash(env: Env, tag: String) -> Result<BytesN<32>, VetoError> {
        if !storage::is_initialized(&env) {
            return Err(VetoError::FactoryNotInitialized);
        }
        env.executable_refs()
            .get(&tag)
            .ok_or(VetoError::UnknownExecutableTag)
    }

    pub fn get_vault_count(env: Env) -> Result<u64, VetoError> {
        storage::get_vault_count(&env)
    }

    pub fn get_vault_at(env: Env, index: u64) -> Result<Option<Address>, VetoError> {
        let count = storage::get_vault_count(&env)?;
        if index >= count {
            return Ok(None);
        }
        Ok(storage::get_vault_at(&env, index))
    }

    pub fn get_deployed_vaults(env: Env) -> Result<Vec<Address>, VetoError> {
        let count = storage::get_vault_count(&env)?;
        let mut vaults = Vec::new(&env);
        for i in 0..count {
            if let Some(addr) = storage::get_vault_at(&env, i) {
                vaults.push_back(addr);
            }
        }
        Ok(vaults)
    }

    pub fn predict_vault_address(env: Env, deployer: Address, salt: BytesN<32>) -> Address {
        env.deployer()
            .with_address(deployer, salt)
            .deployed_address()
    }
}

#[cfg(test)]
mod tests;
