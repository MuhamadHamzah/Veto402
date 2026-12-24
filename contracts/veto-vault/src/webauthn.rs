use soroban_sdk::{xdr::FromXdr, Bytes, BytesN, Env};
use veto_types::{
    VetoError, WebAuthnSigData, AUTHENTICATOR_DATA_MIN_LEN, AUTH_DATA_FLAGS_UP,
    AUTH_DATA_FLAGS_UV, CLIENT_DATA_MAX_LEN, PASSKEY_PK_LEN,
};

const B64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Encodes a 32-byte digest as a 43-byte unpadded base64url ASCII string.
pub fn encode_base64url_nopad_32(input: &[u8; 32]) -> [u8; 43] {
    let mut out = [0u8; 43];
    let mut i = 0usize;
    let mut o = 0usize;
    while i < 30 {
        let b0 = input[i] as usize;
        let b1 = input[i + 1] as usize;
        let b2 = input[i + 2] as usize;
        out[o] = B64URL_ALPHABET[b0 >> 2];
        out[o + 1] = B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
        out[o + 2] = B64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
        out[o + 3] = B64URL_ALPHABET[b2 & 0x3f];
        i += 3;
        o += 4;
    }
    // Remaining 2 bytes: input[30], input[31] -> 3 base64url chars
    let b0 = input[30] as usize;
    let b1 = input[31] as usize;
    out[40] = B64URL_ALPHABET[b0 >> 2];
    out[41] = B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out[42] = B64URL_ALPHABET[(b1 & 0x0f) << 2];
    out
}

#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

struct JsonScanner<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> JsonScanner<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.buf.len() && is_ws(self.buf[self.pos]) {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.buf.get(self.pos).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn expect(&mut self, expected: u8) -> Result<(), VetoError> {
        self.skip_ws();
        match self.next() {
            Some(b) if b == expected => Ok(()),
            _ => Err(VetoError::PasskeyVerificationFailed),
        }
    }

    /// Reads an unescaped or simple-escaped JSON string into `out` (up to `out.len()`),
    /// returning the slice length, or `None` if it exceeds `out.len()` (caller can still
    /// know it wasn't a match for short fields like `type` or `challenge`).
    fn parse_string_slice(&mut self, out: &mut [u8]) -> Result<Option<usize>, VetoError> {
        self.skip_ws();
        if self.next() != Some(b'"') {
            return Err(VetoError::PasskeyVerificationFailed);
        }
        let mut len = 0usize;
        let mut overflow = false;
        while let Some(b) = self.next() {
            if b == b'"' {
                return Ok(if overflow { None } else { Some(len) });
            }
            if b < 0x20 {
                return Err(VetoError::PasskeyVerificationFailed);
            }
            let decoded = if b == b'\\' {
                let esc = self.next().ok_or(VetoError::PasskeyVerificationFailed)?;
                match esc {
                    b'"' => b'"',
                    b'\\' => b'\\',
                    b'/' => b'/',
                    b'b' => 0x08,
                    b'f' => 0x0c,
                    b'n' => b'\n',
                    b'r' => b'\r',
                    b't' => b'\t',
                    b'u' => {
                        // Consume 4 hex digits; mark non-matching for ASCII fields
                        for _ in 0..4 {
                            let h = self.next().ok_or(VetoError::PasskeyVerificationFailed)?;
                            if !h.is_ascii_hexdigit() {
                                return Err(VetoError::PasskeyVerificationFailed);
                            }
                        }
                        overflow = true;
                        0
                    }
                    _ => return Err(VetoError::PasskeyVerificationFailed),
                }
            } else {
                b
            };
            if !overflow {
                if len < out.len() {
                    out[len] = decoded;
                    len += 1;
                } else {
                    overflow = true;
                }
            }
        }
        Err(VetoError::PasskeyVerificationFailed)
    }

    fn skip_string(&mut self) -> Result<(), VetoError> {
        if self.next() != Some(b'"') {
            return Err(VetoError::PasskeyVerificationFailed);
        }
        while let Some(b) = self.next() {
            if b == b'"' {
                return Ok(());
            }
            if b < 0x20 {
                return Err(VetoError::PasskeyVerificationFailed);
            }
            if b == b'\\' {
                let esc = self.next().ok_or(VetoError::PasskeyVerificationFailed)?;
                match esc {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                    b'u' => {
                        for _ in 0..4 {
                            let h = self.next().ok_or(VetoError::PasskeyVerificationFailed)?;
                            if !h.is_ascii_hexdigit() {
                                return Err(VetoError::PasskeyVerificationFailed);
                            }
                        }
                    }
                    _ => return Err(VetoError::PasskeyVerificationFailed),
                }
            }
        }
        Err(VetoError::PasskeyVerificationFailed)
    }

