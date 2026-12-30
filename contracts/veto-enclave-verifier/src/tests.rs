//! The first tests use proofs of real machines that other projects published. For everything that
//! no real machine would do, `Forgery` makes proofs that differ from Intel's only in the root key.
extern crate std;

use std::{format, ops::Range, string::String as StdString, vec, vec::Vec as StdVec};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use ml_dsa::{MlDsa44, SigningKey as MlSigningKey};
use p256::ecdsa::{signature::Signer as _, Signature, SigningKey};
use soroban_sdk::{
    testutils::{EnvTestConfig, Events as _, Ledger as _},
    Address, Bytes, BytesN, Env, Vec,
};
use veto_types::{encode_sig_data, Verifier as _, ALG_ML_DSA_44, RISK_OK_CONTEXT};

use crate::{
    proof, record, EnclaveError, Proven, VetoEnclaveVerifier, VetoEnclaveVerifierClient,
    KEY_CONTEXT, MAX_VALIDITY,
};

mod payments;

/// 30 December 2026
const NOW: u64 = 1_798_588_800;

/// The proof, then the events of its log, one per line.
const DSTACK: &str = include_str!("../fixtures/dstack-getquote.hex");
const REAL_PROOFS: [(&str, &str); 6] = [
    ("dstack-getquote", DSTACK),
    (
        "dstack-report",
        include_str!("../fixtures/dstack-report.hex"),
    ),
    ("phala", include_str!("../fixtures/phala.hex")),
    ("google-cos", include_str!("../fixtures/google-cos.hex")),
    ("google-spr", include_str!("../fixtures/google-spr.hex")),
    ("automata", include_str!("../fixtures/automata.hex")),
];

type Log = StdVec<StdVec<u8>>;

fn unhex(text: &str) -> StdVec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

fn read(fixture: &str) -> (StdVec<u8>, Log) {
    let mut lines = fixture.lines().map(unhex);
    (lines.next().unwrap(), lines.collect())
}

fn new_env() -> Env {
    // In WSL, writing the snapshots to a Windows drive takes minutes.
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.ledger().set_sequence_number(10);
    env.ledger().set_timestamp(NOW);
    env.cost_estimate().budget().reset_unlimited();
    env
}

fn contract_args(env: &Env, quote: &[u8], log: &[StdVec<u8>]) -> (Bytes, Vec<Bytes>) {
    let mut events = Vec::new(env);
    for event in log {
        events.push_back(Bytes::from_slice(env, event));
    }
    (Bytes::from_slice(env, quote), events)
}

/// What the deployed contract says. `None` means that the ledger itself stopped the call, as it
/// does for a wrong signature.
fn check(env: &Env, quote: &[u8], log: &[StdVec<u8>]) -> Result<Proven, Option<EnclaveError>> {
    let id = env.register(VetoEnclaveVerifier, ());
    let (quote, log) = contract_args(env, quote, log);
    match VetoEnclaveVerifierClient::new(env, &id).try_check(&quote, &log) {
        Ok(proven) => Ok(proven.unwrap()),
        Err(error) => Err(error.ok()),
    }
}

fn sha256(env: &Env, bytes: &[u8]) -> [u8; 32] {
    let bytes = Bytes::from_slice(env, bytes);
    env.crypto().sha256(&bytes).to_array()
}

/// An event as dstack records it.
fn event(name: &str, value: &[u8]) -> StdVec<u8> {
    let mut out = vec![1, 0, 0, 8];
    out.extend_from_slice(format!(":{name}:").as_bytes());
    out.extend_from_slice(value);
    out
}

fn register_of(log: &[StdVec<u8>]) -> [u8; 48] {
    use sha2::{Digest as _, Sha384};
    log.iter().fold([0; 48], |register, event| {
        let both = [&register[..], &Sha384::digest(event)].concat();
        Sha384::digest(both).into()
    })
}

