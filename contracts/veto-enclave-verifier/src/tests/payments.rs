//! Payments from the unmodified OpenZeppelin accounts that Smart Account Kit deploys, under the
//! unchanged `veto-policy`. The owner names the guard's program and never sees its key.
extern crate std;

use std::{cell::Cell, vec::Vec as StdVec};

use ed25519_dalek::{Signer as _, SigningKey};
use soroban_sdk::{
    contractfile,
    testutils::{Address as _, Events as _, Ledger as _},
    token, vec,
    xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ReadXdr as _, ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, ToXdr as _,
        WriteXdr as _,
    },
    Address, Bytes, BytesN, Env, Error, IntoVal as _, Map, String, Symbol, TryFromVal as _, Val,
    Vec,
};
use veto_policy::{PaymentLimits, VetoPolicy};
use veto_types::{AuthDigestPreimage, AuthPayload, ContextRuleType, Signer, RISK_OK_CONTEXT};

use super::{guard_public_key, guard_signature, sha256, Guard, GUARD_SEED, NOW};

const ACCOUNT_0_7_WASM: &[u8] = contractfile!(
    file = "../veto-policy/fixtures/oz_smart_account_0_7.wasm",
    sha256 = "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a"
);
const ACCOUNT_0_8_WASM: &[u8] = contractfile!(
    file = "../veto-policy/fixtures/oz_smart_account_0_8.wasm",
    sha256 = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1"
);
const ED25519_VERIFIER_WASM: &[u8] = contractfile!(
    file = "../veto-policy/fixtures/oz_ed25519_verifier.wasm",
    sha256 = "60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477"
);

/// The rule that the account creates for its owner, and the one that the owner adds.
const OWNER_RULE: u32 = 0;
const AGENT_RULE: u32 = 1;
const OWNER_SEED: [u8; 32] = [1; 32];
const AGENT_SEED: [u8; 32] = [2; 32];
const DAY: u64 = 86_400;

/// Version of `stellar-accounts` that an account was built with.
#[derive(Clone, Copy, PartialEq)]
enum Version {
    V0_7,
    V0_8,
}

/// Signs a digest for one signer of a rule.
type Sign<'a> = &'a dyn Fn(&[u8; 32]) -> (Signer, Bytes);

struct Wallet {
    env: Env,
    version: Version,
    guard: Guard,
    /// Known to everybody who builds the program, long before it starts.
    identity: Bytes,
    account: Address,
    ed25519_verifier: Address,
    token: Address,
    merchant: Address,
    next_nonce: Cell<i64>,
}

impl Wallet {
    fn of_each_version() -> impl Iterator<Item = Self> {
        [Version::V0_7, Version::V0_8].into_iter().map(Self::new)
    }

    /// An account whose owner lets the agent spend one token under the limits of the policy, if
    /// the guard's program agrees.
    fn new(version: Version) -> Self {
        let guard = Guard::new();
        let env = guard.env.clone();
        let identity = guard.machine.check(&env).unwrap().identity.into();
        let policy = env.register(VetoPolicy, ());
        let mut wallet = Wallet {
            version,
            guard,
            identity,
            account: Address::generate(&env),
            ed25519_verifier: env.register(ED25519_VERIFIER_WASM, ()),
            token: env
                .register_stellar_asset_contract_v2(Address::generate(&env))
                .address(),
            merchant: Address::generate(&env),
            next_nonce: Cell::new(1),
            env: env.clone(),
        };
        let wasm = match version {
            Version::V0_7 => ACCOUNT_0_7_WASM,
            Version::V0_8 => ACCOUNT_0_8_WASM,
        };
        let owner = vec![&env, wallet.key_signer(OWNER_SEED)];
        wallet.account = env.register(wasm, (owner, Map::<Address, Val>::new(&env)));
        env.mock_all_auths();
        token::StellarAssetClient::new(&env, &wallet.token).mint(&wallet.account, &100_000);

        let limits = PaymentLimits {
            allowlist: Some(vec![&env, wallet.merchant.clone()]),
            per_tx_cap: 1_000,
            daily_cap: 2_500,
            purpose: Some(String::from_str(&env, "Weather data for Jakarta")),
        };
        let args = (
            ContextRuleType::CallContract(wallet.token.clone()),
            String::from_str(&env, "agent + enclave"),
            None::<u32>,
            vec![&env, wallet.key_signer(AGENT_SEED), wallet.guard_signer()],
            Map::from_array(&env, [(policy, limits)]),
        );
        let args = args.into_val(&env);
        let owner = |digest: &[u8; 32]| wallet.key_signature(OWNER_SEED, digest);
        assert!(wallet.call(
            &wallet.account,
            "add_context_rule",
            args,
            OWNER_RULE,
            &[&owner]
        ));
        wallet
    }

    fn key_signer(&self, seed: [u8; 32]) -> Signer {
        let pk = SigningKey::from_bytes(&seed).verifying_key().to_bytes();
        let pk = Bytes::from_array(&self.env, &pk);
        Signer::External(self.ed25519_verifier.clone(), pk)
    }

