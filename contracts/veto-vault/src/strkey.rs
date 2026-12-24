use soroban_sdk::{Address, BytesN, Env};
use veto_types::VetoError;

const STRKEY_ED25519_LEN: u32 = 56;
const VERSION_ED25519_PUBLIC_KEY: u8 = 0x30; // 6 << 3

#[inline]
fn decode_base32_char(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'2'..=b'7' => Some(b - b'2' + 26),
        _ => None,
    }
}

fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0x0000;
    for &byte in data {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

/// Decodes a classic Stellar `G...` Ed25519 `Address` into its 32-byte public key.
/// Returns `VetoError::UnauthorizedSigner` for `C...` contract addresses or malformed StrKeys.
pub fn decode_ed25519_strkey(env: &Env, addr: &Address) -> Result<BytesN<32>, VetoError> {
    let strkey = addr.to_string();
    if strkey.len() != STRKEY_ED25519_LEN {
        return Err(VetoError::UnauthorizedSigner);
    }

    let mut chars = [0u8; 56];
    strkey.copy_into_slice(&mut chars);
    if chars[0] != b'G' {
        return Err(VetoError::UnauthorizedSigner);
    }

    let mut raw = [0u8; 35];
    let mut acc: u32 = 0;
    let mut bits: u32 = 0;
    let mut out_idx: usize = 0;

    for &c in &chars {
        let val = decode_base32_char(c).ok_or(VetoError::UnauthorizedSigner)?;
        acc = (acc << 5) | (val as u32);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            raw[out_idx] = ((acc >> bits) & 0xff) as u8;
            out_idx += 1;
        }
    }

    if out_idx != 35 || bits != 0 || raw[0] != VERSION_ED25519_PUBLIC_KEY {
        return Err(VetoError::UnauthorizedSigner);
    }

    let expected_crc = crc16_xmodem(&raw[0..33]);
    let actual_crc = u16::from_le_bytes([raw[33], raw[34]]);
    if expected_crc != actual_crc {
        return Err(VetoError::UnauthorizedSigner);
    }

    let mut pk = [0u8; 32];
    pk.copy_from_slice(&raw[1..33]);
    Ok(BytesN::from_array(env, &pk))
}