fn der(tag: u8, content: &[u8]) -> StdVec<u8> {
    let length = content.len();
    let mut out = match length {
        0..=0x7f => vec![tag, length as u8],
        0x80..=0xff => vec![tag, 0x81, length as u8],
        _ => vec![tag, 0x82, (length >> 8) as u8, length as u8],
    };
    out.extend_from_slice(content);
    out
}

/// Position after the first `pattern`.
fn end_of(bytes: &[u8], pattern: &[u8]) -> usize {
    let at = bytes.windows(pattern.len()).position(|w| w == pattern);
    at.unwrap() + pattern.len()
}

const PUBLIC_KEY: [u8; 4] = [0x03, 0x42, 0x00, 0x04];
const VALIDITY: [u8; 4] = [0x30, 0x1e, 0x17, 0x0d];
const IS_CA: [u8; 5] = [0x06, 0x01, 0x01, 0xff, 0x02];

/// A machine with every key in our hands. Its proofs are copies of a real one, signed again.
struct Forgery {
    root: SigningKey,
    ca: SigningKey,
    chip: SigningKey,
    attestation: SigningKey,
    /// Contents of the two certificates, without signatures.
    ca_certificate: StdVec<u8>,
    chip_certificate: StdVec<u8>,
    /// Header and body of the proof.
    machine: StdVec<u8>,
    qe: StdVec<u8>,
    qe_data: StdVec<u8>,
    log: Log,
    /// Uses the larger of the two values that `s` may have.
    large_s: bool,
}

impl Forgery {
    fn new() -> Self {
        let (quote, log) = read(DSTACK);
        let pem = StdString::from_utf8_lossy(&quote[1258..4936]).into_owned();
        let certificates: StdVec<StdVec<u8>> = pem
            .split("-----BEGIN CERTIFICATE-----")
            .skip(1)
            .map(|part| {
                let text = part.split("-----END").next().unwrap().replace('\n', "");
                let certificate = BASE64.decode(text).unwrap();
                let length = u16::from_be_bytes([certificate[6], certificate[7]]) as usize;
                certificate[4..8 + length].to_vec()
            })
            .collect();
        let key = |i: u8| SigningKey::from_slice(&[i; 32]).unwrap();
        let mut forgery = Forgery {
            root: key(1),
            ca: key(2),
            chip: key(3),
            attestation: key(4),
            chip_certificate: certificates[0].clone(),
            ca_certificate: certificates[1].clone(),
            machine: quote[..632].to_vec(),
            qe: quote[770..1154].to_vec(),
            qe_data: quote[1220..1252].to_vec(),
            log,
            large_s: false,
        };
        put_key(&mut forgery.ca_certificate, &forgery.ca);
        put_key(&mut forgery.chip_certificate, &forgery.chip);
        forgery
    }

    fn sign(&self, key: &SigningKey, message: &[u8]) -> Signature {
        let signature: Signature = key.sign(message);
        let small = signature.normalize_s().unwrap_or(signature);
        if self.large_s {
            let (r, s) = small.split_scalars();
            Signature::from_scalars(r, -s).unwrap()
        } else {
            small
        }
    }

    fn pem(&self, content: &[u8], issuer: &SigningKey) -> StdString {
        let ecdsa_with_sha256 = [6, 8, 0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2];
        let mut signature = vec![0];
        signature.extend_from_slice(self.sign(issuer, content).to_der().as_bytes());
        let parts = [
            content.to_vec(),
            der(0x30, &ecdsa_with_sha256),
            der(0x03, &signature),
        ];
        let text = BASE64.encode(der(0x30, &parts.concat()));
        let lines: StdVec<&str> = (0..text.len())
            .step_by(64)
            .map(|i| &text[i..text.len().min(i + 64)])
            .collect();
        format!(
            "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----\n",
            lines.join("\n")
        )
    }

