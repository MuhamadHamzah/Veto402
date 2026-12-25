extern crate alloc;

use alloc::format;
use alloc::string::ToString;
use alloc::vec::Vec as RustVec;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signer as EdSigner, SigningKey as EdSigningKey};
use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, MlDsaParams, SigningKey as MlSigningKey};
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature as P256Sig, SigningKey as P256Sk};
use proptest::prelude::*;
use sha2::{Digest as _, Sha256};
use soroban_sdk::{
    auth::{
        Context, ContractContext, CreateContractHostFnContext,
        CreateContractWithConstructorHostFnContext,
    },
    testutils::{Address as _, EnvTestConfig, Events as _, Ledger as _, MuxedAddress as _},
    token, vec,
    xdr::{
        Int128Parts, InvokeContractArgs, Limits, ReadXdr as _, ScAddress, ScVal,
        SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, StringM, ToXdr, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, ContractExecutable, ContractExecutableRef, Env, Event as _, IntoVal,
    Map, MuxedAddress, String, Symbol, Vec,
};
use veto_mldsa_verifier::VetoMldsaVerifier;
use veto_types::{
    encode_committed_key, encode_sig_data, AuthDigestPreimage, AuthPayload, EscalationStatus,
    Signer, VaultPolicyConfig, WebAuthnSigData, ALG_ML_DSA_44, ALG_ML_DSA_65, ALG_ML_DSA_87,
    AUTH_DATA_FLAGS_UP, AUTH_DATA_FLAGS_UV, DAY_SECONDS, KILLSWITCH_CONTEXT, POLICY_UPDATE_CONTEXT,
    RISK_OK_CONTEXT,
};

use crate::events::SubBudgetDeposited;
use crate::{VetoVault, VetoVaultClient};

const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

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

fn p256_pk65(env: &Env, sk: &P256Sk) -> Bytes {
    let encoded = sk.verifying_key().to_encoded_point(false);
    Bytes::from_slice(env, encoded.as_bytes())
}

fn sign_webauthn(
    env: &Env,
    sk: &P256Sk,
    digest: &BytesN<32>,
    flags: u8,
    override_type: Option<&str>,
    override_challenge: Option<&str>,
) -> Bytes {
    let mut auth_data_raw = [0u8; 37];
    auth_data_raw[..32].copy_from_slice(&Sha256::digest(b"veto402.local"));
    auth_data_raw[32] = flags;
    auth_data_raw[36] = 1; // signCount = 1

    let challenge_b64 = URL_SAFE_NO_PAD.encode(digest.to_array());
    let typ = override_type.unwrap_or("webauthn.get");
    let ch = override_challenge.unwrap_or(&challenge_b64);
    let client_json = format!(
        r#"{{"type":"{}","challenge":"{}","origin":"https://veto402.local","crossOrigin":false}}"#,
        typ, ch
    );

    let client_hash = Sha256::digest(client_json.as_bytes());
    let mut signed_msg = RustVec::with_capacity(37 + 32);
    signed_msg.extend_from_slice(&auth_data_raw);
    signed_msg.extend_from_slice(&client_hash);
    let msg_hash = Sha256::digest(&signed_msg);

    let sig: P256Sig = sk.sign_prehash(&msg_hash).expect("p256 prehash sign");
    let sig_norm = sig.normalize_s().unwrap_or(sig);
    let sig_bytes: [u8; 64] = sig_norm.to_bytes().into();

    let webauthn_sig = WebAuthnSigData {
        signature: BytesN::from_array(env, &sig_bytes),
        authenticator_data: Bytes::from_slice(env, &auth_data_raw),
        client_data: Bytes::from_slice(env, client_json.as_bytes()),
    };
    webauthn_sig.to_xdr(env)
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

struct Fixture {
    env: Env,
    vault_id: Address,
    verifier_id: Address,
    token_id: Address,
    merchant: Address,
    other_merchant: Address,
    agent_sk: EdSigningKey,
    agent_addr: Address,
    owner_seed: [u8; 32],
    risk_seed: [u8; 32],
    passkey_sk: P256Sk,
}

impl Fixture {
    fn client(&self) -> VetoVaultClient<'_> {
        VetoVaultClient::new(&self.env, &self.vault_id)
    }

    /// The risk guard's ML-DSA-44 signature for one escalation.
    fn risk_ok(&self, tx_id: &u64) -> Bytes {
        let digest = self.client().get_escalation_digest(tx_id).to_array();
        mldsa_sign::<MlDsa44>(
            &self.env,
            ALG_ML_DSA_44,
            self.risk_seed,
            &digest,
            RISK_OK_CONTEXT,
        )
    }

    /// The agent's fully signed payment of `amount` to the allowlisted merchant.
    fn pay_entry(&self, token: &Address, amount: i128, nonce: i64) -> SorobanAuthorizationEntry {
        build_sac_transfer_auth_entry(
            &self.env,
            &self.vault_id,
            token,
            &self.merchant,
            amount,
            nonce,
            &self.agent_sk,
            &self.agent_addr,
            &self.verifier_id,
            self.risk_seed,
            &self.client().get_state().risk_cosigner_key,
            true,
        )
    }

    fn try_pay(&self, token: &Address, amount: i128, nonce: i64) -> bool {
        self.env.set_auths(&[self.pay_entry(token, amount, nonce)]);
        token::Client::new(&self.env, token)
            .try_transfer(&self.vault_id, &self.merchant, &amount)
            .is_ok()
    }

    /// Moves past the cooldown of the default policy.
    fn next_payment_slot(&self) {
        let ledger = self.env.ledger();
        ledger.set_sequence_number(ledger.sequence() + 2);
        ledger.set_timestamp(ledger.timestamp() + 10);
    }

    fn owner_sign(&self, digest: &BytesN<32>) -> Bytes {
        mldsa_sign::<MlDsa65>(
            &self.env,
            ALG_ML_DSA_65,
            self.owner_seed,
            &digest.to_array(),
            POLICY_UPDATE_CONTEXT,
        )
    }

    fn set_asset_limit(&self, asset: &Address, per_tx: i128, daily: i128) {
        let digest = self.client().get_asset_limit_digest(asset, &per_tx, &daily);
        self.client()
            .set_asset_limit(asset, &per_tx, &daily, &self.owner_sign(&digest));
    }
}

fn setup_fixture(env: Env, policy_override: Option<VaultPolicyConfig>) -> Fixture {
    env.ledger().set_sequence_number(10);
    env.ledger().set_timestamp(10_000);

    let verifier_id = env.register(VetoMldsaVerifier, ());
    let vault_id = env.register(VetoVault, ());

    let token_id = native_token(&env);

    let merchant = Address::generate(&env);
    let other_merchant = Address::generate(&env);

    let agent_sk = EdSigningKey::from_bytes(&[7u8; 32]);
    let agent_str = encode_ed25519_strkey(&agent_sk.verifying_key().to_bytes());
    let agent_addr = Address::from_str(&env, &agent_str);

    let owner_seed = [21u8; 32];
    let risk_seed = [44u8; 32];
    let owner_pq_key = mldsa_key_commitment::<MlDsa65>(&env, ALG_ML_DSA_65, owner_seed);
    let risk_cosigner_key = mldsa_key_commitment::<MlDsa44>(&env, ALG_ML_DSA_44, risk_seed);

    let passkey_sk = P256Sk::from_bytes((&[9u8; 32]).into()).expect("p256 key");
    let passkey_pk = p256_pk65(&env, &passkey_sk);

    let policy = policy_override.unwrap_or(VaultPolicyConfig {
        per_tx_cap: 1_000,
        daily_cap: 2_500,
        min_ledger_cooldown: 2,
        min_sec_cooldown: 10,
        allowlist: vec![&env, merchant.clone()],
        require_risk_cosig: true,
    });

    let client = VetoVaultClient::new(&env, &vault_id);
    client.init(
        &owner_pq_key,
        &agent_addr,
        &risk_cosigner_key,
        &passkey_pk,
        &verifier_id,
        &policy,
    );

    fund_native(&env, &token_id, &vault_id, 10_000);

    Fixture {
        env,
        vault_id,
        verifier_id,
        token_id,
        merchant,
        other_merchant,
        agent_sk,
        agent_addr,
        owner_seed,
        risk_seed,
        passkey_sk,
    }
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
    include_risk_cosig: bool,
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
    if include_risk_cosig {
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
    }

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

#[test]
fn test_init_getters_and_validation() {
    let env = Env::default();
    let uninit_id = env.register(VetoVault, ());
    let uninit_client = VetoVaultClient::new(&env, &uninit_id);

    assert_eq!(uninit_client.version(), 1);
    assert_eq!(uninit_client.get_tx_count(), 0);
    assert_eq!(uninit_client.get_nonce(), 0);
    assert!(uninit_client.try_get_state().is_err());
    assert!(uninit_client.try_get_policy().is_err());
    assert!(uninit_client.try_get_sub_budget(&1).is_err());
    assert!(uninit_client.try_get_escalation(&1).is_err());

    let f = setup_fixture(env.clone(), None);
    assert_eq!(f.client().version(), 1);
    let state = f.client().get_state();
    assert!(!state.quantum_lockdown);
    assert_eq!(state.window_spent, 0);
    assert_eq!(f.client().get_sub_budget(&1), None);
    assert_eq!(f.client().get_escalation(&1), None);

    // Double init fails
    let res = f.client().try_init(
        &state.owner_pq_key,
        &state.ai_agent_key,
        &state.risk_cosigner_key,
        &state.passkey_pk,
        &state.verifier_contract,
        &f.client().get_policy(),
    );
    assert!(res.is_err());

    // Invalid Tier 2 key (ML-DSA-44 rejected for owner_pq_key)
    let bad_vault = env.register(VetoVault, ());
    let bad_client = VetoVaultClient::new(&env, &bad_vault);
    let bad_owner = mldsa_key_commitment::<MlDsa44>(&env, ALG_ML_DSA_44, [1u8; 32]);
    assert!(bad_client
        .try_init(
            &bad_owner,
            &f.agent_addr,
            &state.risk_cosigner_key,
            &state.passkey_pk,
            &f.verifier_id,
            &f.client().get_policy(),
        )
        .is_err());
}

#[test]
fn test_tier0_real_sac_transfer_set_auths_and_rolling_window() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    let state = f.client().get_state();
    let token_client = token::Client::new(&f.env, &f.token_id);

    // Real SAC transfer authorized via real Ed25519 + ML-DSA-44 without mock_all_auths
    let entry = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        800,
        1,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[entry]);
    token_client.transfer(&f.vault_id, &f.merchant, &800);

    assert_eq!(token_client.balance(&f.merchant), 800);
    assert_eq!(token_client.balance(&f.vault_id), 9_200);
    let updated_state = f.client().get_state();
    assert_eq!(updated_state.window_spent, 800);
    assert_eq!(f.client().get_tx_count(), 1);

    // Advance cooldown, spend 900 -> total 1700 <= 2500
    f.env.ledger().set_sequence_number(12);
    f.env.ledger().set_timestamp(10_010);
    let entry2 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        900,
        2,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[entry2]);
    token_client.transfer(&f.vault_id, &f.merchant, &900);
    assert_eq!(f.client().get_state().window_spent, 1_700);

    // Exceed daily_cap (1700 + 900 = 2600 > 2500) -> rejected
    f.env.ledger().set_sequence_number(14);
    f.env.ledger().set_timestamp(10_020);
    let entry3 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        900,
        3,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[entry3]);
    assert!(token_client
        .try_transfer(&f.vault_id, &f.merchant, &900)
        .is_err());

    // Advance by DAY_SECONDS (86_400) -> rolling window resets cleanly
    f.env.ledger().set_sequence_number(16);
    f.env.ledger().set_timestamp(10_000 + DAY_SECONDS);
    let entry4 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        900,
        4,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[entry4]);
    token_client.transfer(&f.vault_id, &f.merchant, &900);
    assert_eq!(f.client().get_state().window_spent, 900);
}

