//! Checks the proof of an Intel TDX machine, a "quote" of version 4.
//!
//! Four signatures lead from Intel's root key to the machine:
//!
//! ```text
//! root key -> certificate of Intel's platform CA -> certificate of the chip
//!          -> Intel's quoting enclave and its key -> machine, program and report data
//! ```

use sha2::{Digest, Sha384};
use soroban_sdk::{contracttype, Bytes, BytesN, Env, Vec};

use crate::certificate::{check_signature, Certificate, Reader};
use crate::EnclaveError;

/// Public key of the Intel SGX Root CA, valid until the end of 2049.
/// <https://certificates.trustedservices.intel.com/Intel_SGX_Provisioning_Certification_RootCA.cer>
pub const INTEL_ROOT: [u8; 64] = [
    0x0b, 0xa9, 0xc4, 0xc0, 0xc0, 0xc8, 0x61, 0x93, 0xa3, 0xfe, 0x23, 0xd6, 0xb0, 0x2c, 0xda, 0x10,
    0xa8, 0xbb, 0xd4, 0xe8, 0x8e, 0x48, 0xb4, 0x45, 0x85, 0x61, 0xa3, 0x6e, 0x70, 0x55, 0x25, 0xf5,
    0x67, 0x91, 0x8e, 0x2e, 0xdc, 0x88, 0xe4, 0x0d, 0x86, 0x0b, 0xd0, 0xcc, 0x4e, 0xe2, 0x6a, 0xac,
    0xc9, 0x88, 0xe5, 0x05, 0xa9, 0x53, 0x55, 0x8c, 0x45, 0x3f, 0x6b, 0x09, 0x04, 0xae, 0x73, 0x94,
];

/// Version 4, ECDSA on P-256, TDX.
const HEADER: [u8; 8] = [4, 0, 2, 0, 0x81, 0, 0, 0];
const INTEL_VENDOR: [u8; 16] = [
    0x93, 0x9a, 0x72, 0x33, 0xf7, 0x9c, 0x4c, 0xa9, 0x94, 0x0a, 0x0d, 0xb3, 0x95, 0x7f, 0x06, 0x07,
];
/// Certification data: a report of the quoting enclave, then a chain of PEM certificates.
const QE_REPORT: [u8; 2] = [6, 0];
const PEM_CHAIN: [u8; 2] = [5, 0];

/// Identity of Intel's quoting enclave for TDX, from
/// <https://api.trustedservices.intel.com/tdx/certification/v4/qe/identity>.
const QE_SIGNER: [u8; 32] = [
    0xdc, 0x9e, 0x2a, 0x7c, 0x6f, 0x94, 0x8f, 0x17, 0x47, 0x4e, 0x34, 0xa7, 0xfc, 0x43, 0xed, 0x03,
    0x0f, 0x7c, 0x15, 0x63, 0xf1, 0xba, 0xbd, 0xdf, 0x63, 0x40, 0xc8, 0x2e, 0x0e, 0x54, 0xa8, 0xc5,
];
const QE_PRODUCT: [u8; 2] = [2, 0];
const QE_MIN_VERSION: u16 = 4;

/// Basic constraints of a certificate: it may issue others, but those may not.
const IS_CA: [u8; 18] = [
    0x06, 0x03, 0x55, 0x1d, 0x13, 0x01, 0x01, 0xff, 0x04, 0x08, 0x30, 0x06, 0x01, 0x01, 0xff, 0x02,
    0x01, 0x00,
];
/// OID 1.2.840.113741.1.13.1.1 and the start of a 16-byte string: the id of the chip.
const CHIP_ID: [u8; 14] = [
    0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf8, 0x4d, 0x01, 0x0d, 0x01, 0x01, 0x04, 0x10,
];

const MAX_QUOTE: usize = 8192;
const MAX_CERTIFICATE: usize = 1536;
const MAX_EVENT: usize = 1024;

/// What a valid proof says.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proven {
    /// Hash of the machine's settings, firmware, system, program and chip.
    pub identity: BytesN<32>,
    /// What the program had the chip sign.
    pub report_data: BytesN<64>,
}

