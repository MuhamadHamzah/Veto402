// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as Sdk from '@veto402/sdk/smart-account';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuardCheck } from '@/components/guard/GuardCheck';
import { TestRun } from '@/components/guard/TestRun';
import type { PublishedGuard } from '@/lib/guards';

/** The proof of our real machine */
const real: PublishedGuard = JSON.parse(
  readFileSync(resolve(__dirname, '../../public/enclave-guard.json'), 'utf8')
);
/** While our machine is rented, and after that */
const DURING_TEST = Date.UTC(2027, 0, 1, 12);
const AFTER_TEST = Date.UTC(2027, 0, 15, 8);
const DIGEST = `sha256:${'5e'.repeat(32)}`;
const COMMIT = 'fcad546d734cbd217998bb13867ee4221fa9fe4c';

const hex = (text: string) => Buffer.from(text).toString('hex');
/** A guard whose machine recorded these settings on top of the real ones. */
function startedWith(changes: object): PublishedGuard {
  const program = JSON.stringify({
    ...JSON.parse(real.program),
    docker_compose_file: `image: example.org/guard@${DIGEST}\n`,
    requirements: { ephemeral_data_disk: true },
    ...changes,
  });
  const recorded = createHash('sha256').update(program).digest('hex');
  const log = [`01000008${hex(':compose-hash:')}${recorded}`];
  return {
    network: 'testnet',
    url: 'https://guard.example',
    identity: 'ea'.repeat(32),
    proof: { ...real.proof, log },
    program,
    transactions: {},
  };
}
const published = startedWith({});

const chain = vi.hoisted(() => ({
  checkGuardProof: vi.fn(),
  readEnclaveGuard: vi.fn(),
  readProvenUntil: vi.fn(),
}));
vi.mock('@veto402/sdk/smart-account', async (original) => ({
  ...(await original<typeof Sdk>()),
  ...chain,
}));

/** Whether our server reaches the machine */
let isUp: boolean;
/** What GitHub answers about the image. */
function gitHubSays(answer: object, status = 200) {
  const fetched = vi.fn(async (url: string) => {
    if (url === '/enclave-guard.json') return Response.json(published);
    if (url.startsWith('/api/guard/enclave')) return Response.json({ isUp });
    return Response.json(answer, { status });
  });
  vi.stubGlobal('fetch', fetched);
  return fetched;
}
const statement = {
  predicate: { buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: COMMIT } }] } },
};
const signed = {
  bundle_url: 'https://files.example/2026/12/30/88704712.json.sn?key=1',
  bundle: { dsseEnvelope: { payload: btoa(JSON.stringify(statement)) } },
};

const states = () =>
  [...screen.getByTestId('guard-check').children].map((step) => step.getAttribute('data-state'));
