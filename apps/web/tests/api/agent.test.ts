import { NextRequest } from 'next/server';
import {
  LedgerError,
  PurposeError,
  VetoX402Client,
  XLM_SAC,
  findMissingProof,
  readSmartAccount,
  submitAccountTheft,
} from '@veto402/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/agent/route';
import { GET as enclave } from '@/app/api/guard/enclave/route';

vi.mock('@veto402/sdk', async (original) => ({
  ...(await original<typeof import('@veto402/sdk')>()),
  findMissingProof: vi.fn(),
  readSmartAccount: vi.fn(),
  submitAccountTheft: vi.fn(),
}));

const session = 'ab'.repeat(16);
const origin = 'http://localhost:3000';
let tests = 0;

async function ask(body: unknown) {
  const res = await POST(
    new NextRequest(`${origin}/api/agent`, { method: 'POST', body: JSON.stringify(body) })
  );
  return { status: res.status, body: await res.json() };
}

/** How the machine with our guard answers an order without content. Without a status, it is off. */
function guardAnswers(status?: number) {
  vi.stubGlobal('fetch', async () => {
    if (!status) throw new Error('fetch failed');
    return new Response('{}', { status });
  });
}

beforeEach(() => {
  tests += 1;
  // This server has forgotten by then what the guard said in the test before.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + tests * 3_600_000 });
  vi.stubEnv('VETO_LIVE_TESTNET', '1');
  vi.mocked(findMissingProof).mockResolvedValue(undefined);
  vi.mocked(submitAccountTheft).mockResolvedValue({ txHash: 'f'.repeat(64), xdr: '', errorCode: 4109 });
  guardAnswers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const local = {
  agentPublicKey: expect.stringMatching(/^G[A-Z2-7]{55}$/),
  guardPublicKey: expect.stringMatching(/^01[0-9a-f]{64}$/),
  site: 'localhost:3000',
};

describe('/api/agent', () => {
  it('has the same keys for one visitor, and others for the next', async () => {
    const first = await ask({ step: 'keys', session });
    expect(first.body).toEqual([local]);
    expect(await ask({ step: 'keys', session })).toEqual(first);
    const [other] = (await ask({ step: 'keys', session: 'cd'.repeat(16) })).body;
    expect(other.agentPublicKey).not.toBe(first.body[0].agentPublicKey);
    expect(other.guardPublicKey).not.toBe(first.body[0].guardPublicKey);
  });

  it('prefers the guard in the enclave, as long as that buys by itself', async () => {
    guardAnswers(400);
    const [best, second] = (await ask({ step: 'keys', session })).body;
    expect(best).toEqual({
      agentPublicKey: second.agentPublicKey,
      guardPublicKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      site: 'www.veto402.tech',
    });
    expect(second).toEqual(local);
  });

  it('acts only for a random session and on a contract, and only on Testnet', async () => {
    vi.stubEnv('VETO_LIVE_TESTNET', '0');
    const valid = { step: 'steal', session, wallet: XLM_SAC };
    for (const step of ['keys', 'prepare', 'buy', 'doubt', 'stray', 'steal']) {
      expect(await ask({ ...valid, step })).toEqual({ status: 200, body: { skipped: true } });
    }
    for (const change of [
      { session: 'default' },
      { session: undefined },
      { wallet: undefined },
      { wallet: 'GBTUYIKZIZUJBEVT2HBRQ46CNKGWVAD5L7E5GMAENLE7B425EUM6U7US' },
      { step: 'constructor' },
      { step: undefined },
    ]) {
      expect((await ask({ ...valid, ...change })).status).toBe(400);
    }
    expect((await ask(null)).status).toBe(400);
  });
});

describe('What the demo agent orders', () => {
  const payment = {
    payTo: 'GSHOP',
    asset: XLM_SAC,
    amount: '100000',
    site: 'localhost:3000',
    path: '/api/x402/sunset',
    item: 'Sunset times',
  };
  const offer = { site: payment.site, path: payment.path, description: payment.item };
  const order = (step: string) => ask({ step, session, wallet: XLM_SAC });
  const shopIs = (answer: () => Promise<unknown>) =>
    vi.spyOn(VetoX402Client.prototype, 'pay').mockImplementation(answer as never);

  beforeEach(() => vi.mocked(readSmartAccount).mockResolvedValue(null));

  it('is bought at the shop that its guard can reach', async () => {
    const risk = { label: 'SAFE', allowed: true, latencyMs: 9 };
    const pay = shopIs(async () => ({ risk, payment, settledOnChain: true, explorerUrl: 'https://tx' }));
    const { body } = await order('buy');
    expect(body).toEqual({ payTo: 'GSHOP', amount: '100000', explorerUrl: 'https://tx', guard: risk });
    guardAnswers(400);
    vi.setSystemTime(Date.now() + 3_600_000);
    await order('doubt');
    expect(pay.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/api/x402/approved`,
      'https://www.veto402.tech/api/x402/sunset',
    ]);
  });

  it('waits for the owner if the guard is not sure', async () => {
    shopIs(async () => {
      throw Object.assign(new PurposeError('Weather data', true), { payment });
    });
    const { body } = await order('doubt');
    expect(body).toEqual({ payTo: 'GSHOP', amount: '100000', purpose: 'Weather data', unsure: true, offer });
    expect(submitAccountTheft).not.toHaveBeenCalled();
  });

  it('is refused by the contract if the agent goes on without its guard', async () => {
    shopIs(async () => {
      throw Object.assign(new PurposeError('Weather data'), { payment });
    });
    const { body } = await order('stray');
    expect(body).toMatchObject({
      purpose: 'Weather data',
      unsure: false,
      offer,
      refusal: 'MissingRiskCoSignature (#4109)',
      explorerUrl: expect.stringMatching(/f{64}$/),
    });
    expect(vi.mocked(submitAccountTheft).mock.calls[0]).toMatchObject([{}, 'GSHOP', '100000', undefined, { agentKeyOnly: true }]);
  });

  it('is refused if the owner allows less, and fails if the shop does', async () => {
    shopIs(async () => {
      throw Object.assign(new LedgerError('Too much', 4106), { payment });
    });
    expect((await order('buy')).body).toEqual({
      payTo: 'GSHOP',
      amount: '100000',
      refusal: 'PerTxCapExceeded (#4106)',
    });
    shopIs(async () => {
      throw new Error('The shop is closed');
    });
    expect(await order('buy')).toEqual({ status: 502, body: { error: 'The shop is closed' } });
  });
});

describe('/api/guard/enclave', () => {
  const read = async (network: string) =>
    (await enclave(new NextRequest(`${origin}/api/guard/enclave?network=${network}`))).json();

  it('says how agents reach our guard, and whether it can buy on that network', async () => {
    guardAnswers(400);
    expect(await read('mainnet')).toEqual({
      url: expect.stringMatching(/^https:/),
      publicKey: expect.stringMatching(/^[0-9a-f]{64}$/),
      isUp: true,
    });
    vi.setSystemTime(Date.now() + 3_600_000);
    // On Mainnet, somebody has to pay for its proof first. On Testnet, the agent does that itself.
    vi.mocked(findMissingProof).mockResolvedValue({} as never);
    expect((await read('mainnet')).isUp).toBe(false);
    expect((await read('testnet')).isUp).toBe(true);
    vi.setSystemTime(Date.now() + 3_600_000);
    guardAnswers(404);
    expect((await read('testnet')).isUp).toBe(false);
  });

  it('does not ask without Testnet', async () => {
    vi.stubEnv('VETO_LIVE_TESTNET', '0');
    guardAnswers(400);
    expect((await read('testnet')).isUp).toBe(false);
  });
});
