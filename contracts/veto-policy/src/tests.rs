//! Every payment here goes through the unmodified OpenZeppelin accounts that Smart Account Kit
//! deploys, with real Ed25519 and ML-DSA-44 signatures.
extern crate alloc;

use alloc::vec::Vec as RustVec;
use core::cell::Cell;

use ed25519_dalek::{Signer as _, SigningKey};
use ml_dsa::{MlDsa44, SigningKey as MlSigningKey};
use sha2::{Digest as _, Sha256};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contractfile,
    testutils::{Address as _, EnvTestConfig, Events as _, Ledger as _},
    token, vec,
    xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ReadXdr as _, ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, ToXdr,
        WriteXdr as _,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal, Map, String, Symbol, TryFromVal as _, Val, Vec,
};
use veto_mldsa_verifier::VetoMldsaVerifier;
use veto_types::{
    encode_committed_key, encode_sig_data, AuthDigestPreimage, AuthPayload, ContextRule,
    ContextRuleType, Signer, VetoError, ALG_ML_DSA_44, DAY_SECONDS, RISK_OK_CONTEXT,
};

use crate::{PaymentLimits, VetoPolicy, VetoPolicyClient};

const ACCOUNT_0_7_WASM: &[u8] = contractfile!(
    file = "fixtures/oz_smart_account_0_7.wasm",
    sha256 = "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a"
);
const ACCOUNT_0_8_WASM: &[u8] = contractfile!(
    file = "fixtures/oz_smart_account_0_8.wasm",
    sha256 = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1"
);
const ED25519_VERIFIER_WASM: &[u8] = contractfile!(
    file = "fixtures/oz_ed25519_verifier.wasm",
    sha256 = "60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477"
);

/// The rule that the account creates for its owner. It allows everything.
const OWNER_RULE: u32 = 0;
const AGENT_RULE: u32 = 1;

/// Version of `stellar-accounts` that an account was built with.
#[derive(Clone, Copy, PartialEq)]
enum Version {
    V0_7,
    V0_8,
}

#[derive(Clone, Copy)]
enum Key {
    Owner,
    Agent,
    Guard,
    /// Belongs to nobody that the owner knows.
    Thief,
}

struct Wallet {
    env: Env,
    version: Version,
    account: Address,
    policy: Address,
    ed25519_verifier: Address,
    mldsa_verifier: Address,
    token: Address,
    merchant: Address,
    next_nonce: Cell<i64>,
}

impl Wallet {
    fn of_each_version() -> impl Iterator<Item = Self> {
        [Version::V0_7, Version::V0_8].into_iter().map(Self::new)
    }

    /// An account whose owner lets the agent spend one token under the AI guard and the policy.
    fn new(version: Version) -> Self {
        // In WSL, writing the snapshots to a Windows drive takes minutes.
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.ledger().set_sequence_number(10);
        env.ledger().set_timestamp(1_000_000);

        let mut wallet = Wallet {
            account: Address::generate(&env),
            policy: env.register(VetoPolicy, ()),
            ed25519_verifier: env.register(ED25519_VERIFIER_WASM, ()),
            mldsa_verifier: env.register(VetoMldsaVerifier, ()),
            token: env
                .register_stellar_asset_contract_v2(Address::generate(&env))
                .address(),
            merchant: Address::generate(&env),
            next_nonce: Cell::new(1),
            version,
            env,
        };
        let env = wallet.env.clone();
        let owner = vec![&env, wallet.signer(Key::Owner)];
        let wasm = match version {
            Version::V0_7 => ACCOUNT_0_7_WASM,
            Version::V0_8 => ACCOUNT_0_8_WASM,
        };
        wallet.account = env.register(wasm, (owner, Map::<Address, Val>::new(&env)));
        env.mock_all_auths();
        token::StellarAssetClient::new(&env, &wallet.token).mint(&wallet.account, &100_000);

        let limits = wallet.limits(1_000, 2_500);
        assert!(wallet.add_agent_rule(ContextRuleType::CallContract(wallet.token.clone()), limits));
        wallet
    }

    /// The owner lets the agent pay, as long as the AI guard signs too. One call does it all.
    fn add_agent_rule(&self, context_type: ContextRuleType, limits: PaymentLimits) -> bool {
        let env = &self.env;
        let args = (
            context_type,
            String::from_str(env, "agent + AI guard"),
            None::<u32>,
            vec![env, self.signer(Key::Agent), self.signer(Key::Guard)],
            Map::from_array(env, [(self.policy.clone(), limits)]),
        );
        let args = args.into_val(env);
        self.call(
            &self.account,
            "add_context_rule",
            args,
            OWNER_RULE,
            &[Key::Owner],
        )
    }

