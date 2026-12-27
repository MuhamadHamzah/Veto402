extern crate alloc;
extern crate std;

use alloc::string::ToString;
use std::path::PathBuf;

use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
use ml_dsa::{MlDsa44, MlDsa65, MlDsaParams, SigningKey as MlSigningKey};
use p256::ecdsa::SigningKey as P256Sk;
use proptest::prelude::*;
use sha2::{Digest as _, Sha256};
use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Events as _, Ledger as _, MuxedAddress as _},
    token, vec,
    xdr::{
        Int128Parts, InvokeContractArgs, Limits, ReadXdr as _, ScAddress, ScVal,
        SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, StringM, ToXdr, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, Event as _, Map, MuxedAddress, String,
};
use veto_mldsa_verifier::VetoMldsaVerifier;
use veto_types::{
    encode_committed_key, encode_sig_data, AuthDigestPreimage, AuthPayload, Signer,
    VaultPolicyConfig, VetoError, ALG_ML_DSA_44, ALG_ML_DSA_65, POLICY_UPDATE_CONTEXT,
    RISK_OK_CONTEXT,
};
use veto_vault::{VetoVault, VetoVaultClient};

use crate::events::{FactoryInitialized, FleetUpgraded, TagRegistered, VaultDeployed};
use crate::{VetoFleetFactory, VetoFleetFactoryClient};

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// For tests with large or many snapshots. In WSL, writing them to a Windows drive takes minutes.
fn env_without_snapshot() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

fn encode_ed25519_strkey(pk: &[u8; 32]) -> alloc::string::String {
    let mut raw = [0u8; 35];
    raw[0] = 0x30; // G...
    raw[1..33].copy_from_slice(pk);
    let crc = crc16_xmodem(&raw[0..33]).to_le_bytes();
    raw[33] = crc[0];
    raw[34] = crc[1];

    let mut out = alloc::string::String::with_capacity(56);
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    for &b in &raw {
        acc = (acc << 8) | (b as u32);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            let idx = ((acc >> bits) & 0x1f) as usize;
            out.push(BASE32_ALPHABET[idx] as char);
        }
    }
    out
}

/// The network's XLM asset contract, which the vault policy's own caps apply to.
fn native_token(env: &Env) -> Address {
    env.deployer()
        .with_stellar_asset(Bytes::from_slice(env, &[0u8; 4]))
        .deploy()
}

#[soroban_sdk::contracttype]
enum SacKey {
    Balance(Address),
}

#[soroban_sdk::contracttype]
struct SacBalance {
    amount: i128,
    authorized: bool,
    clawback: bool,
}

/// XLM has no issuer that could mint it, so tests write the balance into the asset contract.
fn fund_native(env: &Env, token: &Address, holder: &Address, amount: i128) {
    env.as_contract(token, || {
        env.storage().persistent().set(
            &SacKey::Balance(holder.clone()),
            &SacBalance {
                amount,
                authorized: true,
                clawback: false,
            },
        );
    });
}

fn mldsa_key_commitment<P: MlDsaParams>(env: &Env, alg_id: u8, seed: [u8; 32]) -> Bytes {
    let sk = MlSigningKey::<P>::from_seed(&seed.into());
    let pk_enc = sk.expanded_key().verifying_key().encode();
    let pk_bytes = Bytes::from_slice(env, pk_enc.as_slice());
    encode_committed_key(env, alg_id, &pk_bytes).expect("commit mldsa key")
}

fn mldsa_sign<P: MlDsaParams>(
    env: &Env,
    alg_id: u8,
    seed: [u8; 32],
    msg: &[u8],
    ctx: &[u8],
) -> Bytes {
    let sk = MlSigningKey::<P>::from_seed(&seed.into());
    let expanded = sk.expanded_key();
    let sig = expanded.sign_deterministic(msg, ctx).expect("mldsa sign");
    let pk_enc = expanded.verifying_key().encode();
    let sig_enc = sig.encode();
    let pk_bytes = Bytes::from_slice(env, pk_enc.as_slice());
    let sig_bytes = Bytes::from_slice(env, sig_enc.as_slice());
    let ctx_bytes = Bytes::from_slice(env, ctx);
    encode_sig_data(env, alg_id, &pk_bytes, &sig_bytes, &ctx_bytes).expect("encode sig_data")
}

fn p256_pk65(env: &Env, seed_byte: u8) -> Bytes {
    let sk = P256Sk::from_bytes((&[seed_byte; 32]).into()).expect("p256 key");
    let encoded = sk.verifying_key().to_encoded_point(false);
    Bytes::from_slice(env, encoded.as_bytes())
}

#[allow(clippy::too_many_arguments)]
fn build_sac_transfer_auth_entry(
    env: &Env,
    vault_id: &Address,
    token_id: &Address,
    merchant: &Address,
    amount: i128,
    nonce: i64,
    agent_sk: &EdSigningKey,
    agent_addr: &Address,
    verifier_id: &Address,
    risk_seed: [u8; 32],
    risk_committed_key: &Bytes,
) -> SorobanAuthorizationEntry {
    let vault_sc: ScAddress = vault_id.clone().into();
    let token_sc: ScAddress = token_id.clone().into();
    let merchant_sc: ScAddress = merchant.clone().into();

    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: token_sc,
            function_name: StringM::try_from("transfer").unwrap().into(),
            args: alloc::vec![
                ScVal::Address(vault_sc.clone()),
                ScVal::Address(merchant_sc),
                ScVal::I128(Int128Parts {
                    hi: (amount >> 64) as i64,
                    lo: amount as u64,
                }),
            ]
            .try_into()
            .unwrap(),
        }),
        sub_invocations: VecM::default(),
    };

    let sig_exp = env.ledger().sequence() + 100;
    let network_id = env.ledger().network_id().to_array();
    let preimage = soroban_sdk::xdr::HashIdPreimage::SorobanAuthorization(
        soroban_sdk::xdr::HashIdPreimageSorobanAuthorization {
            network_id: soroban_sdk::xdr::Hash(network_id),
            nonce,
            signature_expiration_ledger: sig_exp,
            invocation: invocation.clone(),
        },
    );
    let preimage_xdr = preimage.to_xdr(Limits::none()).unwrap();
    let sig_payload_arr: [u8; 32] = Sha256::digest(&preimage_xdr).into();
    let sig_payload = BytesN::from_array(env, &sig_payload_arr);

    let context_rule_ids = vec![env, 0u32];
    let auth_digest = AuthDigestPreimage {
        account: vault_id.clone(),
        signature_payload: sig_payload,
        context_rule_ids: context_rule_ids.clone(),
    }
    .digest(env);
    let auth_digest_arr = auth_digest.to_array();

    let ed_sig = agent_sk.sign(&auth_digest_arr).to_bytes();
    let mut signers = Map::new(env);
    signers.set(
        Signer::Delegated(agent_addr.clone()),
        Bytes::from_slice(env, &ed_sig),
    );
    let risk_sig = mldsa_sign::<MlDsa44>(
        env,
        ALG_ML_DSA_44,
        risk_seed,
        &auth_digest_arr,
        RISK_OK_CONTEXT,
    );
    signers.set(
        Signer::External(verifier_id.clone(), risk_committed_key.clone()),
        risk_sig,
    );

    let auth_payload = AuthPayload {
        signers,
        context_rule_ids,
    };
    let auth_xdr = auth_payload.to_xdr(env);
    let mut auth_buf = alloc::vec![0u8; auth_xdr.len() as usize];
    auth_xdr.copy_into_slice(&mut auth_buf);
    let sig_scval = ScVal::from_xdr(&auth_buf, Limits::none()).unwrap();

    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: vault_sc,
            nonce,
            signature_expiration_ledger: sig_exp,
            signature: sig_scval,
        }),
        root_invocation: invocation,
    }
}