    /// Signs everything and puts it together.
    fn quote(&self, env: &Env) -> StdVec<u8> {
        let mut qe = self.qe.clone();
        let attestation_key = public_key(&self.attestation);
        let bound = [&attestation_key[..], &self.qe_data].concat();
        if qe[320..352] == read(DSTACK).0[770 + 320..770 + 352] {
            qe[320..352].copy_from_slice(&sha256(env, &bound));
        }
        let chain = self.pem(&self.chip_certificate, &self.chip_issuer())
            + &self.pem(&self.ca_certificate, &self.root);
        [
            &self.machine[..],
            &[0; 4],
            &self.sign(&self.attestation, &self.machine).to_bytes(),
            &attestation_key,
            &[6, 0, 0, 0, 0, 0],
            &qe,
            &self.sign(&self.chip, &qe).to_bytes(),
            &(self.qe_data.len() as u16).to_le_bytes(),
            &self.qe_data,
            &[5, 0, 0, 0, 0, 0],
            chain.as_bytes(),
        ]
        .concat()
    }

    fn chip_issuer(&self) -> SigningKey {
        self.ca.clone()
    }

    fn root_key(&self) -> [u8; 64] {
        public_key(&self.root)
    }

    /// Like the deployed contract, but trusting our root key instead of Intel's.
    fn check(&self, env: &Env) -> Result<Proven, EnclaveError> {
        let id = env.register(VetoEnclaveVerifier, ());
        let (quote, log) = contract_args(env, &self.quote(env), &self.log);
        env.as_contract(&id, || proof::check(env, &quote, &log, &self.root_key()))
    }

    /// Makes the machine say that `key` may sign until `valid_until`.
    fn say(&mut self, env: &Env, key: &[u8; 32], valid_until: u64) {
        let statement = [KEY_CONTEXT, key, &valid_until.to_be_bytes()].concat();
        self.machine[568..600].copy_from_slice(&sha256(env, &statement));
        self.machine[600..632].fill(0);
    }

    /// Sends the proof to the contract at `verifier`.
    fn attest(
        &self,
        env: &Env,
        verifier: &Address,
        key: &[u8; 32],
        valid_until: u64,
    ) -> Result<BytesN<32>, EnclaveError> {
        let (quote, log) = contract_args(env, &self.quote(env), &self.log);
        let key = BytesN::from_array(env, key);
        env.as_contract(verifier, || {
            record(env, &quote, &log, &key, valid_until, &self.root_key())
        })
    }

    /// Installs another log, as another program would record it.
    fn record(&mut self, log: Log) {
        self.machine[520..568].copy_from_slice(&register_of(&log));
        self.log = log;
    }
}

fn public_key(key: &SigningKey) -> [u8; 64] {
    let point = key.verifying_key().to_encoded_point(false);
    point.as_bytes()[1..].try_into().unwrap()
}

fn put_key(certificate: &mut [u8], key: &SigningKey) {
    let at = end_of(certificate, &PUBLIC_KEY);
    certificate[at..at + 64].copy_from_slice(&public_key(key));
}

// ---------------------------------------------------------------- real proofs

#[test]
fn accepts_the_proofs_of_six_real_machines() {
    let env = new_env();
    let mut identities = StdVec::new();
    for (name, fixture) in REAL_PROOFS {
        let (quote, log) = read(fixture);
        let proven = check(&env, &quote, &log).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(proven.report_data.to_array(), quote[568..632]);
        identities.push(proven.identity);
    }
    identities.sort();
    identities.dedup();
    assert_eq!(identities.len(), REAL_PROOFS.len());
}

#[test]
fn only_counts_what_it_read() {
    let env = new_env();
    let (mut quote, log) = read(DSTACK);
    let proven = check(&env, &quote, &log);
    // Zeros that fill up the proof, and Intel's own copy of the root certificate
    quote.truncate(end_of(&quote, b"-----END CERTIFICATE-----\n") + 1200);
    assert_eq!(check(&env, &quote, &log), proven);
    quote.extend([7; 100]);
    assert_eq!(check(&env, &quote, &log), proven);
}

