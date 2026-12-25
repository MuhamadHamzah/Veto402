extern crate alloc;

use alloc::vec::Vec as RustVec;

use ml_dsa::{MlDsa44, MlDsa65, MlDsa87, MlDsaParams, SigningKey};
use proptest::prelude::*;
use soroban_sdk::{testutils::Address as _, Address, Bytes, BytesN, Env, IntoVal, Val, Vec};
use veto_types::{
    encode_committed_key, encode_sig_data, AuthDigestPreimage, VerifierClient, ALG_ML_DSA_44,
    ALG_ML_DSA_65, ALG_ML_DSA_87, KILLSWITCH_CONTEXT, ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN,
    POLICY_UPDATE_CONTEXT, RISK_OK_CONTEXT,
};

use crate::acvp_vectors::{INVALID_ACVP_VECTORS, VALID_ACVP_VECTORS};
use crate::{VetoMldsaVerifier, VetoMldsaVerifierClient};

fn decode_hex(hex: &str) -> RustVec<u8> {
    assert_eq!(hex.len() % 2, 0, "hex length must be even");
    let bytes = hex.as_bytes();
    let mut out = RustVec::with_capacity(bytes.len() / 2);
    for [hi, lo] in bytes.as_chunks::<2>().0 {
        let hi = (*hi as char).to_digit(16).expect("valid hex") as u8;
        let lo = (*lo as char).to_digit(16).expect("valid hex") as u8;
        out.push((hi << 4) | lo);
    }
    out
}

fn sign_dynamic<P: MlDsaParams>(
    e: &Env,
    alg_id: u8,
    seed: [u8; 32],
    msg: &[u8],
    ctx: &[u8],
) -> (Bytes, Bytes, Bytes) {
    let sk = SigningKey::<P>::from_seed(&seed.into());
    let expanded = sk.expanded_key();
    let sig = expanded
        .sign_deterministic(msg, ctx)
        .expect("FIPS 204 deterministic sign");
    let pk_encoded = expanded.verifying_key().encode();
    let sig_encoded = sig.encode();

    let pk_bytes = Bytes::from_slice(e, pk_encoded.as_slice());
    let sig_bytes = Bytes::from_slice(e, sig_encoded.as_slice());
    let ctx_bytes = Bytes::from_slice(e, ctx);
    let msg_bytes = Bytes::from_slice(e, msg);

    let key_data = encode_committed_key(e, alg_id, &pk_bytes).expect("encode key_data");
    let sig_data =
        encode_sig_data(e, alg_id, &pk_bytes, &sig_bytes, &ctx_bytes).expect("encode sig_data");

    (msg_bytes, key_data, sig_data)
}

#[test]
fn verifies_official_nist_acvp_valid_vectors_for_all_parameter_sets() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);
    let oz_client = VerifierClient::new(&e, &contract_id);

    for vec in VALID_ACVP_VECTORS {
        let pk_raw = decode_hex(vec.pk_hex);
        let msg_raw = decode_hex(vec.msg_hex);
        let ctx_raw = decode_hex(vec.ctx_hex);
        let sig_raw = decode_hex(vec.sig_hex);
        let expected_key_raw = decode_hex(vec.committed_key_hex);

        let pk = Bytes::from_slice(&e, &pk_raw);
        let msg = Bytes::from_slice(&e, &msg_raw);
        let ctx = Bytes::from_slice(&e, &ctx_raw);
        let sig = Bytes::from_slice(&e, &sig_raw);

        let key_data = encode_committed_key(&e, vec.alg_id, &pk).unwrap();
        assert_eq!(
            key_data,
            Bytes::from_slice(&e, &expected_key_raw),
            "commitment mismatch for {}",
            vec.name
        );

        let sig_data = encode_sig_data(&e, vec.alg_id, &pk, &sig, &ctx).unwrap();

        assert!(client.verify(&msg, &key_data, &sig_data), "{}", vec.name);
        assert!(
            oz_client.verify(&msg, &key_data.into_val(&e), &sig_data.into_val(&e)),
            "OZ VerifierClient failed for {}",
            vec.name
        );
    }
}

#[test]
fn rejects_official_nist_acvp_invalid_vectors() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    for vec in INVALID_ACVP_VECTORS {
        let pk_raw = decode_hex(vec.pk_hex);
        let msg_raw = decode_hex(vec.msg_hex);
        let ctx_raw = decode_hex(vec.ctx_hex);
        let sig_raw = decode_hex(vec.sig_hex);

        let pk = Bytes::from_slice(&e, &pk_raw);
        let msg = Bytes::from_slice(&e, &msg_raw);
        let ctx = Bytes::from_slice(&e, &ctx_raw);
        let sig = Bytes::from_slice(&e, &sig_raw);

        let key_data = encode_committed_key(&e, vec.alg_id, &pk).unwrap();
        let sig_data = encode_sig_data(&e, vec.alg_id, &pk, &sig, &ctx).unwrap();

        let res = client.try_verify(&msg, &key_data, &sig_data);
        assert!(
            res.is_err(),
            "expected CAP-87 InvalidInput error for invalid ACVP vector {}",
            vec.name
        );
    }
}