/// Native `#[cfg(test)]` Vault v2 contract sharing the exact `veto-vault`
/// storage layout (`DataKey`) and reporting `VAULT_VERSION = 2` so the
/// unconditional CAP-85 upgrade test executes without needing `.wasm` files
/// on disk at compile time.
mod v2_compat {
    use soroban_sdk::{
        auth::{Context, CustomAccountInterface},
        contract, contractimpl, contracttype,
        crypto::Hash,
        Address, Bytes, BytesN, Env, IntoVal, String, TryFromVal, Vec,
    };
    use veto_types::{
        AuthDigestPreimage, AuthPayload, EscalationProposal, EscalationStatus, MuxedBudgetKey,
        Signer, SubBudget, VaultPolicyConfig, VaultState, VerifierClient, VetoError,
        RISK_OK_CONTEXT, SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
    };

    pub const VAULT_VERSION: u32 = 2;

    #[contracttype]
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub enum DataKey {
        Initialized,
        State,
        Policy,
        TxCount,
        PqNonce,
        NextEscalationId,
        Escalation(u64),
        SubBudget(MuxedBudgetKey),
        ReservedSubBudget(Address),
    }

    fn is_initialized(env: &Env) -> bool {
        env.storage()
            .instance()
            .get::<DataKey, bool>(&DataKey::Initialized)
            .unwrap_or(false)
    }

    fn ed25519_from_strkey(env: &Env, addr: &Address) -> Option<BytesN<32>> {
        const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        let s = addr.to_string();
        if s.len() != 56 {
            return None;
        }
        let mut chars = [0u8; 56];
        s.copy_into_slice(&mut chars);
        if chars[0] != b'G' {
            return None;
        }
        let mut raw = [0u8; 35];
        let mut out_idx = 0usize;
        let mut acc: u32 = 0;
        let mut bits: u32 = 0;
        for &c in &chars {
            let val = ALPHABET.iter().position(|&x| x == c)? as u32;
            acc = (acc << 5) | val;
            bits += 5;
            if bits >= 8 {
                bits -= 8;
                raw[out_idx] = ((acc >> bits) & 0xff) as u8;
                out_idx += 1;
            }
        }
        let mut pk = [0u8; 32];
        pk.copy_from_slice(&raw[1..33]);
        Some(BytesN::from_array(env, &pk))
    }

    #[contract]
    pub struct VetoVaultV2Compat;

    #[contractimpl]
    impl VetoVaultV2Compat {
        pub fn version(_env: Env) -> u32 {
            VAULT_VERSION
        }

        pub fn get_state(env: Env) -> Result<VaultState, VetoError> {
            if !is_initialized(&env) {
                return Err(VetoError::NotInitialized);
            }
            env.storage()
                .instance()
                .get(&DataKey::State)
                .ok_or(VetoError::NotInitialized)
        }

        pub fn get_policy(env: Env) -> Result<VaultPolicyConfig, VetoError> {
            if !is_initialized(&env) {
                return Err(VetoError::NotInitialized);
            }
            env.storage()
                .instance()
                .get(&DataKey::Policy)
                .ok_or(VetoError::NotInitialized)
        }

        pub fn get_tx_count(env: Env) -> u64 {
            env.storage().instance().get(&DataKey::TxCount).unwrap_or(0)
        }

        pub fn get_nonce(env: Env) -> u64 {
            env.storage().instance().get(&DataKey::PqNonce).unwrap_or(0)
        }

        pub fn get_sub_budget(env: Env, sub_id: u64) -> Result<Option<SubBudget>, VetoError> {
            if !is_initialized(&env) {
                return Err(VetoError::NotInitialized);
            }
            let key = DataKey::SubBudget(MuxedBudgetKey {
                account: env.current_contract_address(),
                sub_id,
            });
            Ok(env.storage().persistent().get(&key))
        }

        pub fn get_escalation(
            env: Env,
            tx_id: u64,
        ) -> Result<Option<EscalationProposal>, VetoError> {
            if !is_initialized(&env) {
                return Err(VetoError::NotInitialized);
            }
            Ok(env.storage().persistent().get(&DataKey::Escalation(tx_id)))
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
            let state = Self::get_state(env.clone())?;
            if state.quantum_lockdown {
                return Err(VetoError::QuantumLockdownActive);
            }
            proposer.require_auth();
            if amount <= 0 {
                return Err(VetoError::InvalidAmount);
            }
            let tx_id: u64 = env
                .storage()
                .instance()
                .get(&DataKey::NextEscalationId)
                .unwrap_or(1);
            let proposal = EscalationProposal {
                id: tx_id,
                proposer,
                asset,
                merchant,
                amount,
                reason,
                created_ledger: env.ledger().sequence(),
                expires_ledger: env.ledger().sequence().saturating_add(ttl_ledgers),
                status: EscalationStatus::Pending,
            };
            let key = DataKey::Escalation(tx_id);
            env.storage().persistent().set(&key, &proposal);
            env.storage().persistent().extend_ttl(
                &key,
                SMART_ACCOUNT_TTL_THRESHOLD,
                SMART_ACCOUNT_EXTEND_AMOUNT,
            );
            env.storage()
                .instance()
                .set(&DataKey::NextEscalationId, &(tx_id + 1));
            Ok(tx_id)
        }
    }