/// Changes one bit of every `step`-th byte. No change may lead to another statement, and only
/// `unused` of them may go unnoticed.
fn change_bits(range: Range<usize>, step: usize, unused: usize) {
    let env = new_env();
    let (quote, log) = read(DSTACK);
    let original = check(&env, &quote, &log).unwrap();
    let mut unnoticed = 0;
    for at in range.step_by(step) {
        let mut changed = quote.clone();
        changed[at] ^= 1 << (at % 8);
        if let Ok(proven) = check(&env, &changed, &log) {
            assert_eq!(proven, original, "byte {at}");
            unnoticed += 1;
        }
    }
    assert!(unnoticed <= unused, "{unnoticed}");
}

#[test]
fn refuses_a_change_in_the_machine() {
    change_bits(0..632, 1, 0);
}

#[test]
fn refuses_a_change_in_the_signatures_and_the_quoting_enclave() {
    // The lengths of the two kinds of certification data
    change_bits(636..1258, 1, 8);
}

#[test]
fn refuses_a_change_in_the_certificates() {
    let (quote, _) = read(DSTACK);
    let mut from = 1258;
    for _ in ["chip", "platform"] {
        from += end_of(&quote[from..], b"-----BEGIN CERTIFICATE-----\n");
        let to = from + end_of(&quote[from..], b"\n-----END") - 9;
        // The name of the algorithm stands in every certificate twice. The signed one counts.
        change_bits(from..to, 3, 8);
        from = to;
    }
}

#[test]
fn refuses_a_proof_that_is_cut_off() {
    let env = new_env();
    let (quote, log) = read(DSTACK);
    let end = end_of(&quote[3100..], b"-----END CERTIFICATE-----\n") + 3100;
    assert!(check(&env, &quote[..end], &log).is_ok());
    for length in (0..end).step_by(97).chain([end - 1]) {
        let malformed = Err(Some(EnclaveError::MalformedProof));
        assert_eq!(check(&env, &quote[..length], &log), malformed, "{length}");
    }
    let mut long = quote;
    long.resize(8193, 0);
    let malformed = Err(Some(EnclaveError::MalformedProof));
    assert_eq!(check(&env, &long, &log), malformed);
}

#[test]
fn refuses_a_real_proof_outside_the_dates_of_its_certificates() {
    let env = new_env();
    let (quote, log) = read(DSTACK);
    let expired = Err(Some(EnclaveError::CertificateExpired));
    // The chip's certificate starts on 26 July 2026 at 07:41:08, the one of the platform CA ends on
    // 21 May 2033 at 10:50:10.
    let from = 1_785_051_668;
    let until = 2_000_285_410;
    for (now, valid) in [
        (from - 1, false),
        (from, true),
        (until, true),
        (until + 1, false),
    ] {
        env.ledger().set_timestamp(now);
        let result = check(&env, &quote, &log);
        assert_eq!(result.is_ok(), valid, "{now}");
        assert!(valid || result == expired);
    }
}

#[test]
fn a_real_proof_that_is_not_about_the_key_lets_nobody_sign() {
    let env = new_env();
    let id = env.register(VetoEnclaveVerifier, ());
    let client = VetoEnclaveVerifierClient::new(&env, &id);
    let (quote, log) = read(DSTACK);
    let (quote, log) = contract_args(&env, &quote, &log);
    let key = BytesN::from_array(&env, &[7; 32]);
    let result = client.try_attest(&quote, &log, &key, &(NOW + 100));
    assert_eq!(result, Err(Ok(EnclaveError::KeyNotProven)));
}

// ------------------------------------------------- the log of what was started

