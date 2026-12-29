/**
 * Owners who sign with a passkey: a fingerprint, a face or the PIN of a device. Must stay free of
 * Node-only imports, because owners sign in browsers.
 */
import { Keypair, scvSortedMap, xdr } from '@stellar/stellar-sdk';
import { LedgerError, fromHex, toHex } from './ledger.js';
import { NETWORKS, type NetworkName } from './network.js';
import { deriveContractId, sha256 } from './payment.js';
import { OWNER_RULE, readSmartAccount, type AccountOwner } from './smart-account.js';

export interface PasskeyAssertion {
  /** ASN.1 DER (WebAuthn) or raw 64-byte ECDSA signature. */
  signature: Uint8Array;
  authenticatorData: Uint8Array;
  clientDataJson: string;
}

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_KEY_BYTES = 65;
const SEED_BYTES = 32;

/** Soroban accepts only raw r||s signatures with a low s value. */
function toRawLowS(signature: Uint8Array): Uint8Array {
  // DER: 30 length, 02 length r, 02 length s
  const rEnd = 4 + signature[3]!;
  const [r, s] =
    signature.length === 64
      ? [signature.subarray(0, 32), signature.subarray(32)]
      : [signature.subarray(4, rEnd), signature.subarray(rEnd + 2)];
  const toInt = (bytes: Uint8Array) => BigInt(`0x${toHex(bytes)}`);
  const sInt = toInt(s);
  const lowS = sInt > P256_ORDER / 2n ? P256_ORDER - sInt : sInt;
  return fromHex([toInt(r), lowS].map((n) => n.toString(16).padStart(64, '0')).join(''));
}

/** A passkey's signature in the form that OpenZeppelin's WebAuthn verifier and our vault read. */
export function passkeySignature(assertion: PasskeyAssertion): Uint8Array {
  const fields = {
    authenticator_data: assertion.authenticatorData,
    client_data: new TextEncoder().encode(assertion.clientDataJson),
    signature: toRawLowS(assertion.signature),
  };
  const map = scvSortedMap(
    Object.entries(fields).map(
      ([key, bytes]) =>
        new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: xdr.ScVal.scvBytes(bytes) })
    )
  );
  return map.toXDR();
}

const random = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));

/** A passkey belongs to a domain, and works on its subdomains too. So `www` makes no difference. */
const domain = () => globalThis.location.hostname.replace(/^www\./, '');

async function askForPasskey(challenge: Uint8Array, id?: Uint8Array) {
  const answer = await globalThis.navigator.credentials.get({
    publicKey: {
      challenge: new Uint8Array(challenge),
      rpId: domain(),
      // Without an id, the person picks one of their passkeys for this domain.
      ...(id && { allowCredentials: [{ type: 'public-key', id: new Uint8Array(id) }] }),
      userVerification: 'required',
    },
  });
  if (!answer) throw new Error('No passkey was used');
  const { rawId, response } = answer as PublicKeyCredential;
  return { id: new Uint8Array(rawId), response: response as AuthenticatorAssertionResponse };
}

/**
 * Owns an unmodified OpenZeppelin smart account with a passkey, like the wallets of Stellar's Smart
 * Account Kit. Works only in browsers.
 *
 * The address of the wallet follows from the passkey, which also stores the seed of the account
 * that pays the network fees. So every device that has the passkey finds the wallet, without a
 * server that remembers it. One passkey can own a wallet on Testnet and another one on Mainnet.
 */
export class PasskeyOwner implements AccountOwner {
  readonly verifier: string;
  /** Creates the wallet and pays the network fees. It cannot sign for the wallet. */
  readonly payer: Keypair;
  /** Address of the wallet. It exists after `createSmartAccount(owner, owner.salt)`. */
  readonly contractId: string;
  readonly salt: Uint8Array;

