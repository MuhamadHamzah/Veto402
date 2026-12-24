#![no_std]
//! # `veto-mldsa-verifier`
//!
//! Reusable OpenZeppelin `stellar-accounts v0.8.0`-compatible [`Verifier`] contract
//! implementing 33-byte Hash-Committed FIPS 204 ML-DSA-44/65/87 verification on
//! Stellar Protocol 30 (CAP-87).
//!
//! ## Solving `MAX_EXTERNAL_KEY_SIZE = 256`
//!
//! OpenZeppelin `stellar-accounts` limits external signer `key_data` to 256 bytes,
//! whereas FIPS 204 ML-DSA public keys are 1,312 (ML-DSA-44), 1,952 (ML-DSA-65),
//! and 2,592 (ML-DSA-87) bytes. `VetoMldsaVerifier` stores a canonical 33-byte
//! key commitment (`[0]: alg_id || [1..33]: sha256(pk)`) in `key_data` and
//! verifies the full self-framing `sig_data` (`alg_id || pk_len || pk || sig_len
//! || sig || ctx_len || context`) against the commitment before calling CAP-87
//! `env.crypto().ml_dsa_{44,65,87}_verify`.

use soroban_sdk::{contract, contractimpl, panic_with_error, Bytes, BytesN, Env, Vec};
use veto_types::{
    parse_committed_key, parse_sig_data, Verifier, ALG_ML_DSA_44, ALG_ML_DSA_65, ALG_ML_DSA_87,
    ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN, ML_DSA_87_PK_LEN,
    ML_DSA_87_SIG_LEN,
};

#[contract]
pub struct VetoMldsaVerifier;

#[contractimpl]
impl Verifier for VetoMldsaVerifier {
    type KeyData = Bytes;
    type SigData = Bytes;

    /// Verifies an ML-DSA signature against a 33-byte hash-committed key.
    ///
    /// Returns `false` cleanly on any structural, framing, length, trailing-byte,
    /// algorithm, or key-commitment mismatch. When framing and commitment checks
    /// pass, delegates to Soroban CAP-87 `ml_dsa_{44,65,87}_verify`, returning `true`
    /// on a valid signature (or letting the Soroban host trap with
    /// `Error(Crypto, InvalidInput)` on an invalid cryptographic signature).
    fn verify(e: &Env, hash: Bytes, key_data: Self::KeyData, sig_data: Self::SigData) -> bool {
        let Ok(parsed_key) = parse_committed_key(&key_data) else {
            return false;
        };

        let Ok(parsed_sig) = parse_sig_data(&sig_data) else {
            return false;
        };

        if parsed_sig.alg_id != parsed_key.alg_id {
            return false;
        }

        let computed_commitment = e.crypto().sha256(&parsed_sig.pk).to_array();
        if computed_commitment != parsed_key.commitment {
            return false;
        }

        match parsed_key.alg_id {
            ALG_ML_DSA_44 => {
                let Ok(pk_n) =
                    BytesN::<{ ML_DSA_44_PK_LEN as usize }>::try_from(parsed_sig.pk)
                else {
                    return false;
                };
                let Ok(sig_n) =
                    BytesN::<{ ML_DSA_44_SIG_LEN as usize }>::try_from(parsed_sig.sig)
                else {
                    return false;
                };
                e.crypto()
                    .ml_dsa_44_verify(&pk_n, &hash, &sig_n, &parsed_sig.context);
                true
            }
            ALG_ML_DSA_65 => {
                let Ok(pk_n) =
                    BytesN::<{ ML_DSA_65_PK_LEN as usize }>::try_from(parsed_sig.pk)
                else {
                    return false;
                };
                let Ok(sig_n) =
                    BytesN::<{ ML_DSA_65_SIG_LEN as usize }>::try_from(parsed_sig.sig)
                else {
                    return false;
                };
                e.crypto()
                    .ml_dsa_65_verify(&pk_n, &hash, &sig_n, &parsed_sig.context);
                true
            }
            ALG_ML_DSA_87 => {
                let Ok(pk_n) =
                    BytesN::<{ ML_DSA_87_PK_LEN as usize }>::try_from(parsed_sig.pk)
                else {
                    return false;
                };
                let Ok(sig_n) =
                    BytesN::<{ ML_DSA_87_SIG_LEN as usize }>::try_from(parsed_sig.sig)
                else {
                    return false;
                };
                e.crypto()
                    .ml_dsa_87_verify(&pk_n, &hash, &sig_n, &parsed_sig.context);
                true
            }
            _ => false,
        }
    }

    /// Validates and returns the canonical 33-byte key commitment (`alg_id || sha256(pk)`).
    ///
    /// Panics with `VetoError::InvalidKeyData` or `VetoError::UnsupportedAlgorithm`
    /// on malformed commitments so invalid signers cannot be registered.
    fn canonicalize_key(e: &Env, key_data: Self::KeyData) -> Bytes {
        if let Err(err) = parse_committed_key(&key_data) {
            panic_with_error!(e, err);
        }
        key_data
    }

    /// Validates and canonicalizes a batch of 33-byte key commitments in order.
    fn batch_canonicalize_key(e: &Env, key_data: Vec<Self::KeyData>) -> Vec<Bytes> {
        let mut out = Vec::new(e);
        for item in key_data.iter() {
            out.push_back(Self::canonicalize_key(e, item));
        }
        out
    }
}

#[cfg(test)]
mod acvp_vectors;
#[cfg(test)]
mod tests;