    fn limits(&self, per_tx_cap: i128, daily_cap: i128) -> PaymentLimits {
        PaymentLimits {
            allowlist: Some(vec![&self.env, self.merchant.clone()]),
            per_tx_cap,
            daily_cap,
            purpose: Some(String::from_str(&self.env, "Weather data for Jakarta")),
        }
    }

    fn policy(&self) -> VetoPolicyClient<'_> {
        VetoPolicyClient::new(&self.env, &self.policy)
    }

    fn secret(key: Key) -> [u8; 32] {
        [key as u8 + 1; 32]
    }

    fn signer(&self, key: Key) -> Signer {
        let secret = Self::secret(key);
        match key {
            Key::Guard => {
                let key = MlSigningKey::<MlDsa44>::from_seed(&secret.into());
                let pk = key.expanded_key().verifying_key().encode();
                let pk = Bytes::from_slice(&self.env, pk.as_slice());
                let commitment = encode_committed_key(&self.env, ALG_ML_DSA_44, &pk).unwrap();
                Signer::External(self.mldsa_verifier.clone(), commitment)
            }
            Key::Owner | Key::Agent | Key::Thief => {
                let pk = SigningKey::from_bytes(&secret).verifying_key().to_bytes();
                Signer::External(
                    self.ed25519_verifier.clone(),
                    Bytes::from_array(&self.env, &pk),
                )
            }
        }
    }

    fn signature(&self, key: Key, digest: &[u8]) -> Bytes {
        let secret = Self::secret(key);
        match key {
            Key::Guard => {
                let key = MlSigningKey::<MlDsa44>::from_seed(&secret.into());
                let key = key.expanded_key();
                let signature = key.sign_deterministic(digest, RISK_OK_CONTEXT).unwrap();
                encode_sig_data(
                    &self.env,
                    ALG_ML_DSA_44,
                    &Bytes::from_slice(&self.env, key.verifying_key().encode().as_slice()),
                    &Bytes::from_slice(&self.env, signature.encode().as_slice()),
                    &Bytes::from_slice(&self.env, RISK_OK_CONTEXT),
                )
                .unwrap()
            }
            Key::Owner | Key::Agent | Key::Thief => {
                let signature = SigningKey::from_bytes(&secret).sign(digest);
                Bytes::from_array(&self.env, &signature.to_bytes())
            }
        }
    }

    /// Calls `contract` with the account's authorization under `rule`, signed by `keys`.
    fn call(
        &self,
        contract: &Address,
        function: &str,
        args: Vec<Val>,
        rule: u32,
        keys: &[Key],
    ) -> bool {
        let env = &self.env;
        let xdr_args: RustVec<ScVal> = args
            .iter()
            .map(|arg| ScVal::try_from_val(env, &arg).unwrap())
            .collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: ScAddress::from(contract),
                function_name: function.try_into().unwrap(),
                args: xdr_args.try_into().unwrap(),
            }),
            sub_invocations: Default::default(),
        };
        let nonce = self.next_nonce.replace(self.next_nonce.get() + 1);
        let expiration = env.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: Hash(env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: invocation.clone(),
        });

        let context_rule_ids = vec![env, rule];
        let payload = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
        let signed = match self.version {
            Version::V0_7 => {
                let mut signed = Bytes::from_array(env, &payload);
                signed.append(&context_rule_ids.clone().to_xdr(env));
                signed
            }
            Version::V0_8 => AuthDigestPreimage {
                account: self.account.clone(),
                signature_payload: BytesN::from_array(env, &payload),
                context_rule_ids: context_rule_ids.clone(),
            }
            .to_xdr(env),
        };
        let digest = env.crypto().sha256(&signed).to_array();

        let mut signers = Map::new(env);
        for key in keys {
            signers.set(self.signer(*key), self.signature(*key, &digest));
        }
        let payload = AuthPayload {
            signers,
            context_rule_ids,
        };
        let payload: RustVec<u8> = payload.to_xdr(env).iter().collect();
        env.set_auths(&[SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: ScAddress::from(&self.account),
                nonce,
                signature_expiration_ledger: expiration,
                signature: ScVal::from_xdr(payload, Limits::none()).unwrap(),
            }),
            root_invocation: invocation,
        }]);
        env.try_invoke_contract::<Val, Error>(contract, &Symbol::new(env, function), args)
            .is_ok()
    }

    fn transfer_args(&self, to: &Address, amount: i128) -> Vec<Val> {
        (self.account.clone(), to.clone(), amount).into_val(&self.env)
    }

    fn pay(&self, to: &Address, amount: i128, keys: &[Key]) -> bool {
        let args = self.transfer_args(to, amount);
        self.call(&self.token, "transfer", args, AGENT_RULE, keys)
    }

    fn balance(&self, holder: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(holder)
    }

    fn purpose(&self) -> Option<String> {
        let rule = self.policy().get_rule(&self.account, &AGENT_RULE);
        rule.unwrap().limits.purpose
    }

    fn window_spent(&self) -> i128 {
        self.policy()
            .get_rule(&self.account, &AGENT_RULE)
            .unwrap()
            .window_spent
    }

    fn agent_rule(&self) -> ContextRule {
        self.env.invoke_contract(
            &self.account,
            &Symbol::new(&self.env, "get_context_rule"),
            vec![&self.env, AGENT_RULE.into_val(&self.env)],
        )
    }

    /// Asks the policy without the account. Anybody can, and can claim any signers.
    fn enforce(
        &self,
        contract: &Address,
        function: &str,
        args: Vec<Val>,
        keys: &[Key],
    ) -> Result<(), Error> {
        let env = &self.env;
        let mut signers = Vec::new(env);
        for key in keys {
            signers.push_back(self.signer(*key));
        }
        let context = Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(env, function),
            args,
        });
        self.policy()
            .try_enforce(&context, &signers, &self.agent_rule(), &self.account)
            .map(|done| done.unwrap())
            .map_err(|refused| refused.unwrap())
    }

    /// The policy's own reason for refusing a call. The account hides it from the caller.
    fn refusal(
        &self,
        contract: &Address,
        function: &str,
        args: Vec<Val>,
        keys: &[Key],
    ) -> VetoError {
        self.env.mock_all_auths();
        let refused = self.enforce(contract, function, args, keys).unwrap_err();
        self.env.set_auths(&[]);
        VetoError::try_from(refused).unwrap()
    }
}