  /** `keyData` is the public key, followed by the id that the browser knows the passkey by. */
  private constructor(
    readonly keyData: Uint8Array,
    private readonly payerSeed: Uint8Array,
    readonly network: NetworkName
  ) {
    this.verifier = NETWORKS[network].webauthnVerifierId;
    this.payer = Keypair.fromRawEd25519Seed(payerSeed);
    this.salt = sha256(this.credentialId);
    this.contractId = deriveContractId(this.payer.publicKey(), this.salt, network);
  }

  private get credentialId(): Uint8Array {
    return this.keyData.slice(P256_KEY_BYTES);
  }

  /** Makes a new passkey on the person's device. `name` is what their device shows. */
  static async register(name: string, network: NetworkName = 'testnet'): Promise<PasskeyOwner> {
    const payerSeed = random(SEED_BYTES);
    const created = await globalThis.navigator.credentials.create({
      publicKey: {
        rp: { id: domain(), name: 'Veto402' },
        user: { id: payerSeed, name, displayName: name },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }], // P-256, which Stellar can check
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      },
    });
    if (!created) throw new Error('No passkey was created');
    const { rawId, response } = created as PublicKeyCredential;
    const publicKey = (response as AuthenticatorAttestationResponse).getPublicKey();
    if (!publicKey) throw new Error('This passkey has a kind of key that Stellar cannot check');
    // The browser returns the key in SPKI form, which ends with the point itself.
    const point = new Uint8Array(publicKey).slice(-P256_KEY_BYTES);
    const keyData = Uint8Array.from([...point, ...new Uint8Array(rawId)]);
    return new PasskeyOwner(keyData, payerSeed, network);
  }

  /**
   * Asks for a passkey that the person already has. Only a wallet on the ledger tells its public key,
   * and the one on either network will do. So the wallet on `network` may not exist yet.
   */
  static async find(network: NetworkName = 'testnet'): Promise<PasskeyOwner> {
    const { id, response } = await askForPasskey(random(32));
    const payerSeed = new Uint8Array(response.userHandle ?? []);
    if (payerSeed.length !== SEED_BYTES) {
      throw new Error('This passkey is not for a wallet that was made here');
    }
    const deployer = Keypair.fromRawEd25519Seed(payerSeed).publicKey();
    for (const where of [network, network === 'mainnet' ? 'testnet' : 'mainnet'] as const) {
      const account = await readSmartAccount(deriveContractId(deployer, sha256(id), where), where);
      const verifier = NETWORKS[where].webauthnVerifierId;
      const signer = account?.rules
        .find((rule) => rule.id === OWNER_RULE)
        ?.signers.find(({ address, key }) => address === verifier && key?.endsWith(toHex(id)));
      if (signer) return new PasskeyOwner(fromHex(signer.key!), payerSeed, network);
    }
    throw new LedgerError('This passkey has no wallet on Stellar yet');
  }

  /** The owner of the wallet that the same passkey has on another network. */
  on(network: NetworkName): PasskeyOwner {
    return new PasskeyOwner(this.keyData, this.payerSeed, network);
  }

  /**
   * What a browser may store to open the wallet without asking for the passkey. Whoever has it can
   * spend the XLM for network fees, but cannot sign for the wallet.
   */
  toJSON(): { key: string; payerSeed: string } {
    return { key: toHex(this.keyData), payerSeed: toHex(this.payerSeed) };
  }

  static fromJSON(
    saved: { key: string; payerSeed: string },
    network: NetworkName = 'testnet'
  ): PasskeyOwner {
    return new PasskeyOwner(fromHex(saved.key), fromHex(saved.payerSeed), network);
  }

  /** Asks the person to confirm with their passkey. */
  async sign(digest: Uint8Array): Promise<Uint8Array> {
    const { response } = await askForPasskey(digest, this.credentialId);
    return passkeySignature({
      signature: new Uint8Array(response.signature),
      authenticatorData: new Uint8Array(response.authenticatorData),
      clientDataJson: new TextDecoder().decode(response.clientDataJSON),
    });
  }
}
