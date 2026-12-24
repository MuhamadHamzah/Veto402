//! Protocol, OpenZeppelin `stellar-accounts v0.8.0`, and Veto402 constants.

// -----------------------------------------------------------------------------
// OpenZeppelin `stellar-accounts v0.8.0` Smart Account & WebAuthn Constants
// -----------------------------------------------------------------------------

/// Approximate number of ledgers per 24-hour day (~5s per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Default instance/persistent TTL extension amount for Smart Accounts (30 days).
pub const SMART_ACCOUNT_EXTEND_AMOUNT: u32 = 30 * DAY_IN_LEDGERS;

/// Default TTL renewal threshold for Smart Accounts (29 days).
pub const SMART_ACCOUNT_TTL_THRESHOLD: u32 = SMART_ACCOUNT_EXTEND_AMOUNT - DAY_IN_LEDGERS;

/// Maximum policies attached to a single `ContextRule`.
pub const MAX_POLICIES: u32 = 5;

/// Maximum signers attached to a single `ContextRule`.
pub const MAX_SIGNERS: u32 = 15;

/// Maximum byte length of a `ContextRule` human-readable name.
pub const MAX_NAME_SIZE: u32 = 20;

/// Maximum byte length of an external `Signer::External` key payload in OZ v0.8.0.
/// Veto402 solves this 256-byte limit for 1,312–2,592-byte ML-DSA public keys via
/// 33-byte Hash-Committed keys (`alg_id || sha256(pk)`).
pub const MAX_EXTERNAL_KEY_SIZE: u32 = 256;

/// WebAuthn authenticator data "User Present" flag bit.
pub const AUTH_DATA_FLAGS_UP: u8 = 0x01;
/// WebAuthn authenticator data "User Verified" flag bit.
pub const AUTH_DATA_FLAGS_UV: u8 = 0x04;
/// WebAuthn authenticator data "Backup Eligibility" flag bit.
pub const AUTH_DATA_FLAGS_BE: u8 = 0x08;
/// WebAuthn authenticator data "Backup State" flag bit.
pub const AUTH_DATA_FLAGS_BS: u8 = 0x10;
/// WebAuthn maximum client data JSON byte length.
pub const CLIENT_DATA_MAX_LEN: u32 = 1024;
/// WebAuthn minimum authenticator data byte length.
pub const AUTHENTICATOR_DATA_MIN_LEN: u32 = 37;

// -----------------------------------------------------------------------------
// Veto402 CAP-87 ML-DSA Domain Contexts (all <= 255 bytes)
// -----------------------------------------------------------------------------

/// Tier 0 AI Risk Co-Signature domain separation context (ML-DSA-44).
pub const RISK_OK_CONTEXT: &[u8] = b"veto402:risk-ok:v1";

/// Tier 2 Quantum Root policy update domain separation context (ML-DSA-65/87).
pub const POLICY_UPDATE_CONTEXT: &[u8] = b"veto402:policy-update:v1";

/// Tier 2 Quantum Root irreversible kill-switch domain separation context (ML-DSA-65/87).
pub const KILLSWITCH_CONTEXT: &[u8] = b"veto402:killswitch:v1";

// -----------------------------------------------------------------------------
// Veto402 ML-DSA Algorithm IDs & FIPS 204 Parameter Lengths
// -----------------------------------------------------------------------------

/// ML-DSA-44 (NIST Security Category 2) algorithm identifier.
pub const ALG_ML_DSA_44: u8 = 0x01;
/// ML-DSA-65 (NIST Security Category 3) algorithm identifier.
pub const ALG_ML_DSA_65: u8 = 0x02;
/// ML-DSA-87 (NIST Security Category 5) algorithm identifier.
pub const ALG_ML_DSA_87: u8 = 0x03;

/// FIPS 204 ML-DSA-44 public key length in bytes.
pub const ML_DSA_44_PK_LEN: u32 = 1312;
/// FIPS 204 ML-DSA-44 signature length in bytes.
pub const ML_DSA_44_SIG_LEN: u32 = 2420;

/// FIPS 204 ML-DSA-65 public key length in bytes.
pub const ML_DSA_65_PK_LEN: u32 = 1952;
/// FIPS 204 ML-DSA-65 signature length in bytes.
pub const ML_DSA_65_SIG_LEN: u32 = 3309;

/// FIPS 204 ML-DSA-87 public key length in bytes.
pub const ML_DSA_87_PK_LEN: u32 = 2592;
/// FIPS 204 ML-DSA-87 signature length in bytes.
pub const ML_DSA_87_SIG_LEN: u32 = 4627;

/// FIPS 204 / Soroban CAP-87 maximum domain context length in bytes.
pub const ML_DSA_MAX_CONTEXT_LEN: u32 = 255;

/// Veto402 hash-committed ML-DSA key length (`1B alg_id || 32B sha256(pk)`).
pub const COMMITTED_KEY_LEN: u32 = 33;

/// Uncompressed SEC1 P-256 (`secp256r1`) Passkey public key length (`0x04 || x || y`).
pub const PASSKEY_PK_LEN: u32 = 65;

/// Rolling 24-hour spending window duration in seconds.
pub const DAY_SECONDS: u64 = 86_400;
