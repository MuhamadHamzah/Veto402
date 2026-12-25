'use client';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface PasskeyRegistrationResult {
  credentialId: string;
  publicKeyHex: string;
}

export interface PasskeyAssertionResult {
  signatureHex: string;
  clientDataJson: string;
  authenticatorDataHex: string;
}

/**
 * Registers a device passkey for a new vault. Returns null when the browser has none or the
 * visitor declines; the vault then uses its built-in demo approval key.
 */
export async function registerPasskeyCredential(): Promise<PasskeyRegistrationResult | null> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    return null;
  }
  try {
    const cred = (await navigator.credentials.create({
      signal: AbortSignal.timeout(60_000), // Some browsers ignore `timeout` below.
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: 'Veto402', id: window.location.hostname },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: 'veto402-approver',
          displayName: 'Veto402 payment approver',
        },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          residentKey: 'preferred',
          userVerification: 'required',
        },
        timeout: 60_000,
      },
    })) as PublicKeyCredential | null;
    const spki = (cred?.response as AuthenticatorAttestationResponse | undefined)?.getPublicKey?.();
    if (!cred || !spki || spki.byteLength < 65) return null;
    return {
      credentialId: toBase64Url(new Uint8Array(cred.rawId)),
      publicKeyHex: toHex(new Uint8Array(spki).slice(-65)),
    };
  } catch {
    return null;
  }
}

/** Signs one approval. `challenge` is the digest the vault contract will check (base64url). */
export async function signWithPasskeyCredential(
  challenge: string,
  credentialId?: string
): Promise<PasskeyAssertionResult> {
  const assertion = (await navigator.credentials.get({
    signal: AbortSignal.timeout(60_000),
    publicKey: {
      challenge: fromBase64Url(challenge),
      rpId: window.location.hostname,
      allowCredentials: credentialId
        ? [{ type: 'public-key', id: fromBase64Url(credentialId) }]
        : undefined,
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error('No passkey signature was given');
  const response = assertion.response as AuthenticatorAssertionResponse;
  return {
    signatureHex: toHex(new Uint8Array(response.signature)),
    clientDataJson: new TextDecoder().decode(response.clientDataJSON),
    authenticatorDataHex: toHex(new Uint8Array(response.authenticatorData)),
  };
}