const BOTH: &[Key] = &[Key::Agent, Key::Guard];

#[test]
fn an_openzeppelin_account_pays_an_allowed_merchant() {
    for wallet in Wallet::of_each_version() {
        assert!(wallet.pay(&wallet.merchant, 600, BOTH));

        // The x402 facilitator on Stellar refuses a payment that emits any other contract event.
        let events = wallet.env.events().all();
        assert_eq!(events.events().len(), 1);
        assert_eq!(events.filter_by_contract(&wallet.token).events().len(), 1);

        assert_eq!(wallet.balance(&wallet.merchant), 600);
        assert_eq!(wallet.window_spent(), 600);
    }
}

#[test]
fn a_fooled_agent_cannot_change_what_it_may_buy() {
    for wallet in Wallet::of_each_version() {
        let mut limits = wallet.limits(1_000, 2_500);
        limits.purpose = Some(String::from_str(&wallet.env, "Anything"));
        let args: Vec<Val> = (wallet.account.clone(), AGENT_RULE, limits).into_val(&wallet.env);
        for rule in [AGENT_RULE, OWNER_RULE] {
            assert!(!wallet.call(&wallet.policy, "set_limits", args.clone(), rule, BOTH));
        }
        let owners = String::from_str(&wallet.env, "Weather data for Jakarta");
        assert_eq!(wallet.purpose(), Some(owners));
    }
}

#[test]
fn the_guard_cannot_be_left_out() {
    for wallet in Wallet::of_each_version() {
        assert!(!wallet.pay(&wallet.merchant, 100, &[Key::Agent]));
        assert!(!wallet.pay(&wallet.merchant, 100, &[Key::Guard]));
        assert_eq!(wallet.balance(&wallet.merchant), 0);

        let args = wallet.transfer_args(&wallet.merchant, 100);
        assert_eq!(
            wallet.refusal(&wallet.token, "transfer", args, &[Key::Agent]),
            VetoError::MissingRiskCoSignature
        );
    }
}

#[test]
fn nobody_else_can_sign_in_place_of_the_guard() {
    for wallet in Wallet::of_each_version() {
        // Both signatures are right, but the rule does not name the second signer.
        for stranger in [Key::Thief, Key::Owner] {
            assert!(!wallet.pay(&wallet.merchant, 100, &[Key::Agent, stranger]));
        }
        assert_eq!(wallet.balance(&wallet.merchant), 0);
    }
}

#[test]
fn a_fooled_guard_does_not_help_a_thief() {
    for wallet in Wallet::of_each_version() {
        let thief = Address::generate(&wallet.env);
        assert!(!wallet.pay(&thief, 100, BOTH));
        assert!(!wallet.pay(&wallet.merchant, 1_001, BOTH));
        assert_eq!(wallet.balance(&wallet.account), 100_000);

        let refusal = |function, args| wallet.refusal(&wallet.token, function, args, BOTH);
        let transfer = |to: &Address, amount| refusal("transfer", wallet.transfer_args(to, amount));
        assert_eq!(transfer(&thief, 100), VetoError::MerchantNotAllowlisted);
        assert_eq!(
            transfer(&wallet.merchant, 1_001),
            VetoError::PerTxCapExceeded
        );
        assert_eq!(transfer(&wallet.merchant, 0), VetoError::InvalidAmount);
        assert_eq!(transfer(&wallet.merchant, -1), VetoError::InvalidAmount);
        // An approval would let the merchant take money later, outside these limits.
        assert_eq!(
            refusal("approve", wallet.transfer_args(&wallet.merchant, 100)),
            VetoError::UnvalidatedContext
        );
    }
}