    #[contractimpl]
    impl CustomAccountInterface for VetoVaultV2Compat {
        type Signature = AuthPayload;
        type Error = VetoError;

        fn __check_auth(
            env: Env,
            signature_payload: Hash<32>,
            signatures: Self::Signature,
            auth_contexts: Vec<Context>,
        ) -> Result<(), Self::Error> {
            let mut state = Self::get_state(env.clone())?;
            let policy = Self::get_policy(env.clone())?;
            if state.quantum_lockdown {
                return Err(VetoError::QuantumLockdownActive);
            }
            if auth_contexts.is_empty() {
                return Err(VetoError::UnvalidatedContext);
            }

            let digest = AuthDigestPreimage {
                account: env.current_contract_address(),
                signature_payload: signature_payload.into(),
                context_rule_ids: signatures.context_rule_ids.clone(),
            }
            .digest(&env);
            let digest_bytes = Bytes::from_slice(&env, &digest.to_array());

            let ed_sig = signatures
                .signers
                .get(Signer::Delegated(state.ai_agent_key.clone()))
                .ok_or(VetoError::UnauthorizedSigner)?;
            let ed_pk = ed25519_from_strkey(&env, &state.ai_agent_key)
                .ok_or(VetoError::UnauthorizedSigner)?;
            let ed_sig_arr: [u8; 64] = ed_sig
                .to_buffer::<64>()
                .as_slice()
                .try_into()
                .map_err(|_| VetoError::UnauthorizedSigner)?;
            env.crypto().ed25519_verify(
                &ed_pk,
                &digest_bytes,
                &BytesN::from_array(&env, &ed_sig_arr),
            );

            if policy.require_risk_cosig {
                let risk_sig = signatures
                    .signers
                    .get(Signer::External(
                        state.verifier_contract.clone(),
                        state.risk_cosigner_key.clone(),
                    ))
                    .ok_or(VetoError::MissingRiskCoSignature)?;
                let verified = VerifierClient::new(&env, &state.verifier_contract).verify(
                    &digest_bytes,
                    &state.risk_cosigner_key.clone().into_val(&env),
                    &risk_sig.into_val(&env),
                );
                if !verified {
                    return Err(VetoError::InvalidRiskCoSignature);
                }
                let _ = RISK_OK_CONTEXT;
            }

            let mut total_amount: i128 = 0;
            for ctx in auth_contexts.iter() {
                if let Context::Contract(c) = ctx {
                    let amount: i128 = c
                        .args
                        .get(2)
                        .and_then(|v| i128::try_from_val(&env, &v).ok())
                        .unwrap_or(0);
                    total_amount += amount;
                }
            }
            state.window_spent += total_amount;
            let tx_count = Self::get_tx_count(env.clone()) + 1;
            env.storage().instance().set(&DataKey::State, &state);
            env.storage().instance().set(&DataKey::TxCount, &tx_count);
            Ok(())
        }
    }
}

struct VaultSeeds {
    owner_pq_key: Bytes,
    agent_sk: EdSigningKey,
    agent_addr: Address,
    risk_seed: [u8; 32],
    risk_cosigner_key: Bytes,
    passkey_pk: Bytes,
    verifier_id: Address,
    policy: VaultPolicyConfig,
}

fn make_vault_seeds(
    env: &Env,
    verifier_id: &Address,
    merchant: &Address,
    seed_offset: u8,
) -> VaultSeeds {
    let agent_sk = EdSigningKey::from_bytes(&[7u8.wrapping_add(seed_offset); 32]);
    let agent_str = encode_ed25519_strkey(&agent_sk.verifying_key().to_bytes());
    let agent_addr = Address::from_str(env, &agent_str);

    let owner_seed = [21u8.wrapping_add(seed_offset); 32];
    let risk_seed = [44u8.wrapping_add(seed_offset); 32];
    let owner_pq_key = mldsa_key_commitment::<MlDsa65>(env, ALG_ML_DSA_65, owner_seed);
    let risk_cosigner_key = mldsa_key_commitment::<MlDsa44>(env, ALG_ML_DSA_44, risk_seed);
    let passkey_pk = p256_pk65(env, 9u8.wrapping_add(seed_offset));

    let policy = VaultPolicyConfig {
        per_tx_cap: 1_000,
        daily_cap: 5_000,
        min_ledger_cooldown: 2,
        min_sec_cooldown: 10,
        allowlist: vec![env, merchant.clone()],
        require_risk_cosig: true,
    };

    VaultSeeds {
        owner_pq_key,
        agent_sk,
        agent_addr,
        risk_seed,
        risk_cosigner_key,
        passkey_pk,
        verifier_id: verifier_id.clone(),
        policy,
    }
}

#[test]
fn test_factory_uninitialized_errors_4205() {
    let env = Env::default();
    let factory_id = env.register(VetoFleetFactory, ());
    let client = VetoFleetFactoryClient::new(&env, &factory_id);

    let deployer = Address::generate(&env);
    let admin = Address::generate(&env);
    let salt = BytesN::from_array(&env, &[0xAAu8; 32]);
    let tag = String::from_str(&env, "veto-vault");
    let dummy_hash = BytesN::from_array(&env, &[0x11u8; 32]);

    assert_eq!(
        client.try_get_admin(),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_get_executable_tag(),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_get_wasm_hash(&tag),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_get_vault_count(),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_get_vault_at(&0),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_get_deployed_vaults(),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_deploy_vault(&deployer, &salt, &tag),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_upgrade_fleet(&admin, &tag, &dummy_hash),
        Err(Ok(VetoError::FactoryNotInitialized))
    );
    assert_eq!(
        client.try_register_tag(&admin, &tag, &dummy_hash),
        Err(Ok(VetoError::FactoryNotInitialized))
    );

    // Pure deterministic prediction works even before initialization
    let predicted_a = client.predict_vault_address(&deployer, &salt);
    let predicted_b = client.predict_vault_address(&deployer, &salt);
    assert_eq!(predicted_a, predicted_b);
}

