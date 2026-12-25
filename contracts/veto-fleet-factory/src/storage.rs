use soroban_sdk::{contracttype, Address, Env, String};
use veto_types::{VetoError, SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    Initialized,
    Admin,
    DefaultTag,
    VaultCount,
    VaultAt(u64),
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

pub fn get_admin(env: &Env) -> Result<Address, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::FactoryNotInitialized);
    }
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(VetoError::FactoryNotInitialized)
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn get_default_tag(env: &Env) -> Result<String, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::FactoryNotInitialized);
    }
    env.storage()
        .instance()
        .get(&DataKey::DefaultTag)
        .ok_or(VetoError::FactoryNotInitialized)
}

pub fn set_default_tag(env: &Env, tag: &String) {
    env.storage().instance().set(&DataKey::DefaultTag, tag);
}

pub fn get_vault_count(env: &Env) -> Result<u64, VetoError> {
    if !is_initialized(env) {
        return Err(VetoError::FactoryNotInitialized);
    }
    Ok(env
        .storage()
        .instance()
        .get(&DataKey::VaultCount)
        .unwrap_or(0))
}

pub fn set_vault_count(env: &Env, count: u64) {
    env.storage().instance().set(&DataKey::VaultCount, &count);
}

pub fn get_vault_at(env: &Env, index: u64) -> Option<Address> {
    env.storage().persistent().get(&DataKey::VaultAt(index))
}

pub fn set_vault_at(env: &Env, index: u64, vault: &Address) {
    let key = DataKey::VaultAt(index);
    env.storage().persistent().set(&key, vault);
    extend_persistent(env, &key);
}

pub fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(SMART_ACCOUNT_TTL_THRESHOLD, SMART_ACCOUNT_EXTEND_AMOUNT);
}

pub fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(
        key,
        SMART_ACCOUNT_TTL_THRESHOLD,
        SMART_ACCOUNT_EXTEND_AMOUNT,
    );
}
