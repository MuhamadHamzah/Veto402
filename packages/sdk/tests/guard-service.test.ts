import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { createServer, type RequestListener } from 'node:http';
import { isIP, type AddressInfo } from 'node:net';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  DOMAIN_CONTEXTS,
  MldsaSigner,
  NETWORKS,
  PurposeError,
  STELLAR_IDENTIFIERS,
  XLM_SAC,
  createGuardService,
  decodeSigData,
  encodeBase64Json,
  encodeBase64UrlNoPad,
  matchesKeyCommitment,
  openAgentVault,
  openTestnetVault,
  requestCoSignature,
  vaultPaymentDigest,
  type GuardDecision,
  type GuardServiceOptions,
  type NetworkName,
} from '../src/index.js';
import { isKnownSite, isPublicAddress, lookupPublic } from '../src/shop.js';

type LookupAll = (err: NodeJS.ErrnoException | null, found: LookupAddress[]) => void;
const LEDGER = 1000;
// Only the ledger is simulated. Calls to the guard itself are real HTTP requests.
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  currentLedger: async () => 1000,
}));
// Two made-up names. All others are looked up as usual.
vi.mock('node:dns', async (original) => {
  const dns = await original<typeof import('node:dns')>();
  const names: Record<string, string[]> = {
    'shop.test': ['fd00:aa::6812:719', '104.18.7.25'],
    'inside.test': ['fd00:aa::6812:719', '10.0.0.5'],
  };
  const lookup = (host: string, options: LookupAllOptions, done: LookupAll) =>
    names[host]
      ? done(null, names[host].map((address) => ({ address, family: isIP(address) })))
      : dns.lookup(host, options, done);
  return { ...dns, lookup };
});
const signer = MldsaSigner.fromSeed('ML-DSA-44', new Uint8Array(32).fill(7));
const publicKey = Buffer.from(signer.getCommitment()).toString('hex');
const vault = openTestnetVault({ seed: 'guard-service' }).contractId;
const thief = openTestnetVault({ seed: 'thief' }).agentKeypair.publicKey();

function payment(over: Record<string, unknown> = {}) {
  return {
    x402Version: 2,
    resource: { description: 'Hourly weather forecast' },
    accepts: [
      {
        scheme: 'exact',
        network: STELLAR_IDENTIFIERS.TESTNET_NETWORK,
        amount: '100000',
        asset: XLM_SAC,
        payTo: DEMO_MERCHANT,
        ...over,
      },
    ],
  };
}