#[test]
fn test_factory_init_validation_and_double_init_4202_4203_4204() {
    let env = Env::default();
    let v1_hash = env.upload(VetoVault);
    let factory_id = env.register(VetoFleetFactory, ());
    let client = VetoFleetFactoryClient::new(&env, &factory_id);

    let admin = Address::generate(&env);
    let tag = String::from_str(&env, "veto-vault");
    let empty_tag = String::from_str(&env, "");
    let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
    let unuploaded_hash = BytesN::from_array(&env, &[0x99u8; 32]);

    // Without auth, init fails even with valid arguments
    env.set_auths(&[]);
    assert!(client.try_init(&admin, &tag, &v1_hash).is_err());

    env.mock_all_auths();

    // Empty tag -> UnknownExecutableTag (4202)
    assert_eq!(
        client.try_init(&admin, &empty_tag, &v1_hash),
        Err(Ok(VetoError::UnknownExecutableTag))
    );

    // Zeroed hash -> InvalidWasmHash (4203)
    assert_eq!(
        client.try_init(&admin, &tag, &zero_hash),
        Err(Ok(VetoError::InvalidWasmHash))
    );

    // Unuploaded non-zero random hash -> deterministic host MissingValue error
    assert!(client.try_init(&admin, &tag, &unuploaded_hash).is_err());

    // Valid init succeeds
    client.init(&admin, &tag, &v1_hash);
    let expected_init_evt = FactoryInitialized {
        factory: factory_id.clone(),
        admin: admin.clone(),
        tag: tag.clone(),
        wasm_hash: v1_hash.clone(),
    };
    assert!(env
        .events()
        .all()
        .events()
        .contains(&expected_init_evt.to_xdr(&env, &factory_id)));

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_executable_tag(), tag);
    assert_eq!(client.get_wasm_hash(&tag), v1_hash);
    assert_eq!(client.get_vault_count(), 0);
    assert_eq!(client.get_vault_at(&0), None);
    assert!(client.get_deployed_vaults().is_empty());

    // Double init -> FactoryAlreadyInitialized (4204)
    assert_eq!(
        client.try_init(&admin, &tag, &v1_hash),
        Err(Ok(VetoError::FactoryAlreadyInitialized))
    );
}

#[test]
fn test_factory_auth_and_error_paths_4201_4202_4203() {
    let env = Env::default();
    let v1_hash = env.upload(VetoVault);
    let v2_hash = env.upload(v2_compat::VetoVaultV2Compat);

    let factory_id = env.register(VetoFleetFactory, ());
    let client = VetoFleetFactoryClient::new(&env, &factory_id);

    let admin = Address::generate(&env);
    let attacker = Address::generate(&env);
    let deployer = Address::generate(&env);
    let tag = String::from_str(&env, "veto-vault");
    let unknown_tag = String::from_str(&env, "unknown-tag");
    let extra_tag = String::from_str(&env, "veto-vault-canary");
    let empty_tag = String::from_str(&env, "");
    let zero_hash = BytesN::from_array(&env, &[0u8; 32]);
    let unuploaded_hash = BytesN::from_array(&env, &[0x42u8; 32]);
    let salt = BytesN::from_array(&env, &[1u8; 32]);

    env.mock_all_auths();
    client.init(&admin, &tag, &v1_hash);

    // Non-admin rejected with UnauthorizedFactoryAdmin (4201) EVEN under mock_all_auths
    assert_eq!(
        client.try_upgrade_fleet(&attacker, &tag, &v2_hash),
        Err(Ok(VetoError::UnauthorizedFactoryAdmin))
    );
    assert_eq!(
        client.try_register_tag(&attacker, &extra_tag, &v2_hash),
        Err(Ok(VetoError::UnauthorizedFactoryAdmin))
    );

    // Admin without authorization rejected when set_auths(&[])
    env.set_auths(&[]);
    assert!(client.try_upgrade_fleet(&admin, &tag, &v2_hash).is_err());
    assert!(client
        .try_register_tag(&admin, &extra_tag, &v2_hash)
        .is_err());
    assert!(client.try_deploy_vault(&deployer, &salt, &tag).is_err());

    env.mock_all_auths();

    // UnknownExecutableTag (4202)
    assert_eq!(
        client.try_deploy_vault(&deployer, &salt, &unknown_tag),
        Err(Ok(VetoError::UnknownExecutableTag))
    );
    assert_eq!(
        client.try_deploy_vault(&deployer, &salt, &empty_tag),
        Err(Ok(VetoError::UnknownExecutableTag))
    );
    assert_eq!(
        client.try_upgrade_fleet(&admin, &unknown_tag, &v2_hash),
        Err(Ok(VetoError::UnknownExecutableTag))
    );
    assert_eq!(
        client.try_get_wasm_hash(&unknown_tag),
        Err(Ok(VetoError::UnknownExecutableTag))
    );
    assert_eq!(
        client.try_register_tag(&admin, &empty_tag, &v2_hash),
        Err(Ok(VetoError::UnknownExecutableTag))
    );

    // InvalidWasmHash (4203) on zero hash + host trap on unuploaded random hash
    assert_eq!(
        client.try_upgrade_fleet(&admin, &tag, &zero_hash),
        Err(Ok(VetoError::InvalidWasmHash))
    );
    assert!(client
        .try_upgrade_fleet(&admin, &tag, &unuploaded_hash)
        .is_err());
    assert_eq!(
        client.try_register_tag(&admin, &extra_tag, &zero_hash),
        Err(Ok(VetoError::InvalidWasmHash))
    );
    assert!(client
        .try_register_tag(&admin, &extra_tag, &unuploaded_hash)
        .is_err());

    // Valid register_tag emits event & stores hash
    client.register_tag(&admin, &extra_tag, &v2_hash);
    let expected_reg_evt = TagRegistered {
        factory: factory_id.clone(),
        admin: admin.clone(),
        tag: extra_tag.clone(),
        wasm_hash: v2_hash.clone(),
    };
    assert!(env
        .events()
        .all()
        .events()
        .contains(&expected_reg_evt.to_xdr(&env, &factory_id)));
    assert_eq!(client.get_wasm_hash(&extra_tag), v2_hash);

    // Pre-M5 Advisory #3: register_tag rejects already-registered tags (both default & extra)
    assert_eq!(
        client.try_register_tag(&admin, &tag, &v2_hash),
        Err(Ok(VetoError::FactoryAlreadyInitialized))
    );
    assert_eq!(
        client.try_register_tag(&admin, &extra_tag, &v1_hash),
        Err(Ok(VetoError::FactoryAlreadyInitialized))
    );
    assert_eq!(client.get_wasm_hash(&extra_tag), v2_hash);
    assert_eq!(client.get_wasm_hash(&tag), v1_hash);

    // Pre-M5 Advisory #1: deploy_vault / deploy_and_init_vault reject deployer == self_addr
    assert_eq!(
        client.try_deploy_vault(&factory_id, &salt, &tag),
        Err(Ok(VetoError::UnauthorizedFactoryAdmin))
    );
    let verifier_id = env.register(VetoMldsaVerifier, ());
    let merchant = Address::generate(&env);
    let seeds = make_vault_seeds(&env, &verifier_id, &merchant, 9);
    assert_eq!(
        client.try_deploy_and_init_vault(
            &factory_id,
            &salt,
            &tag,
            &seeds.owner_pq_key,
            &seeds.agent_addr,
            &seeds.risk_cosigner_key,
            &seeds.passkey_pk,
            &seeds.verifier_id,
            &seeds.policy,
        ),
        Err(Ok(VetoError::UnauthorizedFactoryAdmin))
    );
}

