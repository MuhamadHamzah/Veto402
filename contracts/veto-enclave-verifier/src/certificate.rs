//! Reads the certificates in a proof, just as far as their checks need it.

use soroban_sdk::{Bytes, BytesN, Env};

use crate::EnclaveError;

/// Order of the P-256 curve.
const ORDER: [u8; 32] = [
    0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xbc, 0xe6, 0xfa, 0xad, 0xa7, 0x17, 0x9e, 0x84, 0xf3, 0xb9, 0xca, 0xc2, 0xfc, 0x63, 0x25, 0x51,
];

const INTEGER: u8 = 0x02;
const BIT_STRING: u8 = 0x03;
const UTC_TIME: u8 = 0x17;
const SEQUENCE: u8 = 0x30;
const VERSION: u8 = 0xa0;
const EXTENSIONS: u8 = 0xa3;

/// Takes values from the front of a byte string.
pub struct Reader<'a>(pub &'a [u8]);

impl<'a> Reader<'a> {
    pub fn take(&mut self, length: usize) -> Result<&'a [u8], EnclaveError> {
        let (head, tail) = self
            .0
            .split_at_checked(length)
            .ok_or(EnclaveError::MalformedProof)?;
        self.0 = tail;
        Ok(head)
    }

    pub fn array<const N: usize>(&mut self) -> Result<&'a [u8; N], EnclaveError> {
        let (head, tail) = self
            .0
            .split_first_chunk()
            .ok_or(EnclaveError::MalformedProof)?;
        self.0 = tail;
        Ok(head)
    }

    /// Takes a DER element and returns its content.
    fn element(&mut self, tag: u8) -> Result<&'a [u8], EnclaveError> {
        let [found, first] = *self.array()?;
        if found != tag {
            return Err(EnclaveError::MalformedProof);
        }
        let length = match first {
            0..=0x7f => first as usize,
            0x81 => self.array::<1>()?[0] as usize,
            0x82 => u16::from_be_bytes(*self.array()?) as usize,
            _ => return Err(EnclaveError::MalformedProof),
        };
        self.take(length)
    }

    /// Takes a time such as `491231235959Z`, in Unix seconds. Intel's certificates end before 2050.
    fn time(&mut self) -> Result<u64, EnclaveError> {
        let mut digits = Reader(self.element(UTC_TIME)?);
        let mut parts = [0; 6];
        for part in &mut parts {
            let [tens, ones] = digits.array()?.map(|c| u32::from(c.wrapping_sub(b'0')));
            *part = tens * 10 + ones;
        }
        let [year, month, day, hour, minute, second] = parts;
        // Years start in March here, so that the leap day is the last one.
        let (year, month) = if month > 2 {
            (2000 + year, month - 3)
        } else {
            (1999 + year, month + 9)
        };
        let days = 365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day;
        let seconds = (((days - 719_469) * 24 + hour) * 60 + minute) * 60 + second;
        Ok(seconds.into())
    }

    /// Takes the next certificate of a PEM file, decodes it into `out` and returns its length.
    pub fn pem(&mut self, out: &mut [u8]) -> Result<usize, EnclaveError> {
        let (mut length, mut bits, mut held) = (0, 0u32, 0);
        while self.array()? != b"\n" {}
        loop {
            let [c] = *self.array()?;
            let value = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'\n' | b'=' => continue,
                _ => break,
            };
            bits = bits << 6 | u32::from(value);
            held += 6;
            if held >= 8 {
                held -= 8;
                *out.get_mut(length).ok_or(EnclaveError::MalformedProof)? = (bits >> held) as u8;
                length += 1;
            }
        }
        while self.array()? != b"\n" {}
        Ok(length)
    }
}

pub struct Certificate<'a> {
    pub key: &'a [u8; 64],
    pub extensions: &'a [u8],
}

impl<'a> Certificate<'a> {
    /// Reads a certificate that `issuer` signed and that is valid now.
    pub fn read(e: &Env, der: &'a [u8], issuer: &[u8; 64]) -> Result<Self, EnclaveError> {
        let mut whole = Reader(Reader(der).element(SEQUENCE)?);
        let start = whole.0;
        let mut fields = Reader(whole.element(SEQUENCE)?);
        let signed = &start[..start.len() - whole.0.len()];
        whole.element(SEQUENCE)?;
        let mut signature = Reader(whole.element(BIT_STRING)?);
        signature.array::<1>()?;
        check_signature(e, issuer, signed, &read_signature(signature)?);

        fields.element(VERSION)?;
        fields.element(INTEGER)?;
        fields.element(SEQUENCE)?;
        fields.element(SEQUENCE)?;
        let mut validity = Reader(fields.element(SEQUENCE)?);
        let (from, until) = (validity.time()?, validity.time()?);
        if !(from..=until).contains(&e.ledger().timestamp()) {
            return Err(EnclaveError::CertificateExpired);
        }
        fields.element(SEQUENCE)?;
        let mut key = Reader(fields.element(SEQUENCE)?);
        key.element(SEQUENCE)?;
        let mut key = Reader(key.element(BIT_STRING)?);
        if key.array()? != &[0, 4] {
            return Err(EnclaveError::MalformedProof);
        }
        Ok(Certificate {
            key: key.array()?,
            extensions: fields.element(EXTENSIONS)?,
        })
    }

    /// Returns what follows `pattern` in the extensions. Intel signed them, so nobody else could
    /// put the pattern in a place where it means something different.
    pub fn after(&self, pattern: &[u8]) -> Option<Reader<'a>> {
        let mut windows = self.extensions.windows(pattern.len());
        let at = windows.position(|part| part == pattern)?;
        self.extensions.get(at + pattern.len()..).map(Reader)
    }
}

// The newer `as_chunks_mut` would give other code than the one on Mainnet.
#[allow(unknown_lints, clippy::chunks_exact_to_as_chunks)]
fn read_signature(mut der: Reader) -> Result<[u8; 64], EnclaveError> {
    let mut numbers = Reader(der.element(SEQUENCE)?);
    let mut out = [0; 64];
    for half in out.chunks_exact_mut(32) {
        let mut number = numbers.element(INTEGER)?;
        while let [0, rest @ ..] = number {
            number = rest;
        }
        for (to, from) in half.iter_mut().rev().zip(number.iter().rev()) {
            *to = *from;
        }
    }
    Ok(out)
}

/// Traps unless `key` signed `message` with ECDSA on P-256 and SHA-256.
pub fn check_signature(e: &Env, key: &[u8; 64], message: &[u8], signature: &[u8; 64]) {
    let mut point = [4; 65];
    point[1..].copy_from_slice(key);
    e.crypto().secp256r1_verify(
        &BytesN::from_array(e, &point),
        &e.crypto().sha256(&Bytes::from_slice(e, message)),
        &BytesN::from_array(e, &low_s(signature)),
    );
}

/// Every signature has two forms, with `s` and with `ORDER - s`. The ledger only takes the smaller
/// one, Intel makes both.
fn low_s(signature: &[u8; 64]) -> [u8; 64] {
    let mut out = *signature;
    let (_, s) = out.split_at_mut(32);
    let mut other = [0; 32];
    let mut borrow = 0;
    for i in (0..32).rev() {
        let digit = 0x100 + u16::from(ORDER[i]) - u16::from(s[i]) - borrow;
        other[i] = digit as u8;
        borrow = 1 - (digit >> 8);
    }
    if other[..] < *s {
        s.copy_from_slice(&other);
    }
    out
}