#[test]
fn test_check_auth_security_rejections_and_external_ref() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    let state = f.client().get_state();

    let make_payload_and_auth = |ctx_list: &Vec<Context>,
                                 override_risk_ctx: Option<&[u8]>,
                                 use_tier2_for_risk: bool,
                                 omit_risk: bool| {
        let sig_payload = BytesN::from_array(&f.env, &[0xABu8; 32]);
        let mut rule_ids = vec![&f.env];
        for _ in 0..ctx_list.len() {
            rule_ids.push_back(0u32);
        }
        let digest = AuthDigestPreimage {
            account: f.vault_id.clone(),
            signature_payload: sig_payload.clone(),
            context_rule_ids: rule_ids.clone(),
        }
        .digest(&f.env)
        .to_array();

        let ed_sig = f.agent_sk.sign(&digest).to_bytes();
        let mut signers = Map::new(&f.env);
        signers.set(
            Signer::Delegated(f.agent_addr.clone()),
            Bytes::from_slice(&f.env, &ed_sig),
        );

        if !omit_risk {
            let ctx = override_risk_ctx.unwrap_or(RISK_OK_CONTEXT);
            let risk_sig = if use_tier2_for_risk {
                mldsa_sign::<MlDsa65>(&f.env, ALG_ML_DSA_65, f.owner_seed, &digest, ctx)
            } else {
                mldsa_sign::<MlDsa44>(&f.env, ALG_ML_DSA_44, f.risk_seed, &digest, ctx)
            };
            signers.set(
                Signer::External(f.verifier_id.clone(), state.risk_cosigner_key.clone()),
                risk_sig,
            );
        }

        (
            sig_payload,
            AuthPayload {
                signers,
                context_rule_ids: rule_ids,
            },
        )
    };

    // 1. Non-allowlisted merchant -> MerchantNotAllowlisted (4105)
    let bad_merchant_ctx = vec![
        &f.env,
        Context::Contract(ContractContext {
            contract: f.token_id.clone(),
            fn_name: Symbol::new(&f.env, "transfer"),
            args: vec![
                &f.env,
                f.vault_id.to_val(),
                f.other_merchant.to_val(),
                100i128.into_val(&f.env),
            ],
        }),
    ];
    let (sp, ap) = make_payload_and_auth(&bad_merchant_ctx, None, false, false);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &bad_merchant_ctx
        )
        .is_err());

    // 2. Batch split-transfer bypass attempt (2 x 600 = 1200 > per_tx_cap 1000)
    let split_ctx = vec![
        &f.env,
        Context::Contract(ContractContext {
            contract: f.token_id.clone(),
            fn_name: Symbol::new(&f.env, "transfer"),
            args: vec![
                &f.env,
                f.vault_id.to_val(),
                f.merchant.to_val(),
                600i128.into_val(&f.env),
            ],
        }),
        Context::Contract(ContractContext {
            contract: f.token_id.clone(),
            fn_name: Symbol::new(&f.env, "transfer"),
            args: vec![
                &f.env,
                f.vault_id.to_val(),
                f.merchant.to_val(),
                600i128.into_val(&f.env),
            ],
        }),
    ];
    let (sp, ap) = make_payload_and_auth(&split_ctx, None, false, false);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &split_ctx
        )
        .is_err());

    // 3. Missing risk co-signature
    let valid_ctx = vec![
        &f.env,
        Context::Contract(ContractContext {
            contract: f.token_id.clone(),
            fn_name: Symbol::new(&f.env, "transfer"),
            args: vec![
                &f.env,
                f.vault_id.to_val(),
                f.merchant.to_val(),
                200i128.into_val(&f.env),
            ],
        }),
    ];
    let (sp, ap) = make_payload_and_auth(&valid_ctx, None, false, true);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &valid_ctx
        )
        .is_err());

    // 4. Wrong ML-DSA domain context (KILLSWITCH_CONTEXT in risk co-sig)
    let (sp, ap) = make_payload_and_auth(&valid_ctx, Some(KILLSWITCH_CONTEXT), false, false);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &valid_ctx
        )
        .is_err());

    // 5. Wrong ML-DSA alg (ML-DSA-65 instead of ML-DSA-44)
    let (sp, ap) = make_payload_and_auth(&valid_ctx, None, true, false);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &valid_ctx
        )
        .is_err());

    // 6. CAP-85 ContractExecutable::ExternalRef context rejected cleanly in Tier 0 (no panic)
    let ext_ref_ctx = vec![
        &f.env,
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: ContractExecutable::ExternalRef(ContractExecutableRef {
                owner: Address::generate(&f.env),
                tag: String::from_str(&f.env, "veto_v1"),
            }),
            salt: BytesN::from_array(&f.env, &[1u8; 32]),
        }),
    ];
    let (sp, ap) = make_payload_and_auth(&ext_ref_ctx, None, false, false);
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &f.vault_id,
            &sp,
            ap.into_val(&f.env),
            &ext_ref_ctx
        )
        .is_err());

    // 7. CreateContractWithCtorHostFn + ExternalRef allowed by Tier 2 Quantum Root Path A
    let ctor_ext_ctx = vec![
        &f.env,
        Context::CreateContractWithCtorHostFn(CreateContractWithConstructorHostFnContext {
            executable: ContractExecutable::ExternalRef(ContractExecutableRef {
                owner: Address::generate(&f.env),
                tag: String::from_str(&f.env, "veto_v2"),
            }),
            salt: BytesN::from_array(&f.env, &[2u8; 32]),
            constructor_args: vec![&f.env],
        }),
    ];
    let sp2 = BytesN::from_array(&f.env, &[0xCDu8; 32]);
    let rule_ids2 = vec![&f.env, 0u32];
    let d2 = AuthDigestPreimage {
        account: f.vault_id.clone(),
        signature_payload: sp2.clone(),
        context_rule_ids: rule_ids2.clone(),
    }
    .digest(&f.env)
    .to_array();
    let owner_sig = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d2,
        POLICY_UPDATE_CONTEXT,
    );
    let mut signers2 = Map::new(&f.env);
    signers2.set(
        Signer::External(f.verifier_id.clone(), state.owner_pq_key.clone()),
        owner_sig,
    );
    let ap2 = AuthPayload {
        signers: signers2,
        context_rule_ids: rule_ids2,
    };
    assert_eq!(
        f.env
            .try_invoke_contract_check_auth::<veto_types::VetoError>(
                &f.vault_id,
                &sp2,
                ap2.into_val(&f.env),
                &ctor_ext_ctx
            ),
        Ok(())
    );
}