#[test]
fn refuses_a_log_that_the_machine_did_not_record() {
    let env = new_env();
    let (quote, log) = read(DSTACK);
    let wrong = Err(Some(EnclaveError::WrongLog));
    assert_eq!(check(&env, &quote, &[]), wrong);
    assert_eq!(check(&env, &quote, &log[1..]), wrong);
    assert_eq!(check(&env, &quote, &[&log[..], &log[..1]].concat()), wrong);
    let mut swapped = log.clone();
    swapped.swap(1, 2);
    assert_eq!(check(&env, &quote, &swapped), wrong);
    for i in 0..log.len() {
        let mut changed = log.clone();
        *changed[i].last_mut().unwrap() ^= 1;
        assert_eq!(check(&env, &quote, &changed), wrong);
    }
}

#[test]
fn another_program_or_chip_has_another_identity() {
    let env = new_env();
    let original = Forgery::new().check(&env).unwrap().identity;
    let identity_after = |change: &dyn Fn(&mut Forgery)| {
        let mut forgery = Forgery::new();
        change(&mut forgery);
        forgery.check(&env).unwrap().identity
    };

    // Two installations of the same program are the same to an owner.
    let reinstalled = identity_after(&|f| {
        let mut log = f.log.clone();
        log[1] = event("app-id", &[7; 20]);
        log[4] = event("instance-id", &[8; 20]);
        f.record(log);
    });
    assert_eq!(reinstalled, original);

    // Settings, firmware, kernel, system
    for at in [171, 176, 184, 231, 376, 424, 472, 519] {
        assert_ne!(identity_after(&|f| f.machine[at] ^= 1), original, "{at}");
    }
    for i in [0, 2, 3, 5, 6, 7, 8] {
        let changed = identity_after(&|f| {
            let mut log = f.log.clone();
            *log[i].last_mut().unwrap() ^= 1;
            f.record(log);
        });
        assert_ne!(changed, original, "event {i}");
    }
    let other_chip = identity_after(&|f| {
        let chip_id = [0x2a, 0x86, 0x48, 0x86, 0xf8, 0x4d, 1, 0x0d, 1, 1, 4, 0x10];
        let at = end_of(&f.chip_certificate, &chip_id);
        f.chip_certificate[at] ^= 1;
    });
    assert_ne!(other_chip, original);
}

#[test]
fn a_program_cannot_pose_as_another_one_in_the_log() {
    let env = new_env();
    let honest = Forgery::new();
    let original = honest.check(&env).unwrap().identity;
    let program = honest.log[2].clone();
    assert!(program.starts_with(b"\x01\x00\x00\x08:compose-hash:"));

    // The system records another program first. After that, the program can add what it likes.
    let mut log = honest.log.clone();
    log[2] = event("compose-hash", &[9; 32]);
    let additions = [
        vec![],
        vec![program.clone()],
        vec![event("app-id", &program)],
        honest.log.clone(),
    ];
    for added in additions {
        let mut forgery = Forgery::new();
        forgery.record([&log[..], &added].concat());
        assert_ne!(forgery.check(&env).unwrap().identity, original);
    }
}

// ------------------------------------------------------------------- forgeries

#[test]
fn a_perfect_forgery_only_lacks_intels_signature() {
    let env = new_env();
    let mut forgery = Forgery::new();
    let (_, log) = read(DSTACK);
    for large_s in [false, true] {
        forgery.large_s = large_s;
        assert!(forgery.check(&env).is_ok());
        // The deployed contract knows Intel's root key only, and there is no way to change it.
        assert_eq!(check(&env, &forgery.quote(&env), &log), Err(None));
    }
}

fn error_after(change: impl Fn(&mut Forgery)) -> Option<EnclaveError> {
    let mut forgery = Forgery::new();
    change(&mut forgery);
    forgery.check(&new_env()).err()
}

#[test]
fn refuses_machines_that_somebody_can_look_into() {
    for bit in 0..8 {
        let error = error_after(|f| f.machine[168] |= 1 << bit);
        assert_eq!(error, Some(EnclaveError::DebugMachine));
    }
}

