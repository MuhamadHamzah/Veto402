#![no_std]
//! # `veto-enclave-verifier`
//!
//! Lets a smart account trust a program instead of a key.
//!
//! The AI guard decides whether a purchase fits the sentence of the owner. With an ordinary signer
//! the owner trusts whoever holds the guard's key. Here the guard runs in an Intel TDX enclave and
//! makes its key there. The chip proves which program that is, and this contract checks the proof
//! on the ledger, up to Intel's root key. One deployed contract serves every account, and nobody
//! can change it.
//!
//! 1. The guard starts, makes a key and asks the chip for a proof that contains it.
//! 2. Anyone sends that proof to [`attest`](VetoEnclaveVerifier::attest). It counts for 30 days at
//!    most.
//! 3. The rule of an OpenZeppelin account names this contract and the identity of the program as a
//!    signer. Signatures count while a proof for their key and exactly that identity does.
//!
//! The identity covers the firmware, the system, the program and the chip. Another program, or a
//! changed one, has another identity and cannot sign. The policy of the rule stays the same.
//!
//! What this does not check: lists of revoked chips, and how recent the updates of the machine are.
//! It also cannot help against someone who opens the machine and measures its memory.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Bytes,
    BytesN, Env, Vec,
};
use veto_types::{
    parse_sig_data, Verifier, ALG_ML_DSA_44, DAY_IN_LEDGERS, ML_DSA_44_PK_LEN, ML_DSA_44_SIG_LEN,
    RISK_OK_CONTEXT,
};

mod certificate;
mod proof;

pub use proof::Proven;

/// How far ahead a proof may count, in seconds.
pub const MAX_VALIDITY: u64 = 30 * 86_400;

/// Starts the text that a guard has the chip prove.
pub const KEY_CONTEXT: &[u8] = b"veto402:enclave-key:v1";

/// Longer than `MAX_VALIDITY`, even if ledgers close faster than usual.
const KEEP_LEDGERS: u32 = 60 * DAY_IN_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EnclaveError {
    MalformedProof = 4130,
    /// The proof does not come from Intel's production software.
    NotGenuine = 4131,
    /// The operator of the machine could look into it.
    DebugMachine = 4132,
    CertificateExpired = 4133,
    /// The log is not what the machine recorded.
    WrongLog = 4134,
    /// The proof is about another key or another date.
    KeyNotProven = 4135,
    InvalidDate = 4136,
    InvalidIdentity = 4137,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DataKey {
    /// Identity and SHA-256 of the guard's public key. Holds the date until which the proof counts.
    Guard(BytesN<32>, BytesN<32>),
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuardProven {
    #[topic]
    pub identity: BytesN<32>,
    pub key: BytesN<32>,
    pub valid_until: u64,
}

#[contract]
pub struct VetoEnclaveVerifier;

#[contractimpl]
impl VetoEnclaveVerifier {
    /// Checks a proof and returns what it says. `log` holds what the machine recorded about the
    /// program it started.
    pub fn check(e: &Env, quote: Bytes, log: Vec<Bytes>) -> Result<Proven, EnclaveError> {
        proof::check(e, &quote, &log, &proof::INTEL_ROOT)
    }

    /// Lets a guard sign until `valid_until` and returns its identity. `key` is the SHA-256 of its
    /// ML-DSA-44 public key. The proof has to contain both.
    pub fn attest(
        e: &Env,
        quote: Bytes,
        log: Vec<Bytes>,
        key: BytesN<32>,
        valid_until: u64,
    ) -> Result<BytesN<32>, EnclaveError> {
        record(e, &quote, &log, &key, valid_until, &proof::INTEL_ROOT)
    }

    /// Returns until when the proof of a guard counts.
    pub fn valid_until(e: &Env, identity: BytesN<32>, key: BytesN<32>) -> Option<u64> {
        e.storage().persistent().get(&DataKey::Guard(identity, key))
    }
}

#[contractimpl]
impl Verifier for VetoEnclaveVerifier {
    type KeyData = Bytes;
    type SigData = Bytes;

    /// `key_data` is an identity, `sig_data` a signature in the format of `veto-mldsa-verifier`.
    fn verify(e: &Env, hash: Bytes, key_data: Self::KeyData, sig_data: Self::SigData) -> bool {
        let (Ok(identity), Ok(signed)) = (BytesN::try_from(key_data), parse_sig_data(&sig_data))
        else {
            return false;
        };
        if signed.alg_id != ALG_ML_DSA_44 || signed.context != Bytes::from_slice(e, RISK_OK_CONTEXT)
        {
            return false;
        }
        let key = e.crypto().sha256(&signed.pk).to_bytes();
        let proven = Self::valid_until(e, identity, key);
        if proven.is_none_or(|until| until < e.ledger().timestamp()) {
            return false;
        }
        let (Ok(pk), Ok(signature)) = (
            BytesN::<{ ML_DSA_44_PK_LEN as usize }>::try_from(signed.pk),
            BytesN::<{ ML_DSA_44_SIG_LEN as usize }>::try_from(signed.sig),
        ) else {
            return false;
        };
        // Traps unless the signature is right.
        e.crypto()
            .ml_dsa_44_verify(&pk, &hash, &signature, &signed.context);
        true
    }

    fn canonicalize_key(e: &Env, key_data: Self::KeyData) -> Bytes {
        if key_data.len() != 32 {
            panic_with_error!(e, EnclaveError::InvalidIdentity);
        }
        key_data
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<Self::KeyData>) -> Vec<Bytes> {
        for item in key_data.iter() {
            Self::canonicalize_key(e, item);
        }
        key_data
    }
}

fn record(
    e: &Env,
    quote: &Bytes,
    log: &Vec<Bytes>,
    key: &BytesN<32>,
    valid_until: u64,
    root: &[u8; 64],
) -> Result<BytesN<32>, EnclaveError> {
    let now = e.ledger().timestamp();
    if valid_until <= now || valid_until - now > MAX_VALIDITY {
        return Err(EnclaveError::InvalidDate);
    }
    let proven = proof::check(e, quote, log, root)?;
    let mut statement = Bytes::from_slice(e, KEY_CONTEXT);
    statement.append(key.as_ref());
    statement.extend_from_array(&valid_until.to_be_bytes());
    let mut expected = [0; 64];
    expected[..32].copy_from_slice(&e.crypto().sha256(&statement).to_array());
    if proven.report_data != expected {
        return Err(EnclaveError::KeyNotProven);
    }

    let identity = proven.identity;
    let entry = DataKey::Guard(identity.clone(), key.clone());
    let store = e.storage().persistent();
    // Anyone can send an old proof again. It must not shorten a newer one.
    if store
        .get(&entry)
        .is_none_or(|known: u64| known < valid_until)
    {
        store.set(&entry, &valid_until);
        GuardProven {
            identity: identity.clone(),
            key: key.clone(),
            valid_until,
        }
        .publish(e);
    }
    store.extend_ttl(&entry, KEEP_LEDGERS, KEEP_LEDGERS);
    Ok(identity)
}

#[cfg(test)]
mod tests;
