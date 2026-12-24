//! Deterministic wire framing parsers and encoders for Veto402 33-byte
//! hash-committed ML-DSA keys and length-prefixed ML-DSA signature payloads.

use soroban_sdk::{Bytes, Env};

use crate::constants::{
    ALG_ML_DSA_44, ALG_ML_DSA_65, ALG_ML_DSA_87, COMMITTED_KEY_LEN, ML_DSA_44_PK_LEN,
    ML_DSA_44_SIG_LEN, ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN, ML_DSA_87_PK_LEN, ML_DSA_87_SIG_LEN,
    ML_DSA_MAX_CONTEXT_LEN,
};
use crate::errors::VetoError;

/// Parsed 33-byte hash-committed ML-DSA key (`[0]: alg_id || [1..33]: sha256(pk)`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedKeyData {
    pub alg_id: u8,
    pub commitment: [u8; 32],
}

/// Parsed ML-DSA `sig_data` wire payload:
/// `[0]: u8 alg_id || [1..3]: u16_be pk_len || pk || [..+2]: u16_be sig_len || sig || [..+1]: u8 ctx_len || context`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedSigData {
    pub alg_id: u8,
    pub pk: Bytes,
    pub sig: Bytes,
    pub context: Bytes,
}

/// Returns `true` if `alg_id` is a supported FIPS 204 ML-DSA algorithm ID (`0x01`, `0x02`, `0x03`).
#[inline]
pub const fn is_supported_alg(alg_id: u8) -> bool {
    matches!(alg_id, ALG_ML_DSA_44 | ALG_ML_DSA_65 | ALG_ML_DSA_87)
}

/// Returns `true` if `alg_id` is valid for Tier 2 Quantum Root authority (`ML-DSA-65` or `ML-DSA-87`).
#[inline]
pub const fn is_tier2_alg(alg_id: u8) -> bool {
    matches!(alg_id, ALG_ML_DSA_65 | ALG_ML_DSA_87)
}

/// Returns `(pk_len, sig_len)` in bytes for a supported ML-DSA algorithm ID.
#[inline]
pub const fn expected_mldsa_lens(alg_id: u8) -> Option<(u32, u32)> {
    match alg_id {
        ALG_ML_DSA_44 => Some((ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN)),
        ALG_ML_DSA_65 => Some((ML_DSA_65_PK_LEN, ML_DSA_65_SIG_LEN)),
        ALG_ML_DSA_87 => Some((ML_DSA_87_PK_LEN, ML_DSA_87_SIG_LEN)),
        _ => None,
    }
}

/// Parses and validates a 33-byte hash-committed ML-DSA key (`alg_id || sha256(pk)`).
pub fn parse_committed_key(key_data: &Bytes) -> Result<ParsedKeyData, VetoError> {
    if key_data.len() != COMMITTED_KEY_LEN {
        return Err(VetoError::InvalidKeyData);
    }
    let mut raw = [0u8; 33];
    key_data.copy_into_slice(&mut raw);
    let alg_id = raw[0];
    if !is_supported_alg(alg_id) {
        return Err(VetoError::UnsupportedAlgorithm);
    }
    let mut commitment = [0u8; 32];
    commitment.copy_from_slice(&raw[1..33]);
    Ok(ParsedKeyData { alg_id, commitment })
}