#[test]
fn test_cap88_delta_t_zero_cooldown_at_ledger_zero() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    // Reset ledger sequence to 0 to verify TxCount == 0 sentinel (not last_spend_ledger == 0)
    f.env.ledger().set_sequence_number(0);
    f.env.ledger().set_timestamp(1_000);
    let state = f.client().get_state();
    let token_client = token::Client::new(&f.env, &f.token_id);

    // First spend at seq = 0, ts = 1000 succeeds
    let e1 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        100,
        1,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[e1]);
    token_client.transfer(&f.vault_id, &f.merchant, &100);
    assert_eq!(f.client().get_tx_count(), 1);

    // Second spend at seq = 1, ts = 1000 (delta_t == 0s, ledger_delta == 1 < min_ledger_cooldown 2) -> rejected
    f.env.ledger().set_sequence_number(1);
    f.env.ledger().set_timestamp(1_000);
    let e2 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        100,
        2,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[e2]);
    assert!(token_client
        .try_transfer(&f.vault_id, &f.merchant, &100)
        .is_err());

    // Even if ts jumps by >= 10s, ledger_delta == 1 < 2 STILL rejects
    f.env.ledger().set_timestamp(1_050);
    let e3 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        100,
        3,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[e3]);
    assert!(token_client
        .try_transfer(&f.vault_id, &f.merchant, &100)
        .is_err());

    // Now seq = 2 (ledger_delta == 2) and ts = 1010 (sec_delta == 10) -> succeeds!
    f.env.ledger().set_sequence_number(2);
    f.env.ledger().set_timestamp(1_010);
    let e4 = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        100,
        4,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[e4]);
    token_client.transfer(&f.vault_id, &f.merchant, &100);
    assert_eq!(f.client().get_tx_count(), 2);
}

#[test]
fn test_tier1_webauthn_escalation_lifecycle() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    let token_client = token::Client::new(&f.env, &f.token_id);

    f.env.mock_all_auths();
    // Propose over-cap transfer (5_000 > per_tx_cap 1_000) to non-allowlisted merchant
    let tx_id = f.client().propose_escalation(
        &f.agent_addr,
        &f.token_id,
        &f.other_merchant,
        &5_000,
        &String::from_str(&f.env, "Enterprise invoice"),
        &50,
    );
    assert_eq!(tx_id, 1);

    let digest = f.client().get_escalation_digest(&tx_id);

    // Reject missing UV flag
    let bad_flags_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &digest,
        AUTH_DATA_FLAGS_UP,
        None,
        None,
    );
    assert!(f
        .client()
        .try_approve_escalation(&tx_id, &bad_flags_sig, &f.risk_ok(&tx_id))
        .is_err());

    // Reject wrong type
    let bad_type_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &digest,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        Some("webauthn.create"),
        None,
    );
    assert!(f
        .client()
        .try_approve_escalation(&tx_id, &bad_type_sig, &f.risk_ok(&tx_id))
        .is_err());

    // Reject wrong challenge
    let bad_challenge_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &digest,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        None,
        Some("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
    );
    assert!(f
        .client()
        .try_approve_escalation(&tx_id, &bad_challenge_sig, &f.risk_ok(&tx_id))
        .is_err());

    // Valid WebAuthn assertion approves and executes SAC transfer
    let valid_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &digest,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        None,
        None,
    );
    f.client()
        .approve_escalation(&tx_id, &valid_sig, &f.risk_ok(&tx_id));

    assert_eq!(token_client.balance(&f.other_merchant), 5_000);
    assert_eq!(token_client.balance(&f.vault_id), 5_000);
    let stored = f.client().get_escalation(&tx_id).unwrap();
    assert_eq!(stored.status, EscalationStatus::Executed);

    // Double approval rejected
    assert!(f
        .client()
        .try_approve_escalation(&tx_id, &valid_sig, &f.risk_ok(&tx_id))
        .is_err());

    // Expiration & Cancel tests
    let tx_id2 = f.client().propose_escalation(
        &f.agent_addr,
        &f.token_id,
        &f.other_merchant,
        &500,
        &String::from_str(&f.env, "Will expire"),
        &5,
    );
    let digest2 = f.client().get_escalation_digest(&tx_id2);
    let sig2 = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &digest2,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        None,
        None,
    );
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 6);
    assert!(f
        .client()
        .try_approve_escalation(&tx_id2, &sig2, &f.risk_ok(&tx_id2))
        .is_err());

    // Cancel pending escalation
    f.client().cancel_escalation(&tx_id2, &f.agent_addr);
    assert_eq!(
        f.client().get_escalation(&tx_id2).unwrap().status,
        EscalationStatus::Cancelled
    );
}