/** The first test also has to load the SDK, like the first visitor. */
const settle = (...expected: string[]) =>
  waitFor(() => expect(states()).toEqual(expected), { timeout: 10_000 });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  chain.checkGuardProof.mockReset().mockImplementation(async (proof: PublishedGuard['proof']) => {
    if (proof.quote !== published.proof.quote) throw new Error('HostError: Error(Crypto, InvalidInput)');
    return published.identity;
  });
  chain.readEnclaveGuard.mockReset().mockResolvedValue(published);
  vi.spyOn(Date, 'now').mockReturnValue(DURING_TEST);
  isUp = false;
  chain.readProvenUntil.mockReset().mockResolvedValue(DURING_TEST / 1000 + 86_400);
  gitHubSays({ attestations: [signed] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('The check of the guard', () => {
  it('follows a running guard from the chip to the commit of its program', async () => {
    const fetched = gitHubSays({ attestations: [signed] });
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'holds');
    expect(chain.checkGuardProof).toHaveBeenCalledExactlyOnceWith(published.proof, 'testnet');
    expect(screen.getByText(/showed it to your browser just now/)).toBeTruthy();
    expect(screen.getByTestId('guard-identity').textContent).toBe(published.identity);
    expect(screen.getByText(`image: example.org/guard@${DIGEST}`)).toBeTruthy();
    expect(fetched).toHaveBeenCalledWith(
      `https://api.github.com/repos/MuhamadHamzah/Veto402/attestations/${DIGEST}`
    );
    expect(screen.getByRole('link', { name: /commit fcad546/ }).getAttribute('href')).toBe(
      'https://github.com/MuhamadHamzah/Veto402/attestations/88704712'
    );
  });

  it.each([
    ['does not answer', () => Promise.reject(new Error('down'))],
    ['runs another program', async () => ({ ...published, identity: '00'.repeat(32) })],
  ])('takes the saved proof when the machine %s', async (_, answer) => {
    chain.readEnclaveGuard.mockImplementation(answer);
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'holds');
    expect(screen.getByText(/took the last proof that the guard left with us/)).toBeTruthy();
    expect(screen.getByText(/accepts what it signs until \d January 2027\.$/)).toBeTruthy();
  });

  it('holds without the machine after our test, because the key is gone with it', async () => {
    chain.readEnclaveGuard.mockRejectedValue(new Error('down'));
    chain.readProvenUntil.mockRejectedValue(new Error('down'));
    vi.spyOn(Date, 'now').mockReturnValue(AFTER_TEST);
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'holds');
    expect(screen.getByText('The machine ran this program and no other')).toBeTruthy();
    expect(screen.getByText(/nobody can ever sign with it again/)).toBeTruthy();
  });

  it('does not say that the machine is off if only the visitor cannot reach it', async () => {
    chain.readEnclaveGuard.mockRejectedValue(new Error('blocked'));
    chain.readProvenUntil.mockResolvedValue(AFTER_TEST / 1000 + 86_400);
    vi.spyOn(Date, 'now').mockReturnValue(AFTER_TEST);
    isUp = true;
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'holds');
    expect(await screen.findByText(/accepts what it signs until/)).toBeTruthy();
    expect(screen.getByText('The machine runs this program and no other')).toBeTruthy();
    expect(screen.queryByText(/switched that off/)).toBeNull();
  });

  it('leaves open what a running guard signs once its proof has run out', async () => {
    chain.readProvenUntil.mockResolvedValue(DURING_TEST / 1000 - 1);
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'unknown');
    expect(screen.getByText(/Its proof is not on the ledger now/)).toBeTruthy();
  });

  it('shows how the contract refuses a proof with one changed bit', async () => {
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'holds');
    fireEvent.click(screen.getByRole('button', { name: 'Change the program' }));
    await waitFor(() =>
      expect(screen.getByTestId('forgery').textContent).toBe(
        'You changed one bit of the program. The contract refused.HostError: Error(Crypto, InvalidInput)'
      )
    );
    expect(states()).toEqual(['broken', 'waiting', 'waiting', 'waiting']);
    const [original, changed] = [published.proof, chain.checkGuardProof.mock.lastCall![0]].map(
      (proof) => Buffer.from(proof.quote, 'hex')
    );
    const differing = [...original!.keys()].filter((at) => original![at] !== changed![at]);
    expect(differing).toHaveLength(1);
    // The register that holds the program
    expect(differing[0]).toBeGreaterThanOrEqual(520);
    expect(differing[0]).toBeLessThan(568);
    fireEvent.click(screen.getByRole('button', { name: 'Put it back' }));
    await settle('holds', 'holds', 'holds', 'holds');
  });

  it.each([
    [/started with other settings than this guard shows/, { ...published, program: '{}' }],
    [/The machine has settings that its operator can change: KEY\./, startedWith({ allowed_envs: ['KEY'] })],
  ])('says %s', async (problem, guard) => {
    chain.readEnclaveGuard.mockResolvedValue(guard);
    render(<GuardCheck />);
    await waitFor(() => expect(states()[1]).toBe('broken'));
    expect(screen.getByText(problem)).toBeTruthy();
  });

  it.each([
    [404, /did not build this image from our repository/],
    [403, /does not answer now \(403\)/],
  ])('leaves open where the program comes from when GitHub answers %i', async (status, reason) => {
    gitHubSays({}, status);
    chain.readProvenUntil.mockResolvedValue(0);
    render(<GuardCheck />);
    await settle('holds', 'holds', 'unknown', 'unknown');
    expect(screen.getByText(reason)).toBeTruthy();
    expect(screen.getByText(/Its proof is not on the ledger now/)).toBeTruthy();
  });

  it('says why it could not start', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
    render(<GuardCheck />);
    expect((await screen.findByRole('alert')).textContent).toContain('offline');
  });
});

describe('The card about our test', () => {
  const transactions = { enclaveProof: 'aa', enclavePurchase: 'bb', enclaveTheft: 'cc' };
  const show = () => render(<TestRun explorerUrl="https://example.org" transactions={transactions} />);
  const card = () => screen.getByTestId('guard-test');
  const end = () => card().querySelector('li:last-child')!.textContent;

  it.each([
    ['runs', DURING_TEST, { isUp: true }, 'running', /^This test is running now/, /switch the machine off/],
    ['does not answer', DURING_TEST, { isUp: false }, 'silent', /does not answer right now/, /switch the machine off/],
    ['is finished', AFTER_TEST, { isUp: false }, 'over', /^This test is finished, as planned/, /We switched the machine off/],
  ])('says that it %s', async (_, now, enclave, state, title, last) => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.stubGlobal('fetch', async () => Response.json(enclave));
    show();
    await waitFor(() => expect(card().getAttribute('data-state')).toBe(state));
    expect(screen.getByRole('heading').textContent).toMatch(title);
    expect(end()).toMatch(last);
    expect(end()).toContain('2 January 2027');
  });

  it('calls the test finished after its last day, even if our server does not answer', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(AFTER_TEST);
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
    show();
    await waitFor(() => expect(card().getAttribute('data-state')).toBe('over'));
  });

  it('lists what the guard did, also while nobody knows whether it runs', () => {
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    show();
    expect(card().getAttribute('data-state')).toBe('asking');
    expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      'https://example.org/tx/aa',
      'https://example.org/tx/bb',
      'https://example.org/tx/cc',
    ]);
  });
});