/// Parses and strictly validates the deterministic length-prefixed `sig_data` wire format.
///
/// Enforces exact header length (`6 + pk_len + sig_len + ctx_len == sig_data.len()`),
/// valid `alg_id`, exact FIPS 204 `pk_len`/`sig_len`, and rejects truncation or trailing bytes.
pub fn parse_sig_data(sig_data: &Bytes) -> Result<ParsedSigData, VetoError> {
    let total_len = sig_data.len();
    if total_len < 6 {
        return Err(VetoError::MalformedSignatureData);
    }

    let alg_id = sig_data.get_unchecked(0);
    let (expected_pk_len, expected_sig_len) =
        expected_mldsa_lens(alg_id).ok_or(VetoError::UnsupportedAlgorithm)?;

    let pk_len = u16::from_be_bytes([sig_data.get_unchecked(1), sig_data.get_unchecked(2)]) as u32;
    if pk_len != expected_pk_len {
        return Err(VetoError::MalformedSignatureData);
    }

    let sig_len_offset = 3u32 + pk_len;
    // Need at least 2 bytes for sig_len and 1 byte for ctx_len after pk.
    if total_len < sig_len_offset + 3 {
        return Err(VetoError::MalformedSignatureData);
    }

    let sig_len = u16::from_be_bytes([
        sig_data.get_unchecked(sig_len_offset),
        sig_data.get_unchecked(sig_len_offset + 1),
    ]) as u32;
    if sig_len != expected_sig_len {
        return Err(VetoError::MalformedSignatureData);
    }

    let sig_start = sig_len_offset + 2;
    let ctx_len_offset = sig_start + sig_len;
    if total_len < ctx_len_offset + 1 {
        return Err(VetoError::MalformedSignatureData);
    }

    let ctx_len = sig_data.get_unchecked(ctx_len_offset) as u32;
    if ctx_len > ML_DSA_MAX_CONTEXT_LEN {
        return Err(VetoError::ContextTooLong);
    }

    let expected_total = ctx_len_offset
        .checked_add(1)
        .and_then(|v| v.checked_add(ctx_len))
        .ok_or(VetoError::MalformedSignatureData)?;
    if total_len != expected_total {
        return Err(VetoError::MalformedSignatureData);
    }

    let pk = sig_data.slice(3..sig_len_offset);
    let sig = sig_data.slice(sig_start..ctx_len_offset);
    let context = sig_data.slice((ctx_len_offset + 1)..total_len);

    Ok(ParsedSigData {
        alg_id,
        pk,
        sig,
        context,
    })
}

/// Encodes a 33-byte hash-committed ML-DSA key (`alg_id || sha256(pk)`).
pub fn encode_committed_key(e: &Env, alg_id: u8, pk: &Bytes) -> Result<Bytes, VetoError> {
    let (expected_pk_len, _) =
        expected_mldsa_lens(alg_id).ok_or(VetoError::UnsupportedAlgorithm)?;
    if pk.len() != expected_pk_len {
        return Err(VetoError::InvalidKeyData);
    }
    let pk_hash = e.crypto().sha256(pk).to_array();
    let mut out = [0u8; 33];
    out[0] = alg_id;
    out[1..33].copy_from_slice(&pk_hash);
    Ok(Bytes::from_slice(e, &out))
}

/// Encodes a deterministic length-prefixed `sig_data` payload.
pub fn encode_sig_data(
    e: &Env,
    alg_id: u8,
    pk: &Bytes,
    sig: &Bytes,
    context: &Bytes,
) -> Result<Bytes, VetoError> {
    let (expected_pk_len, expected_sig_len) =
        expected_mldsa_lens(alg_id).ok_or(VetoError::UnsupportedAlgorithm)?;
    if pk.len() != expected_pk_len || sig.len() != expected_sig_len {
        return Err(VetoError::MalformedSignatureData);
    }
    let ctx_len = context.len();
    if ctx_len > ML_DSA_MAX_CONTEXT_LEN {
        return Err(VetoError::ContextTooLong);
    }

    let pk_len_be = (expected_pk_len as u16).to_be_bytes();
    let sig_len_be = (expected_sig_len as u16).to_be_bytes();

    let mut out = Bytes::from_slice(e, &[alg_id, pk_len_be[0], pk_len_be[1]]);
    out.append(pk);
    out.append(&Bytes::from_slice(e, &sig_len_be));
    out.append(sig);
    out.append(&Bytes::from_slice(e, &[ctx_len as u8]));
    out.append(context);
    Ok(out)
}