#[test]
fn test_tier2_policy_update_and_quantum_kill_switch() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    let token_client = token::Client::new(&f.env, &f.token_id);

    let new_policy = VaultPolicyConfig {
        per_tx_cap: 2_000,
        daily_cap: 5_000,
        min_ledger_cooldown: 1,
        min_sec_cooldown: 5,
        allowlist: vec![&f.env, f.merchant.clone(), f.other_merchant.clone()],
        require_risk_cosig: true,
    };

    let policy_digest = f.client().get_policy_update_digest(&new_policy).to_array();

    // ML-DSA-44 cannot perform Tier 2 policy update
    let tier0_sig = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &policy_digest,
        POLICY_UPDATE_CONTEXT,
    );
    assert!(f
        .client()
        .try_update_policy(&new_policy, &tier0_sig)
        .is_err());

    // Wrong domain context rejected
    let wrong_ctx_sig = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &policy_digest,
        KILLSWITCH_CONTEXT,
    );
    assert!(f
        .client()
        .try_update_policy(&new_policy, &wrong_ctx_sig)
        .is_err());

    // Valid ML-DSA-65 policy update succeeds & increments nonce
    let valid_policy_sig = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &policy_digest,
        POLICY_UPDATE_CONTEXT,
    );
    f.client().update_policy(&new_policy, &valid_policy_sig);
    assert_eq!(f.client().get_nonce(), 1);
    assert_eq!(f.client().get_policy().per_tx_cap, 2_000);

    // Replay same policy update signature fails (nonce incremented to 1)
    assert!(f
        .client()
        .try_update_policy(&new_policy, &valid_policy_sig)
        .is_err());

    // Trigger Quantum Kill-Switch with ML-DSA-65 + KILLSWITCH_CONTEXT
    let pq_vault = Address::generate(&f.env);
    let ks_digest = f
        .client()
        .get_kill_switch_digest(&pq_vault, &f.token_id)
        .to_array();

    // Wrong context (POLICY_UPDATE_CONTEXT) rejected
    let bad_ks_ctx = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &ks_digest,
        POLICY_UPDATE_CONTEXT,
    );
    assert!(f
        .client()
        .try_trigger_kill_switch(&pq_vault, &f.token_id, &bad_ks_ctx)
        .is_err());

    let valid_ks_sig = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &ks_digest,
        KILLSWITCH_CONTEXT,
    );
    f.client()
        .trigger_kill_switch(&pq_vault, &f.token_id, &valid_ks_sig);

    let locked_state = f.client().get_state();
    assert!(locked_state.quantum_lockdown);
    assert_eq!(locked_state.sweep_target, Some(pq_vault.clone()));
    assert_eq!(token_client.balance(&pq_vault), 10_000);
    assert_eq!(token_client.balance(&f.vault_id), 0);

    // Post-killswitch: classical Tier 0 / Tier 1 / policy updates all permanently locked
    f.env.mock_all_auths();
    assert!(f
        .client()
        .try_propose_escalation(
            &f.agent_addr,
            &f.token_id,
            &f.merchant,
            &100,
            &String::from_str(&f.env, "Blocked"),
            &10,
        )
        .is_err());
    assert!(f
        .client()
        .try_update_policy(&new_policy, &valid_policy_sig)
        .is_err());

    let locked_entry = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        10,
        99,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &locked_state.risk_cosigner_key,
        true,
    );
    f.env.set_auths(&[locked_entry]);
    assert!(token_client
        .try_transfer(&f.vault_id, &f.merchant, &10)
        .is_err());
}

#[test]
fn test_cap84_muxed_sub_budgets_and_isolation() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    let token_client = token::Client::new(&f.env, &f.token_id);

    let sub_agent_1 = Address::generate(&f.env);
    let sub_agent_2 = Address::generate(&f.env);
    let depositor = Address::generate(&f.env);

    f.env.mock_all_auths();
    fund_native(&f.env, &f.token_id, &depositor, 5_000);

    // Configure sub-budget #1 (cap 600) and #2 (cap 800) using ML-DSA-65 Tier 2 sig
    let d1 = f
        .client()
        .get_sub_budget_config_digest(&1, &sub_agent_1, &f.token_id, &600, &true)
        .to_array();
    let s1 = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d1,
        POLICY_UPDATE_CONTEXT,
    );
    f.client()
        .configure_sub_budget(&1, &sub_agent_1, &f.token_id, &600, &true, &s1);

    let d2 = f
        .client()
        .get_sub_budget_config_digest(&2, &sub_agent_2, &f.token_id, &800, &true)
        .to_array();
    let s2 = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d2,
        POLICY_UPDATE_CONTEXT,
    );
    f.client()
        .configure_sub_budget(&2, &sub_agent_2, &f.token_id, &800, &true, &s2);

    // Deposit 400 to W... muxed address for sub_id = 1
    let w_addr_1 = MuxedAddress::new(&f.vault_id, 1);
    assert!(w_addr_1.to_strkey().to_string().starts_with('W'));
    f.client()
        .deposit_sub_budget(&depositor, &w_addr_1, &f.token_id, &400);

    // Verify CAP-84 event emitted with to = vault (C...) and to_muxed_id = Some(1)
    let expected_evt = SubBudgetDeposited {
        from: depositor.clone(),
        to: f.vault_id.clone(),
        asset: f.token_id.clone(),
        amount: 400,
        to_muxed_id: Some(1),
    };
    let all_events = f.env.events().all();
    assert!(all_events
        .events()
        .contains(&expected_evt.to_xdr(&f.env, &f.vault_id)));

    // Deposit 700 to sub_id = 2
    let w_addr_2 = MuxedAddress::new(&f.vault_id, 2);
    f.client()
        .deposit_sub_budget(&depositor, &w_addr_2, &f.token_id, &700);

    // Plain C... address rejected by deposit_sub_budget (no muxed id)
    let plain_c: MuxedAddress = f.vault_id.clone().into();
    assert!(f
        .client()
        .try_deposit_sub_budget(&depositor, &plain_c, &f.token_id, &100)
        .is_err());

    // Spend 300 from sub_id = 1 (within deposited 400 and cap 600)
    let spend_d1 = f
        .client()
        .get_sub_budget_spend_digest(&1, &f.token_id, &f.merchant, &300)
        .to_array();
    let spend_sig1 = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &spend_d1,
        RISK_OK_CONTEXT,
    );
    f.client()
        .spend_sub_budget(&1, &f.token_id, &f.merchant, &300, &spend_sig1);
    assert_eq!(token_client.balance(&f.merchant), 300);
    assert_eq!(f.client().get_sub_budget(&1).unwrap().spent, 300);

    // Sub-budget isolation: cannot spend 200 more from sub_id=1 (300+200=500 <= cap 600, BUT > deposited 400!)
    f.env.ledger().set_sequence_number(15);
    f.env.ledger().set_timestamp(10_050);
    let spend_d1_over = f
        .client()
        .get_sub_budget_spend_digest(&1, &f.token_id, &f.merchant, &200)
        .to_array();
    let spend_sig1_over = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &spend_d1_over,
        RISK_OK_CONTEXT,
    );
    assert!(f
        .client()
        .try_spend_sub_budget(&1, &f.token_id, &f.merchant, &200, &spend_sig1_over)
        .is_err());
}

