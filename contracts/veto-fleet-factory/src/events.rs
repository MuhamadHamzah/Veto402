use soroban_sdk::{contractevent, Address, BytesN, String};

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FactoryInitialized {
    #[topic]
    pub factory: Address,
    #[topic]
    pub admin: Address,
    pub tag: String,
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TagRegistered {
    #[topic]
    pub factory: Address,
    #[topic]
    pub admin: Address,
    pub tag: String,
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultDeployed {
    #[topic]
    pub factory: Address,
    #[topic]
    pub deployer: Address,
    #[topic]
    pub vault: Address,
    pub tag: String,
    pub salt: BytesN<32>,
    pub index: u64,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FleetUpgraded {
    #[topic]
    pub factory: Address,
    #[topic]
    pub admin: Address,
    pub tag: String,
    pub previous_wasm_hash: BytesN<32>,
    pub new_wasm_hash: BytesN<32>,
}