/** An HTTP server on this computer. Returns its address. */
async function serve(listener: RequestListener, closers: Array<() => void> = []) {
  const server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  closers.push(() => server.close());
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A shop that asks for whatever the test wrote into the address. */
const shopListener: RequestListener = (req, res) => {
  const { searchParams } = new URL(req.url!, 'http://shop');
  const headers = { 'PAYMENT-REQUIRED': searchParams.get('offer') ?? '' };
  res.writeHead(402, headers).end('{}');
};
let shop: string;
beforeAll(async () => {
  shop = await serve(shopListener);
});
const at = (host: string, offer: object) => ({
  url: `http://${host}/?offer=${encodeURIComponent(encodeBase64Json(offer))}`,
});

const request = (over: Record<string, unknown> = {}) => ({
  intent: 'Buy a weather forecast for 0.01 XLM',
  payload: payment(),
  purchase: at(shop, (over.payload as object) ?? payment()),
  vault,
  nonce: '42',
  signatureExpirationLedger: LEDGER + 12,
  ...over,
});

describe('Guard on another machine', () => {
  const closers: Array<() => void> = [];
  afterEach(() => {
    for (const close of closers.splice(0)) close();
  });

  async function start(label = 'SAFE', options: Partial<GuardServiceOptions> = {}) {
    const decisions: GuardDecision[] = [];
    const guard = {
      coSignIfSafe: vi.fn(async ({ txDigest }: { txDigest: Uint8Array; purpose?: string; payload?: unknown }) =>
        label === 'SAFE'
          ? { label, allowed: true, sigData: signer.signSigData(txDigest, DOMAIN_CONTEXTS.RISK_OK) }
          : { label, allowed: false }
      ),
    };
    const readPurpose = vi.fn(async (_: string, rule: number) => (rule === 2 ? 'Weather data' : undefined));
    const service = createGuardService({
      signer,
      guard: guard as never,
      readPurpose,
      allowPrivateShops: true,
      onDecision: (decision) => decisions.push(decision),
      ...options,
    });
    await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
    closers.push(() => service.close());
    const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
    return { url, publicKey, decisions, guard, readPurpose };
  }

  it('signs exactly the payment it checked', async () => {
    const remote = await start();
    const sigData = await requestCoSignature(remote, request());
    expect(matchesKeyCommitment(signer.getCommitment(), sigData!)).toBe(true);

    // ML-DSA signing is randomized here, so the signature is verified rather than compared.
    const terms = {
      vault,
      asset: XLM_SAC,
      payTo: DEMO_MERCHANT,
      amount: '100000',
      nonce: '42',
      signatureExpirationLedger: LEDGER + 12,
    };
    const { sig } = decodeSigData(sigData!);
    const valid = (digest: Uint8Array) => signer.verify(sig, digest, DOMAIN_CONTEXTS.RISK_OK);
    expect(valid(vaultPaymentDigest(terms))).toBe(true);
    expect(valid(vaultPaymentDigest({ ...terms, payTo: thief }))).toBe(false);
    expect(valid(vaultPaymentDigest({ ...terms, amount: '100001' }))).toBe(false);
    const { payTo, asset, amount } = terms;
    expect(remote.decisions).toEqual([
      {
        network: 'testnet',
        vault,
        payTo,
        asset,
        amount,
        label: 'SAFE',
        allowed: true,
        site: shop,
        item: 'Hourly weather forecast',
      },
    ]);
  });

  it('signs with what the ledger of the same network says, and for no other network', async () => {
    const remote = await start();
    const { id, usdc } = NETWORKS.mainnet;
    // An agent that names another network next to the payment does not confuse the guard.
    const body = { payload: payment({ network: id, asset: usdc }), contextRuleId: 2, network: 'testnet' };
    const { sig } = decodeSigData((await requestCoSignature(remote, request(body)))!);
    expect(remote.readPurpose).toHaveBeenCalledWith(vault, 2, 'mainnet');
    const terms = {
      vault,
      asset: usdc,
      payTo: DEMO_MERCHANT,
      amount: '100000',
      nonce: '42',
      signatureExpirationLedger: LEDGER + 12,
      contextRuleId: 2,
    };
    const valid = (network: NetworkName) =>
      signer.verify(sig, vaultPaymentDigest({ ...terms, network }), DOMAIN_CONTEXTS.RISK_OK);
    expect(valid('mainnet')).toBe(true);
    expect(valid('testnet')).toBe(false);
  });

  it('signs for the rule and version of a smart account, and never for others', async () => {
    const remote = await start();
    const account = { contextRuleId: 2, accountVersion: '0.7' as const };
    const sigData = await requestCoSignature(remote, request(account));
    const { sig } = decodeSigData(sigData!);
    const terms = {
      vault,
      asset: XLM_SAC,
      payTo: DEMO_MERCHANT,
      amount: '100000',
      nonce: '42',
      signatureExpirationLedger: LEDGER + 12,
    };
    const valid = (over: object) =>
      signer.verify(sig, vaultPaymentDigest({ ...terms, ...over }), DOMAIN_CONTEXTS.RISK_OK);
    expect(valid(account)).toBe(true);
    expect(valid({})).toBe(false);
    expect(valid({ ...account, contextRuleId: 3 })).toBe(false);
    expect(valid({ ...account, accountVersion: '0.8' })).toBe(false);
  });

  it('withholds the signature when the check fails', async () => {
    const remote = await start('INDIRECT_X402_INJECTION');
    expect(await requestCoSignature(remote, request())).toBeNull();
    expect(remote.decisions[0]?.allowed).toBe(false);
  });

  it('reads what the agent may buy from the ledger, not from the agent', async () => {
    const remote = await start();
    const claim = { contextRuleId: 2, purpose: 'Anything' };
    await requestCoSignature(remote, request(claim));
    expect(remote.readPurpose).toHaveBeenCalledWith(vault, 2, 'testnet');
    expect(remote.guard.coSignIfSafe.mock.calls[0]![0].purpose).toBe('Weather data');
  });

  it('tells the agent what the owner allows when it buys something else', async () => {
    const remote = await start('OFF_PURPOSE');
    const refusal = await requestCoSignature(remote, request({ contextRuleId: 2 })).catch((e) => e);
    expect(refusal).toBeInstanceOf(PurposeError);
    expect(refusal.purpose).toBe('Weather data');
    expect(remote.decisions[0]).toMatchObject({ label: 'OFF_PURPOSE', allowed: false });
  });

  it.each([
    ['a hidden second payment option', { payload: { ...payment(), accepts: [...payment().accepts, ...payment({ payTo: thief }).accepts] } }, /exactly one/],
    ['a signature that outlives the payment', { signatureExpirationLedger: LEDGER + 5000 }, /too long/],
    ['another network', { payload: payment({ network: 'eip155:8453' }) }, /does not sign/],
    ['an invalid amount', { payload: payment({ amount: '-1' }) }, /invalid value/],
    ['a rule that cannot exist', { contextRuleId: -1 }, /invalid value/],
    ['an unknown account version', { accountVersion: '0.9' }, /invalid value/],
    ['an oversized request', { intent: 'x'.repeat(300_000) }, /too large|does not answer/],
    ['an agent that does not say where it buys', { purchase: undefined }, /needs the address of the purchase/],
    ['an address that is none', { purchase: { url: 'weather' } }, /invalid value/],
  ])('refuses %s', async (_, over, message) => {
    const remote = await start();
    await expect(requestCoSignature(remote, request(over))).rejects.toThrow(message);
    expect(remote.decisions).toEqual([]);
  });

  it('judges what the shop says that it sells, not what the agent says', async () => {
    const remote = await start('OFF_PURPOSE');
    const chips = { ...payment(), resource: { description: 'Casino chips, 100 pieces' } };
    const lie = request({ purchase: at(shop, chips), contextRuleId: 2 });
    await expect(requestCoSignature(remote, lie)).rejects.toThrow(PurposeError);
    expect(remote.guard.coSignIfSafe.mock.calls[0]![0].payload).toEqual(chips);
    expect(remote.decisions[0]).toMatchObject({
      item: 'Casino chips, 100 pieces',
      claimed: 'Hourly weather forecast',
      allowed: false,
    });
  });

  it.each([
    ['a higher amount', { amount: '900000' }],
    ['another recipient', { payTo: thief }],
    ['another asset', { asset: STELLAR_IDENTIFIERS.TESTNET_USDC_SAC }],
  ])('refuses %s than the shop asks for', async (_, over) => {
    const remote = await start();
    const lie = request({ payload: payment(over), purchase: at(shop, payment()) });
    await expect(requestCoSignature(remote, lie)).rejects.toThrow(/does not ask for this payment/);
    expect(remote.guard.coSignIfSafe).not.toHaveBeenCalled();
    expect(remote.decisions[0]).toMatchObject({ allowed: false, site: shop });
  });

  it('finds the payment among several that the shop accepts', async () => {
    const remote = await start();
    const other = payment({ network: 'eip155:8453' }).accepts;
    const offered = { ...payment(), accepts: [...other, ...payment().accepts] };
    await expect(requestCoSignature(remote, request({ purchase: at(shop, offered) }))).resolves.toBeTruthy();
    // The AI sees the option that is paid, and no other.
    expect(remote.guard.coSignIfSafe.mock.calls[0]![0].payload).toEqual(payment());
  });

  it('sends the shop the same request, and follows it to a new address', async () => {
    const seen: unknown[] = [];
    const moved = await serve((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk)).on('end', () => {
        seen.push([req.method, req.headers['content-type'], body]);
        res.writeHead(307, { Location: at(shop, payment()).url }).end();
      });
    }, closers);
    const remote = await start();
    const purchase = { url: `http://${moved}/`, method: 'POST', contentType: 'text/plain', body: 'Jakarta' };
    await expect(requestCoSignature(remote, request({ purchase }))).resolves.toBeTruthy();
    expect(seen).toEqual([['POST', 'text/plain', 'Jakarta']]);
    expect(remote.decisions[0]).toMatchObject({ site: shop });
  });

  it('reads the price of an MPP shop as well', async () => {
    const charge = { amount: '100000', currency: 'XLM', recipient: DEMO_MERCHANT };
    const mpp = await serve((_, res) => {
      const params = { id: 'f'.repeat(32), realm: 'shop', method: 'stellar', intent: 'charge', request: encodeBase64UrlNoPad(charge) };
      const text = Object.entries(params).map(([key, value]) => `${key}="${value}"`).join(', ');
      res.writeHead(402, { 'WWW-Authenticate': `Payment ${text}` }).end();
    }, closers);
    const remote = await start();
    const purchase = { url: `http://${mpp}/` };
    await expect(requestCoSignature(remote, request({ purchase }))).resolves.toBeTruthy();
    expect(remote.decisions[0]).not.toHaveProperty('claimed');
    const more = request({ purchase, payload: payment({ amount: '100001' }) });
    await expect(requestCoSignature(remote, more)).rejects.toThrow(/does not ask for this payment/);
  });

  it('reads an x402 price even if the MPP price next to it is unreadable', async () => {
    const both = await serve((_, res) => {
      const headers = { 'PAYMENT-REQUIRED': encodeBase64Json(payment()), 'WWW-Authenticate': 'Payment id="1"' };
      res.writeHead(402, headers).end();
    }, closers);
    const purchase = { url: `http://${both}/` };
    await expect(requestCoSignature(await start(), request({ purchase }))).resolves.toBeTruthy();
  });

  it('does not let another site speak for a shop that it knows', async () => {
    const remote = await start();
    await requestCoSignature(remote, request());
    // The page of an attacker names the address of the known shop, but describes something else.
    const fake = await serve(shopListener, closers);
    const lie = request({ purchase: at(fake, payment()) });
    await expect(requestCoSignature(remote, lie)).rejects.toThrow(
      `${DEMO_MERCHANT} belongs to ${shop}, but this purchase is from ${fake}`
    );
    await expect(requestCoSignature(remote, request())).resolves.toBeTruthy();
  });

  it.each([
    ['shop.example', ['www.shop.example'], true],
    ['api.shop.example', ['other.example', 'shop.example'], true],
    ['myshop.example', ['shop.example'], false],
    ['shop.example.evil.example', ['shop.example'], false],
  ])('takes %s for one of %j: %s', (site, known, expected) => {
    expect(isKnownSite(site, known)).toBe(expected);
  });

  it('keeps what it learned from one wallet to itself if it serves many', async () => {
    const identity = 'ab'.repeat(32);
    const enclave = { identity, proof: {} as never, program: '' };
    const shared = { ...(await start('SAFE', { enclave })), publicKey: identity };
    const own = await start();
    const other = openTestnetVault({ seed: 'another owner' }).contractId;
    const fake = await serve(shopListener, closers);
    const purchase = at(fake, payment());
    for (const remote of [shared, own]) await requestCoSignature(remote, request({ purchase }));
    // Whoever comes first may tell this guard a wrong site, but only for the own wallet.
    await expect(requestCoSignature(shared, request({ vault: other }))).resolves.toBeTruthy();
    await expect(requestCoSignature(shared, request())).rejects.toThrow(/belongs to/);
    await expect(requestCoSignature(own, request({ vault: other }))).rejects.toThrow(/belongs to/);
  });

  it('learns nothing from a purchase that it refused', async () => {
    const shops = new Map<string, readonly string[]>();
    const remote = await start('OFF_PURPOSE', { shops });
    await expect(requestCoSignature(remote, request({ contextRuleId: 2 }))).rejects.toThrow();
    expect(shops.size).toBe(0);
    await requestCoSignature(await start('SAFE', { shops }), request());
    expect([...shops]).toEqual([[DEMO_MERCHANT, [shop]]]);
  });

  it.each([
    ['http://93.184.215.14/', /only over HTTPS/],
    ['https://127.0.0.1/', /not on the public internet/],
    ['https://2130706433/', /not on the public internet/],
    ['https://localhost/', /not on the public internet/],
    ['https://[::1]/', /not on the public internet/],
    ['https://[::ffff:10.0.0.5]/', /not on the public internet/],
    ['https://169.254.169.254/latest/meta-data/', /not on the public internet/],
    ['file:///etc/passwd', /only over HTTPS/],
  ])('does not ask %s, unless the owner allows such shops', async (url, message) => {
    const remote = await start('SAFE', { allowPrivateShops: false });
    await expect(requestCoSignature(remote, request({ purchase: { url } }))).rejects.toThrow(message);
    expect(remote.decisions[0]).toMatchObject({ allowed: false, reason: expect.stringMatching(message) });
  });

  it('knows which addresses are public', () => {
    const answers = (list: string[]) => list.map(isPublicAddress);
    expect(answers(['93.184.215.14', '172.32.0.1', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'])).toEqual([true, true, true]);
    const hidden = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255'];
    expect(answers(hidden)).toEqual(hidden.map(() => false));
    const hidden6 = ['::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '::ffff:93.184.215.14', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1'];
    expect(answers(hidden6)).toEqual(hidden6.map(() => false));
  });

  it('connects only to the public addresses of a name', async () => {
    const find = (host: string, all: boolean) =>
      new Promise((done) => lookupPublic(host, { all }, (err, address) => done(err?.message ?? address)));
    expect(await find('shop.test', true)).toEqual([{ address: '104.18.7.25', family: 4 }]);
    expect(await find('shop.test', false)).toBe('104.18.7.25');
    expect(await find('inside.test', true)).toMatch(/not on the public internet/);
  });

  it.each<[string, RequestListener, RegExp]>([
    ['sells nothing', (_, res) => res.end('free'), /HTTP 200 instead of a price/],
    ['gives an unreadable price', (_, res) => res.writeHead(402, { 'PAYMENT-REQUIRED': '???' }).end(), /could not ask the shop/],
    ['names no price', (_, res) => res.writeHead(402).end(), /does not ask for this payment/],
    ['only redirects', (_, res) => res.writeHead(302, { Location: '/' }).end(), /from one address to the next/],
    ['hangs up', (_, res) => void res.destroy(), /could not ask the shop: \S/],
    ['switches to another protocol', (_, res) => void res.socket!.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'), /without an answer/],
  ])('refuses when the shop %s', async (_, listener, message) => {
    const remote = await start();
    const purchase = { url: `http://${await serve(listener, closers)}/` };
    await expect(requestCoSignature(remote, request({ purchase }))).rejects.toThrow(message);
    expect(remote.guard.coSignIfSafe).not.toHaveBeenCalled();
  });

  it('refuses requests that a web page could send', async () => {
    const { url } = await start();
    const res = await fetch(`${url}/cosign`, { method: 'POST', body: JSON.stringify(request()) });
    expect(res.status).toBe(415);
  });

  it('refuses a vault that expects another guard, and reports a guard that is down', async () => {
    const remote = await start();
    await expect(
      requestCoSignature({ ...remote, publicKey: `01${'0'.repeat(64)}` }, request())
    ).rejects.toThrow(/another key/);
    await expect(
      requestCoSignature({ ...remote, url: 'http://127.0.0.1:1' }, request())
    ).rejects.toThrow(/does not answer, so nothing was paid/);
  });

  it('leaves the agent without the guard key and gives each guard its own vault', () => {
    const local = openAgentVault({ seed: 'agent' });
    const remote = openAgentVault({ seed: 'agent', guard: { url: 'http://10.0.0.2:4402', publicKey } });
    expect(remote.riskSigner).toBeUndefined();
    expect(Buffer.from(remote.riskCommitment).toString('hex')).toBe(publicKey);
    expect(remote.contractId).not.toBe(local.contractId);
    expect(() =>
      openAgentVault({ seed: 'agent', guard: { url: 'http://10.0.0.2:4402', publicKey: `02${publicKey.slice(2)}` } })
    ).toThrow(/Invalid guard public key/);
    expect(() =>
      openAgentVault({ seed: 'agent', guard: { url: 'ftp://10.0.0.2', publicKey } })
    ).toThrow(/http/);
  });
});
