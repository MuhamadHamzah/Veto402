import { NextRequest } from 'next/server';
import { XLM_SAC } from '@veto402/sdk';
import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/agent/route';

async function ask(body: unknown) {
  const res = await POST(
    new NextRequest('http://127.0.0.1:3000/api/agent', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  );
  return { status: res.status, body: await res.json() };
}

const session = 'ab'.repeat(16);

describe('/api/agent', () => {
  it('has the same keys for one visitor, and others for the next', async () => {
    vi.stubEnv('VETO_LIVE_TESTNET', '1');
    const first = await ask({ step: 'keys', session });
    expect(first.body).toEqual({
      agentPublicKey: expect.stringMatching(/^G[A-Z2-7]{55}$/),
      guardPublicKey: expect.stringMatching(/^01[0-9a-f]{64}$/),
    });
    expect(await ask({ step: 'keys', session })).toEqual(first);
    const other = await ask({ step: 'keys', session: 'cd'.repeat(16) });
    expect(other.body.agentPublicKey).not.toBe(first.body.agentPublicKey);
    expect(other.body.guardPublicKey).not.toBe(first.body.guardPublicKey);
    vi.unstubAllEnvs();
  });

  it('acts only for a random session and on a contract, and only on Testnet', async () => {
    const valid = { step: 'steal', session, wallet: XLM_SAC };
    for (const step of ['buy', 'stray', 'steal']) {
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