#[test]
fn the_daily_cap_starts_again_after_24_hours() {
    for wallet in Wallet::of_each_version() {
        assert!(wallet.pay(&wallet.merchant, 1_000, BOTH));
        assert!(wallet.pay(&wallet.merchant, 1_000, BOTH));
        assert!(!wallet.pay(&wallet.merchant, 501, BOTH));
        let args = wallet.transfer_args(&wallet.merchant, 501);
        assert_eq!(
            wallet.refusal(&wallet.token, "transfer", args, BOTH),
            VetoError::DailyCapExceeded
        );
        assert!(wallet.pay(&wallet.merchant, 500, BOTH));

        let ledger = wallet.env.ledger();
        ledger.set_timestamp(ledger.timestamp() + DAY_SECONDS - 1);
        assert!(!wallet.pay(&wallet.merchant, 1, BOTH));
        ledger.set_timestamp(ledger.timestamp() + 1);
        assert!(wallet.pay(&wallet.merchant, 1_000, BOTH));
        assert_eq!(wallet.window_spent(), 1_000);
    }
}

#[test]
fn only_the_owner_changes_the_limits() {
    for wallet in Wallet::of_each_version() {
        assert!(wallet.pay(&wallet.merchant, 1_000, BOTH));

        let mut limits = wallet.limits(2_000, 2_500);
        limits.allowlist = None;
        limits.purpose = None;
        let args: Vec<Val> = (wallet.account.clone(), AGENT_RULE, limits).into_val(&wallet.env);
        for keys in [BOTH, &[Key::Agent, Key::Guard, Key::Owner]] {
            assert!(!wallet.call(&wallet.policy, "set_limits", args.clone(), AGENT_RULE, keys));
        }
        assert!(!wallet.call(&wallet.policy, "set_limits", args.clone(), OWNER_RULE, BOTH));
        assert!(wallet.call(
            &wallet.policy,
            "set_limits",
            args,
            OWNER_RULE,
            &[Key::Owner]
        ));

        // Any merchant may be paid now, and what was already spent today still counts.
        assert_eq!(wallet.window_spent(), 1_000);
        assert_eq!(wallet.purpose(), None);
        let shop = Address::generate(&wallet.env);
        assert!(!wallet.pay(&shop, 1_501, BOTH));
        assert!(wallet.pay(&shop, 1_500, BOTH));
    }
}

#[test]
fn rejects_limits_that_make_no_sense() {
    for wallet in Wallet::of_each_version() {
        let token_rule = || ContextRuleType::CallContract(wallet.token.clone());
        assert!(wallet.add_agent_rule(token_rule(), wallet.limits(1, 1)));
        assert!(!wallet.add_agent_rule(token_rule(), wallet.limits(0, 1)));
        assert!(!wallet.add_agent_rule(token_rule(), wallet.limits(2, 1)));
        // Amounts of different tokens cannot share one cap.
        assert!(!wallet.add_agent_rule(ContextRuleType::Default, wallet.limits(1, 1)));
    }
}

#[test]
fn removing_the_rule_removes_its_limits_and_stops_payments() {
    for wallet in Wallet::of_each_version() {
        let args = vec![&wallet.env, AGENT_RULE.into_val(&wallet.env)];
        assert!(wallet.call(
            &wallet.account,
            "remove_context_rule",
            args,
            OWNER_RULE,
            &[Key::Owner]
        ));
        assert_eq!(wallet.policy().get_rule(&wallet.account, &AGENT_RULE), None);
        assert!(!wallet.pay(&wallet.merchant, 100, BOTH));
    }
}

#[test]
fn a_stranger_cannot_use_up_or_change_another_accounts_limits() {
    for wallet in Wallet::of_each_version() {
        let policy = wallet.policy();
        wallet.env.set_auths(&[]);
        let limits = wallet.limits(1, 1);
        assert!(policy
            .try_set_limits(&wallet.account, &AGENT_RULE, &limits)
            .is_err());
        assert!(policy
            .try_uninstall(&wallet.agent_rule(), &wallet.account)
            .is_err());

        let args = wallet.transfer_args(&wallet.merchant, 1_000);
        let use_up = || wallet.enforce(&wallet.token, "transfer", args.clone(), BOTH);
        assert!(use_up().is_err());
        assert_eq!(wallet.window_spent(), 0);
        // Only the permission of the account was missing.
        wallet.env.mock_all_auths();
        assert_eq!(use_up(), Ok(()));
        assert_eq!(wallet.window_spent(), 1_000);
    }
}