#[test]
fn refuses_software_that_is_not_intels() {
    let genuine = Some(EnclaveError::NotGenuine);
    // Vendor, signer and attributes of the TDX module
    for at in [12, 27, 112, 159, 160, 167] {
        assert_eq!(error_after(|f| f.machine[at] ^= 1), genuine, "{at}");
    }
    // Settings, debug mode, signer, product and version of the quoting enclave
    for at in [16, 19, 48, 49, 55, 128, 159, 256, 257] {
        assert_eq!(error_after(|f| f.qe[at] ^= 1), genuine, "{at}");
    }
    assert_eq!(error_after(|f| f.qe[48] |= 2), genuine);
    assert_eq!(error_after(|f| f.qe[258..260].fill(0)), genuine);
    assert_eq!(error_after(|f| f.qe[258] = 3), genuine);
    assert_eq!(error_after(|f| f.qe[258] = 4), None);
    // The bit for 64-bit code may be set or not.
    assert_eq!(error_after(|f| f.qe[48] ^= 4), None);
    // The key of another quoting enclave
    assert_eq!(error_after(|f| f.qe[320..352].fill(1)), genuine);
}

#[test]
fn refuses_other_kinds_of_proof() {
    for at in 0..8 {
        let error = error_after(|f| f.machine[at] ^= 1);
        assert_eq!(error, Some(EnclaveError::MalformedProof), "{at}");
    }
}

#[test]
fn refuses_certificates_that_expired_or_may_not_issue_others() {
    let expired = Some(EnclaveError::CertificateExpired);
    let set = |certificate: &mut StdVec<u8>, end: usize, year: &[u8]| {
        let at = end_of(certificate, &VALIDITY) + end * 15;
        certificate[at..at + 2].copy_from_slice(year);
    };
    assert_eq!(
        error_after(|f| set(&mut f.ca_certificate, 1, b"25")),
        expired
    );
    assert_eq!(
        error_after(|f| set(&mut f.chip_certificate, 1, b"26")),
        expired
    );
    assert_eq!(
        error_after(|f| set(&mut f.ca_certificate, 0, b"27")),
        expired
    );
    assert_eq!(
        error_after(|f| set(&mut f.chip_certificate, 0, b"27")),
        expired
    );
    assert_eq!(
        error_after(|f| set(&mut f.chip_certificate, 1, b"27")),
        None
    );
    let not_a_ca = error_after(|f| {
        let at = end_of(&f.ca_certificate, &IS_CA) - 2;
        f.ca_certificate[at] = 0;
    });
    assert_eq!(not_a_ca, Some(EnclaveError::NotGenuine));
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn refuses_a_chip_that_the_platform_ca_did_not_sign() {
    let mut forgery = Forgery::new();
    forgery.ca = SigningKey::from_slice(&[9; 32]).unwrap();
    forgery.check(&new_env()).ok();
}

// --------------------------------------------------------- the key of the guard

const GUARD_SEED: [u8; 32] = [3; 32];

fn guard_public_key(seed: [u8; 32]) -> StdVec<u8> {
    let key = MlSigningKey::<MlDsa44>::from_seed(&seed.into());
    key.expanded_key().verifying_key().encode().to_vec()
}

/// Signs like the guard of the SDK does.
fn guard_signature(env: &Env, seed: [u8; 32], digest: &[u8], context: &[u8]) -> Bytes {
    let key = MlSigningKey::<MlDsa44>::from_seed(&seed.into());
    let signature = key.expanded_key().sign_deterministic(digest, context);
    encode_sig_data(
        env,
        ALG_ML_DSA_44,
        &Bytes::from_slice(env, &guard_public_key(seed)),
        &Bytes::from_slice(env, signature.unwrap().encode().as_slice()),
        &Bytes::from_slice(env, context),
    )
    .unwrap()
}

struct Guard {
    env: Env,
    verifier: Address,
    machine: Forgery,
    key: [u8; 32],
}

impl Guard {
    fn new() -> Self {
        let env = new_env();
        Guard {
            verifier: env.register(VetoEnclaveVerifier, ()),
            key: sha256(&env, &guard_public_key(GUARD_SEED)),
            machine: Forgery::new(),
            env,
        }
    }

    fn prove(&mut self, valid_until: u64) -> Result<BytesN<32>, EnclaveError> {
        self.machine.say(&self.env, &self.key, valid_until);
        self.machine
            .attest(&self.env, &self.verifier, &self.key, valid_until)
    }

    fn client(&self) -> VetoEnclaveVerifierClient<'_> {
        VetoEnclaveVerifierClient::new(&self.env, &self.verifier)
    }

    /// Whether the signature of the guard's key counts for `identity`.
    fn signs_for(&self, identity: &BytesN<32>) -> bool {
        let digest = [5; 32];
        let signature = guard_signature(&self.env, GUARD_SEED, &digest, RISK_OK_CONTEXT);
        let digest = Bytes::from_array(&self.env, &digest);
        let result = self
            .client()
            .try_verify(&digest, &identity.clone().into(), &signature);
        result == Ok(Ok(true))
    }
}

