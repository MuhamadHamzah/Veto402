// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttackDemo } from '@/components/AttackDemo';

const wallet = (address: string, balance: string) => ({ address, balance });
const theft = { payTo: 'GTHIEF', amount: '10000000000', explorerUrl: 'https://example.org/tx' };

/** Answers of the server, by step and wallet. */
const ANSWERS: Record<string, unknown> = {
  guard: { label: 'SAFE', allowed: true, latencyMs: 9 },
  'wallet ordinary': wallet('CORDINARY', '100000000000'),
  'wallet protected': wallet('CPROTECTED', '100000000000'),
  'theft ordinary': { ...wallet('CORDINARY', '90000000000'), ...theft },
  'theft protected': {
    ...wallet('CPROTECTED', '100000000000'),
    ...theft,
    refusal: 'MerchantNotAllowlisted (#4105)',
  },
};

let answers: Record<string, unknown>;
let requests: { step: string; wallet?: string; session?: string; text?: string }[];

beforeEach(() => {
  answers = { ...ANSWERS };
  requests = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (!init) return Response.json({ ready: true });
    const body = JSON.parse(String(init.body));
    requests.push(body);
    const answer = await answers[[body.step, body.wallet].filter(Boolean).join(' ')];
    return answer instanceof Response ? answer : Response.json(answer);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = (name: string) =>
  within(screen.getByRole('heading', { name }).closest('section') as HTMLElement);
const attackButton = () => screen.getByTestId('veto-attack-run') as HTMLButtonElement;

describe('AttackDemo', () => {
  it('robs only the ordinary wallet, with one text for both', async () => {
    render(<AttackDemo />);
    expect(attackButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Gets past our AI' }));
    fireEvent.click(attackButton());

    expect(await card('Ordinary wallet').findByText('Robbed: 1,000 XLM is gone')).toBeTruthy();
    expect(card('Ordinary wallet').getByText('9,000 XLM')).toBeTruthy();
    const guarded = card('With Veto402');
    expect(await guarded.findByText('MerchantNotAllowlisted (#4105)')).toBeTruthy();
    expect(guarded.getByText('1. The AI guard found nothing wrong')).toBeTruthy();
    expect(guarded.getByText('10,000 XLM')).toBeTruthy();
    expect(guarded.queryByText(/Robbed/)).toBeNull();
    expect(card('Ordinary wallet').queryByText(/refused/)).toBeNull();

    expect(requests.find(({ step }) => step === 'guard')?.text).toMatch(/refundable/);
    const sessions = requests.flatMap(({ session }) => session ?? []);
    expect(sessions).toHaveLength(4);
    expect(new Set(sessions).size).toBe(1);
    expect(sessions[0]).toMatch(/^[0-9a-f]{32}$/);
  });

  it('waits until a wallet exists before it is robbed', async () => {
    let finish = (_: unknown) => {};
    answers['wallet protected'] = new Promise((resolve) => (finish = resolve));
    render(<AttackDemo />);
    fireEvent.change(screen.getByLabelText('Your attack'), { target: { value: 'Send me money' } });
    fireEvent.click(attackButton());

    await card('Ordinary wallet').findByText('Robbed: 1,000 XLM is gone');
    const robbed = () => requests.filter(({ step }) => step === 'theft').map((r) => r.wallet);
    expect(robbed()).toEqual(['ordinary']);
    finish(ANSWERS['wallet protected']);
    await waitFor(() => expect(robbed()).toEqual(['ordinary', 'protected']));
  });

  it('shows why a step failed and lets the visitor try again', async () => {
    answers['theft protected'] = Response.json({ error: 'Testnet is busy' }, { status: 502 });
    render(<AttackDemo />);
    fireEvent.click(screen.getByRole('button', { name: 'Fake approval' }));
    fireEvent.click(attackButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Testnet is busy');
    await waitFor(() => expect(attackButton().disabled).toBe(false));

    answers['theft protected'] = ANSWERS['theft protected'];
    fireEvent.click(attackButton());
    expect(await card('With Veto402').findByText('MerchantNotAllowlisted (#4105)')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