#[test]
fn test_sub_budget_reservation_blocks_tier0_and_tier1_but_not_killswitch() {
    let env = Env::default();
    let merchant = Address::generate(&env);
    let f_policy = VaultPolicyConfig {
        per_tx_cap: 1_000,
        daily_cap: 5_000,
        min_ledger_cooldown: 1,
        min_sec_cooldown: 0,
        allowlist: vec![&env, merchant.clone()],
        require_risk_cosig: false,
    };
    let mut f = setup_fixture(env, Some(f_policy));
    f.merchant = merchant;
    let token_client = token::Client::new(&f.env, &f.token_id);

    // setup_fixture gave 10_000 to vault_id; reduce general unreserved balance to 200
    f.env.mock_all_auths();
    token_client.transfer(&f.vault_id, &f.other_merchant, &9_800);
    assert_eq!(token_client.balance(&f.vault_id), 200);

    // Configure sub-budget #1 (cap 600) and deposit 400 -> total balance = 600, reserved = 400, available = 200
    let sub_agent = Address::generate(&f.env);
    let depositor = Address::generate(&f.env);
    fund_native(&f.env, &f.token_id, &depositor, 400);
    let d_cfg = f
        .client()
        .get_sub_budget_config_digest(&1, &sub_agent, &f.token_id, &600, &true)
        .to_array();
    let s_cfg = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d_cfg,
        POLICY_UPDATE_CONTEXT,
    );
    f.client()
        .configure_sub_budget(&1, &sub_agent, &f.token_id, &600, &true, &s_cfg);
    let w_addr = MuxedAddress::new(&f.vault_id, 1);
    f.client()
        .deposit_sub_budget(&depositor, &w_addr, &f.token_id, &400);
    assert_eq!(token_client.balance(&f.vault_id), 600);

    // Tier 1 escalation for 201 > available 200 fails with SubBudgetCapExceeded and preserves Pending status
    let esc_over = f.client().propose_escalation(
        &f.agent_addr,
        &f.token_id,
        &f.other_merchant,
        &201,
        &String::from_str(&f.env, "Exceeds unreserved"),
        &20,
    );
    let esc_over_digest = f.client().get_escalation_digest(&esc_over);
    let esc_over_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &esc_over_digest,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        None,
        None,
    );
    assert_eq!(
        f.client()
            .try_approve_escalation(&esc_over, &esc_over_sig, &f.risk_ok(&esc_over)),
        Err(Ok(veto_types::VetoError::SubBudgetCapExceeded))
    );
    assert_eq!(
        f.client().get_escalation(&esc_over).unwrap().status,
        EscalationStatus::Pending
    );

    // Tier 1 escalation for 150 <= available 200 succeeds -> balance = 450, reserved = 400, available = 50
    let esc_ok = f.client().propose_escalation(
        &f.agent_addr,
        &f.token_id,
        &f.other_merchant,
        &150,
        &String::from_str(&f.env, "Within unreserved"),
        &20,
    );
    let esc_ok_digest = f.client().get_escalation_digest(&esc_ok);
    let esc_ok_sig = sign_webauthn(
        &f.env,
        &f.passkey_sk,
        &esc_ok_digest,
        AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
        None,
        None,
    );
    f.client()
        .approve_escalation(&esc_ok, &esc_ok_sig, &f.risk_ok(&esc_ok));
    assert_eq!(token_client.balance(&f.vault_id), 450);
    assert_eq!(
        f.client().get_escalation(&esc_ok).unwrap().status,
        EscalationStatus::Executed
    );

    // Tier 0 real SAC transfer of 50 executes cleanly without Soroban re-entry errors -> balance = 400
    let risk_key = f.client().get_state().risk_cosigner_key;
    let entry_ok = build_sac_transfer_auth_entry(
        &f.env,
        &f.vault_id,
        &f.token_id,
        &f.merchant,
        50,
        1,
        &f.agent_sk,
        &f.agent_addr,
        &f.verifier_id,
        f.risk_seed,
        &risk_key,
        false,
    );
    f.env.set_auths(&[entry_ok]);
    token_client.transfer(&f.vault_id, &f.merchant, &50);
    assert_eq!(token_client.balance(&f.vault_id), 400);

    // The remaining 400 belong to the sub-budget: the main agent cannot spend even 1 of them
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    f.env.set_auths(&[f.pay_entry(&f.token_id, 1, 2)]);
    assert!(token_client
        .try_transfer(&f.vault_id, &f.merchant, &1)
        .is_err());
    assert_eq!(token_client.balance(&f.vault_id), 400);

    // Spend 300 from sub-budget -> reserved drops from 400 to 100; balance = 100
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + 1);
    f.env.mock_all_auths();
    let spend_d = f
        .client()
        .get_sub_budget_spend_digest(&1, &f.token_id, &f.merchant, &300)
        .to_array();
    let spend_sig = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &spend_d,
        RISK_OK_CONTEXT,
    );
    f.client()
        .spend_sub_budget(&1, &f.token_id, &f.merchant, &300, &spend_sig);
    assert_eq!(token_client.balance(&f.vault_id), 100);

    // Quantum Kill-Switch still sweeps full remaining balance (100) unconditionally
    let pq_vault = Address::generate(&f.env);
    let ks_digest = f
        .client()
        .get_kill_switch_digest(&pq_vault, &f.token_id)
        .to_array();
    let ks_sig = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &ks_digest,
        KILLSWITCH_CONTEXT,
    );
    f.client()
        .trigger_kill_switch(&pq_vault, &f.token_id, &ks_sig);
    assert!(f.client().get_state().quantum_lockdown);
    assert_eq!(token_client.balance(&f.vault_id), 0);
    assert_eq!(token_client.balance(&pq_vault), 100);
}

#[test]
fn test_ml_dsa_87_root_supported() {
    let env = Env::default();
    let verifier_id = env.register(VetoMldsaVerifier, ());
    let vault_id = env.register(VetoVault, ());
    let client = VetoVaultClient::new(&env, &vault_id);

    let owner_seed = [87u8; 32];
    let risk_seed = [44u8; 32];
    let owner_pq_key = mldsa_key_commitment::<MlDsa87>(&env, ALG_ML_DSA_87, owner_seed);
    let risk_cosigner_key = mldsa_key_commitment::<MlDsa44>(&env, ALG_ML_DSA_44, risk_seed);

    let agent_sk = EdSigningKey::from_bytes(&[3u8; 32]);
    let agent_addr = Address::from_str(
        &env,
        &encode_ed25519_strkey(&agent_sk.verifying_key().to_bytes()),
    );
    let passkey_sk = P256Sk::from_bytes((&[5u8; 32]).into()).unwrap();
    let passkey_pk = p256_pk65(&env, &passkey_sk);
    let merchant = Address::generate(&env);

    let policy = VaultPolicyConfig {
        per_tx_cap: 500,
        daily_cap: 1_000,
        min_ledger_cooldown: 1,
        min_sec_cooldown: 0,
        allowlist: vec![&env, merchant.clone()],
        require_risk_cosig: false,
    };
    client.init(
        &owner_pq_key,
        &agent_addr,
        &risk_cosigner_key,
        &passkey_pk,
        &verifier_id,
        &policy,
    );

    let mut new_policy = policy.clone();
    new_policy.per_tx_cap = 750;
    let digest = client.get_policy_update_digest(&new_policy).to_array();
    let sig87 = mldsa_sign::<MlDsa87>(
        &env,
        ALG_ML_DSA_87,
        owner_seed,
        &digest,
        POLICY_UPDATE_CONTEXT,
    );
    client.update_policy(&new_policy, &sig87);
    assert_eq!(client.get_policy().per_tx_cap, 750);
}