#[test]
fn a_proven_guard_can_sign_until_its_date() {
    let mut guard = Guard::new();
    let identity = guard.machine.check(&guard.env).unwrap().identity;
    assert!(!guard.signs_for(&identity));

    let until = NOW + 7 * 86_400;
    assert_eq!(guard.prove(until), Ok(identity.clone()));
    assert_eq!(guard.env.events().all().events().len(), 1);
    assert!(guard.signs_for(&identity));
    // The x402 facilitator refuses a payment with any event besides the transfer.
    assert_eq!(guard.env.events().all().events().len(), 0);
    let key = BytesN::from_array(&guard.env, &guard.key);
    assert_eq!(guard.client().valid_until(&identity, &key), Some(until));

    guard.env.ledger().set_timestamp(until);
    assert!(guard.signs_for(&identity));
    guard.env.ledger().set_timestamp(until + 1);
    assert!(!guard.signs_for(&identity));
}

#[test]
fn a_proof_counts_for_30_days_at_most() {
    let mut guard = Guard::new();
    let invalid = Err(EnclaveError::InvalidDate);
    for valid_until in [0, NOW - 1, NOW, NOW + MAX_VALIDITY + 1, u64::MAX] {
        assert_eq!(guard.prove(valid_until), invalid, "{valid_until}");
    }
    assert!(guard.prove(NOW + MAX_VALIDITY).is_ok());
    assert!(guard.prove(NOW + 1).is_ok());
}

#[test]
fn a_proof_only_counts_for_the_key_and_the_date_in_it() {
    let mut guard = Guard::new();
    let until = NOW + 86_400;
    guard.machine.say(&guard.env, &guard.key, until);
    let send = |key: &[u8; 32], until| {
        let Guard {
            env,
            verifier,
            machine,
            ..
        } = &guard;
        machine.attest(env, verifier, key, until)
    };
    let not_proven = Err(EnclaveError::KeyNotProven);
    assert_eq!(send(&[7; 32], until), not_proven);
    assert_eq!(send(&guard.key, until + 1), not_proven);
    assert_eq!(send(&guard.key, until - 1), not_proven);
    assert!(send(&guard.key, until).is_ok());
    // Nothing may follow the statement.
    guard.machine.machine[631] = 1;
    let result = guard
        .machine
        .attest(&guard.env, &guard.verifier, &guard.key, until);
    assert_eq!(result, not_proven);
}

#[test]
fn an_old_proof_does_not_shorten_a_newer_one() {
    let mut guard = Guard::new();
    let identity = guard.prove(NOW + 20 * 86_400).unwrap();
    guard.prove(NOW + 86_400).unwrap();
    guard.env.ledger().set_timestamp(NOW + 10 * 86_400);
    assert!(guard.signs_for(&identity));
}

