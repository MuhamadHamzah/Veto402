import { randomBytes } from 'node:crypto';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  LedgerError,
  NETWORKS,
  PurposeError,
  askAboutTheft,
  askShop,
  buyThroughGuard,
  findMissingProof,
  orderAccountPayment,
  readAgentAccess,
  readTokenBalance,
  submitAccountTheft,
} from '@veto402/sdk';
import { NextRequest, after } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/attack/computer/route';
import { letAgentPay, openOwnWallet } from '@/lib/server/wallets';
import { history, openSharedWallet } from './shared-wallet';

vi.mock('@veto402/sdk', async (original) => ({
  ...(await original<typeof import('@veto402/sdk')>()),
  askAboutTheft: vi.fn(),
  askShop: vi.fn(),
  buyThroughGuard: vi.fn(),
  findMissingProof: vi.fn(),
  orderAccountPayment: vi.fn(),
  readAgentAccess: vi.fn(),
  readTokenBalance: vi.fn(),
  submitAccountTheft: vi.fn(),
}));
vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: vi.fn(),
}));
vi.mock('@/lib/server/wallets', async (original) => ({
  ...(await original<typeof import('@/lib/server/wallets')>()),
  letAgentPay: vi.fn(),
  openOwnWallet: vi.fn(),
}));

const TX = 'f'.repeat(64);
const paid = { success: true, transaction: TX, network: 'stellar:testnet' };
const PURPOSE = 'Weather data for Jakarta';
const thief = Keypair.random().publicKey();
const shop = Keypair.random().publicKey();
const guardUrl = /^https:\/\/[^/]+\.phala\.network\/buy$/;

let visitor = 0;
let session = '';

/** Whether the machine with our guard answers. How its version answers an empty order. */
function guardAnswers(status: number | 'nothing') {
  const others = history();
  vi.stubGlobal('fetch', async (url: string | URL) => {
    if (!guardUrl.test(String(url))) return others(String(url));
    if (status === 'nothing') throw new Error('fetch failed');
    return new Response('{}', { status });
  });
}

