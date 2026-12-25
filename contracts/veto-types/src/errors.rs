//! Contract error enums for OpenZeppelin `stellar-accounts v0.8.0` ABI parity
//! and Veto402 verifier, vault, and fleet factory operations.

use soroban_sdk::contracterror;

/// Exact OpenZeppelin `stellar-accounts v0.8.0` `SmartAccountError` codes (`3000..=3018`).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SmartAccountError {
    ContextRuleNotFound = 3000,
    UnvalidatedContext = 3002,
    ExternalVerificationFailed = 3003,
    NoSignersAndPolicies = 3004,
    PastValidUntil = 3005,
    SignerNotFound = 3006,
    DuplicateSigner = 3007,
    PolicyNotFound = 3008,
    DuplicatePolicy = 3009,
    TooManySigners = 3010,
    TooManyPolicies = 3011,
    MathOverflow = 3012,
    KeyDataTooLarge = 3013,
    ContextRuleIdsLengthMismatch = 3014,
    NameTooLong = 3015,
    UnauthorizedSigner = 3016,
    DelegatedSignerIsContextContract = 3017,
    SelfDelegatedSigner = 3018,
}

/// Exact OpenZeppelin `stellar-accounts v0.8.0` `WebAuthnError` codes (`3110..=3119`).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum WebAuthnError {
    SignaturePayloadInvalid = 3110,
    ClientDataTooLong = 3111,
    JsonParseError = 3112,
    TypeFieldInvalid = 3113,
    ChallengeInvalid = 3114,
    AuthDataFormatInvalid = 3115,
    PresentBitNotSet = 3116,
    VerifiedBitNotSet = 3117,
    BackupEligibilityAndStateNotSet = 3118,
    KeyDataInvalid = 3119,
}

/// Unified Veto402 error codes across `veto-mldsa-verifier`, `veto-vault`, and `veto-fleet-factory`.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VetoError {
    // OpenZeppelin SmartAccount-aligned codes (3000..=3018)
    ContextRuleNotFound = 3000,
    UnvalidatedContext = 3002,
    ExternalVerificationFailed = 3003,
    NoSignersAndPolicies = 3004,
    PastValidUntil = 3005,
    SignerNotFound = 3006,
    DuplicateSigner = 3007,
    PolicyNotFound = 3008,
    DuplicatePolicy = 3009,
    TooManySigners = 3010,
    TooManyPolicies = 3011,
    MathOverflow = 3012,
    KeyDataTooLarge = 3013,
    ContextRuleIdsLengthMismatch = 3014,
    NameTooLong = 3015,
    UnauthorizedSigner = 3016,
    DelegatedSignerIsContextContract = 3017,
    SelfDelegatedSigner = 3018,

    // Verifier framing & key errors (4001..=4006)
    InvalidKeyData = 4001,
    UnsupportedAlgorithm = 4002,
    AlgorithmMismatch = 4003,
    MalformedSignatureData = 4004,
    CommitmentMismatch = 4005,
    ContextTooLong = 4006,

    // Vault 3-Tier & CAP-84 / CAP-88 errors (4100..=4122)
    AlreadyInitialized = 4100,
    NotInitialized = 4101,
    QuantumLockdownActive = 4102,
    InvalidTierAuthority = 4103,
    InvalidDomainContext = 4104,
    MerchantNotAllowlisted = 4105,
    PerTxCapExceeded = 4106,
    DailyCapExceeded = 4107,
    VelocityCooldownActive = 4108,
    MissingRiskCoSignature = 4109,
    InvalidRiskCoSignature = 4110,
    EscalationNotFound = 4111,
    EscalationAlreadyResolved = 4112,
    EscalationExpired = 4113,
    PasskeyVerificationFailed = 4114,
    SubBudgetNotFound = 4115,
    SubBudgetInactive = 4116,
    SubBudgetCapExceeded = 4117,
    SubBudgetUnauthorizedAgent = 4118,
    InvalidAmount = 4119,
    InvalidPasskeyLength = 4120,
    InvalidSignerConfig = 4121,
    AssetNotAllowed = 4122,

    // Fleet Factory CAP-85 errors (4201..=4205)
    UnauthorizedFactoryAdmin = 4201,
    UnknownExecutableTag = 4202,
    InvalidWasmHash = 4203,
    FactoryAlreadyInitialized = 4204,
    FactoryNotInitialized = 4205,
}