#[test]
fn test_deploy_vault_duplicate_salt_getters_and_deploy_and_init() {
    let env = Env::default();
    let v1_hash = env.upload(VetoVault);
    let verifier_id = env.register(VetoMldsaVerifier, ());
    let factory_id = env.register(VetoFleetFactory, ());
    let client = VetoFleetFactoryClient::new(&env, &factory_id);

    let admin = Address::generate(&env);
    let deployer_a = Address::generate(&env);
    let deployer_b = Address::generate(&env);
    let merchant = Address::generate(&env);
    let tag = String::from_str(&env, "veto-vault");
    let salt_1 = BytesN::from_array(&env, &[0x01u8; 32]);
    let salt_2 = BytesN::from_array(&env, &[0x02u8; 32]);
    let salt_3 = BytesN::from_array(&env, &[0x03u8; 32]);

    env.mock_all_auths();
    client.init(&admin, &tag, &v1_hash);

    // Predicted address matches deployed address
    let predicted_1 = client.predict_vault_address(&deployer_a, &salt_1);
    let vault_1 = client.deploy_vault(&deployer_a, &salt_1, &tag);
    assert_eq!(vault_1, predicted_1);
    let expected_deploy_evt = VaultDeployed {
        factory: factory_id.clone(),
        deployer: deployer_a.clone(),
        vault: vault_1.clone(),
        tag: tag.clone(),
        salt: salt_1.clone(),
        index: 0,
    };
    assert!(env
        .events()
        .all()
        .events()
        .contains(&expected_deploy_evt.to_xdr(&env, &factory_id)));
    assert_eq!(VetoVaultClient::new(&env, &vault_1).version(), 1);

    // Duplicate (deployer_a, salt_1) fails deterministically
    assert!(client.try_deploy_vault(&deployer_a, &salt_1, &tag).is_err());

    // Different deployer with same salt_1 deploys a distinct vault
    let vault_2 = client.deploy_vault(&deployer_b, &salt_1, &tag);
    assert_ne!(vault_1, vault_2);

    // Atomic deploy_and_init_vault
    let seeds = make_vault_seeds(&env, &verifier_id, &merchant, 1);
    let vault_3 = client.deploy_and_init_vault(
        &deployer_a,
        &salt_2,
        &tag,
        &seeds.owner_pq_key,
        &seeds.agent_addr,
        &seeds.risk_cosigner_key,
        &seeds.passkey_pk,
        &seeds.verifier_id,
        &seeds.policy,
    );
    let vault_3_client = VetoVaultClient::new(&env, &vault_3);
    assert_eq!(vault_3_client.version(), 1);
    assert_eq!(vault_3_client.get_state().ai_agent_key, seeds.agent_addr);
    assert_eq!(vault_3_client.get_policy().per_tx_cap, 1_000);

    // Invalid passkey propagated from atomic vault init (InvalidPasskeyLength = 4120)
    let bad_pk = Bytes::from_slice(&env, &[0x04u8; 10]);
    assert_eq!(
        client.try_deploy_and_init_vault(
            &deployer_a,
            &salt_3,
            &tag,
            &seeds.owner_pq_key,
            &seeds.agent_addr,
            &seeds.risk_cosigner_key,
            &bad_pk,
            &seeds.verifier_id,
            &seeds.policy,
        ),
        Err(Ok(VetoError::InvalidPasskeyLength))
    );

    assert_eq!(client.get_vault_count(), 3);
    assert_eq!(client.get_vault_at(&0), Some(vault_1.clone()));
    assert_eq!(client.get_vault_at(&1), Some(vault_2.clone()));
    assert_eq!(client.get_vault_at(&2), Some(vault_3.clone()));
    assert_eq!(client.get_vault_at(&3), None);
    let all = client.get_deployed_vaults();
    assert_eq!(all.len(), 3);
    assert_eq!(all.get(0), Some(vault_1));
    assert_eq!(all.get(1), Some(vault_2));
    assert_eq!(all.get(2), Some(vault_3));
}

