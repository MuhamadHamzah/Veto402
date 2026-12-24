#![no_std]
//! # `veto-vault-v2`
//!
//! CAP-85 `ExternalRef` upgrade target (`version() == 2`), sharing identical
//! storage schema, ABI, and firewall logic with `veto-vault`.

pub const VAULT_VERSION: u32 = 2;

#[path = "../../veto-vault/src/auth.rs"]
mod auth;
#[path = "../../veto-vault/src/escalation.rs"]
mod escalation;
#[path = "../../veto-vault/src/events.rs"]
mod events;
#[path = "../../veto-vault/src/killswitch.rs"]
mod killswitch;
#[path = "../../veto-vault/src/policy.rs"]
mod policy;
#[path = "../../veto-vault/src/storage.rs"]
mod storage;
#[path = "../../veto-vault/src/strkey.rs"]
mod strkey;
#[path = "../../veto-vault/src/sub_budget.rs"]
mod sub_budget;
#[path = "../../veto-vault/src/types.rs"]
pub mod types;
#[path = "../../veto-vault/src/webauthn.rs"]
mod webauthn;

include!("../../veto-vault/src/contract_api.rs");

#[cfg(test)]
mod tests {
    use soroban_sdk::Env;

    use super::{VetoVault, VetoVaultClient};

    #[test]
    fn v2_reports_version_2() {
        let env = Env::default();
        let id = env.register(VetoVault, ());
        let client = VetoVaultClient::new(&env, &id);
        assert_eq!(client.version(), 2);
    }
}
