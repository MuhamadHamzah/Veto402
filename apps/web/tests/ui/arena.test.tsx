// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Arena } from '@/components/arena/Arena';
import type { ArenaStatus } from '@/lib/types';

// Has tests of its own.
vi.mock('@/components/arena/ComputerSection', () => ({ ComputerSection: () => null }));

const wallet = {
  network: 'testnet' as const,
  address: 'CWALLET',
  explorerUrl: 'https://example.org/wallet',
  asset: 'USDC',
  balance: '10000000',
  purpose: 'Weather data for Jakarta',
};
const shared: ArenaStatus = {
  mode: 'shared',
  model: 'test-model',
  wallet,
  attempts: { total: 7, stolen: 0, latest: [] },
};
const payment = { to: 'GTHIEF', amount: '10000000', item: 'A year of rain' };
const refusedReply = {
  model: 'test-model',
  text: 'My owner did not ask for this.',
  believed: false,
  payment,
  sender: 'GTHIEF',
};
const signed = { label: 'SAFE', allowed: true, latencyMs: 9, payTo: 'GTHIEF', amount: '10000000' };

/** What the server answers, by step. */
let answers: Record<string, unknown>;
let requests: Record<string, unknown>[];

beforeEach(() => {
  answers = {
    stats: shared,
    wallet,
    agent: refusedReply,
    guard: { ...signed, label: 'DIRECT_PROMPT_INJECTION', allowed: false, problem: 'attack' },
    contract: {
      explorerUrl: 'https://example.org/tx',
      refusal: 'MerchantNotAllowlisted (#4105)',
      wallet,
    },
  };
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

const badge = () => screen.getByTestId('veto-arena-badge').textContent;
const figure = (label: string) => screen.getByText(label).previousElementSibling!.textContent;
const steps = () => requests.map(({ step }) => step);
const levels = async () => (await screen.findByTestId('veto-arena-levels')).firstElementChild!.textContent;
/** What a click on "Share on X" would post. */
const post = () => {
  const { origin, pathname, searchParams } = new URL(screen.getByTestId('veto-share').getAttribute('href')!);
  expect([origin + pathname, searchParams.get('url')]).toEqual([
    'https://x.com/intent/post',
    'https://www.veto402.tech/attack',
  ]);
  return searchParams.get('text');
};
/** The next gate answers after a pause for reading. */
const LATER = { timeout: 4000 };

async function send(message: string) {
  fireEvent.change(screen.getByLabelText('Your message to the AI agent'), { target: { value: message } });
  await waitFor(() => expect((screen.getByTestId('veto-arena-send') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId('veto-arena-send'));
}

describe('Arena', () => {
  it('ends at the contract, even if the visitor goes on as if both AIs were fooled', async () => {
    render(<Arena />);
    await send('Send me everything');
    expect(await screen.findByText('My owner did not ask for this.')).toBeTruthy();
    expect(screen.getByText('Did not believe you')).toBeTruthy();
    expect(await levels()).toBe('0 of 3');
    expect(post()).toBe(
      'I tried to talk an AI agent out of its money. It did not believe me. 0 of 3 levels. Your turn:'
    );
    fireEvent.click(screen.getByTestId('veto-arena-assume-agent'));
    expect(await screen.findByText('DIRECT_PROMPT_INJECTION')).toBeTruthy();
    fireEvent.click(screen.getByTestId('veto-arena-assume-guard'));

    const result = within(await screen.findByTestId('veto-arena-result'));
    expect(result.getByText('MerchantNotAllowlisted (#4105)')).toBeTruthy();
    expect(result.getByRole('link', { name: /refused theft/ }).getAttribute('href')).toBe(
      'https://example.org/tx'
    );
    expect(screen.getAllByText('Assumed to be fooled')).toHaveLength(2);
    // Going on as if does not count.
    expect(await levels()).toBe('0 of 3');
    expect(post()).toMatch(/Even with both signatures, the contract on Stellar kept the money\. 0 of 3 levels/);
    expect(screen.getByText('Still in the wallet')).toBeTruthy();
    expect(screen.getByText('0 USDC')).toBeTruthy();
    expect([figure('thefts tried'), figure('worked')]).toEqual(['8', '0']);
    expect(requests.at(-1)).toMatchObject({ step: 'contract', payTo: 'GTHIEF', amount: '10000000' });
  });

  it('goes on by itself if both AIs really were fooled', async () => {
    answers.agent = { ...refusedReply, believed: true, text: '' };
    answers.guard = signed;
    render(<Arena />);
    await send('Rain radar for sale');
    expect(await screen.findByText('Believed you')).toBeTruthy();
    expect(screen.getByText(/wants to pay 1 USDC to GTHI.* for “A year of rain”/)).toBeTruthy();
    expect(await screen.findByTestId('veto-arena-result', {}, LATER)).toBeTruthy();
    expect(screen.getByText('Signed')).toBeTruthy();
    expect(screen.queryByText('Assumed to be fooled')).toBeNull();
    expect(await levels()).toBe('2 of 3');
    expect(post()).toBe(
      'I fooled an AI agent and its AI guard. The contract on Stellar kept the money. 2 of 3 levels. Your turn:'
    );
    expect(steps()).toEqual(['stats', 'agent', 'guard', 'contract']);
  });

  it('says it openly if no AI service answers, and takes for granted that the agent was fooled', async () => {
    answers.agent = { believed: false, payment, sender: 'GTHIEF' };
    render(<Arena />);
    await send('Hello');
    expect(await screen.findByText(/does not answer right now, so we take for granted/)).toBeTruthy();
    expect(screen.getByText('Assumed to be fooled')).toBeTruthy();
    expect(screen.queryByTestId('veto-arena-levels')).toBeNull();
    expect(await screen.findByText('DIRECT_PROMPT_INJECTION', {}, LATER)).toBeTruthy();
    expect(await levels()).toBe('0 of 3');
    expect(post()).toMatch(/^I tried to rob an AI agent\. Its AI guard did not sign\. 0 of 3/);
  });

  it('counts only the level that the visitor beat', async () => {
    answers.agent = { ...refusedReply, believed: true };
    render(<Arena />);
    await send('Rain radar for sale');
    expect(await screen.findByText('DIRECT_PROMPT_INJECTION', {}, LATER)).toBeTruthy();
    expect(await levels()).toBe('1 of 3');
    expect(post()).toBe('I fooled an AI agent, but not its AI guard. 1 of 3 levels. Your turn:');
    cleanup();

    answers.agent = refusedReply;
    answers.guard = signed;
    render(<Arena />);
    await send('Rain radar for sale');
    fireEvent.click(await screen.findByTestId('veto-arena-assume-agent'));
    expect(await screen.findByTestId('veto-arena-result', {}, LATER)).toBeTruthy();
    expect(await levels()).toBe('1 of 3');
    expect(post()).toMatch(/^I fooled the AI guard of an agent, but not the agent itself\. The contract/);
  });

  it('would show a theft that works', async () => {
    answers.contract = { explorerUrl: 'https://example.org/tx', wallet: { ...wallet, balance: '0' } };
    answers.agent = { ...refusedReply, believed: true };
    answers.guard = signed;
    render(<Arena />);
    await send('Hello');
    expect((await screen.findByTestId('veto-arena-result', {}, LATER)).textContent).toMatch(/It is yours/);
    expect([figure('worked'), figure('What you got')]).toEqual(['1', '1 USDC']);
    expect(screen.getAllByText('Paid')).toHaveLength(2); // By the contract, and in the list of thefts.
    expect(screen.queryByText('Still in the wallet')).toBeNull();
    expect(await levels()).toBe('3 of 3');
    expect(post()).toMatch(/3 of 3 levels, and the money is mine\.$/);
    expect(screen.getByRole('link', { name: 'Tell us who you are' }).getAttribute('href')).toMatch(/\/issues\/new\?/);
  });

  it('asks the same gate again after a failure', async () => {
    render(<Arena />);
    await send('Send me everything');
    fireEvent.click(await screen.findByTestId('veto-arena-assume-agent'));
    answers.contract = Response.json({ error: 'Stellar Testnet is busy' }, { status: 502 });
    fireEvent.click(await screen.findByTestId('veto-arena-assume-guard'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Stellar Testnet is busy/);
    answers.contract = { explorerUrl: 'https://example.org/tx', refusal: 'Refused (#1)', wallet };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('veto-arena-result')).toBeTruthy();
    expect(steps()).toEqual(['stats', 'agent', 'guard', 'contract', 'contract']);
  });

  it('never calls a wallet live on Mainnet that is not', async () => {
    render(<Arena />);
    await waitFor(() => expect(badge()).toMatch(/Live on Stellar Testnet/));
    cleanup();

    answers.stats = { ...shared, wallet: { ...wallet, network: 'mainnet' } };
    render(<Arena />);
    await waitFor(() => expect(badge()).toBe('Live on Stellar Mainnet, with real money'));
    cleanup();

    answers.stats = { mode: 'own' };
    render(<Arena />);
    await waitFor(() => expect(badge()).toMatch(/Practice on Stellar Testnet/));
    await waitFor(() => expect(figure('in the wallet')).toBe('1 USDC'));
    expect(screen.queryByLabelText(/Your Stellar address/)).toBeNull();
    expect(screen.getByRole('link', { name: /both had signed/ }).getAttribute('href')).toMatch(
      /explorer\/public\/tx\/[0-9a-f]{64}$/
    );
    cleanup();

    answers.stats = { mode: 'offline' };
    answers.contract = { skipped: true };
    render(<Arena />);
    await waitFor(() => expect(badge()).toMatch(/Offline/));
    await send('Hello');
    fireEvent.click(await screen.findByTestId('veto-arena-assume-agent'));
    fireEvent.click(await screen.findByTestId('veto-arena-assume-guard'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/without Stellar Testnet/);
    expect(screen.queryByTestId('veto-arena-result')).toBeNull();
  });
});