    fn key_signature(&self, seed: [u8; 32], digest: &[u8; 32]) -> (Signer, Bytes) {
        let signature = SigningKey::from_bytes(&seed).sign(digest).to_bytes();
        (
            self.key_signer(seed),
            Bytes::from_array(&self.env, &signature),
        )
    }

    fn guard_signer(&self) -> Signer {
        Signer::External(self.guard.verifier.clone(), self.identity.clone())
    }

    /// Calls `contract` with the account's authorization under `rule`.
    fn call(
        &self,
        contract: &Address,
        function: &str,
        args: Vec<Val>,
        rule: u32,
        signers: &[Sign],
    ) -> bool {
        let env = &self.env;
        let xdr_args: StdVec<ScVal> = args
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
        let payload = sha256(env, &preimage.to_xdr(Limits::none()).unwrap());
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

        let mut signatures = Map::new(env);
        for sign in signers {
            let (signer, signature) = sign(&digest);
            signatures.set(signer, signature);
        }
        let payload = AuthPayload {
            signers: signatures,
            context_rule_ids,
        };
        let payload: StdVec<u8> = payload.to_xdr(env).iter().collect();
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

    /// The agent pays. `guard_seed` is the key behind the signature that it shows as the guard's.
    fn pay(&self, amount: i128, guard_seed: Option<[u8; 32]>) -> bool {
        let to = self.merchant.clone();
        let args = (self.account.clone(), to, amount).into_val(&self.env);
        let agent = |digest: &[u8; 32]| self.key_signature(AGENT_SEED, digest);
        let guard = |digest: &[u8; 32]| {
            let signature =
                guard_signature(&self.env, guard_seed.unwrap(), digest, RISK_OK_CONTEXT);
            (self.guard_signer(), signature)
        };
        let signers: &[Sign] = match guard_seed {
            Some(_) => &[&agent, &guard],
            None => &[&agent],
        };
        self.call(&self.token, "transfer", args, AGENT_RULE, signers)
    }

    fn paid(&self) -> i128 {
        token::Client::new(&self.env, &self.token).balance(&self.merchant)
    }
}

#[test]
fn an_account_pays_when_the_proven_program_agrees() {
    for mut wallet in Wallet::of_each_version() {
        // The owner has added the rule, but no machine has shown that it runs the program yet.
        assert!(!wallet.pay(600, Some(GUARD_SEED)));
        wallet.guard.prove(NOW + DAY).unwrap();
        assert!(wallet.pay(600, Some(GUARD_SEED)));
        // Only the transfer itself, or x402 facilitators would refuse the payment.
        assert_eq!(wallet.env.events().all().events().len(), 1);
        assert_eq!(wallet.paid(), 600);

        assert!(!wallet.pay(600, None));
        assert!(!wallet.pay(1_001, Some(GUARD_SEED)));
        assert_eq!(wallet.paid(), 600);
    }
}

#[test]
fn a_thief_with_a_guard_of_their_own_gets_nothing() {
    for mut wallet in Wallet::of_each_version() {
        wallet.guard.prove(NOW + DAY).unwrap();
        // They have the agent's key and a key of their own, in a genuine machine with a changed
        // program. Its proof is valid, but for another identity.
        let theirs = [66; 32];
        assert!(!wallet.pay(600, Some(theirs)));
        let mut machine = super::Forgery::new();
        let mut log = machine.log.clone();
        log[2] = super::event("compose-hash", &[66; 32]);
        machine.record(log);
        let key = sha256(&wallet.env, &guard_public_key(theirs));
        machine.say(&wallet.env, &key, NOW + DAY);
        let verifier = &wallet.guard.verifier;
        let identity = machine.attest(&wallet.env, verifier, &key, NOW + DAY);
        assert_ne!(Bytes::from(identity.unwrap()), wallet.identity);
        assert!(!wallet.pay(600, Some(theirs)));
        assert_eq!(wallet.paid(), 0);
        assert!(wallet.pay(600, Some(GUARD_SEED)));
    }
}

#[test]
fn a_restarted_guard_gets_a_new_key_without_the_owner() {
    for mut wallet in Wallet::of_each_version() {
        wallet.guard.prove(NOW + DAY).unwrap();
        assert!(wallet.pay(500, Some(GUARD_SEED)));
        wallet.env.ledger().set_timestamp(NOW + DAY + 1);
        assert!(!wallet.pay(500, Some(GUARD_SEED)));

        let new_seed = [8; 32];
        wallet.guard.key = sha256(&wallet.env, &guard_public_key(new_seed));
        assert!(!wallet.pay(500, Some(new_seed)));
        wallet.guard.prove(NOW + 3 * DAY).unwrap();
        assert!(wallet.pay(500, Some(new_seed)));
        assert_eq!(wallet.paid(), 1_000);
    }
}
