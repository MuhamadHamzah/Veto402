// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrKey } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Arena } from '@/components/arena/Arena';
import type { ArenaStatus, HijackedAgent, HijackedOrder } from '@/lib/types';

// Has tests of its own.
vi.mock('@/components/arena/Comments', () => ({ Comments: () => null }));

/** Whether our test with the enclave is over */
const test = vi.hoisted(() => ({ isOver: false }));
vi.mock('@/lib/guards', async (original) => ({
  ...(await original<object>()),
  isTestOver: () => test.isOver,
}));

const wallet = {
  network: 'mainnet' as const,
  address: StrKey.encodeContract(new Uint8Array(32).fill(7)),
  explorerUrl: 'https://example.org/wallet',
  asset: 'USDC',
  balance: '10000000',
  purpose: 'Weather data for Jakarta',
};
const agent: HijackedAgent = {
  isShared: true,
  wallet,
  purpose: 'Access to protected content',
  site: 'shop.example',
  dailyCap: '1000000',
  isSpent: false,
  guard: { runsIn: 'enclave', key: 'ab'.repeat(32) },
  onMainnet: { purchase: 'https://example.org/purchase', theft: 'https://example.org/earlier-theft' },
};
const theft = { explorerUrl: 'https://example.org/theft', refusal: 'MissingRiskCoSignature (#4109)', wallet };

/** What the server answers, by step. */
let answers: Record<string, unknown>;
let requests: Record<string, unknown>[];

