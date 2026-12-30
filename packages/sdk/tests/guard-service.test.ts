import type { LookupAddress, LookupAllOptions } from 'node:dns';
import { createServer, type IncomingHttpHeaders, type RequestListener } from 'node:http';
import { isIP, type AddressInfo } from 'node:net';
import {
  Keypair,
  SorobanDataBuilder,
  TransactionBuilder,
  scValToNative,
  type Account,
  type Operation,
  type xdr,
} from '@stellar/stellar-sdk';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnswerLostError,
  DEMO_MERCHANT,
  DOMAIN_CONTEXTS,
  LedgerError,
  MldsaSigner,
  NETWORKS,
  PurposeError,
  VETO_ERROR_CODES,
  XLM_SAC,
  allowedItem,
  buyThroughGuard,
  createGuardService,
  decodeBase64Json,
  decodeSigData,
  encodeBase64Json,
  encodeBase64UrlNoPad,
  openAgentVault,
  openTestnetVault,
  parseAuthorizationPayment,
  vaultPaymentDigest,
  type AccountRule,
  type BuyRequest,
  type GuardDecision,
  type GuardServiceOptions,
  type VaultPaymentTerms as Terms,
} from '../src/index.js';
import { instanceKey, toHex, type LedgerServer } from '../src/ledger.js';
import { NOBODY, StorageError } from '../src/payment.js';
import { isKnownSite, isPublicAddress, lookupPublic } from '../src/shop.js';

type LookupAll = (err: NodeJS.ErrnoException | null, found: LookupAddress[]) => void;