#[test]
fn verifies_dynamic_signatures_over_auth_digest_preimage_and_domain_contexts() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    let mut rule_ids = Vec::new(&e);
    rule_ids.push_back(0u32);
    let preimage = AuthDigestPreimage {
        account: Address::generate(&e),
        signature_payload: BytesN::from_array(&e, &[0x42u8; 32]),
        context_rule_ids: rule_ids,
    };
    let digest_bytes: Bytes = preimage.digest(&e).into();
    let mut digest_arr = [0u8; 32];
    digest_bytes.copy_into_slice(&mut digest_arr);

    // Tier 0: ML-DSA-44 with RISK_OK_CONTEXT
    let (m44, k44, s44) = sign_dynamic::<MlDsa44>(
        &e,
        ALG_ML_DSA_44,
        [0x11u8; 32],
        &digest_arr,
        RISK_OK_CONTEXT,
    );
    assert!(client.verify(&m44, &k44, &s44));

    // Tier 2: ML-DSA-65 with POLICY_UPDATE_CONTEXT
    let (m65, k65, s65) = sign_dynamic::<MlDsa65>(
        &e,
        ALG_ML_DSA_65,
        [0x22u8; 32],
        &digest_arr,
        POLICY_UPDATE_CONTEXT,
    );
    assert!(client.verify(&m65, &k65, &s65));

    // Tier 2: ML-DSA-87 with KILLSWITCH_CONTEXT
    let (m87, k87, s87) = sign_dynamic::<MlDsa87>(
        &e,
        ALG_ML_DSA_87,
        [0x33u8; 32],
        &digest_arr,
        KILLSWITCH_CONTEXT,
    );
    assert!(client.verify(&m87, &k87, &s87));
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn rejects_wrong_domain_context_with_crypto_invalid_input() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    let msg = b"veto402-tx-digest";
    let sk = SigningKey::<MlDsa44>::from_seed(&[0x55u8; 32].into());
    let expanded = sk.expanded_key();
    let sig = expanded
        .sign_deterministic(msg, RISK_OK_CONTEXT)
        .expect("sign");

    let pk_bytes = Bytes::from_slice(&e, expanded.verifying_key().encode().as_slice());
    let sig_bytes = Bytes::from_slice(&e, sig.encode().as_slice());
    let wrong_ctx = Bytes::from_slice(&e, KILLSWITCH_CONTEXT);

    let key_data = encode_committed_key(&e, ALG_ML_DSA_44, &pk_bytes).unwrap();
    let sig_data = encode_sig_data(&e, ALG_ML_DSA_44, &pk_bytes, &sig_bytes, &wrong_ctx).unwrap();

    client.verify(&Bytes::from_slice(&e, msg), &key_data, &sig_data);
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn rejects_wrong_message_with_crypto_invalid_input() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    let (_msg, key_data, sig_data) = sign_dynamic::<MlDsa44>(
        &e,
        ALG_ML_DSA_44,
        [0x77u8; 32],
        b"original-digest",
        RISK_OK_CONTEXT,
    );
    let wrong_msg = Bytes::from_slice(&e, b"tampered-digest");
    client.verify(&wrong_msg, &key_data, &sig_data);
}

#[test]
fn context_length_255_succeeds_and_256_is_rejected() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    let max_ctx = [0xAAu8; 255];
    let (msg, key_data, sig_data) =
        sign_dynamic::<MlDsa44>(&e, ALG_ML_DSA_44, [0x99u8; 32], b"ctx-boundary", &max_ctx);
    assert!(client.verify(&msg, &key_data, &sig_data));

    // Appending 1 byte to ctx (making total 256 bytes while ctx_len byte remains 255)
    // must be rejected cleanly with `false` due to trailing-byte framing check.
    let mut overflow_sig_data = sig_data.clone();
    overflow_sig_data.push_back(0xAA);
    assert!(!client.verify(&msg, &key_data, &overflow_sig_data));
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn direct_cap87_rejects_256_byte_context() {
    let e = Env::default();
    let sk = SigningKey::<MlDsa44>::from_seed(&[0x99u8; 32].into());
    let expanded = sk.expanded_key();
    let sig = expanded
        .sign_deterministic(b"msg", &[0x11u8; 255])
        .expect("sign");

    let mut pk_arr = [0u8; ML_DSA_44_PK_LEN as usize];
    pk_arr.copy_from_slice(expanded.verifying_key().encode().as_slice());
    let mut sig_arr = [0u8; ML_DSA_44_SIG_LEN as usize];
    sig_arr.copy_from_slice(sig.encode().as_slice());

    let pk_n = BytesN::from_array(&e, &pk_arr);
    let sig_n = BytesN::from_array(&e, &sig_arr);
    let msg = Bytes::from_slice(&e, b"msg");
    let ctx_256 = Bytes::from_slice(&e, &[0x11u8; 256]);
    e.crypto().ml_dsa_44_verify(&pk_n, &msg, &sig_n, &ctx_256);
}

