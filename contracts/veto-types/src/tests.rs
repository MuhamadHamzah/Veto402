use soroban_sdk::{testutils::Address as _, Address, Bytes, BytesN, Env, Vec};

use crate::{
    encode_committed_key, encode_sig_data, expected_mldsa_lens, is_supported_alg, is_tier2_alg,
    parse_committed_key, parse_sig_data, AuthDigestPreimage, SmartAccountError, VetoError,
    WebAuthnError, ALG_ML_DSA_44, ALG_ML_DSA_65, ALG_ML_DSA_87, COMMITTED_KEY_LEN,
    KILLSWITCH_CONTEXT, MAX_EXTERNAL_KEY_SIZE, MAX_NAME_SIZE, MAX_POLICIES, MAX_SIGNERS,
    ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN, ML_DSA_87_PK_LEN,
    ML_DSA_87_SIG_LEN, ML_DSA_MAX_CONTEXT_LEN, POLICY_UPDATE_CONTEXT, RISK_OK_CONTEXT,
    SMART_ACCOUNT_EXTEND_AMOUNT, SMART_ACCOUNT_TTL_THRESHOLD,
};

#[test]
fn oz_constants_and_error_codes_match_v080() {
    assert_eq!(MAX_EXTERNAL_KEY_SIZE, 256);
    assert_eq!(MAX_POLICIES, 5);
    assert_eq!(MAX_SIGNERS, 15);
    assert_eq!(MAX_NAME_SIZE, 20);
    assert_eq!(SMART_ACCOUNT_EXTEND_AMOUNT, 518_400);
    assert_eq!(SMART_ACCOUNT_TTL_THRESHOLD, 501_120);

    assert_eq!(SmartAccountError::ContextRuleNotFound as u32, 3000);
    assert_eq!(SmartAccountError::UnvalidatedContext as u32, 3002);
    assert_eq!(SmartAccountError::SelfDelegatedSigner as u32, 3018);

    assert_eq!(WebAuthnError::SignaturePayloadInvalid as u32, 3110);
    assert_eq!(WebAuthnError::KeyDataInvalid as u32, 3119);

    assert_eq!(VetoError::InvalidKeyData as u32, 4001);
    assert_eq!(VetoError::QuantumLockdownActive as u32, 4102);
    assert_eq!(VetoError::FactoryNotInitialized as u32, 4205);
}

#[test]
fn mldsa_constants_and_domain_contexts_valid() {
    assert!(RISK_OK_CONTEXT.len() <= ML_DSA_MAX_CONTEXT_LEN as usize);
    assert!(POLICY_UPDATE_CONTEXT.len() <= ML_DSA_MAX_CONTEXT_LEN as usize);
    assert!(KILLSWITCH_CONTEXT.len() <= ML_DSA_MAX_CONTEXT_LEN as usize);

    assert!(is_supported_alg(ALG_ML_DSA_44));
    assert!(is_supported_alg(ALG_ML_DSA_65));
    assert!(is_supported_alg(ALG_ML_DSA_87));
    assert!(!is_supported_alg(0x00));
    assert!(!is_supported_alg(0x04));

    assert!(!is_tier2_alg(ALG_ML_DSA_44));
    assert!(is_tier2_alg(ALG_ML_DSA_65));
    assert!(is_tier2_alg(ALG_ML_DSA_87));

    assert_eq!(
        expected_mldsa_lens(ALG_ML_DSA_44),
        Some((ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN))
    );
    assert_eq!(
        expected_mldsa_lens(ALG_ML_DSA_65),
        Some((ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN))
    );
    assert_eq!(
        expected_mldsa_lens(ALG_ML_DSA_87),
        Some((ML_DSA_87_PK_LEN, ML_DSA_87_SIG_LEN))
    );
    assert_eq!(expected_mldsa_lens(0x99), None);
}

#[test]
fn auth_digest_preimage_is_deterministic() {
    let e = Env::default();
    let account = Address::generate(&e);
    let sig_payload = BytesN::from_array(&e, &[0xAB; 32]);
    let mut rules = Vec::new(&e);
    rules.push_back(1u32);
    rules.push_back(3u32);

    let preimage = AuthDigestPreimage {
        account: account.clone(),
        signature_payload: sig_payload.clone(),
        context_rule_ids: rules.clone(),
    };
    let d1 = preimage.digest(&e);
    let d2 = preimage.digest(&e);
    assert_eq!(d1, d2);

    let mut other_rules = Vec::new(&e);
    other_rules.push_back(2u32);
    let other = AuthDigestPreimage {
        account,
        signature_payload: sig_payload,
        context_rule_ids: other_rules,
    };
    assert_ne!(d1, other.digest(&e));
}

#[test]
fn committed_key_and_sig_data_roundtrip_and_rejections() {
    let e = Env::default();
    let pk = Bytes::from_slice(&e, &[0x11u8; ML_DSA_44_PK_LEN as usize]);
    let sig = Bytes::from_slice(&e, &[0x22u8; ML_DSA_44_SIG_LEN as usize]);
    let ctx = Bytes::from_slice(&e, RISK_OK_CONTEXT);

    let key_data = encode_committed_key(&e, ALG_ML_DSA_44, &pk).unwrap();
    assert_eq!(key_data.len(), COMMITTED_KEY_LEN);
    let parsed_key = parse_committed_key(&key_data).unwrap();
    assert_eq!(parsed_key.alg_id, ALG_ML_DSA_44);
    assert_eq!(parsed_key.commitment, e.crypto().sha256(&pk).to_array());

    let sig_data = encode_sig_data(&e, ALG_ML_DSA_44, &pk, &sig, &ctx).unwrap();
    let parsed_sig = parse_sig_data(&sig_data).unwrap();
    assert_eq!(parsed_sig.alg_id, ALG_ML_DSA_44);
    assert_eq!(parsed_sig.pk, pk);
    assert_eq!(parsed_sig.sig, sig);
    assert_eq!(parsed_sig.context, ctx);

    // Reject too-long context on encode
    let long_ctx = Bytes::from_slice(&e, &[0x55u8; 256]);
    assert_eq!(
        encode_sig_data(&e, ALG_ML_DSA_44, &pk, &sig, &long_ctx),
        Err(VetoError::ContextTooLong)
    );

    // Reject trailing byte on parse
    let mut with_trailing = sig_data.clone();
    with_trailing.push_back(0x00);
    assert_eq!(
        parse_sig_data(&with_trailing),
        Err(VetoError::MalformedSignatureData)
    );

    // Reject truncated sig_data on parse
    let truncated = sig_data.slice(0..sig_data.len() - 1);
    assert_eq!(
        parse_sig_data(&truncated),
        Err(VetoError::MalformedSignatureData)
    );
}