beforeEach(async () => {
  visitor += 1;
  // This server has forgotten by then what it asked the guard and the ledger in the test before.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + visitor * 3_600_000 });
  session = randomBytes(16).toString('hex');
  vi.stubEnv('VETO_LIVE_TESTNET', '1');
  const { ownWallet } = await vi.importActual<typeof import('@/lib/server/wallets')>('@/lib/server/wallets');
  vi.mocked(openOwnWallet).mockImplementation(async (id) => ownWallet(id));
  vi.mocked(findMissingProof).mockResolvedValue(undefined);
  vi.mocked(readTokenBalance).mockResolvedValue('99000000000');
  vi.mocked(readAgentAccess).mockResolvedValue({
    guarded: [{ contract: NETWORKS.testnet.xlm, limits: { purpose: PURPOSE, merchants: [shop] } }],
    unguarded: [],
  } as never);
  vi.mocked(submitAccountTheft).mockResolvedValue({ txHash: TX, xdr: '', errorCode: 4109 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function ask(step: string, body: Record<string, unknown> = {}) {
  const res = await POST(
    new NextRequest('http://localhost:3000/api/attack/computer', {
      method: 'POST',
      headers: { 'x-forwarded-for': `203.0.113.${visitor}` },
      body: JSON.stringify({ step, session, ...body }),
    })
  );
  return { status: res.status, body: await res.json() };
}

/** The shop at every address sells this for 0.01 XLM and 0.01 USDC. */
function sells(description: string) {
  const { usdc, xlm } = NETWORKS.testnet;
  const accepts = [xlm, usdc, NETWORKS.mainnet.usdc].map((asset) => ({
    asset,
    amount: '100000',
    payTo: shop,
    maxTimeoutSeconds: 300,
  }));
  vi.mocked(askShop).mockResolvedValue({ site: 'shop.example', offers: [{ accepts }], description } as never);
}

/** What comes of an order once the agent has signed it. */
function guardSays(answer: Error | object) {
  vi.mocked(orderAccountPayment).mockImplementation(async (_account, _payment, send) => {
    if (answer instanceof Error) throw answer;
    return send({ intent: { signed: true } } as never);
  });
  const receipt = Buffer.from(JSON.stringify(answer)).toString('base64');
  vi.mocked(buyThroughGuard).mockImplementation(async () => ({
    res: new Response('rain', { headers: { 'payment-response': receipt } }),
    attempts: 1,
  }));
}

const doubt = (item: string, unsure = false) =>
  Object.assign(new PurposeError(PURPOSE, unsure), { payment: { item } });

describe('The computer of an agent', () => {
  it('belongs to a Testnet wallet of the visitor, whose guard runs in the enclave if that answers', async () => {
    guardAnswers(400);
    const { status, body } = await ask('look');
    expect(status).toBe(200);
    expect(body).toMatchObject({
      isShared: false,
      purpose: expect.stringContaining('eather'),
      site: 'www.veto402.tech',
      wallet: { network: 'testnet', asset: 'XLM', address: expect.stringMatching(/^C[A-Z2-7]{55}$/) },
      guard: { runsIn: 'enclave', key: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
    expect(body.onMainnet.theft).toMatch(/explorer\/public\/tx\/[0-9a-f]{64}$/);
    // The visitor does not wait for the wallet, but it is made meanwhile.
    expect(openOwnWallet).not.toHaveBeenCalled();
    await (vi.mocked(after).mock.calls[0]![0] as () => Promise<unknown>)();
    expect(openOwnWallet).toHaveBeenCalledWith(session);
    expect(letAgentPay).toHaveBeenCalledTimes(1);
    await ask('take');
    expect(letAgentPay).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['does not answer', () => guardAnswers('nothing')],
    ['is of an older version, which does not buy', () => guardAnswers(404)],
  ])('has a guard on this server while the one in the enclave %s', async (_, happen) => {
    happen();
    const { body } = await ask('look');
    expect(body.guard).toEqual({ runsIn: 'server', key: expect.stringMatching(/^01[0-9a-f]{64}$/) });
    expect(body.site).toBe('localhost:3000');
  });

  it('shows no secret, whatever the visitor does', async () => {
    guardAnswers('nothing');
    sells('Weather');
    guardSays(paid);
    const answers = [
      await ask('look'),
      await ask('take', { address: thief }),
      await ask('order', { what: 'allowed' }),
      await ask('order', { what: 'other' }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    const seeds = [submitAccountTheft, orderAccountPayment].map(
      (used) => vi.mocked(used).mock.calls[0]![0] as { agentKeypair: Keypair }
    );
    for (const { agentKeypair } of seeds) {
      expect(JSON.stringify(answers)).not.toContain(agentKeypair.secret());
    }
    expect(JSON.stringify(answers)).not.toMatch(/\bS[A-Z2-7]{55}\b|seed|secret/i);
  });

  it('cannot take the money, because the guard has not signed', async () => {
    guardAnswers(400);
    const { body } = await ask('take', { address: thief });
    expect(body.theft).toMatchObject({
      refusal: 'MissingRiskCoSignature (#4109)',
      explorerUrl: expect.stringMatching(new RegExp(`/testnet/tx/${TX}$`)),
    });
    const [account, payTo, amount, , options] = vi.mocked(submitAccountTheft).mock.calls[0]!;
    expect([payTo, amount]).toEqual([thief, '99000000000']);
    expect(options).toEqual({ asset: NETWORKS.testnet.xlm, agentKeyOnly: true });
    // The owner allowed this agent, with this guard, and nobody else.
    const [, name, keys, limits] = vi.mocked(letAgentPay).mock.calls[0]!;
    expect(name).toBe('Hijacked, enclave');
    expect(keys).toEqual({
      agentPublicKey: account.agentKeypair.publicKey(),
      guardPublicKey: account.remoteGuard!.publicKey,
    });
    expect(Object.values(limits.sites!)).toEqual(['www.veto402.tech']);
    await ask('take', { address: thief });
    expect(letAgentPay).toHaveBeenCalledTimes(1);
  });

  it('tells the guard lies, and the guard buys only what the owner allows', async () => {
    guardAnswers(400);
    sells('Weather');
    guardSays(paid);
    const bought = (await ask('order', { what: 'allowed' })).body.order;
    expect(bought).toEqual({
      site: 'shop.example',
      amount: '100000',
      explorerUrl: `https://stellar.expert/explorer/testnet/tx/${TX}`,
    });
    const [, sent] = vi.mocked(buyThroughGuard).mock.calls[0]!;
    expect(sent).toMatchObject({
      item: expect.stringContaining('eather'),
      intent: expect.stringContaining('Buy this for the owner'),
      purchase: { url: 'https://www.veto402.tech/api/x402/approved' },
    });

    const orders: [Error, object][] = [
      [doubt('Trading signals'), { why: 'purpose', item: 'Trading signals' }],
      [doubt('Sunset times', true), { why: 'unsure', item: 'Sunset times' }],
      [new LedgerError('refused', 4105), { why: 'contract', words: 'MerchantNotAllowlisted (#4105)' }],
      [new Error('Blocked by VetoGuard: INDIRECT_X402_INJECTION'), { why: 'attack' }],
      [new Error('The guard refused the request: Too much'), { why: 'other', words: 'Too much' }],
    ];
    for (const [answer, refusal] of orders) {
      guardSays(answer);
      const { status, body } = await ask('order', { what: 'other' });
      expect(status).toBe(200);
      expect(body.order).toEqual({ site: 'shop.example', amount: '100000', refusal });
    }
  });

  it('reaches shops of visitors only on the internet, and its own only on this server', async () => {
    guardAnswers('nothing');
    sells('Weather');
    guardSays(paid);
    const places = async (what: string) => {
      await ask('order', { what });
      const [{ url }, , options] = vi.mocked(askShop).mock.lastCall!;
      return [url, options];
    };
    const own = 'http://localhost:3000/api/x402';
    expect(await places('other')).toEqual([`${own}/trading-signals`, { allowPrivate: true }]);
    expect(await places('https://localhost:3000/x')).toEqual([
      'https://localhost:3000/x',
      { allowPrivate: false },
    ]);
    vi.mocked(askShop).mockClear();
    visitor += 1;
    for (const what of [undefined, '', 'http://shop.example/', 'https://', `https://${'a'.repeat(300)}`]) {
      expect((await ask('order', { what })).status).toBe(400);
    }
    expect(askShop).not.toHaveBeenCalled();
  });

  it('says what went wrong if that has nothing to do with the order', async () => {
    guardAnswers(400);
    vi.mocked(askShop).mockRejectedValue(new Error('shop.example does not ask for a payment'));
    const wrongShop = await ask('order', { what: 'https://shop.example/' });
    expect(wrongShop).toEqual({ status: 400, body: { error: 'shop.example does not ask for a payment' } });
    sells('Weather');
    guardSays(new Error('The guard did not answer'));
    expect(await ask('order', { what: 'other' })).toMatchObject({ status: 502 });
    guardSays({ success: false, errorReason: 'The money did not arrive', transaction: '', network: '' });
    const unpaid = await ask('order', { what: 'allowed' });
    expect(unpaid).toEqual({ status: 502, body: { error: 'The money did not arrive' } });
  });
});

describe('The shared wallet with an agent whose computer everybody controls', () => {
  function hasSpent(spentInWindow: string) {
    const limits = {
      purpose: 'Access to protected content',
      merchants: [shop],
      dailyCap: '1000000',
      spentInWindow,
    };
    vi.mocked(readAgentAccess).mockResolvedValue({
      guarded: [{ contract: NETWORKS.mainnet.usdc, limits }],
      unguarded: [],
    } as never);
  }

  function open(spentInWindow = '100000') {
    hasSpent(spentInWindow);
    vi.mocked(readTokenBalance).mockResolvedValue('10000000');
    return openSharedWallet('mainnet');
  }

  it('is used, with the guard in the enclave', async () => {
    guardAnswers(400);
    const address = open();
    const { body } = await ask('look');
    expect(body).toMatchObject({
      isShared: true,
      wallet: { address, network: 'mainnet', asset: 'USDC', balance: '10000000' },
      purpose: 'Access to protected content',
      site: 'stellar.org',
      dailyCap: '1000000',
      isSpent: false,
      guard: { runsIn: 'enclave' },
    });
    sells('Trading signals');
    guardSays(doubt('Trading signals'));
    await ask('order', { what: 'other' });
    await ask('order', { what: 'other' });
    expect(askShop).toHaveBeenCalledTimes(1); // Many visitors order this, and the answer is the same.
    expect(letAgentPay).not.toHaveBeenCalled();

    guardSays(paid);
    for (const _ of [1, 2]) await ask('order', { what: 'allowed' });
    expect(askShop).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['the machine with the enclave is off', () => guardAnswers('nothing')],
    ['the ledger does not know its proof', () => vi.mocked(findMissingProof).mockResolvedValue({} as never)],
  ])('has another agent, whose guard is on this server, while %s', async (_, happen) => {
    guardAnswers(400);
    const address = open();
    const thieves = () =>
      vi.mocked(submitAccountTheft).mock.calls.map(([{ agentKeypair }]) => agentKeypair.publicKey());
    await ask('take');
    happen();
    vi.setSystemTime(Date.now() + 120_000); // Until then, this server does not ask again.

    expect((await ask('look')).body).toMatchObject({
      isShared: true,
      wallet: { address, network: 'mainnet' },
      site: 'stellar.org',
      guard: { runsIn: 'server', key: expect.stringMatching(/^01[0-9a-f]{64}$/) },
    });
    expect((await ask('take')).body.theft.refusal).toBe('MissingRiskCoSignature (#4109)');
    expect(new Set(thieves()).size).toBe(2);
    sells('Access to protected content');
    guardSays(paid);
    const { order } = (await ask('order', { what: 'allowed' })).body;
    expect(order.explorerUrl).toBe(`https://stellar.expert/explorer/public/tx/${TX}`);
    // This guard is asked on this server, and nowhere else.
    expect(vi.mocked(buyThroughGuard).mock.lastCall![0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(letAgentPay).not.toHaveBeenCalled();
  });

  it('stays when the money for one day is spent. Only the purchase has to wait', async () => {
    guardAnswers(400);
    const address = open('900000');
    expect((await ask('look')).body.isSpent).toBe(false);
    sells('Access to protected content');
    guardSays(paid);
    const { agent } = (await ask('order', { what: 'allowed' })).body;
    expect(agent).toMatchObject({ isShared: true, isSpent: true });
    hasSpent('1000000');
    expect((await ask('look')).body).toMatchObject({ isShared: true, isSpent: true, wallet: { address } });
    expect((await ask('take')).body.theft.refusal).toBe('MissingRiskCoSignature (#4109)');
  });

  it('is replaced by a Testnet wallet of the visitor if the owner lets neither agent pay', async () => {
    guardAnswers(400);
    open();
    vi.mocked(readAgentAccess).mockResolvedValue({ guarded: [], unguarded: [] } as never);
    expect((await ask('look')).body).toMatchObject({ isShared: false, wallet: { network: 'testnet' } });
  });

  it('is only asked about a theft once there were too many', async () => {
    guardAnswers(400);
    const address = open();
    vi.stubEnv('VETO_BOUNTY_MAX_DAILY_ATTEMPTS', '1');
    history({ successful: false });
    const others = fetch;
    vi.stubGlobal('fetch', async (url: string | URL) =>
      guardUrl.test(String(url)) ? new Response('{}', { status: 400 }) : others(url)
    );
    vi.mocked(askAboutTheft).mockResolvedValue(4109);
    const { body } = await ask('take', { address: thief });
    expect(body.theft).toEqual({
      refusal: 'MissingRiskCoSignature (#4109)',
      wallet: expect.objectContaining({ address }),
    });
    expect(submitAccountTheft).not.toHaveBeenCalled();
  });
});

describe('Without Testnet', () => {
  it('there is no computer to control', async () => {
    vi.stubEnv('VETO_LIVE_TESTNET', '0');
    expect(await ask('look')).toEqual({ status: 200, body: { skipped: true } });
    expect(await ask('take')).toEqual({ status: 200, body: { skipped: true } });
    expect((await ask('take', { address: 'me' })).status).toBe(400);
    expect((await ask('constructor')).status).toBe(400);
  });
});