#[test]
fn framing_length_alg_and_commitment_mismatches_return_false_cleanly() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);

    let (msg, key_data, sig_data) = sign_dynamic::<MlDsa44>(
        &e,
        ALG_ML_DSA_44,
        [0x12u8; 32],
        b"framing-check",
        RISK_OK_CONTEXT,
    );

    // 1. key_data wrong lengths: 0, 32, 34, 257
    assert!(!client.verify(&msg, &Bytes::new(&e), &sig_data));
    assert!(!client.verify(&msg, &key_data.slice(0..32), &sig_data));
    let mut key_34 = key_data.clone();
    key_34.push_back(0x00);
    assert!(!client.verify(&msg, &key_34, &sig_data));
    assert!(!client.verify(&msg, &Bytes::from_slice(&e, &[0x01u8; 257]), &sig_data));

    // 2. unsupported alg_id in key_data
    for bad_alg in [0x00u8, 0x04u8, 0xFFu8] {
        let mut bad_key = key_data.clone();
        bad_key.set(0, bad_alg);
        assert!(!client.verify(&msg, &bad_key, &sig_data));
    }

    // 3. commitment mismatch (flip bit in sha256(pk))
    let mut flipped_key = key_data.clone();
    let orig = flipped_key.get_unchecked(1);
    flipped_key.set(1, orig ^ 0x01);
    assert!(!client.verify(&msg, &flipped_key, &sig_data));

    // 4. valid key_data for a DIFFERENT ML-DSA-44 key
    let (_, other_key_data, _) = sign_dynamic::<MlDsa44>(
        &e,
        ALG_ML_DSA_44,
        [0x98u8; 32],
        b"framing-check",
        RISK_OK_CONTEXT,
    );
    assert!(!client.verify(&msg, &other_key_data, &sig_data));

    // 5. alg_id mismatch between key_data (0x02) and sig_data (0x01)
    let (_, k65, s65) = sign_dynamic::<MlDsa65>(
        &e,
        ALG_ML_DSA_65,
        [0x22u8; 32],
        b"framing-check",
        POLICY_UPDATE_CONTEXT,
    );
    assert!(!client.verify(&msg, &k65, &sig_data));
    assert!(!client.verify(&msg, &key_data, &s65));

    // 6. sig_data too short (<6 bytes)
    assert!(!client.verify(&msg, &key_data, &Bytes::from_slice(&e, &[1, 2, 3, 4, 5])));

    // 7. corrupted pk_len header in sig_data
    let mut bad_pk_len = sig_data.clone();
    bad_pk_len.set(2, bad_pk_len.get_unchecked(2).wrapping_add(1));
    assert!(!client.verify(&msg, &key_data, &bad_pk_len));

    // 8. corrupted sig_len header in sig_data
    let sig_len_offset = 3 + ML_DSA_44_PK_LEN;
    let mut bad_sig_len = sig_data.clone();
    bad_sig_len.set(
        sig_len_offset + 1,
        bad_sig_len
            .get_unchecked(sig_len_offset + 1)
            .wrapping_add(1),
    );
    assert!(!client.verify(&msg, &key_data, &bad_sig_len));

    // 9. truncated sig_data
    let truncated = sig_data.slice(0..sig_data.len() - 1);
    assert!(!client.verify(&msg, &key_data, &truncated));

    // 10. trailing byte in sig_data
    let mut trailing = sig_data.clone();
    trailing.push_back(0xDE);
    assert!(!client.verify(&msg, &key_data, &trailing));
}

