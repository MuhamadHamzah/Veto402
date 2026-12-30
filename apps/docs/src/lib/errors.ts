/** Every code that a payment, a vault or a factory can answer with. A test compares them with the SDK. */
export interface ErrorCode {
  code: number;
  name: string;
  means: string;
  /** What to do about it, if there is something. */
  fix?: string;
}

export interface ErrorGroup {
  /** The place on the page, as `rehype-slug` would name it. */
  id: string;
  title: string;
  about: string;
  codes: ErrorCode[];
}

const e = (code: number, name: string, means: string, fix?: string): ErrorCode => ({ code, name, means, fix });

export const ERROR_GROUPS: ErrorGroup[] = [
  {
    id: 'payments',
    title: 'Payments',
    about: 'What an agent runs into. The first six come from wallets and vaults, the last two only from vaults.',
    codes: [
      e(4105, 'MerchantNotAllowlisted', 'The money would go to an address that the owner did not approve.', 'Open the link in the answer of the agent, check the address and approve it.'),
      e(4106, 'PerTxCapExceeded', 'The price is above the limit for one payment.', 'Raise the limit, or let the agent look for a cheaper offer.'),
      e(4107, 'DailyCapExceeded', 'With this payment the agent would spend more than its limit for 24 hours.', 'Wait until the window ends, or raise the limit. What was spent still counts.'),
      e(4109, 'MissingRiskCoSignature', 'The signature of the AI guard is missing. Either the guard refused, or somebody uses the key of the agent without it.', 'If the purchase was right, change the sentence. If you do not know the payment, take the permission of the agent back.'),
      e(4119, 'InvalidAmount', 'An amount is zero or negative, or a limit per day is below the limit per payment.', 'Correct the amounts. They are in the smallest unit: 1 XLM or 1 USDC is 10000000.'),
      e(4101, 'NotInitialized', 'The policy has no limits for this rule of the wallet, or the vault was never set up.', 'Add the rule with guardRule(), which also sets the limits.'),
      e(4122, 'AssetNotAllowed', 'The owner of the vault has set no limit for this asset. Without one, only XLM can be spent.', 'Set a limit for the asset on the owner page.'),
      e(4108, 'VelocityCooldownActive', 'The last payment of the vault was too short ago.', 'Try again after a few seconds.'),
    ],
  },
  {
    id: 'the-rule-in-the-wallet',
    title: 'The rule in the wallet',
    about: 'Answers of the OpenZeppelin account itself.',
    codes: [
      e(3000, 'ContextRuleNotFound', 'The wallet has no rule with this number.', 'The owner may have removed it. Ask them to add the agent again.'),
      e(3002, 'UnvalidatedContext', 'The call is not a plain transfer from this wallet, or no rule covers it. An agent may only call transfer on the asset of its rule.'),
      e(3003, 'ExternalVerificationFailed', 'A signature is wrong, for example because it belongs to the other network.'),
      e(3004, 'NoSignersAndPolicies', 'A rule needs at least one signer or one policy.'),
      e(3005, 'PastValidUntil', 'The rule has expired, or would have expired when it was added.', 'Add a new rule with a later date.'),
      e(3006, 'SignerNotFound', 'The rule has no such signer.'),
      e(3007, 'DuplicateSigner', 'The signer is in the rule already.'),
      e(3008, 'PolicyNotFound', 'The rule has no such policy.'),
      e(3009, 'DuplicatePolicy', 'The policy is in the rule already.'),
      e(3010, 'TooManySigners', 'A rule can have up to 15 signers.'),
      e(3011, 'TooManyPolicies', 'A rule can have up to 5 policies.'),
      e(3012, 'MathOverflow', 'A sum is too large for the contract.'),
      e(3013, 'KeyDataTooLarge', 'A public key may have up to 256 bytes. This is why the guard is stored as a hash of 33 bytes.'),
      e(3014, 'ContextRuleIdsLengthMismatch', 'The signatures do not name exactly one rule for each call.'),
      e(3015, 'NameTooLong', 'The name of a rule can have up to 20 characters.'),
      e(3016, 'UnauthorizedSigner', 'Somebody signed who is not a signer of this rule or vault.'),
      e(3017, 'DelegatedSignerIsContextContract', 'A rule cannot have the contract that it covers as a signer.'),
      e(3018, 'SelfDelegatedSigner', 'An account cannot sign for itself.'),
    ],
  },
  {
    id: 'passkeys',
    title: 'Passkeys',
    about: 'Answers of the OpenZeppelin contract that checks the passkey of the owner.',
    codes: [
      e(3110, 'SignaturePayloadInvalid', 'What the passkey should have signed does not have 32 bytes.'),
      e(3111, 'ClientDataTooLong', 'The browser sent more data than the contract reads.'),
      e(3112, 'JsonParseError', 'The data from the browser is not valid JSON.'),
      e(3113, 'TypeFieldInvalid', 'The passkey answered another kind of request, such as the one for a new passkey.'),
      e(3114, 'ChallengeInvalid', 'The passkey signed something else than this change.', 'Start again on the wallet page and confirm once more.'),
      e(3115, 'AuthDataFormatInvalid', 'The data from the device is too short.'),
      e(3116, 'PresentBitNotSet', 'The device did not notice that somebody is there.'),
      e(3117, 'VerifiedBitNotSet', 'The device did not check a fingerprint, a face or a PIN.', 'Set up a screen lock on the device, then try again.'),
      e(3118, 'BackupEligibilityAndStateNotSet', 'The device says that the passkey has a backup, and also that it cannot have one.'),
      e(3119, 'KeyDataInvalid', 'The public key of the passkey is not a valid one.'),
    ],
  },
  {
    id: 'vaults',
    title: 'Vaults',
    about: 'Approvals, budgets, the owner key and the kill switch.',
    codes: [
      e(4100, 'AlreadyInitialized', 'The vault is set up already. The policy answers this for a rule that has limits.', 'Use set_limits to change them.'),
      e(4102, 'QuantumLockdownActive', 'The owner has used the kill switch. Nothing can be paid from this vault any more.', 'Open a new vault.'),
      e(4103, 'InvalidTierAuthority', 'The key is not the one that may do this, for example not the owner key of the vault.'),
      e(4104, 'InvalidDomainContext', 'A post-quantum signature was made for another purpose. One for a payment cannot change a policy.'),
      e(4110, 'InvalidRiskCoSignature', 'The signature of the guard is there, but it is wrong or covers another payment.'),
      e(4111, 'EscalationNotFound', 'There is no request with this number.'),
      e(4112, 'EscalationAlreadyResolved', 'The request has been approved or cancelled already.'),
      e(4113, 'EscalationExpired', 'Nobody approved the request in time.', 'Let the agent ask again.'),
      e(4114, 'PasskeyVerificationFailed', 'The passkey signature is wrong, or the person was not verified.'),
      e(4115, 'SubBudgetNotFound', 'The W… address does not belong to a budget of this vault.'),
      e(4116, 'SubBudgetInactive', 'The owner has switched this budget off.'),
      e(4117, 'SubBudgetCapExceeded', 'The budget has less than this left, or the money is reserved for another budget.'),
      e(4118, 'SubBudgetUnauthorizedAgent', 'The budget belongs to another agent.'),
      e(4120, 'InvalidPasskeyLength', 'A passkey has 65 bytes, uncompressed.'),
      e(4121, 'InvalidSignerConfig', 'The keys do not fit together, for example two roles with the same key.'),
    ],
  },
  {
    id: 'post-quantum-signatures',
    title: 'Post-quantum signatures',
    about: 'Answers of the contract that checks ML-DSA signatures.',
    codes: [
      e(4001, 'InvalidKeyData', 'A public key is not 33 bytes: one for the algorithm and the SHA-256 of the full key.'),
      e(4002, 'UnsupportedAlgorithm', 'The first byte is not 01, 02 or 03, for ML-DSA-44, -65 and -87.'),
      e(4003, 'AlgorithmMismatch', 'The key and the signature are of different kinds.'),
      e(4004, 'MalformedSignatureData', 'The key, the signature and the context are not framed as the verifier expects.'),
      e(4005, 'CommitmentMismatch', 'The full public key does not have the hash that the wallet stores.'),
      e(4006, 'ContextTooLong', 'The context of a signature can have up to 255 bytes.'),
    ],
  },
  {
    id: 'a-guard-in-an-enclave',
    title: 'A guard in an enclave',
    about: 'Answers of the contract that checks Intel’s proof. A proof with a wrong signature gives Error(Crypto, InvalidInput) instead.',
    codes: [
      e(4130, 'MalformedProof', 'This is not a proof of an Intel TDX machine (a quote of version 4), or a part is missing.'),
      e(4131, 'NotGenuine', 'The proof does not come from software that Intel released for this.'),
      e(4132, 'DebugMachine', 'The machine runs in debug mode, so its operator could look into it.'),
      e(4133, 'CertificateExpired', 'A certificate of the chip has expired.'),
      e(4134, 'WrongLog', 'The machine recorded something else about its program than this log says.'),
      e(4135, 'KeyNotProven', 'The proof is about another key or another date.', 'Send the key and the date that the guard shows with its proof.'),
      e(4136, 'InvalidDate', 'The date has passed, or is more than 30 days away.', 'Ask the guard for a new proof.'),
      e(4137, 'InvalidIdentity', 'The identity of a guard in an enclave has 32 bytes.'),
    ],
  },
  {
    id: 'the-factory-of-the-vaults',
    title: 'The factory of the vaults',
    about: 'The factory that this SDK uses has no admin any more, so nobody can upgrade its vaults.',
    codes: [
      e(4201, 'UnauthorizedFactoryAdmin', 'Only the admin of the factory can do this.'),
      e(4202, 'UnknownExecutableTag', 'The factory has no contract with this name.'),
      e(4203, 'InvalidWasmHash', 'The code for an upgrade has no valid hash.'),
      e(4204, 'FactoryAlreadyInitialized', 'The factory is set up already.'),
      e(4205, 'FactoryNotInitialized', 'The factory was never set up.'),
    ],
  },
];
