//! Native `soroban-sdk = "30.1.0"` ABI mirrors of OpenZeppelin `stellar-accounts v0.8.0`.
//!
//! Field names, variant order, trait method signatures, and XDR serialization match
//! `OpenZeppelin/stellar-contracts@v0.8.0` (`packages/accounts`) identically.

use soroban_sdk::{
    auth::Context, contractclient, contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env, FromVal,
    Map, String, Val, Vec,
};

/// Smart Account signer descriptor matching OZ `stellar-accounts v0.8.0`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Signer {
    /// Stellar native account or contract signer (`require_auth_for_args`).
    Delegated(Address),
    /// External verifier contract + key data (`<= 256` bytes).
    External(Address, Bytes),
}

/// Smart Account signature payload passed in `__check_auth` matching OZ `v0.8.0`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AuthPayload {
    pub signers: Map<Signer, Bytes>,
    pub context_rule_ids: Vec<u32>,
}

/// Preimage hashed by `sha256(to_xdr(e))` to produce the Smart Account auth digest.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AuthDigestPreimage {
    pub account: Address,
    pub signature_payload: BytesN<32>,
    pub context_rule_ids: Vec<u32>,
}

impl AuthDigestPreimage {
    /// Computes `sha256(self.to_xdr(e))` matching OZ `AuthDigestPreimage::digest`.
    pub fn digest(&self, e: &Env) -> BytesN<32> {
        e.crypto().sha256(&self.clone().to_xdr(e)).to_bytes()
    }
}

/// Context rule matcher matching OZ `stellar-accounts v0.8.0` (including CAP-85 `ExternalRef`).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContextRuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

/// Smart Account context rule descriptor matching OZ `stellar-accounts v0.8.0`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ContextRule {
    pub id: u32,
    pub context_type: ContextRuleType,
    pub name: String,
    pub signers: Vec<Signer>,
    pub signer_ids: Vec<u32>,
    pub policies: Vec<Address>,
    pub policy_ids: Vec<u32>,
    pub valid_until: Option<u32>,
}

/// WebAuthn (`secp256r1`) signature payload matching OZ `stellar-accounts v0.8.0`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct WebAuthnSigData {
    pub signature: BytesN<64>,
    pub authenticator_data: Bytes,
    pub client_data: Bytes,
}

/// External signature verifier trait matching OZ `stellar-accounts v0.8.0`.
pub trait Verifier {
    type KeyData: FromVal<Env, Val>;
    type SigData: FromVal<Env, Val>;

    fn verify(e: &Env, hash: Bytes, key_data: Self::KeyData, sig_data: Self::SigData) -> bool;
    fn canonicalize_key(e: &Env, key_data: Self::KeyData) -> Bytes;
    fn batch_canonicalize_key(e: &Env, key_data: Vec<Self::KeyData>) -> Vec<Bytes>;
}

/// Soroban cross-contract client interface for any OZ-compatible `Verifier` contract.
#[allow(unused)]
#[contractclient(name = "VerifierClient")]
trait VerifierClientInterface {
    fn verify(e: &Env, hash: Bytes, key_data: Val, sig_data: Val) -> bool;
    fn canonicalize_key(e: &Env, key_data: Val) -> Bytes;
    fn batch_canonicalize_key(e: &Env, key_data: Vec<Val>) -> Vec<Bytes>;
}

/// Smart Account authorization policy trait matching OZ `stellar-accounts v0.8.0`.
pub trait Policy {
    type AccountParams: FromVal<Env, Val>;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn install(
        e: &Env,
        install_params: Self::AccountParams,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address);
}

/// Soroban cross-contract client interface for any OZ-compatible `Policy` contract.
#[allow(unused)]
#[contractclient(name = "PolicyClient")]
trait PolicyClientInterface {
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    );

    fn install(e: &Env, install_params: Val, context_rule: ContextRule, smart_account: Address);

    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address);
}