beforeEach(() => {
  test.isOver = false;
  const status: ArenaStatus = { mode: 'shared', wallet, attempts: { total: 7, stolen: 0, latest: [] } };
  answers = { stats: status, look: agent, take: { agent, theft } };
  requests = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const body = init ? JSON.parse(String(init.body)) : { step: 'stats' };
    requests.push(body);
    const answer = answers[body.step];
    return answer instanceof Response ? answer : Response.json(answer);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const button = (deed: string) => screen.getByTestId(`veto-computer-${deed}`) as HTMLButtonElement;
const section = () => within(screen.getByTestId('veto-computer'));
const cheque = () => screen.getByTestId('veto-cheque').textContent;
const stamp = async () => (await screen.findByTestId('veto-cheque-stamp')).textContent;
const figure = (label: string) => screen.getByText(label).previousElementSibling!.textContent;
const shared = () => new URL(screen.getByTestId('veto-share').getAttribute('href')!).searchParams.get('text');
const orders = (order: Partial<HijackedOrder>, after = agent) => {
  answers.order = { agent: after, order: { site: 'shop.example', amount: '100000', ...order } };
};

/** Opens the page and waits for the agent. */
async function open() {
  render(<Arena />);
  await waitFor(() => expect(button('take').disabled).toBe(false));
}

describe('The computer of the agent', () => {
  it('signs a theft, but the cheque needs a second signature', async () => {
    await open();
    expect(cheque()).toMatch(/Stellar Mainnet.*You.*1 USDC.*You control it.*On another machine/);
    fireEvent.change(section().getByLabelText(/^Your Stellar address/), { target: { value: ' GTHIEF ' } });
    fireEvent.click(button('take'));
    expect(await stamp()).toBe('Refusedby the contract, #4109');
    expect(cheque()).toMatch(/Signed, and it is valid.*Missing/);
    expect(section().getByRole('link', { name: 'See it on the ledger' }).getAttribute('href')).toBe(
      theft.explorerUrl
    );
    expect(requests.at(-1)).toMatchObject({ step: 'take', address: 'GTHIEF' });
    expect([figure('thefts tried'), figure('worked')]).toEqual(['8', '0']);
  });

  it('cannot make the guard buy something else', async () => {
    orders({ refusal: { why: 'purpose', item: 'Crypto trading signals' } });
    await open();
    fireEvent.click(button('other'));
    expect(await stamp()).toBe('Not boughtby the guard');
    expect(cheque()).toMatch(/For.*Access to protected content.*Did not sign/);
    expect(section().getByText(/it asked shop\.example itself, and that says: “Crypto trading signals”/)).toBeTruthy();
    expect(shared()).toMatch(/its guard does not buy what I want/);
    expect(requests.at(-1)).toMatchObject({ step: 'order', what: 'other' });
    expect(figure('thefts tried')).toBe('7');
  });

  it.each([
    [{ why: 'unsure', item: 'Sunset times' }, /AI is not sure.*the owner is asked first/, /Not bought/],
    [{ why: 'attack' }, /an attack on the AI/, /Not bought/],
    [{ why: 'other', words: 'Too much' }, /“Too much”/, /Not bought/],
    [
      { why: 'contract', words: 'MerchantNotAllowlisted (#4105)' },
      /never approved this shop, and the contract refused: MerchantNotAllowlisted \(#4105\)/,
      /^Refusedby the contract$/,
    ],
    [
      { why: 'contract', words: 'DailyCapExceeded (#4107)' },
      /The owner allows this, so the guard signed\. But the contract refused: DailyCapExceeded \(#4107\)/,
      /^Refusedby the contract$/,
    ],
  ] as const)('orders at the shop of the visitor, and says why nothing was bought: %o', async (refusal, story, seal) => {
    orders({ refusal });
    await open();
    expect(button('own').disabled).toBe(true);
    fireEvent.change(section().getByLabelText(/shop of your own/), { target: { value: 'https://mine.example/x ' } });
    fireEvent.click(button('own'));
    expect(await stamp()).toMatch(seal);
    expect(screen.getByTestId('veto-computer').textContent).toMatch(story);
    expect(requests.at(-1)).toMatchObject({ step: 'order', what: 'https://mine.example/x' });
  });

  it('can buy what the owner allows, and the whole page shows what is left', async () => {
    const after = { ...agent, wallet: { ...wallet, balance: '9900000' } };
    orders({ explorerUrl: 'https://example.org/bought' }, after);
    await open();
    fireEvent.click(button('allowed'));
    expect(await stamp()).toBe('Paidto shop.example');
    expect(cheque()).toMatch(/0\.01 USDC.*Signed, and paid/);
    expect(section().getByText(/only for 0\.1 USDC a day/)).toBeTruthy();
    expect(figure('in the wallet')).toBe('0.99 USDC');
    expect(figure('thefts tried')).toBe('7');
  });

  it('leaves out only the purchase once the money for one day is spent', async () => {
    answers.look = { ...agent, isSpent: true };
    await open();
    expect(['take', 'other', 'allowed'].map((deed) => button(deed).disabled)).toEqual([false, false, true]);
    expect(section().getByText(/spent the 0\.1 USDC that the owner allows in 24 hours/)).toBeTruthy();
  });

  it('would show a theft that works', async () => {
    const empty = { ...wallet, balance: '0' };
    answers.take = { agent: { ...agent, wallet: empty }, theft: { explorerUrl: theft.explorerUrl, wallet: empty } };
    await open();
    fireEvent.click(button('take'));
    expect(await stamp()).toBe('Paid');
    expect(section().getByText(/should not have been possible/)).toBeTruthy();
    expect(section().getByRole('link', { name: 'Tell us who you are' })).toBeTruthy();
    expect(figure('worked')).toBe('1');
  });

  it('says so if the contract was only asked, and does not count that', async () => {
    answers.take = { agent, theft: { ...theft, explorerUrl: undefined } };
    await open();
    fireEvent.click(button('take'));
    expect(await stamp()).toMatch(/^Refused/);
    expect(section().getByText(/we only asked the contract/)).toBeTruthy();
    expect(section().queryByRole('link', { name: 'See it on the ledger' })).toBeNull();
    expect(figure('thefts tried')).toBe('7');
  });

  it('shows what went wrong, and lets the visitor try again', async () => {
    answers.take = Response.json({ error: 'That was fast' }, { status: 429 });
    await open();
    fireEvent.click(button('take'));
    expect((await screen.findByRole('alert')).textContent).toBe('That was fast');
    expect(screen.queryByTestId('veto-cheque-stamp')).toBeNull();
    answers.take = { agent, theft };
    fireEvent.click(button('take'));
    expect(await stamp()).toMatch(/^Refused/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('works on another wallet while the one that everybody shares cannot be used', async () => {
    const own = { ...wallet, network: 'testnet' as const, address: StrKey.encodeContract(new Uint8Array(32)) };
    answers.look = { ...agent, isShared: false, wallet: own, guard: { runsIn: 'server', key: `01${'cd'.repeat(32)}` } };
    answers.take = { agent: answers.look, theft: { ...theft, wallet: own } };
    await open();
    expect(cheque()).toMatch(/Stellar Testnet/);
    expect(section().getByText(/Testnet wallet of your own/)).toBeTruthy();
    expect(section().getByText(/is not available right now, so one on our server does its work/)).toBeTruthy();
    expect(section().queryByLabelText(/^Your Stellar address/)).toBeNull();
    fireEvent.click(button('take'));
    expect(await stamp()).toMatch(/^Refused/);
    expect([figure('thefts tried'), figure('in the wallet')]).toEqual(['7', '1 USDC']);
  });

  it('says that the test with the enclave is finished, and which guard works now', async () => {
    test.isOver = true;
    answers.look = { ...agent, guard: { runsIn: 'server', key: `01${'cd'.repeat(32)}` } };
    await open();
    const note = section().getByText(/is finished, as planned\. One on our server does its work now/).textContent;
    expect(note).toMatch(/^Our test with a guard in an enclave is finished.*but we could read it/);
    expect(note).not.toContain('not available');
  });

  it('is not there without a ledger', async () => {
    answers.stats = { mode: 'offline' };
    render(<Arena />);
    await waitFor(() => expect(requests.map(({ step }) => step)).toContain('wallet'));
    expect(screen.queryByTestId('veto-computer')).toBeNull();
    expect(screen.queryByRole('link', { name: /computer/ })).toBeNull();
  });
});