#[test]
fn test_cap85_native_v1_to_v2_fleet_upgrade() {
    let env = Env::default();
    env.ledger().set_sequence_number(10);
    env.ledger().set_timestamp(10_000);

    let v1_hash = env.upload(VetoVault);
    let v2_hash = env.upload(v2_compat::VetoVaultV2Compat);
    let verifier_id = env.register(VetoMldsaVerifier, ());
    let factory_id = env.register(VetoFleetFactory, ());
    let factory = VetoFleetFactoryClient::new(&env, &factory_id);

    let token_id = native_token(&env);
    let token_client = token::Client::new(&env, &token_id);

    let admin = Address::generate(&env);
    let deployer = Address::generate(&env);
    let depositor = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sub_agent = Address::generate(&env);
    let tag = String::from_str(&env, "veto-vault");
    let salt_1 = BytesN::from_array(&env, &[0x11u8; 32]);
    let salt_2 = BytesN::from_array(&env, &[0x22u8; 32]);

    env.mock_all_auths();
    factory.init(&admin, &tag, &v1_hash);

    // Deploy 2 vaults: vault_1 via deploy_vault + init, vault_2 via deploy_and_init_vault
    let seeds_1 = make_vault_seeds(&env, &verifier_id, &merchant, 0);
    let vault_1 = factory.deploy_vault(&deployer, &salt_1, &tag);
    let v1_client_1 = VetoVaultClient::new(&env, &vault_1);
    v1_client_1.init(
        &seeds_1.owner_pq_key,
        &seeds_1.agent_addr,
        &seeds_1.risk_cosigner_key,
        &seeds_1.passkey_pk,
        &seeds_1.verifier_id,
        &seeds_1.policy,
    );

    let seeds_2 = make_vault_seeds(&env, &verifier_id, &merchant, 2);
    let vault_2 = factory.deploy_and_init_vault(
        &deployer,
        &salt_2,
        &tag,
        &seeds_2.owner_pq_key,
        &seeds_2.agent_addr,
        &seeds_2.risk_cosigner_key,
        &seeds_2.passkey_pk,
        &seeds_2.verifier_id,
        &seeds_2.policy,
    );
    let v1_client_2 = VetoVaultClient::new(&env, &vault_2);

    assert_eq!(v1_client_1.version(), 1);
    assert_eq!(v1_client_2.version(), 1);

    // Fund both vaults and depositor with SAC tokens
    fund_native(&env, &token_id, &vault_1, 5_000);
    fund_native(&env, &token_id, &vault_2, 5_000);
    fund_native(&env, &token_id, &depositor, 2_000);

    // Real Tier 0 SAC spend on vault_1 (without mock_all_auths)
    let auth_entry_1 = build_sac_transfer_auth_entry(
        &env,
        &vault_1,
        &token_id,
        &merchant,
        400,
        1,
        &seeds_1.agent_sk,
        &seeds_1.agent_addr,
        &verifier_id,
        seeds_1.risk_seed,
        &seeds_1.risk_cosigner_key,
    );
    env.set_auths(&[auth_entry_1]);
    token_client.transfer(&vault_1, &merchant, &400);
    assert_eq!(v1_client_1.get_tx_count(), 1);
    assert_eq!(v1_client_1.get_state().window_spent, 400);

    // Real CAP-84 W... muxed sub-budget configure + deposit + spend on vault_2
    env.mock_all_auths();
    let cfg_digest = v1_client_2
        .get_sub_budget_config_digest(&1, &sub_agent, &token_id, &800, &true)
        .to_array();
    let cfg_sig = mldsa_sign::<MlDsa65>(
        &env,
        ALG_ML_DSA_65,
        [23u8; 32],
        &cfg_digest,
        POLICY_UPDATE_CONTEXT,
    );
    v1_client_2.configure_sub_budget(&1, &sub_agent, &token_id, &800, &true, &cfg_sig);
    let muxed_2 = MuxedAddress::new(&vault_2, 1);
    assert!(muxed_2.to_strkey().to_string().starts_with('W'));
    v1_client_2.deposit_sub_budget(&depositor, &muxed_2, &token_id, &600);

    let spend_digest = v1_client_2
        .get_sub_budget_spend_digest(&1, &token_id, &merchant, &250)
        .to_array();
    let spend_sig = mldsa_sign::<MlDsa44>(
        &env,
        ALG_ML_DSA_44,
        seeds_2.risk_seed,
        &spend_digest,
        RISK_OK_CONTEXT,
    );
    v1_client_2.spend_sub_budget(&1, &token_id, &merchant, &250, &spend_sig);

    let pre_state_1 = v1_client_1.get_state();
    let pre_policy_1 = v1_client_1.get_policy();
    let pre_state_2 = v1_client_2.get_state();
    let pre_sub_2 = v1_client_2.get_sub_budget(&1).expect("sub budget exists");
    assert_eq!(pre_sub_2.spent, 250);
    assert_eq!(pre_sub_2.deposited, 600);

    // 1-tx CAP-85 Fleet Upgrade
    env.mock_all_auths();
    factory.upgrade_fleet(&admin, &tag, &v2_hash);
    let expected_upgrade_evt = FleetUpgraded {
        factory: factory_id.clone(),
        admin: admin.clone(),
        tag: tag.clone(),
        previous_wasm_hash: v1_hash,
        new_wasm_hash: v2_hash.clone(),
    };
    assert!(env
        .events()
        .all()
        .events()
        .contains(&expected_upgrade_evt.to_xdr(&env, &factory_id)));
    assert_eq!(factory.get_wasm_hash(&tag), v2_hash);

    // Both vaults immediately report version() == 2 with 100% preserved state
    let v2_client_1 = v2_compat::VetoVaultV2CompatClient::new(&env, &vault_1);
    let v2_client_2 = v2_compat::VetoVaultV2CompatClient::new(&env, &vault_2);

    assert_eq!(v2_client_1.version(), 2);
    assert_eq!(v2_client_2.version(), 2);
    assert_eq!(v2_client_1.get_state(), pre_state_1);
    assert_eq!(v2_client_1.get_policy(), pre_policy_1);
    assert_eq!(v2_client_1.get_tx_count(), 1);
    assert_eq!(v2_client_2.get_state(), pre_state_2);
    assert_eq!(v2_client_2.get_nonce(), 2);
    assert_eq!(v2_client_2.get_sub_budget(&1), Some(pre_sub_2));

    // Post-upgrade operations continue working on both v2 vaults
    env.ledger().set_sequence_number(15);
    env.ledger().set_timestamp(10_050);
    let auth_entry_2 = build_sac_transfer_auth_entry(
        &env,
        &vault_1,
        &token_id,
        &merchant,
        200,
        2,
        &seeds_1.agent_sk,
        &seeds_1.agent_addr,
        &verifier_id,
        seeds_1.risk_seed,
        &seeds_1.risk_cosigner_key,
    );
    env.set_auths(&[auth_entry_2]);
    token_client.transfer(&vault_1, &merchant, &200);
    assert_eq!(v2_client_1.get_tx_count(), 2);
    assert_eq!(v2_client_1.get_state().window_spent, 600);
    assert_eq!(token_client.balance(&merchant), 400 + 250 + 200);

    env.mock_all_auths();
    let esc_id = v2_client_2.propose_escalation(
        &seeds_2.agent_addr,
        &token_id,
        &merchant,
        &1_500,
        &String::from_str(&env, "Post-upgrade v2 escalation"),
        &25,
    );
    assert_eq!(esc_id, 1);
    assert_eq!(v2_client_2.get_escalation(&1).unwrap().amount, 1_500);
}