#[test]
fn another_program_cannot_sign_and_cannot_disturb_the_guard() {
    let mut guard = Guard::new();
    let identity = guard.prove(NOW + 1000).unwrap();

    // The other program claims the public key of the guard for itself.
    guard.machine.record(vec![event("compose-hash", &[9; 32])]);
    let other = guard.prove(NOW + 2000).unwrap();
    assert_ne!(other, identity);
    let key = BytesN::from_array(&guard.env, &guard.key);
    assert_eq!(
        guard.client().valid_until(&identity, &key),
        Some(NOW + 1000)
    );

    // Its own key only counts for its own identity.
    let mine = sha256(&guard.env, &guard_public_key([4; 32]));
    guard.machine.say(&guard.env, &mine, NOW + 1000);
    let result = guard
        .machine
        .attest(&guard.env, &guard.verifier, &mine, NOW + 1000);
    assert_eq!(result, Ok(other));
    let digest = [5; 32];
    let signature = guard_signature(&guard.env, [4; 32], &digest, RISK_OK_CONTEXT);
    let digest = Bytes::from_array(&guard.env, &digest);
    assert!(!guard.client().verify(&digest, &identity.into(), &signature));
}

#[test]
fn refuses_signatures_that_mean_something_else() {
    let mut guard = Guard::new();
    let identity: Bytes = guard.prove(NOW + 1000).unwrap().into();
    let env = &guard.env;
    let digest = [5; 32];
    let hash = Bytes::from_array(env, &digest);
    let good = guard_signature(env, GUARD_SEED, &digest, RISK_OK_CONTEXT);
    let verify = |hash: &Bytes, identity: &Bytes, signature: &Bytes| {
        guard.client().try_verify(hash, identity, signature) == Ok(Ok(true))
    };
    assert!(verify(&hash, &identity, &good));

    let other_context = guard_signature(env, GUARD_SEED, &digest, b"veto402:killswitch:v1");
    assert!(!verify(&hash, &identity, &other_context));
    assert!(!verify(&Bytes::from_array(env, &[6; 32]), &identity, &good));
    assert!(!verify(&hash, &identity.slice(..31), &good));
    assert!(!verify(&hash, &Bytes::from_array(env, &[1; 32]), &good));
    assert!(!verify(&hash, &identity, &good.slice(..good.len() - 1)));
    assert!(!verify(&hash, &identity, &Bytes::new(env)));
    for at in [0, 1, 3, 1315, 1317, 2000, 3736, 3737] {
        let mut changed = good.clone();
        changed.set(at, changed.get(at).unwrap() ^ 1);
        assert!(!verify(&hash, &identity, &changed), "{at}");
    }
}

#[test]
fn a_signer_has_to_be_an_identity() {
    let env = new_env();
    let id = env.register(VetoEnclaveVerifier, ());
    let client = VetoEnclaveVerifierClient::new(&env, &id);
    let identity = Bytes::from_array(&env, &[1; 32]);
    assert_eq!(client.canonicalize_key(&identity), identity);
    let batch = Vec::from_array(&env, [identity.clone(), Bytes::from_array(&env, &[2; 32])]);
    assert_eq!(client.batch_canonicalize_key(&batch), batch);
    for length in [0, 31, 33] {
        let wrong = Bytes::from_slice(&env, &[1; 33][..length]);
        assert!(client.try_canonicalize_key(&wrong).is_err());
        let batch = Vec::from_array(&env, [identity.clone(), wrong]);
        assert!(client.try_batch_canonicalize_key(&batch).is_err());
    }
    // `VetoError` of the other contracts keeps its codes to itself.
    let codes = EnclaveError::MalformedProof as u32..=EnclaveError::InvalidIdentity as u32;
    assert!(codes.eq(4130..=4137));
    let _ = VetoEnclaveVerifier::canonicalize_key(&env, identity);
}