#[test]
fn test_escalation_needs_passkey_and_mldsa() {
    // The ML-DSA signature is required even when the owner turned off Tier 0 co-signing.
    for require_risk_cosig in [true, false] {
        let env = Env::default();
        let policy = VaultPolicyConfig {
            per_tx_cap: 1_000,
            daily_cap: 2_500,
            min_ledger_cooldown: 0,
            min_sec_cooldown: 0,
            allowlist: vec![&env],
            require_risk_cosig,
        };
        let f = setup_fixture(env, Some(policy));
        f.env.mock_all_auths();
        let propose = || {
            f.client().propose_escalation(
                &f.agent_addr,
                &f.token_id,
                &f.other_merchant,
                &5_000,
                &String::from_str(&f.env, "Invoice"),
                &50,
            )
        };
        let (tx_id, other_id) = (propose(), propose());
        let digest = f.client().get_escalation_digest(&tx_id);
        let passkey = sign_webauthn(
            &f.env,
            &f.passkey_sk,
            &digest,
            AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV,
            None,
            None,
        );
        let sign44 = |seed: [u8; 32], ctx: &[u8]| {
            mldsa_sign::<MlDsa44>(&f.env, ALG_ML_DSA_44, seed, &digest.to_array(), ctx)
        };
        let expect_refused = |risk: &Bytes, error: veto_types::VetoError| {
            assert_eq!(
                f.client().try_approve_escalation(&tx_id, &passkey, risk),
                Err(Ok(error))
            );
        };

        // A forged passkey alone moves nothing.
        expect_refused(
            &Bytes::new(&f.env),
            veto_types::VetoError::MissingRiskCoSignature,
        );
        expect_refused(
            &sign44(f.risk_seed, POLICY_UPDATE_CONTEXT),
            veto_types::VetoError::InvalidDomainContext,
        );
        // Another key, another algorithm, or a signature for another escalation.
        assert!(f
            .client()
            .try_approve_escalation(&tx_id, &passkey, &sign44([45u8; 32], RISK_OK_CONTEXT))
            .is_err());
        expect_refused(
            &mldsa_sign::<MlDsa65>(
                &f.env,
                ALG_ML_DSA_65,
                f.owner_seed,
                &digest.to_array(),
                RISK_OK_CONTEXT,
            ),
            veto_types::VetoError::InvalidRiskCoSignature,
        );
        assert!(f
            .client()
            .try_approve_escalation(&tx_id, &passkey, &f.risk_ok(&other_id))
            .is_err());
        // The ML-DSA signature alone moves nothing either.
        assert!(f
            .client()
            .try_approve_escalation(&tx_id, &Bytes::new(&f.env), &f.risk_ok(&tx_id))
            .is_err());
        let token_client = token::Client::new(&f.env, &f.token_id);
        assert_eq!(token_client.balance(&f.vault_id), 10_000);

        f.client()
            .approve_escalation(&tx_id, &passkey, &f.risk_ok(&tx_id));
        assert_eq!(token_client.balance(&f.other_merchant), 5_000);
    }
}

#[test]
fn test_webauthn_nested_json_spoofing_and_duplicate_keys_rejected() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    f.env.mock_all_auths();

    let tx_id = f.client().propose_escalation(
        &f.agent_addr,
        &f.token_id,
        &f.other_merchant,
        &2_000,
        &String::from_str(&f.env, "Spoof check"),
        &20,
    );
    let digest = f.client().get_escalation_digest(&tx_id);
    let real_ch = URL_SAFE_NO_PAD.encode(digest.to_array());

    // Helper to sign arbitrary clientDataJSON
    let sign_custom_json = |json: &str| {
        let mut auth_data_raw = [0u8; 37];
        auth_data_raw[..32].copy_from_slice(&Sha256::digest(b"veto402.local"));
        auth_data_raw[32] = AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV;
        let client_hash = Sha256::digest(json.as_bytes());
        let mut signed_msg = RustVec::with_capacity(69);
        signed_msg.extend_from_slice(&auth_data_raw);
        signed_msg.extend_from_slice(&client_hash);
        let msg_hash = Sha256::digest(&signed_msg);
        let sig: P256Sig = f.passkey_sk.sign_prehash(&msg_hash).unwrap();
        let sig_norm = sig.normalize_s().unwrap_or(sig);
        let sig_bytes: [u8; 64] = sig_norm.to_bytes().into();
        WebAuthnSigData {
            signature: BytesN::from_array(&f.env, &sig_bytes),
            authenticator_data: Bytes::from_slice(&f.env, &auth_data_raw),
            client_data: Bytes::from_slice(&f.env, json.as_bytes()),
        }
        .to_xdr(&f.env)
    };

    // Nested object containing valid challenge while top-level challenge is wrong
    let spoofed_nested = format!(
        r#"{{"type":"webauthn.get","extra":{{"challenge":"{}"}},"challenge":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}}"#,
        real_ch
    );
    assert!(f
        .client()
        .try_approve_escalation(
            &tx_id,
            &sign_custom_json(&spoofed_nested),
            &f.risk_ok(&tx_id)
        )
        .is_err());

    // Duplicate challenge key
    let dup_ch = format!(
        r#"{{"type":"webauthn.get","challenge":"{}","challenge":"{}"}}"#,
        real_ch, real_ch
    );
    assert!(f
        .client()
        .try_approve_escalation(&tx_id, &sign_custom_json(&dup_ch), &f.risk_ok(&tx_id))
        .is_err());

    // Valid JSON with nested object and spaces passes
    let valid_with_nested = format!(
        r#"{{ "type" : "webauthn.get" , "tokenBinding" : {{ "status" : "present" }} , "challenge" : "{}" }}"#,
        real_ch
    );
    f.client().approve_escalation(
        &tx_id,
        &sign_custom_json(&valid_with_nested),
        &f.risk_ok(&tx_id),
    );
    assert_eq!(
        f.client().get_escalation(&tx_id).unwrap().status,
        EscalationStatus::Executed
    );
}

