export const MLDSA_ALG_IDS = {
  ML_DSA_44: 0x01,
  ML_DSA_65: 0x02,
  ML_DSA_87: 0x03,
} as const;

export type MldsaAlgId = (typeof MLDSA_ALG_IDS)[keyof typeof MLDSA_ALG_IDS];
export type MldsaAlgName = 'ML-DSA-44' | 'ML-DSA-65' | 'ML-DSA-87';
export type MldsaAlgInput = MldsaAlgName | MldsaAlgId | number;

export interface MldsaAlgSpec {
  readonly name: MldsaAlgName;
  readonly algId: MldsaAlgId;
  readonly pkBytes: number;
  readonly sigBytes: number;
}

export const MLDSA_ALGS: Record<MldsaAlgId, MldsaAlgSpec> = {
  [MLDSA_ALG_IDS.ML_DSA_44]: {
    name: 'ML-DSA-44',
    algId: 0x01,
    pkBytes: 1312,
    sigBytes: 2420,
  },
  [MLDSA_ALG_IDS.ML_DSA_65]: {
    name: 'ML-DSA-65',
    algId: 0x02,
    pkBytes: 1952,
    sigBytes: 3309,
  },
  [MLDSA_ALG_IDS.ML_DSA_87]: {
    name: 'ML-DSA-87',
    algId: 0x03,
    pkBytes: 2592,
    sigBytes: 4627,
  },
};

export const OZ_ACCOUNT_LIMITS = {
  MAX_EXTERNAL_KEY_SIZE: 256,
  COMMITMENT_KEY_SIZE: 33,
  MAX_CONTEXT_LEN: 255,
  MAX_SIGNERS: 15,
  MAX_POLICIES: 5,
  MAX_NAME_SIZE: 20,
} as const;

export const DOMAIN_CONTEXTS = {
  RISK_OK: 'veto402:risk-ok:v1',
  POLICY_UPDATE: 'veto402:policy-update:v1',
  KILLSWITCH: 'veto402:killswitch:v1',
} as const;

export const STELLAR_IDENTIFIERS = {
  TESTNET_NETWORK: 'stellar:testnet',
  PUBNET_NETWORK: 'stellar:pubnet',
  TESTNET_USDC_SAC: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  PUBNET_USDC_SAC: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  XLM_TESTNET_SAC: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  XLM_PUBNET_SAC: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
  DEFAULT_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
  /** Public Testnet RPC servers used while the default one does not answer. */
  BACKUP_SOROBAN_RPC_URLS: [
    'https://soroban-rpc.testnet.stellar.gateway.fm',
    'https://rpc.ankr.com/stellar_testnet_soroban',
  ],
  DEFAULT_X402_MAX_FEE_STROOPS: 50_000,
  MLDSA_X402_MAX_FEE_STROOPS: 500_000,
} as const;

export const ONNX_CONSTRAINTS = {
  MAX_MODEL_BYTES: 25 * 1024 * 1024,
  MAX_LATENCY_MS: 20,
  LABELS: [
    'SAFE',
    'DIRECT_PROMPT_INJECTION',
    'INDIRECT_X402_INJECTION',
    'PAYLOAD_MISMATCH',
  ] as const,
} as const;

export type VetoGuardLabel = (typeof ONNX_CONSTRAINTS.LABELS)[number];
/**
 * Two more answers for a payment that is no attack. `OFF_PURPOSE`: the owner did not allow this purchase.
 * `UNSURE`: the AI cannot tell, so the owner has to decide.
 */
export type VetoGuardVerdict = VetoGuardLabel | 'OFF_PURPOSE' | 'UNSURE';

export const EXPECTED_CORS_HEADERS = {
  exposeHeaders: [
    'PAYMENT-REQUIRED',
    'PAYMENT-RESPONSE',
    'WWW-Authenticate',
    'Payment-Receipt',
  ] as const,
  allowHeaders: ['PAYMENT-SIGNATURE', 'Authorization', 'Content-Type'] as const,
};

export const VETO_ERROR_CODES = {
  // OpenZeppelin SmartAccount-aligned codes (3000..=3018)
  ContextRuleNotFound: 3000,
  UnvalidatedContext: 3002,
  ExternalVerificationFailed: 3003,
  NoSignersAndPolicies: 3004,
  PastValidUntil: 3005,
  SignerNotFound: 3006,
  DuplicateSigner: 3007,
  PolicyNotFound: 3008,
  DuplicatePolicy: 3009,
  TooManySigners: 3010,
  TooManyPolicies: 3011,
  MathOverflow: 3012,
  KeyDataTooLarge: 3013,
  ContextRuleIdsLengthMismatch: 3014,
  NameTooLong: 3015,
  UnauthorizedSigner: 3016,
  DelegatedSignerIsContextContract: 3017,
  SelfDelegatedSigner: 3018,

  // WebAuthn codes (3110..=3119)
  SignaturePayloadInvalid: 3110,
  ClientDataTooLong: 3111,
  JsonParseError: 3112,
  TypeFieldInvalid: 3113,
  ChallengeInvalid: 3114,
  AuthDataFormatInvalid: 3115,
  PresentBitNotSet: 3116,
  VerifiedBitNotSet: 3117,
  BackupEligibilityAndStateNotSet: 3118,
  KeyDataInvalid: 3119,

  // Verifier framing & key errors (4001..=4006)
  InvalidKeyData: 4001,
  UnsupportedAlgorithm: 4002,
  AlgorithmMismatch: 4003,
  MalformedSignatureData: 4004,
  CommitmentMismatch: 4005,
  ContextTooLong: 4006,

  // Vault 3-Tier & CAP-84 / CAP-88 errors (4100..=4122)
  AlreadyInitialized: 4100,
  NotInitialized: 4101,
  QuantumLockdownActive: 4102,
  InvalidTierAuthority: 4103,
  InvalidDomainContext: 4104,
  MerchantNotAllowlisted: 4105,
  PerTxCapExceeded: 4106,
  DailyCapExceeded: 4107,
  VelocityCooldownActive: 4108,
  MissingRiskCoSignature: 4109,
  InvalidRiskCoSignature: 4110,
  EscalationNotFound: 4111,
  EscalationAlreadyResolved: 4112,
  EscalationExpired: 4113,
  PasskeyVerificationFailed: 4114,
  SubBudgetNotFound: 4115,
  SubBudgetInactive: 4116,
  SubBudgetCapExceeded: 4117,
  SubBudgetUnauthorizedAgent: 4118,
  InvalidAmount: 4119,
  InvalidPasskeyLength: 4120,
  InvalidSignerConfig: 4121,
  AssetNotAllowed: 4122,

  // Proofs of a guard in an enclave (4130..=4137)
  MalformedProof: 4130,
  NotGenuine: 4131,
  DebugMachine: 4132,
  CertificateExpired: 4133,
  WrongLog: 4134,
  KeyNotProven: 4135,
  InvalidDate: 4136,
  InvalidIdentity: 4137,

  // Fleet Factory CAP-85 errors (4201..=4205)
  UnauthorizedFactoryAdmin: 4201,
  UnknownExecutableTag: 4202,
  InvalidWasmHash: 4203,
  FactoryAlreadyInitialized: 4204,
  FactoryNotInitialized: 4205,
} as const;