    fn skip_value(&mut self, depth: usize) -> Result<(), VetoError> {
        if depth > 16 {
            return Err(VetoError::PasskeyVerificationFailed);
        }
        self.skip_ws();
        let b = self.peek().ok_or(VetoError::PasskeyVerificationFailed)?;
        match b {
            b'"' => self.skip_string(),
            b'{' => {
                self.next();
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.next();
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    self.skip_string()?;
                    self.expect(b':')?;
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.next() {
                        Some(b',') => continue,
                        Some(b'}') => return Ok(()),
                        _ => return Err(VetoError::PasskeyVerificationFailed),
                    }
                }
            }
            b'[' => {
                self.next();
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.next();
                    return Ok(());
                }
                loop {
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.next() {
                        Some(b',') => continue,
                        Some(b']') => return Ok(()),
                        _ => return Err(VetoError::PasskeyVerificationFailed),
                    }
                }
            }
            b't' => self.expect_literal(b"true"),
            b'f' => self.expect_literal(b"false"),
            b'n' => self.expect_literal(b"null"),
            b'-' | b'0'..=b'9' => self.skip_number(),
            _ => Err(VetoError::PasskeyVerificationFailed),
        }
    }

    fn expect_literal(&mut self, lit: &[u8]) -> Result<(), VetoError> {
        for &expected in lit {
            if self.next() != Some(expected) {
                return Err(VetoError::PasskeyVerificationFailed);
            }
        }
        Ok(())
    }

    fn skip_number(&mut self) -> Result<(), VetoError> {
        if self.peek() == Some(b'-') {
            self.next();
        }
        match self.next() {
            Some(b'0') => {}
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.next();
                }
            }
            _ => return Err(VetoError::PasskeyVerificationFailed),
        }
        if self.peek() == Some(b'.') {
            self.next();
            if !matches!(self.next(), Some(b'0'..=b'9')) {
                return Err(VetoError::PasskeyVerificationFailed);
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.next();
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.next();
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.next();
            }
            if !matches!(self.next(), Some(b'0'..=b'9')) {
                return Err(VetoError::PasskeyVerificationFailed);
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.next();
            }
        }
        Ok(())
    }
}

/// Verifies top-level WebAuthn `clientDataJSON` contains `"type":"webauthn.get"`
/// and `"challenge":"<expected_challenge>"` with valid JSON syntax and no duplicates.
pub fn verify_client_data_json(
    client_data: &[u8],
    expected_challenge: &[u8; 43],
) -> Result<(), VetoError> {
    let mut scanner = JsonScanner::new(client_data);
    scanner.expect(b'{')?;
    scanner.skip_ws();
    if scanner.peek() == Some(b'}') {
        return Err(VetoError::PasskeyVerificationFailed);
    }

    let mut seen_type = false;
    let mut seen_challenge = false;
    let mut key_buf = [0u8; 32];
    let mut val_buf = [0u8; 64];

    loop {
        let key_len = scanner.parse_string_slice(&mut key_buf)?;
        scanner.expect(b':')?;

        match key_len.map(|l| &key_buf[..l]) {
            Some(b"type") => {
                if seen_type {
                    return Err(VetoError::PasskeyVerificationFailed);
                }
                let val_len = scanner
                    .parse_string_slice(&mut val_buf)?
                    .ok_or(VetoError::PasskeyVerificationFailed)?;
                if &val_buf[..val_len] != b"webauthn.get" {
                    return Err(VetoError::PasskeyVerificationFailed);
                }
                seen_type = true;
            }
            Some(b"challenge") => {
                if seen_challenge {
                    return Err(VetoError::PasskeyVerificationFailed);
                }
                let val_len = scanner
                    .parse_string_slice(&mut val_buf)?
                    .ok_or(VetoError::PasskeyVerificationFailed)?;
                if &val_buf[..val_len] != expected_challenge {
                    return Err(VetoError::PasskeyVerificationFailed);
                }
                seen_challenge = true;
            }
            _ => {
                scanner.skip_value(0)?;
            }
        }

        scanner.skip_ws();
        match scanner.next() {
            Some(b',') => continue,
            Some(b'}') => break,
            _ => return Err(VetoError::PasskeyVerificationFailed),
        }
    }

    scanner.skip_ws();
    if scanner.pos != client_data.len() {
        return Err(VetoError::PasskeyVerificationFailed);
    }

    if seen_type && seen_challenge {
        Ok(())
    } else {
        Err(VetoError::PasskeyVerificationFailed)
    }
}

/// Verifies a WebAuthn (`secp256r1`) Passkey assertion over `digest`.
pub fn verify_passkey_assertion(
    env: &Env,
    passkey_pk: &Bytes,
    digest: &BytesN<32>,
    webauthn_sig_data: &Bytes,
) -> Result<(), VetoError> {
    if passkey_pk.len() != PASSKEY_PK_LEN || passkey_pk.get_unchecked(0) != 0x04 {
        return Err(VetoError::InvalidPasskeyLength);
    }
    let pk65 = BytesN::<65>::try_from(passkey_pk.clone())
        .map_err(|_| VetoError::InvalidPasskeyLength)?;

    let sig_data = WebAuthnSigData::from_xdr(env, webauthn_sig_data)
        .map_err(|_| VetoError::PasskeyVerificationFailed)?;

    if sig_data.authenticator_data.len() < AUTHENTICATOR_DATA_MIN_LEN {
        return Err(VetoError::PasskeyVerificationFailed);
    }

    let flags = sig_data.authenticator_data.get_unchecked(32);
    let required_flags = AUTH_DATA_FLAGS_UP | AUTH_DATA_FLAGS_UV;
    if (flags & required_flags) != required_flags {
        return Err(VetoError::PasskeyVerificationFailed);
    }

    let client_len = sig_data.client_data.len();
    if client_len == 0 || client_len > CLIENT_DATA_MAX_LEN {
        return Err(VetoError::PasskeyVerificationFailed);
    }

    let mut client_buf = [0u8; CLIENT_DATA_MAX_LEN as usize];
    let client_slice = &mut client_buf[..(client_len as usize)];
    sig_data.client_data.copy_into_slice(client_slice);

    let expected_challenge = encode_base64url_nopad_32(&digest.to_array());
    verify_client_data_json(client_slice, &expected_challenge)?;

    let client_data_hash = env.crypto().sha256(&sig_data.client_data);
    let mut signed_msg = sig_data.authenticator_data.clone();
    signed_msg.append(&client_data_hash.to_bytes().into());
    let msg_hash = env.crypto().sha256(&signed_msg);

    env.crypto()
        .secp256r1_verify(&pk65, &msg_hash, &sig_data.signature);

    Ok(())
}