#[test]
fn test_sub_budget_edge_rejections_and_strkey_c_rejection() {
    let env = Env::default();
    let f = setup_fixture(env, None);
    f.env.mock_all_auths();

    let sub_agent = Address::generate(&f.env);
    let other_asset = f
        .env
        .register_stellar_asset_contract_v2(Address::generate(&f.env))
        .address();
    let depositor = Address::generate(&f.env);
    fund_native(&f.env, &f.token_id, &depositor, 2_000);

    // Configure sub-budget #7
    let d_cfg = f
        .client()
        .get_sub_budget_config_digest(&7, &sub_agent, &f.token_id, &500, &true)
        .to_array();
    let s_cfg = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d_cfg,
        POLICY_UPDATE_CONTEXT,
    );
    f.client()
        .configure_sub_budget(&7, &sub_agent, &f.token_id, &500, &true, &s_cfg);

    // Reject M... muxed account targeting a G... address
    let m_addr = MuxedAddress::new(&f.agent_addr, 7);
    assert!(m_addr.to_strkey().to_string().starts_with('M'));
    assert!(f
        .client()
        .try_deposit_sub_budget(&depositor, &m_addr, &f.token_id, &100)
        .is_err());

    // Reject foreign W... muxed contract address
    let foreign_w = MuxedAddress::new(Address::generate(&f.env), 7);
    assert!(f
        .client()
        .try_deposit_sub_budget(&depositor, &foreign_w, &f.token_id, &100)
        .is_err());

    // Reject wrong asset & from == vault
    let valid_w = MuxedAddress::new(&f.vault_id, 7);
    assert!(f
        .client()
        .try_deposit_sub_budget(&depositor, &valid_w, &other_asset, &100)
        .is_err());
    assert!(f
        .client()
        .try_deposit_sub_budget(&f.vault_id, &valid_w, &f.token_id, &100)
        .is_err());

    // Valid deposit 400
    f.client()
        .deposit_sub_budget(&depositor, &valid_w, &f.token_id, &400);

    // Cannot change asset on funded sub-budget
    let d_reasset = f
        .client()
        .get_sub_budget_config_digest(&7, &sub_agent, &other_asset, &500, &true)
        .to_array();
    let s_reasset = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d_reasset,
        POLICY_UPDATE_CONTEXT,
    );
    assert!(f
        .client()
        .try_configure_sub_budget(&7, &sub_agent, &other_asset, &500, &true, &s_reasset)
        .is_err());

    // Deactivate sub-budget and verify spend & deposit both fail
    let d_deact = f
        .client()
        .get_sub_budget_config_digest(&7, &sub_agent, &f.token_id, &500, &false)
        .to_array();
    let s_deact = mldsa_sign::<MlDsa65>(
        &f.env,
        ALG_ML_DSA_65,
        f.owner_seed,
        &d_deact,
        POLICY_UPDATE_CONTEXT,
    );
    f.client()
        .configure_sub_budget(&7, &sub_agent, &f.token_id, &500, &false, &s_deact);
    assert!(f
        .client()
        .try_deposit_sub_budget(&depositor, &valid_w, &f.token_id, &50)
        .is_err());
    let d_spend = f
        .client()
        .get_sub_budget_spend_digest(&7, &f.token_id, &f.merchant, &50)
        .to_array();
    let s_spend = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &d_spend,
        RISK_OK_CONTEXT,
    );
    assert!(f
        .client()
        .try_spend_sub_budget(&7, &f.token_id, &f.merchant, &50, &s_spend)
        .is_err());

    // Verify C... contract address cannot pass 64-byte Ed25519 StrKey decoding
    let c_vault = f.env.register(VetoVault, ());
    let c_client = VetoVaultClient::new(&f.env, &c_vault);
    let c_agent = Address::generate(&f.env); // C... address
    let state = f.client().get_state();
    c_client.init(
        &state.owner_pq_key,
        &c_agent,
        &state.risk_cosigner_key,
        &state.passkey_pk,
        &f.verifier_id,
        &f.client().get_policy(),
    );
    let sp = BytesN::from_array(&f.env, &[5u8; 32]);
    let rule_ids = vec![&f.env, 0u32];
    let dig = AuthDigestPreimage {
        account: c_vault.clone(),
        signature_payload: sp.clone(),
        context_rule_ids: rule_ids.clone(),
    }
    .digest(&f.env)
    .to_array();
    let mut signers = Map::new(&f.env);
    signers.set(
        Signer::Delegated(c_agent),
        Bytes::from_slice(&f.env, &[1u8; 64]),
    );
    let rsig = mldsa_sign::<MlDsa44>(&f.env, ALG_ML_DSA_44, f.risk_seed, &dig, RISK_OK_CONTEXT);
    signers.set(
        Signer::External(f.verifier_id.clone(), state.risk_cosigner_key),
        rsig,
    );
    let ap = AuthPayload {
        signers,
        context_rule_ids: rule_ids,
    };
    let ctx = vec![
        &f.env,
        Context::Contract(ContractContext {
            contract: f.token_id.clone(),
            fn_name: Symbol::new(&f.env, "transfer"),
            args: vec![
                &f.env,
                c_vault.to_val(),
                f.merchant.to_val(),
                100i128.into_val(&f.env),
            ],
        }),
    ];
    assert!(f
        .env
        .try_invoke_contract_check_auth::<veto_types::VetoError>(
            &c_vault,
            &sp,
            ap.into_val(&f.env),
            &ctx,
        )
        .is_err());
}

#[test]
fn test_payment_emits_only_the_token_transfer() {
    // The x402 facilitator on Stellar rejects a payment that emits any other contract event.
    let f = setup_fixture(Env::default(), None);
    f.env.set_auths(&[f.pay_entry(&f.token_id, 100, 1)]);
    token::Client::new(&f.env, &f.token_id).transfer(&f.vault_id, &f.merchant, &100);

    let events = f.env.events().all();
    assert_eq!(events.events().len(), 1);
    assert_eq!(events.filter_by_contract(&f.token_id).events().len(), 1);
}

#[test]
fn test_each_asset_needs_its_own_owner_signed_limit() {
    let f = setup_fixture(Env::default(), None);
    let usdc = f
        .env
        .register_stellar_asset_contract_v2(Address::generate(&f.env))
        .address();
    f.env.mock_all_auths();
    token::StellarAssetClient::new(&f.env, &usdc).mint(&f.vault_id, &10_000);

    // The XLM caps in the policy say nothing about another asset
    assert_eq!(f.client().get_asset_limit(&usdc), None);
    assert!(!f.try_pay(&usdc, 1, 1));

    // Only the owner's key can allow it, and not for XLM, whose limits live in the policy
    let digest = f.client().get_asset_limit_digest(&usdc, &50, &80);
    let by_risk_key = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &digest.to_array(),
        POLICY_UPDATE_CONTEXT,
    );
    assert_eq!(
        f.client()
            .try_set_asset_limit(&usdc, &50, &80, &by_risk_key),
        Err(Ok(veto_types::VetoError::InvalidTierAuthority))
    );
    let signed = f.owner_sign(&digest);
    assert!(f
        .client()
        .try_set_asset_limit(&usdc, &51, &80, &signed)
        .is_err());
    let xlm = f.client().get_asset_limit_digest(&f.token_id, &50, &80);
    assert_eq!(
        f.client()
            .try_set_asset_limit(&f.token_id, &50, &80, &f.owner_sign(&xlm)),
        Err(Ok(veto_types::VetoError::InvalidSignerConfig))
    );
    f.client().set_asset_limit(&usdc, &50, &80, &signed);
    assert!(f
        .client()
        .try_set_asset_limit(&usdc, &50, &80, &signed)
        .is_err());

    // The asset's own caps apply: 60 is far below the XLM cap of 1_000
    assert!(!f.try_pay(&usdc, 60, 2));
    assert!(f.try_pay(&usdc, 50, 3));
    f.next_payment_slot();
    assert!(!f.try_pay(&usdc, 31, 4));
    assert_eq!(f.client().get_asset_limit(&usdc).unwrap().window_spent, 50);

    // XLM usage is counted separately
    assert_eq!(f.client().get_state().window_spent, 0);
    assert!(f.try_pay(&f.token_id, 900, 5));
    assert_eq!(f.client().get_state().window_spent, 900);
    assert_eq!(f.client().get_asset_limit(&usdc).unwrap().window_spent, 50);

    // Changing the limit keeps today's usage, and zero stops the asset again
    f.set_asset_limit(&usdc, 50, 90);
    f.next_payment_slot();
    assert!(!f.try_pay(&usdc, 41, 6));
    assert!(f.try_pay(&usdc, 40, 7));
    f.set_asset_limit(&usdc, 0, 0);
    f.env
        .ledger()
        .set_timestamp(f.env.ledger().timestamp() + DAY_SECONDS);
    f.next_payment_slot();
    assert!(!f.try_pay(&usdc, 1, 8));
}