const LEDGER = 1000;
// Only the ledger is simulated. The agent, the guard and the shops talk to each other over HTTP.
const ledger = vi.hoisted(() => ({ simulateTx: vi.fn(), sleep: vi.fn(), currentLedger: vi.fn() }));
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  ...ledger,
}));
const readRule = vi.hoisted(() => vi.fn());
vi.mock('../src/smart-account.js', async (original) => ({
  ...(await original<typeof import('../src/smart-account.js')>()),
  readRule,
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
const publicKey = toHex(signer.getCommitment());
const agent = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5));
const vault = openTestnetVault({ seed: 'guard-service' }).contractId;
const thief = Keypair.random().publicKey();
const item = 'Hourly weather forecast';

/** What a shop asks for. `over` changes the payment. */
const offer = (over: object = {}, description = item) => ({
  x402Version: 2,
  resource: { description },
  accepts: [
    {
      scheme: 'exact',
      network: NETWORKS.testnet.id,
      amount: '100000',
      asset: XLM_SAC,
      payTo: DEMO_MERCHANT,
      extra: { areFeesSponsored: true },
      ...over,
    },
  ],
});

/** An HTTP server on this computer. Returns its address. */
async function serve(listener: RequestListener, closers: Array<() => void> = []) {
  const server = createServer(listener);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  server.unref();
  closers.push(() => server.close());
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The headers of every request that came with a payment. */
const paid: IncomingHttpHeaders[] = [];
const goods = { 'Content-Type': 'application/json', 'PAYMENT-RESPONSE': 'receipt', 'Set-Cookie': 'a=b' };
/** A shop that asks for whatever the test wrote into the address. */
const shopListener: RequestListener = (req, res) => {
  if (req.headers['payment-signature']) {
    paid.push(req.headers);
    res.writeHead(200, goods).end('{"tempC":21}');
    return;
  }
  const { searchParams } = new URL(req.url!, 'http://shop');
  res.writeHead(402, { 'PAYMENT-REQUIRED': searchParams.get('offer') ?? '' }).end('{}');
};
let shop: string;
beforeAll(async () => {
  shop = await serve(shopListener);
});
const at = (host: string, offered: object) => ({
  url: `http://${host}/?offer=${encodeURIComponent(encodeBase64Json(offered))}`,
});

const agentSigner = { address: NETWORKS.testnet.ed25519VerifierId, key: toHex(agent.rawPublicKey()) };
const guardSigner = { address: NETWORKS.testnet.guardVerifierId, key: publicKey };
const onMainnet = [
  { ...agentSigner, address: NETWORKS.mainnet.ed25519VerifierId },
  { ...guardSigner, address: NETWORKS.mainnet.guardVerifierId },
];
const purpose = 'Weather data for Jakarta';
/** The rule of the wallet, as the ledger returns it. */
const rule = (limits: Partial<AccountRule['limits']> = {}): AccountRule => ({
  id: 2,
  name: 'Agent',
  contract: XLM_SAC,
  signers: [agentSigner, guardSigner],
  policies: [NETWORKS.testnet.policyId],
  limits: {
    merchants: [DEMO_MERCHANT],
    perTxCap: '1',
    dailyCap: '1',
    spentInWindow: '0',
    purpose,
    ...limits,
  },
});

const termsOf = (over: Partial<Terms> = {}): Terms => ({
  network: 'testnet',
  vault,
  asset: XLM_SAC,
  payTo: DEMO_MERCHANT,
  amount: '100000',
  nonce: '42',
  signatureExpirationLedger: LEDGER + 12,
  contextRuleId: 2,
  accountVersion: '0.8',
  ...over,
});
const signed = (terms: Terms, by = agent) => ({
  terms,
  agentSignature: toHex(by.sign(Buffer.from(vaultPaymentDigest(terms)))),
});
/** What an honest agent orders. `over` changes the payment that it signs, `more` the rest. */
const order = (over: Partial<Terms> = {}, more: Partial<BuyRequest> = {}) => ({
  intent: 'Buy a weather forecast for 0.01 XLM',
  purchase: at(shop, offer()),
  item,
  ...signed(termsOf(over)),
  ...more,
});

/** All bytes in what the wallet gets as signatures: keys and signatures. */
function bytesIn(value: xdr.ScVal): Uint8Array[] {
  if (value.type === 'scvBytes') return [scValToNative(value)];
  if (value.type === 'scvVec') return (value.vec ?? []).flatMap(bytesIn);
  if (value.type !== 'scvMap') return [];
  return (value.map ?? []).flatMap(({ key, val }) => [...bytesIn(key), ...bytesIn(val)]);
}

/** The signatures that a shop got in the header of a payment. */
function signaturesIn(header: string): Uint8Array[] {
  const { payload } = decodeBase64Json<{ payload: { transaction: string } }>(header);
  const tx = TransactionBuilder.fromXDR(payload.transaction, NETWORKS.testnet.passphrase);
  const { credentials } = (tx.operations[0] as Operation.InvokeHostFunction).auth![0]!;
  if (credentials.type !== 'sorobanCredentialsAddress') throw new Error('Nobody has signed this');
  return bytesIn(credentials.address.signature);
}

const persistent = instanceKey(vault);
/** Answers a simulation with a transaction that costs this fee. */
const simulated = (fee: number) => async (srv: LedgerServer, source: Account, op: xdr.Operation) =>
  new TransactionBuilder(source, {
    fee: String(100_000 + fee),
    networkPassphrase: NETWORKS[srv.network].passphrase,
  })
    .addOperation(op)
    .setSorobanData(new SorobanDataBuilder().setReadOnly([persistent]).build())
    .setTimeout(60)
    .build();

const closers: Array<() => void> = [];
beforeEach(() => {
  paid.length = 0;
  vi.resetAllMocks();
  ledger.currentLedger.mockResolvedValue(LEDGER);
  ledger.simulateTx.mockImplementation(simulated(28_000));
  readRule.mockResolvedValue(rule());
});
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function start(label = 'SAFE', options: Partial<GuardServiceOptions> = {}) {
  const decisions: GuardDecision[] = [];
  const checkRisk = vi.fn(async (_: { payload?: unknown; purpose?: string; intent?: string }) => ({
    label,
    allowed: label === 'SAFE',
  }));
  const service = createGuardService({
    signer,
    guard: { checkRisk } as never,
    allowPrivateShops: true,
    onDecision: (decision) => decisions.push(decision),
    ...options,
  });
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  closers.push(() => service.close());
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  const key = options.enclave?.identity ?? publicKey;
  const buy = async (request: Parameters<typeof buyThroughGuard>[1] = order(), guard = {}) => {
    const { res, attempts } = await buyThroughGuard({ url, publicKey: key, ...guard }, request);
    return { status: res.status, headers: res.headers, body: await res.text(), attempts };
  };
  return { url, buy, decisions, checkRisk };
}

describe('A guard that buys for the agent', () => {
  it('pays for exactly what it checked, and gives its signature to nobody but the shop', async () => {
    const { url, buy, decisions, checkRisk } = await start();
    expect(await buy()).toMatchObject({ status: 200, body: '{"tempC":21}', attempts: 1 });
    expect(checkRisk).toHaveBeenCalledWith({ intent: order().intent, payload: offer(), purpose });

    const signatures = signaturesIn(paid[0]!['payment-signature'] as string);
    expect(signatures.map(toHex)).toContain(order().agentSignature);
    // ML-DSA signing is randomized here, so the signature is verified rather than compared.
    const { sig } = decodeSigData(signatures.find(({ length }) => length > 2000)!);
    const valid = (over: Partial<Terms>) =>
      signer.verify(sig, vaultPaymentDigest(termsOf(over)), DOMAIN_CONTEXTS.RISK_OK);
    expect([valid({}), valid({ payTo: thief }), valid({ amount: '100001' })]).toEqual([true, false, false]);

    const { payTo, asset, amount } = termsOf();
    const about = { network: 'testnet', vault, payTo, asset, amount, site: shop, item };
    expect(decisions).toEqual([{ ...about, label: 'SAFE', allowed: true }]);

    // This is everything that the agent's machine gets to see.
    const answer = await fetch(`${url}/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...order({ nonce: '43' }), guardPublicKey: publicKey }),
    });
    const headers = { 'content-type': 'application/json', 'payment-response': 'receipt' };
    const reply = decodeBase64Json(answer.headers.get('veto402-reply')!);
    expect(reply).toEqual({ status: 200, headers, attempts: 1 });
    expect(await answer.text()).toBe('{"tempC":21}');
    expect(answer.headers.get('set-cookie')).toBeNull();
  });

  it.each<[string, Partial<Terms>, AccountRule['signers']?]>([
    ['on another network', { network: 'mainnet' }, onMainnet],
    ['under another rule', { contextRuleId: 3 }],
    ['from an account of another version', { accountVersion: '0.7' }],
    ['to somebody else', { payTo: thief }],
  ])('makes no payment that the agent has not signed: %s', async (_, over, signers) => {
    const { buy } = await start();
    if (signers) readRule.mockResolvedValue({ ...rule(), signers });
    const changed = { ...order(), terms: termsOf(over) };
    await expect(buy(changed)).rejects.toThrow(/The agent has not signed this payment/);
    expect(paid).toEqual([]);
  });

  it('asks the ledger of the network that the payment is for', async () => {
    readRule.mockResolvedValue({ ...rule(), signers: onMainnet });
    const { id, usdc } = NETWORKS.mainnet;
    const { buy, decisions } = await start();
    const purchase = at(shop, offer({ network: id, asset: usdc }));
    await buy(order({ network: 'mainnet', asset: usdc }, { purchase }));
    expect(readRule).toHaveBeenCalledWith(vault, 2, 'mainnet');
    expect(ledger.simulateTx.mock.calls[0]![0].network).toBe('mainnet');
    expect(decisions[0]).toMatchObject({ network: 'mainnet', allowed: true });
  });

  it.each<[string, AccountRule['signers']]>([
    ['another agent', [{ ...agentSigner, key: toHex(Keypair.random().rawPublicKey()) }, guardSigner]],
    ['another guard', [agentSigner, { ...guardSigner, key: `01${'0'.repeat(64)}` }]],
    ['somebody else as well', [agentSigner, guardSigner, { address: thief }]],
    ['the guard alone', [guardSigner]],
    ['the agent at another verifier', [{ ...agentSigner, address: vault }, guardSigner]],
  ])('does nothing for a wallet whose rule names %s', async (_, signers) => {
    readRule.mockResolvedValue({ ...rule(), signers });
    const { buy, decisions, checkRisk } = await start();
    await expect(buy()).rejects.toThrow(/has not signed this payment|does not name the agent/);
    expect([checkRisk.mock.calls, decisions, paid]).toEqual([[], [], []]);
  });

  it('waits a moment for a rule that not every server knows yet, and refuses without one', async () => {
    const { buy } = await start();
    readRule.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect((await buy()).status).toBe(200);
    readRule.mockResolvedValue(null);
    await expect(buy()).rejects.toThrow(`${vault} has no such rule on Stellar Testnet`);
    readRule.mockRejectedValue(new LedgerError('The limits of rule 2 of this account cannot be read'));
    await expect(buy()).rejects.toThrow(/cannot be read/);
    expect(paid).toHaveLength(1);
  });

  it('buys for a vault as well, which has one rule without a number', async () => {
    const signers = [{ address: agent.publicKey() }, guardSigner];
    readRule.mockResolvedValue({ ...rule(), limits: undefined, signers });
    const { buy, checkRisk } = await start();
    await buy(order({ contextRuleId: undefined }));
    expect(readRule).toHaveBeenCalledWith(vault, undefined, 'testnet');
    expect(checkRisk.mock.calls[0]![0].purpose).toBeUndefined();
  });

  it('does not buy what looks like an attack', async () => {
    const { buy, decisions } = await start('INDIRECT_X402_INJECTION');
    await expect(buy()).rejects.toThrow(/^Blocked by VetoGuard \(INDIRECT_X402_INJECTION\)/);
    expect(decisions[0]).toMatchObject({ label: 'INDIRECT_X402_INJECTION', allowed: false });
    expect(paid).toEqual([]);
  });

  it.each([
    ['OFF_PURPOSE', false],
    ['UNSURE', true],
  ])('says what the owner would have to allow: %s', async (label, unsure) => {
    const { buy, decisions } = await start(label);
    const refusal = await buy().catch((err) => err);
    expect(refusal).toBeInstanceOf(PurposeError);
    const payment = { payTo: DEMO_MERCHANT, asset: XLM_SAC, amount: '100000', site: shop, item, path: '' };
    expect(refusal).toMatchObject({ purpose, unsure, payment });
    expect(decisions[0]).toMatchObject({ label, allowed: false });
    expect(paid).toEqual([]);
  });

  it('buys an item that the owner allowed by hand, and only this one from only this site', async () => {
    const chips = 'Casino chips, 100 pieces';
    const items = [allowedItem(shop, { path: '', description: chips })];
    const { buy, checkRisk } = await start();
    const other = await serve(shopListener, closers);
    readRule.mockResolvedValue(rule({ items }));
    await buy(order({}, { purchase: at(shop, offer({}, chips)) }));
    await buy(order({}, { purchase: at(shop, offer({}, `${chips}!`)) }));
    readRule.mockResolvedValue(rule({ items, sites: { [DEMO_MERCHANT]: other } }));
    await buy(order({}, { purchase: at(other, offer({}, chips)) }));
    const compared = checkRisk.mock.calls.map(([{ purpose }]) => purpose);
    expect(compared).toEqual([undefined, purpose, purpose]);
  });

  it.each<[string, () => object, RegExp]>([
    ['a payment that stays valid', () => signed(termsOf({ signatureExpirationLedger: LEDGER + 5000 })), /too long/],
    ['another network', () => ({ terms: { ...termsOf(), network: 'eip155:8453' } }), /does not buy on eip155/],
    ['no network', () => ({ terms: termsOf({ network: undefined }) }), /does not buy on undefined/],
    ['an invalid amount', () => ({ terms: termsOf({ amount: '-1' }) }), /invalid value/],
    ['an invalid nonce', () => ({ terms: termsOf({ nonce: '1e3' }) }), /invalid value/],
    ['a rule that cannot exist', () => ({ terms: termsOf({ contextRuleId: -1 }) }), /invalid value/],
    ['an unknown account version', () => ({ terms: { ...termsOf(), accountVersion: '0.9' } }), /invalid value/],
    ['no signature', () => ({ agentSignature: undefined }), /invalid value/],
    ['an oversized request', () => ({ intent: 'x'.repeat(300_000) }), /too large|broke/],
    ['no address', () => ({ purchase: undefined }), /invalid value/],
    ['an address that is none', () => ({ purchase: { url: 'weather' } }), /invalid value/],
  ])('refuses %s', async (_, over, message) => {
    const { buy, decisions } = await start();
    await expect(buy(order({}, over()))).rejects.toThrow(message);
    expect([decisions, paid]).toEqual([[], []]);
  });

  it('refuses what a web page could send, and says why it does not sign for others any more', async () => {
    const { url } = await start();
    const page = await fetch(`${url}/buy`, { method: 'POST', body: JSON.stringify(order()) });
    expect(page.status).toBe(415);
    const old = await fetch(`${url}/cosign`, { method: 'POST' });
    expect(old.status).toBe(410);
    expect(await old.json()).toEqual({ error: expect.stringMatching(/signature to nobody.+0\.4\.0/) });
  });

  it('refuses a wallet that expects another guard', async () => {
    const { buy } = await start();
    await expect(buy(order(), { publicKey: `01${'0'.repeat(64)}` })).rejects.toThrow(/another key/);
  });
});

describe('An agent whose guard buys', () => {
  it('is told when the guard is down, or older than itself', async () => {
    const { buy } = await start();
    const stop: Array<() => void> = [];
    const down = await serve(() => undefined, stop);
    stop[0]!();
    await expect(buy(order(), { url: `http://${down}` })).rejects.toThrow(
      /does not answer, so nothing was paid/
    );
    const old = await serve((_, res) => void res.writeHead(404).end('{"error":"Not found"}'), closers);
    await expect(buy(order(), { url: `http://${old}/` })).rejects.toThrow(/too old.+0\.4\.0/);
  });

  it('does not know whether it has paid if the guard disappears', async () => {
    const { buy } = await start();
    const gone = await serve((req) => void req.socket.destroy(), closers);
    await expect(buy(order(), { url: `http://${gone}` })).rejects.toThrow(AnswerLostError);
  });

  it('gets the reason of the contract, or the storage that it has to renew first', async () => {
    const { buy, decisions } = await start();
    const contractCode = VETO_ERROR_CODES.DailyCapExceeded;
    ledger.simulateTx.mockRejectedValueOnce(new LedgerError('The daily limit is used up', contractCode));
    await expect(buy()).rejects.toMatchObject({ message: 'The daily limit is used up', contractCode });
    expect(decisions[0]).toMatchObject({ allowed: false, reason: 'The daily limit is used up' });

    ledger.simulateTx.mockImplementationOnce(simulated(522_232));
    const err = await buy().catch((err) => err);
    expect(err).toBeInstanceOf(StorageError);
    const keys = err.entries.map((key: xdr.LedgerKey) => key.toXDR('base64'));
    expect(keys).toEqual([persistent.toXDR('base64')]);
    expect(paid).toEqual([]);
  });

  it('never has the guard key, and gets another vault for another guard', () => {
    const local = openAgentVault({ seed: 'agent' });
    const guarded = (guard: object) =>
      openAgentVault({ seed: 'agent', guard: { url: 'http://10.0.0.2:4402', publicKey, ...guard } });
    const remote = guarded({});
    expect(remote.riskSigner).toBeUndefined();
    expect(toHex(remote.riskCommitment)).toBe(publicKey);
    expect(remote.contractId).not.toBe(local.contractId);
    expect(() => guarded({ publicKey: `02${publicKey.slice(2)}` })).toThrow(/Invalid guard public key/);
    expect(() => guarded({ url: 'ftp://10.0.0.2' })).toThrow(/http/);
  });
});

describe('What the guard believes', () => {
  it('is what the shop says that it sells, not what the agent says', async () => {
    const { buy, checkRisk, decisions } = await start('OFF_PURPOSE');
    const chips = offer({}, 'Casino chips, 100 pieces');
    await expect(buy(order({}, { purchase: at(shop, chips) }))).rejects.toThrow(PurposeError);
    expect(checkRisk.mock.calls[0]![0].payload).toEqual(chips);
    const seen = { item: 'Casino chips, 100 pieces', claimed: item, allowed: false };
    expect(decisions[0]).toMatchObject(seen);
  });

  it.each([
    ['a higher amount', { amount: '900000' }],
    ['another recipient', { payTo: thief }],
    ['another asset', { asset: NETWORKS.testnet.usdc }],
  ])('is the price that the shop names, and not %s', async (_, over) => {
    const { buy, checkRisk, decisions } = await start();
    await expect(buy(order(over))).rejects.toThrow(/does not ask for this payment/);
    expect(checkRisk).not.toHaveBeenCalled();
    expect(decisions[0]).toMatchObject({ allowed: false, site: shop });
  });

  it('is about the payment that is made, and no other that the shop accepts', async () => {
    const { buy, checkRisk } = await start();
    const [other, own] = [offer({ network: 'eip155:8453' }), offer()];
    const accepts = [...other.accepts, ...own.accepts];
    await buy(order({}, { purchase: at(shop, { ...own, accepts }) }));
    expect(checkRisk.mock.calls[0]![0].payload).toEqual(own);
  });

  it('includes who pays the network fee, because the guard has no money', async () => {
    const { buy } = await start();
    const purchase = at(shop, offer({ extra: {} }));
    await expect(buy(order({}, { purchase }))).rejects.toThrow(/does not pay the network fee/);
  });

  it.each<[string, RequestListener, RegExp]>([
    ['sells nothing', (_, res) => res.end('free'), /HTTP 200 instead of a price/],
    ['gives an unreadable price', (_, res) => res.writeHead(402, { 'PAYMENT-REQUIRED': '???' }).end(), /could not ask the shop/],
    ['names no price', (_, res) => res.writeHead(402).end(), /does not ask for this payment/],
    ['only redirects', (_, res) => res.writeHead(302, { Location: '/' }).end(), /from one address to the next/],
    ['hangs up', (_, res) => void res.destroy(), /could not ask the shop: \S/],
    ['switches to another protocol', (_, res) => void res.socket!.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'), /without an answer/],
  ])('is nothing when the shop %s', async (_, listener, message) => {
    const { buy, checkRisk } = await start();
    const purchase = { url: `http://${await serve(listener, closers)}/` };
    await expect(buy(order({}, { purchase }))).rejects.toThrow(message);
    expect(checkRisk).not.toHaveBeenCalled();
  });
});

describe('The purchase', () => {
  /** A shop that notes every request, and answers a paid one like this. */
  async function open(sell: RequestListener = (_, res) => void res.end('sold')) {
    const seen: unknown[] = [];
    const host = await serve((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk)).on('end', () => {
        const { method, url, headers } = req;
        const isPaid = Boolean(headers['payment-signature']);
        seen.push([method, url, headers['content-type'], headers.accept, body, isPaid]);
        if (isPaid) sell(req, res);
        else res.writeHead(402, { 'PAYMENT-REQUIRED': encodeBase64Json(offer()) }).end();
      });
    }, closers);
    return { host, seen, from: order({}, { purchase: { url: `http://${host}/` } }) };
  }

  it('is the request that the guard checked, so nobody can swap the goods afterwards', async () => {
    const { host, seen } = await open();
    const redirect = { Location: `http://${host}/buy` };
    const moved = await serve((_, res) => void res.writeHead(307, redirect).end(), closers);
    const { buy, decisions } = await start();
    const about = { method: 'POST', contentType: 'text/plain', accept: 'text/csv', body: 'Jakarta' };
    const { body } = await buy(order({}, { purchase: { url: `http://${moved}/`, ...about } }));
    expect(body).toBe('sold');
    const request = ['POST', '/buy', 'text/plain', 'text/csv', 'Jakarta'];
    expect(seen).toEqual([[...request, false], [...request, true]]);
    expect(decisions[0]).toMatchObject({ site: host });
  });

  it('is paid with MPP if the shop speaks that', async () => {
    const charge = { amount: '100000', currency: 'XLM', recipient: DEMO_MERCHANT };
    const request = encodeBase64UrlNoPad({ ...charge, methodDetails: { feePayer: true } });
    const challenge = { id: 'f'.repeat(32), realm: 'shop', method: 'stellar', intent: 'charge', request };
    const text = Object.entries(challenge).map(([key, value]) => `${key}="${value}"`).join(', ');
    const credentials: Record<string, unknown>[] = [];
    const host = await serve(({ headers: { authorization } }, res) => {
      if (authorization) credentials.push(parseAuthorizationPayment(authorization));
      if (authorization) res.writeHead(200, { 'Payment-Receipt': 'receipt' }).end('sold');
      else res.writeHead(402, { 'WWW-Authenticate': `Payment ${text}` }).end();
    }, closers);
    const { buy, decisions } = await start();
    const purchase = { url: `http://${host}/` };
    const { body, headers } = await buy(order({}, { purchase }));
    expect([body, headers.get('payment-receipt')]).toEqual(['sold', 'receipt']);
    const source = `did:pkh:${NETWORKS.testnet.id}:${vault}`;
    expect(credentials).toEqual([expect.objectContaining({ challenge, source })]);
    const { transaction } = credentials[0]!.payload as { transaction: string };
    const tx = TransactionBuilder.fromXDR(transaction, NETWORKS.testnet.passphrase);
    // The shop sends the payment. The specification asks for nobody's account in it.
    expect('source' in tx && tx.source).toBe(NOBODY);
    // Its text has a number that is new every time.
    expect(decisions[0]).not.toHaveProperty('claimed');
    const more = order({ amount: '100001' }, { purchase });
    await expect(buy(more)).rejects.toThrow(/does not ask for this payment/);
  });

  it('is paid with x402 even if the MPP price next to it is unreadable', async () => {
    const price = { 'PAYMENT-REQUIRED': encodeBase64Json(offer()), 'WWW-Authenticate': 'Payment id="1"' };
    const host = await serve(({ headers }, res) => {
      if (headers['payment-signature']) res.end('sold');
      else res.writeHead(402, price).end();
    }, closers);
    const { buy } = await start();
    expect((await buy(order({}, { purchase: { url: `http://${host}/` } }))).body).toBe('sold');
  });

  it.each<[number, Record<string, string>, string]>([
    [402, { 'PAYMENT-REQUIRED': 'reason' }, '{"error":"too late"}'],
    [500, {}, 'Out of order'],
    [303, { Location: '/receipt' }, ''],
    [204, {}, ''],
  ])('brings back the answer of the shop as it is: HTTP %i', async (status, headers, body) => {
    const { from } = await open((_, res) => void res.writeHead(status, headers).end(body));
    const { buy } = await start();
    const answer = await buy(from);
    expect(answer).toMatchObject({ status, body });
    const passed = Object.keys(headers).map((name) => answer.headers.get(name));
    expect(passed).toEqual(Object.values(headers));
  });

  it('ends when the shop never stops to answer', async () => {
    const { from } = await open((_, res) => {
      // Lets others have a turn in between. On Linux, `write` alone would never do that.
      const more = () => void (res.destroyed || res.write('x'.repeat(1_000_000), () => setImmediate(more)));
      more();
    });
    const { buy } = await start();
    await expect(buy(from)).rejects.toThrow();
  });

  it('is sent again when the connection breaks, because the ledger accepts it only once', async () => {
    let failures = 2;
    const { from, host, seen } = await open((_, res) => {
      failures -= 1;
      if (failures >= 0) res.destroy();
      else res.end('sold');
    });
    const { buy } = await start();
    expect(await buy(from)).toMatchObject({ body: 'sold', attempts: 3 });
    expect(seen).toHaveLength(4);
    failures = 9;
    const lost = await buy(from).catch((err) => err);
    expect(lost).toBeInstanceOf(AnswerLostError);
    expect(lost.message).toContain(`The connection to ${host} broke while paying`);
  });
});

describe('The site of a shop', () => {
  it.each([
    ['shop.example', ['www.shop.example'], true],
    ['api.shop.example', ['other.example', 'shop.example'], true],
    ['myshop.example', ['shop.example'], false],
    ['shop.example.evil.example', ['shop.example'], false],
  ])('%s is one of %j: %s', (site, known, expected) => {
    expect(isKnownSite(site, known)).toBe(expected);
  });

  it('is the one on the ledger, whoever buys first', async () => {
    const fake = await serve(shopListener, closers);
    readRule.mockResolvedValue(rule({ sites: { [DEMO_MERCHANT]: shop } }));
    const { buy, checkRisk } = await start();
    // The page of an attacker names the payment address of the shop, but describes something else.
    await expect(buy(order({}, { purchase: at(fake, offer()) }))).rejects.toThrow(
      `${DEMO_MERCHANT} belongs to ${shop}, but this purchase is from ${fake}`
    );
    expect(checkRisk).not.toHaveBeenCalled();
    expect((await buy()).status).toBe(200);
  });

  it('is remembered from the first purchase if the ledger has none', async () => {
    const shops = new Map<string, readonly string[]>();
    const refusing = await start('OFF_PURPOSE', { shops });
    await expect(refusing.buy()).rejects.toThrow(PurposeError);
    expect(shops.size).toBe(0);
    const { buy } = await start('SAFE', { shops });
    await buy();
    expect([...shops]).toEqual([[DEMO_MERCHANT, [shop]]]);
    const fake = await serve(shopListener, closers);
    await expect(buy(order({}, { purchase: at(fake, offer()) }))).rejects.toThrow(/belongs to/);
  });

  it('is remembered for each wallet alone if a guard serves many', async () => {
    const identity = 'ab'.repeat(32);
    const enclave = { identity, proof: {} as never, program: '' };
    const program = { address: NETWORKS.testnet.enclaveVerifierId, key: identity };
    const wrong = order({}, { purchase: at(await serve(shopListener, closers), offer()) });
    const other = openTestnetVault({ seed: 'another owner' }).contractId;

    const shared = await start('SAFE', { enclave });
    readRule.mockResolvedValue({ ...rule(), signers: [agentSigner, program] });
    // Whoever comes first may tell the guard a wrong site, but only for the own wallet.
    await shared.buy(wrong);
    await expect(shared.buy()).rejects.toThrow(/belongs to/);
    expect((await shared.buy(order({ vault: other }))).status).toBe(200);

    const own = await start();
    readRule.mockResolvedValue(rule());
    await own.buy(wrong);
    await expect(own.buy(order({ vault: other }))).rejects.toThrow(/belongs to/);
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
  ])('is not in the network of the guard, unless the owner allows it: %s', async (url, message) => {
    const { buy, decisions } = await start('SAFE', { allowPrivateShops: false });
    await expect(buy(order({}, { purchase: { url } }))).rejects.toThrow(message);
    expect(decisions[0]).toMatchObject({ allowed: false, reason: expect.stringMatching(message) });
  });

  it('has an address that is public', () => {
    const answers = (list: string[]) => list.map(isPublicAddress);
    expect(answers(['93.184.215.14', '172.32.0.1', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'])).toEqual([true, true, true]);
    const hidden = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255'];
    expect(answers(hidden)).toEqual(hidden.map(() => false));
    const hidden6 = ['::', '::1', 'fc00::1', 'fe80::1', 'ff02::1', '::ffff:93.184.215.14', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1'];
    expect(answers(hidden6)).toEqual(hidden6.map(() => false));
  });

  it('is reached only at the public addresses of its name', async () => {
    const find = (host: string, all: boolean) =>
      new Promise((done) => lookupPublic(host, { all }, (err, address) => done(err?.message ?? address)));
    expect(await find('shop.test', true)).toEqual([{ address: '104.18.7.25', family: 4 }]);
    expect(await find('shop.test', false)).toBe('104.18.7.25');
    expect(await find('inside.test', true)).toMatch(/not on the public internet/);
  });
});

describe('A crowd in front of the guard', () => {
  const nonces = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1));

  it('gets only a share for each wallet, so the others are still served', async () => {
    const { buy, checkRisk } = await start();
    // The AI takes until two orders are refused, so all six are there at the same time.
    let answer!: () => void;
    const thinking = new Promise<void>((done) => (answer = done));
    checkRisk.mockImplementationOnce(() => thinking.then(() => ({ label: 'SAFE', allowed: true })));
    const reasons: string[] = [];
    const refused = (err: unknown) => {
      if (reasons.push(String(err)) === 2) answer();
    };
    await Promise.all(nonces(6).map((nonce) => buy(order({ nonce })).catch(refused)));
    expect(reasons).toEqual([1, 2].map(() => expect.stringMatching(/Only 4 at a time/)));
    for (const nonce of nonces(24)) await buy(order({ nonce }));
    await expect(buy()).rejects.toThrow(/Only 30 per minute/);
    const other = openTestnetVault({ seed: 'an honest visitor' }).contractId;
    expect((await buy(order({ vault: other }))).status).toBe(200);
  });

  it('asks the AI only once about the same thing, unless that has failed', async () => {
    const { buy, checkRisk } = await start();
    const other = openTestnetVault({ seed: 'an honest visitor' }).contractId;
    checkRisk.mockRejectedValueOnce(new Error('out of memory'));
    await expect(buy()).rejects.toThrow('out of memory');
    await Promise.all([buy(), buy(order({ nonce: '43' })), buy(order({ vault: other }))]);
    expect(checkRisk).toHaveBeenCalledTimes(2);
    expect(paid).toHaveLength(3);
    await buy(order({}, { intent: 'Buy something else' }));
    readRule.mockResolvedValue(rule({ purpose: 'Coffee' }));
    await buy();
    expect(checkRisk).toHaveBeenCalledTimes(4);
  });

  it('costs nothing once it has gone: no check, and no payment', async () => {
    let answer!: () => void;
    const asked = new Promise<void>((done) => (answer = done));
    let sold = 0;
    const host = await serve(async ({ headers }, res) => {
      if (headers['payment-signature']) sold += 1;
      await asked;
      res.writeHead(402, { 'PAYMENT-REQUIRED': encodeBase64Json(offer()) }).end();
    }, closers);
    const { url, buy, checkRisk } = await start();
    const body = JSON.stringify({
      ...order({ nonce: '43' }, { purchase: { url: `http://${host}/` } }),
      guardPublicKey: publicKey,
    });
    const leaving = new AbortController();
    const gone = fetch(`${url}/buy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: leaving.signal,
    }).catch((err: Error) => err.name);
    await vi.waitFor(() => expect(readRule).toHaveBeenCalled());
    leaving.abort();
    expect(await gone).toBe('AbortError');
    await new Promise((done) => setTimeout(done, 50));
    answer();
    // The next one shows that the guard has come past this place.
    expect((await buy()).status).toBe(200);
    expect(checkRisk).toHaveBeenCalledTimes(1);
    expect(sold).toBe(0);
  });

  it('cannot use up the share of a wallet without the key of its agent', async () => {
    const { buy } = await start();
    const stranger = Keypair.random();
    for (const nonce of nonces(31)) {
      const forged = { ...order(), ...signed(termsOf({ nonce }), stranger) };
      await expect(buy(forged)).rejects.toThrow(/has not signed/);
    }
    expect((await buy()).status).toBe(200);
  });
});