pub fn check(
    e: &Env,
    quote: &Bytes,
    log: &Vec<Bytes>,
    root: &[u8; 64],
) -> Result<Proven, EnclaveError> {
    let mut buffer = [0; MAX_QUOTE];
    let mut quote = Reader(copy(quote, &mut buffer)?);
    let signed: &[u8; 632] = quote.array()?;
    quote.array::<4>()?;
    let signature = quote.array()?;
    let attestation_key = quote.array()?;
    let outer = quote.array()?;
    quote.array::<4>()?;
    let qe: &[u8; 384] = quote.array()?;
    let qe_signature = quote.array()?;
    let length = u16::from_le_bytes(*quote.array()?);
    let qe_data = quote.take(length.into())?;
    let inner = quote.array()?;
    quote.array::<4>()?;
    if signed[..8] != HEADER || *outer != QE_REPORT || *inner != PEM_CHAIN {
        return Err(EnclaveError::MalformedProof);
    }

    // Intel's root signed the certificate of the platform CA, and that one the chip's.
    let (mut chip, mut ca) = ([0; MAX_CERTIFICATE], [0; MAX_CERTIFICATE]);
    let chip_length = quote.pem(&mut chip)?;
    let ca_length = quote.pem(&mut ca)?;
    let ca = Certificate::read(e, &ca[..ca_length], root)?;
    if ca.after(&IS_CA).is_none() {
        return Err(EnclaveError::NotGenuine);
    }
    let chip = Certificate::read(e, &chip[..chip_length], ca.key)?;
    let chip_id: &[u8; 16] = chip
        .after(&CHIP_ID)
        .ok_or(EnclaveError::MalformedProof)?
        .array()?;

    // The chip signed the report of the quoting enclave. That has to be Intel's, not in debug mode.
    check_signature(e, chip.key, qe, qe_signature);
    let version = u16::from_le_bytes([qe[258], qe[259]]);
    if signed[12..28] != INTEL_VENDOR
        || qe[16..20] != [0; 4]
        || qe[48] & 0xfb != 0x11
        || qe[49..56] != [0; 7]
        || qe[128..160] != QE_SIGNER
        || qe[256..258] != QE_PRODUCT
        || version < QE_MIN_VERSION
    {
        return Err(EnclaveError::NotGenuine);
    }

    // Its report contains the key that signed the machine's.
    let mut bound = Bytes::from_array(e, attestation_key);
    bound.extend_from_slice(qe_data);
    if qe[320..352] != e.crypto().sha256(&bound).to_array() {
        return Err(EnclaveError::NotGenuine);
    }
    check_signature(e, attestation_key, signed, signature);

    // Intel's own TDX module has neither a signer nor attributes.
    if signed[112..168] != [0; 56] {
        return Err(EnclaveError::NotGenuine);
    }
    if signed[168] != 0 {
        return Err(EnclaveError::DebugMachine);
    }

    // Settings, firmware, and the three registers that the system fills when it starts.
    let mut identity = Bytes::from_slice(e, &signed[168..232]);
    identity.extend_from_slice(&signed[376..520]);
    identity.extend_from_array(chip_id);
    let mut register = [0; 48];
    for event in log {
        let mut buffer = [0; MAX_EVENT];
        let event = copy(&event, &mut buffer)?;
        let digest = sha384(&[event]);
        register = sha384(&[&register, &digest]);
        if !differs_by_installation(event) {
            identity.extend_from_slice(&digest);
        }
    }
    if signed[520..568] != register {
        return Err(EnclaveError::WrongLog);
    }
    let mut report_data = [0; 64];
    report_data.copy_from_slice(&signed[568..]);
    Ok(Proven {
        identity: e.crypto().sha256(&identity).to_bytes(),
        report_data: BytesN::from_array(e, &report_data),
    })
}

/// An event is a 4-byte type, `:`, a name, `:` and a value. These two names only tell apart the
/// installations of a program. Every other event is part of its identity, so a program cannot hide
/// anything that it or its system recorded.
fn differs_by_installation(event: &[u8]) -> bool {
    event
        .get(4..)
        .is_some_and(|event| event.starts_with(b":app-id:") || event.starts_with(b":instance-id:"))
}

fn sha384(parts: &[&[u8]]) -> [u8; 48] {
    let mut hash = Sha384::new();
    for part in parts {
        hash.update(part);
    }
    hash.finalize().into()
}

fn copy<'a>(bytes: &Bytes, buffer: &'a mut [u8]) -> Result<&'a [u8], EnclaveError> {
    let out = buffer
        .get_mut(..bytes.len() as usize)
        .ok_or(EnclaveError::MalformedProof)?;
    bytes.copy_into_slice(out);
    Ok(out)
}
