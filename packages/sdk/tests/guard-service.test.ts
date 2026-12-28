import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEMO_MERCHANT,
  DOMAIN_CONTEXTS,
  MldsaSigner,
  PurposeError,
  STELLAR_IDENTIFIERS,
  XLM_SAC,
  createGuardService,
  decodeSigData,
  matchesKeyCommitment,
  openAgentVault,
  openTestnetVault,
  requestCoSignature,
  vaultPaymentDigest,
  type GuardDecision,
} from '../src/index.js';

const LEDGER = 1000;
// Only the ledger is simulated. Calls to the guard itself are real HTTP requests.
vi.mock('../src/ledger.js', async (original) => ({
  ...(await original<typeof import('../src/ledger.js')>()),
  currentLedger: async () => 1000,
}));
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

const request = (over: Record<string, unknown> = {}) => ({
  intent: 'Buy a weather forecast for 0.01 XLM',
  payload: payment(),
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

  async function start(label = 'SAFE') {
    const decisions: GuardDecision[] = [];
    const guard = {
      coSignIfSafe: vi.fn(async ({ txDigest }: { txDigest: Uint8Array; purpose?: string }) =>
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
      onDecision: (decision) => decisions.push(decision),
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
    expect(remote.decisions).toEqual([
      { vault, payTo: DEMO_MERCHANT, asset: XLM_SAC, amount: '100000', label: 'SAFE', allowed: true },
    ]);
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
    expect(remote.readPurpose).toHaveBeenCalledWith(vault, 2);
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
    ['another network', { payload: payment({ network: 'stellar:pubnet' }) }, /does not sign/],
    ['an invalid amount', { payload: payment({ amount: '-1' }) }, /invalid value/],
    ['a rule that cannot exist', { contextRuleId: -1 }, /invalid value/],
    ['an unknown account version', { accountVersion: '0.9' }, /invalid value/],
    ['an oversized request', { intent: 'x'.repeat(300_000) }, /too large|does not answer/],
  ])('refuses %s', async (_, over, message) => {
    const remote = await start();
    await expect(requestCoSignature(remote, request(over))).rejects.toThrow(message);
    expect(remote.decisions).toEqual([]);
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