#[test]
fn test_reserved_funds_stay_with_their_sub_budget() {
    let f = setup_fixture(Env::default(), None);
    let token_client = token::Client::new(&f.env, &f.token_id);
    let depositor = Address::generate(&f.env);
    let sub_agent = Address::generate(&f.env);
    fund_native(&f.env, &f.token_id, &depositor, 5_000);
    fund_native(&f.env, &f.token_id, &f.vault_id, 100);

    f.env.mock_all_auths();
    let digest = f
        .client()
        .get_sub_budget_config_digest(&1, &sub_agent, &f.token_id, &600, &true);
    f.client().configure_sub_budget(
        &1,
        &sub_agent,
        &f.token_id,
        &600,
        &true,
        &f.owner_sign(&digest),
    );
    f.client().deposit_sub_budget(
        &depositor,
        MuxedAddress::new(&f.vault_id, 1),
        &f.token_id,
        &600,
    );

    // 700 in the vault, 600 of them reserved
    assert!(!f.try_pay(&f.token_id, 101, 1));
    assert!(f.try_pay(&f.token_id, 60, 2));
    f.next_payment_slot();
    assert!(!f.try_pay(&f.token_id, 41, 3));

    // New funds count once somebody has them measured
    f.env.mock_all_auths();
    token_client.transfer(&depositor, &f.vault_id, &500);
    assert!(!f.try_pay(&f.token_id, 41, 4));
    assert_eq!(f.client().refresh_available(&f.token_id), 540);
    assert!(f.try_pay(&f.token_id, 540, 5));
    assert_eq!(token_client.balance(&f.vault_id), 600);

    // The sub-budget can still spend everything that was deposited for it
    f.next_payment_slot();
    f.env.mock_all_auths();
    let spend = f
        .client()
        .get_sub_budget_spend_digest(&1, &f.token_id, &f.merchant, &600);
    let co_signed = mldsa_sign::<MlDsa44>(
        &f.env,
        ALG_ML_DSA_44,
        f.risk_seed,
        &spend.to_array(),
        RISK_OK_CONTEXT,
    );
    f.client()
        .spend_sub_budget(&1, &f.token_id, &f.merchant, &600, &co_signed);
    assert_eq!(token_client.balance(&f.vault_id), 0);

    // With nothing reserved any more, new funds are usable at once
    token_client.transfer(&depositor, &f.vault_id, &30);
    f.next_payment_slot();
    assert!(f.try_pay(&f.token_id, 30, 6));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    #[test]
    fn prop_tier0_arithmetic_and_cap_invariants_never_overflow(
        per_tx_cap in 1i128..10_000,
        daily_extra in 0i128..10_000,
        amount in -100i128..i128::MAX / 2,
    ) {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let daily_cap = per_tx_cap.saturating_add(daily_extra);
        let merchant = Address::generate(&env);
        let policy = VaultPolicyConfig {
            per_tx_cap,
            daily_cap,
            min_ledger_cooldown: 1,
            min_sec_cooldown: 0,
            allowlist: vec![&env, merchant.clone()],
            require_risk_cosig: false,
        };
        let f = setup_fixture(env, Some(policy));
        let token_client = token::Client::new(&f.env, &f.token_id);

        if amount > 0 && amount <= per_tx_cap {
            let entry = build_sac_transfer_auth_entry(
                &f.env,
                &f.vault_id,
                &f.token_id,
                &merchant,
                amount,
                1,
                &f.agent_sk,
                &f.agent_addr,
                &f.verifier_id,
                f.risk_seed,
                &f.client().get_state().risk_cosigner_key,
                false,
            );
            f.env.set_auths(&[entry]);
            let res = token_client.try_transfer(&f.vault_id, &merchant, &amount);
            prop_assert!(res.is_ok());
        } else {
            let sig_payload = BytesN::from_array(&f.env, &[1u8; 32]);
            let rule_ids = vec![&f.env, 0u32];
            let digest = AuthDigestPreimage {
                account: f.vault_id.clone(),
                signature_payload: sig_payload.clone(),
                context_rule_ids: rule_ids.clone(),
            }
            .digest(&f.env)
            .to_array();
            let ed_sig = f.agent_sk.sign(&digest).to_bytes();
            let mut signers = Map::new(&f.env);
            signers.set(
                Signer::Delegated(f.agent_addr.clone()),
                Bytes::from_slice(&f.env, &ed_sig),
            );
            let ap = AuthPayload {
                signers,
                context_rule_ids: rule_ids,
            };
            let ctx = vec![
                &f.env,
                Context::Contract(ContractContext {
                    contract: f.token_id.clone(),
                    fn_name: Symbol::new(&f.env, "transfer"),
                    args: vec![&f.env, f.vault_id.to_val(), merchant.to_val(), amount.into_val(&f.env)],
                }),
            ];
            let res = f.env.try_invoke_contract_check_auth::<veto_types::VetoError>(
                &f.vault_id,
                &sig_payload,
                ap.into_val(&f.env),
                &ctx,
            );
            prop_assert!(res.is_err());
        }
    }

    #[test]
    fn prop_cap88_dual_window_never_bypassed_at_delta_t_zero(
        min_ledger in 1u32..10,
        min_sec in 0u64..100,
        seq_delta in 0u32..15,
        ts_delta in 0u64..150,
    ) {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        let merchant = Address::generate(&env);
        let policy = VaultPolicyConfig {
            per_tx_cap: 1_000,
            daily_cap: 10_000,
            min_ledger_cooldown: min_ledger,
            min_sec_cooldown: min_sec,
            allowlist: vec![&env, merchant.clone()],
            require_risk_cosig: false,
        };
        let f = setup_fixture(env, Some(policy));
        let token_client = token::Client::new(&f.env, &f.token_id);
        let risk_key = f.client().get_state().risk_cosigner_key;

        let e1 = build_sac_transfer_auth_entry(
            &f.env,
            &f.vault_id,
            &f.token_id,
            &merchant,
            100,
            1,
            &f.agent_sk,
            &f.agent_addr,
            &f.verifier_id,
            f.risk_seed,
            &risk_key,
            false,
        );
        f.env.set_auths(&[e1]);
        token_client.transfer(&f.vault_id, &merchant, &100);

        let base_seq = f.env.ledger().sequence();
        let base_ts = f.env.ledger().timestamp();
        f.env.ledger().set_sequence_number(base_seq + seq_delta);
        f.env.ledger().set_timestamp(base_ts + ts_delta);

        let e2 = build_sac_transfer_auth_entry(
            &f.env,
            &f.vault_id,
            &f.token_id,
            &merchant,
            100,
            2,
            &f.agent_sk,
            &f.agent_addr,
            &f.verifier_id,
            f.risk_seed,
            &risk_key,
            false,
        );
        f.env.set_auths(&[e2]);
        let res = token_client.try_transfer(&f.vault_id, &merchant, &100);
        if seq_delta >= min_ledger && ts_delta >= min_sec {
            prop_assert!(res.is_ok());
        } else {
            prop_assert!(res.is_err());
        }
    }
}
