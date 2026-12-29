import { createHash, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NETWORKS, PasskeyOwner, deriveContractId } from '../src/index.js';
import { toHex } from '../src/ledger.js';

const { readSmartAccount } = vi.hoisted(() => ({ readSmartAccount: vi.fn() }));
vi.mock('../src/smart-account.js', async (original) => ({
  ...(await original<typeof import('../src/smart-account.js')>()),
  readSmartAccount,
}));

const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

interface Passkey {
  id: Uint8Array;
  userHandle: Uint8Array;
  rpId: string;
  publicKey: KeyObject;
  privateKey: KeyObject;
}

function newPasskey(rpId: string, userHandle: Uint8Array): Passkey {
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { id: new Uint8Array(randomBytes(20)), userHandle, rpId, ...keys };
}

/** A browser at `hostname`, on a device that keeps `passkeys`. */
function useBrowser(hostname: string, passkeys: Passkey[] = []): Passkey[] {
  const create = async ({ publicKey }: { publicKey: PublicKeyCredentialCreationOptions }) => {
    const passkey = newPasskey(publicKey.rp.id!, publicKey.user.id as Uint8Array);
    passkeys.push(passkey);
    const spki = passkey.publicKey.export({ type: 'spki', format: 'der' });
    return { rawId: passkey.id, response: { getPublicKey: () => spki } };
  };
  const get = async ({ publicKey }: { publicKey: PublicKeyCredentialRequestOptions }) => {
    const allowed = publicKey.allowCredentials?.map(({ id }) => toHex(id as Uint8Array));
    const passkey = passkeys.find(
      ({ id, rpId }) => rpId === publicKey.rpId && (!allowed || allowed.includes(toHex(id)))
    );
    if (!passkey) throw new DOMException('Not allowed', 'NotAllowedError');
    const challenge = Buffer.from(publicKey.challenge as Uint8Array).toString('base64url');
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge }));
    const authenticatorData = Buffer.concat([
      sha256(Buffer.from(passkey.rpId)),
      Buffer.from([5, 0, 0, 0, 0]),
    ]);
    const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = sign('sha256', signed, passkey.privateKey);
    const { id: rawId, userHandle } = passkey;
    return { rawId, response: { userHandle, clientDataJSON, authenticatorData, signature } };
  };
  vi.stubGlobal('location', { hostname });
  vi.stubGlobal('navigator', { credentials: { create, get } });
  return passkeys;
}

/** Ledgers with one wallet, on the network of `owner`. */
function useLedger(contractId: string, { verifier, keyData, network }: PasskeyOwner) {
  const rules = [{ id: 0, signers: [{ address: verifier, key: toHex(keyData) }] }];
  readSmartAccount.mockImplementation(async (id: string, where: string) =>
    id === contractId && where === network ? { rules } : null
  );
}

beforeEach(() => {
  readSmartAccount.mockReset().mockResolvedValue(null);
});

describe('A wallet with a passkey', () => {
  it('is found again on every device that has the passkey', async () => {
    const passkeys = useBrowser('www.veto402.tech');
    const owner = await PasskeyOwner.register('Test');
    await expect(PasskeyOwner.find()).rejects.toThrow(/has no wallet/);

    useLedger(owner.contractId, owner);
    useBrowser('veto402.tech', passkeys);
    expect(await PasskeyOwner.find()).toEqual(owner);
    // An address does not depend on who asks, only on the passkey.
    expect(deriveContractId(owner.payer.publicKey(), owner.salt)).toBe(owner.contractId);
  });

  it('is opened again from what the browser stored', async () => {
    useBrowser('localhost');
    const owner = await PasskeyOwner.register('Test');
    expect(PasskeyOwner.fromJSON(JSON.parse(JSON.stringify(owner)))).toEqual(owner);
  });

  it('is another one on Mainnet, for the same passkey', async () => {
    useBrowser('localhost');
    const testnet = await PasskeyOwner.register('Test');
    const mainnet = testnet.on('mainnet');
    expect(mainnet.contractId).not.toBe(testnet.contractId);
    expect(mainnet.verifier).toBe(NETWORKS.mainnet.webauthnVerifierId);
    expect(mainnet.payer.publicKey()).toBe(testnet.payer.publicKey());
    expect(mainnet.on('testnet')).toEqual(testnet);
    expect(PasskeyOwner.fromJSON(JSON.parse(JSON.stringify(testnet)), 'mainnet')).toEqual(mainnet);

    // The key of the passkey is only on the ledger, where either of its wallets will do.
    useLedger(testnet.contractId, testnet);
    expect(await PasskeyOwner.find('mainnet')).toEqual(mainnet);
    useLedger(mainnet.contractId, mainnet);
    expect(await PasskeyOwner.find('mainnet')).toEqual(mainnet);
    expect(await PasskeyOwner.find()).toEqual(testnet);
  });

  it('does not open with the passkey of something else', async () => {
    const [passkey] = useBrowser('veto402.tech', [newPasskey('veto402.tech', randomBytes(16))]);
    await expect(PasskeyOwner.find()).rejects.toThrow(/not for a wallet that was made here/);
    expect(passkey!.userHandle).toHaveLength(16);
  });

  it('does not open when somebody else owns the wallet at its address', async () => {
    useBrowser('localhost');
    const other = await PasskeyOwner.register('Other');
    useBrowser('localhost');
    const owner = await PasskeyOwner.register('Test');
    useLedger(owner.contractId, other);
    await expect(PasskeyOwner.find()).rejects.toThrow(/has no wallet/);
  });

  it('signs in the form that the verifier contract checks', async () => {
    const [passkeys, owner] = [useBrowser('localhost'), await PasskeyOwner.register('Test')];
    const { id, publicKey } = passkeys[0]!;
    const { x } = publicKey.export({ format: 'jwk' });
    expect(toHex(owner.keyData)).toMatch(new RegExp(`^04.{128}${toHex(id)}$`));
    expect(toHex(owner.keyData).slice(2, 66)).toBe(Buffer.from(x!, 'base64url').toString('hex'));

    // Half of all signatures have a high s, and some numbers in them are shorter than 32 bytes.
    for (let i = 0; i < 20; i += 1) {
      const digest = new Uint8Array(randomBytes(32));
      const { authenticator_data, client_data, signature } = scValToNative(
        xdr.ScVal.fromXDR(await owner.sign(digest))
      );
      expect(JSON.parse(Buffer.from(client_data).toString()).challenge).toBe(
        Buffer.from(digest).toString('base64url')
      );
      expect(BigInt(`0x${toHex(signature.slice(32))}`)).toBeLessThanOrEqual(P256_ORDER / 2n);
      const signed = Buffer.concat([authenticator_data, sha256(client_data)]);
      const key = { key: publicKey, dsaEncoding: 'ieee-p1363' } as const;
      expect(verify('sha256', signed, key, signature)).toBe(true);
    }
  });
});