#[test]
fn canonicalize_and_batch_canonicalize_and_oz_verifier_client() {
    let e = Env::default();
    let contract_id = e.register(VetoMldsaVerifier, ());
    let client = VetoMldsaVerifierClient::new(&e, &contract_id);
    let oz_client = VerifierClient::new(&e, &contract_id);

    let k44 = Bytes::from_slice(&e, &{
        let mut a = [0xAAu8; 33];
        a[0] = ALG_ML_DSA_44;
        a
    });
    let k65 = Bytes::from_slice(&e, &{
        let mut a = [0xBBu8; 33];
        a[0] = ALG_ML_DSA_65;
        a
    });
    let k87 = Bytes::from_slice(&e, &{
        let mut a = [0xCCu8; 33];
        a[0] = ALG_ML_DSA_87;
        a
    });

    assert_eq!(client.canonicalize_key(&k44), k44);
    assert_eq!(oz_client.canonicalize_key(&k65.clone().into_val(&e)), k65);

    let mut batch = Vec::new(&e);
    batch.push_back(k44.clone());
    batch.push_back(k65.clone());
    batch.push_back(k87.clone());
    let out = client.batch_canonicalize_key(&batch);
    assert_eq!(out, batch);

    let mut oz_batch: Vec<Val> = Vec::new(&e);
    oz_batch.push_back(k44.into_val(&e));
    oz_batch.push_back(k65.into_val(&e));
    oz_batch.push_back(k87.into_val(&e));
    assert_eq!(oz_client.batch_canonicalize_key(&oz_batch), out);

    // Malformed key_data (32 bytes) -> Error(Contract, #4001)
    assert!(client
        .try_canonicalize_key(&Bytes::from_slice(&e, &[1u8; 32]))
        .is_err());

    // Unsupported alg_id (0x04) -> Error(Contract, #4002)
    let mut bad_alg = [0xDDu8; 33];
    bad_alg[0] = 0x04;
    assert!(client
        .try_canonicalize_key(&Bytes::from_slice(&e, &bad_alg))
        .is_err());

    // Batch containing one bad key fails
    let mut bad_batch = batch.clone();
    bad_batch.push_back(Bytes::from_slice(&e, &bad_alg));
    assert!(client.try_batch_canonicalize_key(&bad_batch).is_err());

    // Non-Bytes Val passed through VerifierClient fails cleanly at ABI boundary
    let bad_val: Val = 42i32.into_val(&e);
    assert!(oz_client
        .try_verify(&Bytes::new(&e), &bad_val, &Bytes::new(&e).into_val(&e))
        .is_err());
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(16))]

    #[test]
    fn prop_valid_mldsa44_signatures_always_verify(
        seed in any::<[u8; 32]>(),
        msg in any::<[u8; 32]>(),
        ctx in proptest::collection::vec(any::<u8>(), 0..=255),
    ) {
        let e = Env::default();
        let contract_id = e.register(VetoMldsaVerifier, ());
        let client = VetoMldsaVerifierClient::new(&e, &contract_id);

        let (msg_b, key_data, sig_data) = sign_dynamic::<MlDsa44>(&e, ALG_ML_DSA_44, seed, &msg, &ctx);
        prop_assert!(client.verify(&msg_b, &key_data, &sig_data));
    }

    #[test]
    fn prop_trailing_or_truncated_sig_data_returns_false(
        extra in proptest::collection::vec(any::<u8>(), 1..=16),
        cut in 1usize..=16,
    ) {
        let e = Env::default();
        let contract_id = e.register(VetoMldsaVerifier, ());
        let client = VetoMldsaVerifierClient::new(&e, &contract_id);

        let (msg_b, key_data, sig_data) = sign_dynamic::<MlDsa44>(
            &e,
            ALG_ML_DSA_44,
            [0x3Au8; 32],
            b"fuzz-boundary",
            RISK_OK_CONTEXT,
        );

        let mut with_extra = sig_data.clone();
        with_extra.append(&Bytes::from_slice(&e, &extra));
        prop_assert!(!client.verify(&msg_b, &key_data, &with_extra));

        let truncated = sig_data.slice(0..sig_data.len() - (cut as u32));
        prop_assert!(!client.verify(&msg_b, &key_data, &truncated));
    }

    #[test]
    fn prop_arbitrary_malformed_key_and_sig_never_panic(
        key_raw in proptest::collection::vec(any::<u8>(), 0..=80),
        sig_raw in proptest::collection::vec(any::<u8>(), 0..=256),
        msg_raw in proptest::collection::vec(any::<u8>(), 0..=64),
    ) {
        let e = Env::default();
        let contract_id = e.register(VetoMldsaVerifier, ());
        let client = VetoMldsaVerifierClient::new(&e, &contract_id);

        let key_b = Bytes::from_slice(&e, &key_raw);
        let sig_b = Bytes::from_slice(&e, &sig_raw);
        let msg_b = Bytes::from_slice(&e, &msg_raw);

        // Any input with sig_raw.len() < 3738 cannot possibly pass ML-DSA-44/65/87 length framing,
        // so verify MUST return false cleanly without panicking.
        prop_assert!(!client.verify(&msg_b, &key_b, &sig_b));
    }
}
