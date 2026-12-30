// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as Sdk from '@veto402/sdk/smart-account';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuardCheck } from '@/components/guard/GuardCheck';
import type { PublishedGuard } from '@/lib/guards';

/** The proof of our real machine */
const real: PublishedGuard = JSON.parse(
  readFileSync(resolve(__dirname, '../../public/enclave-guard.json'), 'utf8')
);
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

/** What GitHub answers about the image. */
function gitHubSays(answer: object, status = 200) {
  const fetched = vi.fn(async (url: string) =>
    url === '/enclave-guard.json' ? Response.json(published) : Response.json(answer, { status })
  );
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
  chain.readProvenUntil.mockReset().mockResolvedValue(Date.now() / 1000 + 86_400);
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
    expect(screen.getByText(/took the proof that it left with us/)).toBeTruthy();
    expect(screen.getByText(/accepts what it signs until/).textContent).not.toContain('again');
  });

  it('still shows a machine that was switched off long ago', async () => {
    chain.readEnclaveGuard.mockRejectedValue(new Error('down'));
    chain.readProvenUntil.mockResolvedValue(Date.UTC(2027, 0, 6, 12) / 1000);
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    render(<GuardCheck />);
    await settle('holds', 'holds', 'holds', 'unknown');
    expect(screen.getByText(/The ledger accepted what it signed until 6 January 2027\./)).toBeTruthy();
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