#[test]
fn test_cap85_real_wasm_v1_to_v2_fleet_upgrade() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let wasm_dir = manifest_dir
        .join("..")
        .join("..")
        .join("target")
        .join("wasm32v1-none")
        .join("release");
    let v1_wasm_path = wasm_dir.join("veto_vault.wasm");
    let v2_wasm_path = wasm_dir.join("veto_vault_v2.wasm");
    let verifier_wasm_path = wasm_dir.join("veto_mldsa_verifier.wasm");

    if !v1_wasm_path.exists() || !v2_wasm_path.exists() || !verifier_wasm_path.exists() {
        // Allow clean `cargo test --workspace` prior to `stellar contract build`.
        return;
    }

    let v1_wasm = std::fs::read(&v1_wasm_path).expect("read veto_vault.wasm");
    let v2_wasm = std::fs::read(&v2_wasm_path).expect("read veto_vault_v2.wasm");
    let verifier_wasm = std::fs::read(&verifier_wasm_path).expect("read veto_mldsa_verifier.wasm");

    let env = env_without_snapshot();
    env.ledger().set_sequence_number(20);
    env.ledger().set_timestamp(20_000);

    let v1_hash = env.deployer().upload_contract_wasm(v1_wasm.as_slice());
    let v2_hash = env.deployer().upload_contract_wasm(v2_wasm.as_slice());
    let verifier_id = env.register(verifier_wasm.as_slice(), ());
    let factory_id = env.register(VetoFleetFactory, ());
    let factory = VetoFleetFactoryClient::new(&env, &factory_id);

    let token_id = native_token(&env);
    let token_client = token::Client::new(&env, &token_id);

    let admin = Address::generate(&env);
    let deployer = Address::generate(&env);
    let depositor = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sub_agent = Address::generate(&env);
    let tag = String::from_str(&env, "veto-vault");
    let salt_1 = BytesN::from_array(&env, &[0xA1u8; 32]);
    let salt_2 = BytesN::from_array(&env, &[0xA2u8; 32]);

    env.mock_all_auths();
    factory.init(&admin, &tag, &v1_hash);

    let seeds_1 = make_vault_seeds(&env, &verifier_id, &merchant, 0);
    let vault_1 = factory.deploy_and_init_vault(
        &deployer,
        &salt_1,
        &tag,
        &seeds_1.owner_pq_key,
        &seeds_1.agent_addr,
        &seeds_1.risk_cosigner_key,
        &seeds_1.passkey_pk,
        &seeds_1.verifier_id,
        &seeds_1.policy,
    );

    let seeds_2 = make_vault_seeds(&env, &verifier_id, &merchant, 3);
    let vault_2 = factory.deploy_and_init_vault(
        &deployer,
        &salt_2,
        &tag,
        &seeds_2.owner_pq_key,
        &seeds_2.agent_addr,
        &seeds_2.risk_cosigner_key,
        &seeds_2.passkey_pk,
        &seeds_2.verifier_id,
        &seeds_2.policy,
    );

    let vc_1 = VetoVaultClient::new(&env, &vault_1);
    let vc_2 = VetoVaultClient::new(&env, &vault_2);
    assert_eq!(vc_1.version(), 1);
    assert_eq!(vc_2.version(), 1);

    fund_native(&env, &token_id, &vault_1, 5_000);
    fund_native(&env, &token_id, &vault_2, 5_000);
    fund_native(&env, &token_id, &depositor, 2_000);

    // Pre-upgrade Tier 0 SAC spend on vault_1
    let auth_1 = build_sac_transfer_auth_entry(
        &env,
        &vault_1,
        &token_id,
        &merchant,
        350,
        1,
        &seeds_1.agent_sk,
        &seeds_1.agent_addr,
        &verifier_id,
        seeds_1.risk_seed,
        &seeds_1.risk_cosigner_key,
    );
    env.set_auths(&[auth_1]);
    token_client.transfer(&vault_1, &merchant, &350);
    assert_eq!(vc_1.get_tx_count(), 1);
    assert_eq!(vc_1.get_state().window_spent, 350);

    // Pre-upgrade CAP-84 muxed sub-budget on vault_2
    env.mock_all_auths();
    let cfg_digest = vc_2
        .get_sub_budget_config_digest(&1, &sub_agent, &token_id, &900, &true)
        .to_array();
    let cfg_sig = mldsa_sign::<MlDsa65>(
        &env,
        ALG_ML_DSA_65,
        [24u8; 32],
        &cfg_digest,
        POLICY_UPDATE_CONTEXT,
    );
    vc_2.configure_sub_budget(&1, &sub_agent, &token_id, &900, &true, &cfg_sig);
    let muxed_2 = MuxedAddress::new(&vault_2, 1);
    vc_2.deposit_sub_budget(&depositor, &muxed_2, &token_id, &700);
    let spend_digest = vc_2
        .get_sub_budget_spend_digest(&1, &token_id, &merchant, &300)
        .to_array();
    let spend_sig = mldsa_sign::<MlDsa44>(
        &env,
        ALG_ML_DSA_44,
        seeds_2.risk_seed,
        &spend_digest,
        RISK_OK_CONTEXT,
    );
    vc_2.spend_sub_budget(&1, &token_id, &merchant, &300, &spend_sig);

    let pre_state_1 = vc_1.get_state();
    let pre_policy_1 = vc_1.get_policy();
    let pre_sub_2 = vc_2.get_sub_budget(&1).expect("sub budget exists");
    assert_eq!(pre_sub_2.spent, 300);

    // 1-tx real Wasm CAP-85 fleet upgrade
    env.mock_all_auths();
    factory.upgrade_fleet(&admin, &tag, &v2_hash);

    // Verify both real Wasm vaults now report version() == 2 with full state preserved
    assert_eq!(vc_1.version(), 2);
    assert_eq!(vc_2.version(), 2);
    assert_eq!(vc_1.get_state(), pre_state_1);
    assert_eq!(vc_1.get_policy(), pre_policy_1);
    assert_eq!(vc_1.get_tx_count(), 1);
    assert_eq!(vc_2.get_nonce(), 2);
    assert_eq!(vc_2.get_sub_budget(&1), Some(pre_sub_2));

    // Post-upgrade Tier 0 SAC transfer on real v2 Wasm vault_1
    env.ledger().set_sequence_number(25);
    env.ledger().set_timestamp(20_050);
    let auth_2 = build_sac_transfer_auth_entry(
        &env,
        &vault_1,
        &token_id,
        &merchant,
        250,
        2,
        &seeds_1.agent_sk,
        &seeds_1.agent_addr,
        &verifier_id,
        seeds_1.risk_seed,
        &seeds_1.risk_cosigner_key,
    );
    env.set_auths(&[auth_2]);
    token_client.transfer(&vault_1, &merchant, &250);
    assert_eq!(vc_1.get_tx_count(), 2);
    assert_eq!(vc_1.get_state().window_spent, 600);

    // Post-upgrade Tier 2 policy update + CAP-84 sub-budget spend on real v2 Wasm vault_2
    env.mock_all_auths();
    let mut new_policy = vc_2.get_policy();
    new_policy.per_tx_cap = 2_000;
    let p_digest = vc_2.get_policy_update_digest(&new_policy).to_array();
    let p_sig = mldsa_sign::<MlDsa65>(
        &env,
        ALG_ML_DSA_65,
        [24u8; 32],
        &p_digest,
        POLICY_UPDATE_CONTEXT,
    );
    vc_2.update_policy(&new_policy, &p_sig);
    assert_eq!(vc_2.get_policy().per_tx_cap, 2_000);
    assert_eq!(vc_2.get_nonce(), 3);

    let spend_digest_2 = vc_2
        .get_sub_budget_spend_digest(&1, &token_id, &merchant, &150)
        .to_array();
    let spend_sig_2 = mldsa_sign::<MlDsa44>(
        &env,
        ALG_ML_DSA_44,
        seeds_2.risk_seed,
        &spend_digest_2,
        RISK_OK_CONTEXT,
    );
    vc_2.spend_sub_budget(&1, &token_id, &merchant, &150, &spend_sig_2);
    assert_eq!(vc_2.get_sub_budget(&1).unwrap().spent, 450);
    assert_eq!(token_client.balance(&merchant), 350 + 300 + 250 + 150);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    #[test]
    fn prop_deterministic_addresses_and_atomic_fleet_upgrade(
        tag_raw in "[a-z][a-z0-9_-]{1,16}",
        salt_a in any::<[u8; 32]>(),
        salt_b in any::<[u8; 32]>(),
    ) {
        prop_assume!(salt_a != salt_b);

        let env = env_without_snapshot();
        let v1_hash = env.upload(VetoVault);
        let v2_hash = env.upload(v2_compat::VetoVaultV2Compat);
        let verifier_id = env.register(VetoMldsaVerifier, ());
        let factory_id = env.register(VetoFleetFactory, ());
        let factory = VetoFleetFactoryClient::new(&env, &factory_id);

        let admin = Address::generate(&env);
        let deployer = Address::generate(&env);
        let merchant = Address::generate(&env);
        let tag = String::from_str(&env, &tag_raw);
        let s1 = BytesN::from_array(&env, &salt_a);
        let s2 = BytesN::from_array(&env, &salt_b);

        env.mock_all_auths();
        factory.init(&admin, &tag, &v1_hash);

        let pred_1 = factory.predict_vault_address(&deployer, &s1);
        let pred_2 = factory.predict_vault_address(&deployer, &s2);
        prop_assert_ne!(&pred_1, &pred_2);

        let seeds_1 = make_vault_seeds(&env, &verifier_id, &merchant, 1);
        let seeds_2 = make_vault_seeds(&env, &verifier_id, &merchant, 2);

        let addr_1 = factory.deploy_and_init_vault(
            &deployer,
            &s1,
            &tag,
            &seeds_1.owner_pq_key,
            &seeds_1.agent_addr,
            &seeds_1.risk_cosigner_key,
            &seeds_1.passkey_pk,
            &seeds_1.verifier_id,
            &seeds_1.policy,
        );
        let addr_2 = factory.deploy_and_init_vault(
            &deployer,
            &s2,
            &tag,
            &seeds_2.owner_pq_key,
            &seeds_2.agent_addr,
            &seeds_2.risk_cosigner_key,
            &seeds_2.passkey_pk,
            &seeds_2.verifier_id,
            &seeds_2.policy,
        );

        prop_assert_eq!(&addr_1, &pred_1);
        prop_assert_eq!(&addr_2, &pred_2);
        prop_assert_eq!(factory.get_vault_count(), 2);

        let v1_a = VetoVaultClient::new(&env, &addr_1);
        let v1_b = VetoVaultClient::new(&env, &addr_2);
        prop_assert_eq!(v1_a.version(), 1);
        prop_assert_eq!(v1_b.version(), 1);

        let pre_state_a = v1_a.get_state();
        let pre_state_b = v1_b.get_state();

        // Single-tx atomic fleet upgrade
        factory.upgrade_fleet(&admin, &tag, &v2_hash);

        let v2_a = v2_compat::VetoVaultV2CompatClient::new(&env, &addr_1);
        let v2_b = v2_compat::VetoVaultV2CompatClient::new(&env, &addr_2);
        prop_assert_eq!(v2_a.version(), 2);
        prop_assert_eq!(v2_b.version(), 2);
        prop_assert_eq!(v2_a.get_state(), pre_state_a);
        prop_assert_eq!(v2_b.get_state(), pre_state_b);
    }

    #[test]
    fn prop_unauthorized_admin_and_unknown_tag_rejected(
        init_tag_raw in "[a-z][a-z0-9_-]{2,12}",
        other_tag_raw in "[a-z][a-z0-9_-]{2,12}",
        salt_bytes in any::<[u8; 32]>(),
    ) {
        prop_assume!(init_tag_raw != other_tag_raw);

        let env = env_without_snapshot();
        let v1_hash = env.upload(VetoVault);
        let v2_hash = env.upload(v2_compat::VetoVaultV2Compat);
        let factory_id = env.register(VetoFleetFactory, ());
        let factory = VetoFleetFactoryClient::new(&env, &factory_id);

        let admin = Address::generate(&env);
        let non_admin = Address::generate(&env);
        let deployer = Address::generate(&env);
        let init_tag = String::from_str(&env, &init_tag_raw);
        let other_tag = String::from_str(&env, &other_tag_raw);
        let salt = BytesN::from_array(&env, &salt_bytes);

        env.mock_all_auths();
        factory.init(&admin, &init_tag, &v1_hash);

        prop_assert_eq!(
            factory.try_upgrade_fleet(&non_admin, &init_tag, &v2_hash),
            Err(Ok(VetoError::UnauthorizedFactoryAdmin))
        );
        prop_assert_eq!(
            factory.try_register_tag(&non_admin, &other_tag, &v2_hash),
            Err(Ok(VetoError::UnauthorizedFactoryAdmin))
        );
        prop_assert_eq!(
            factory.try_deploy_vault(&deployer, &salt, &other_tag),
            Err(Ok(VetoError::UnknownExecutableTag))
        );
        prop_assert_eq!(
            factory.try_upgrade_fleet(&admin, &other_tag, &v2_hash),
            Err(Ok(VetoError::UnknownExecutableTag))
        );
    }
}
