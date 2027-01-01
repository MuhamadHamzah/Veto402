// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttemptsFigure } from '@/components/AttemptsFigure';

const shared = {
  mode: 'shared',
  wallet: { network: 'mainnet' },
  attempts: { total: 52, stolen: 0, latest: [] },
};

/** Shows the figure to a visitor whose server answers this, and waits for the answer. */
async function open(answer: unknown, status = 200) {
  vi.stubGlobal('fetch', async () => Response.json(answer, { status }));
  const { container } = render(<AttemptsFigure>Something else</AttemptsFigure>);
  expect(container.textContent).toBe('Something else');
  await new Promise((done) => setTimeout(done, 20));
  return container.textContent;
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    }
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AttemptsFigure', () => {
  it('counts the attempts on real money, and leads to all of them', async () => {
    expect(await open(shared)).toMatch(/^Attempts to rob our agent520 worked\./);
    expect(screen.getByRole('link').getAttribute('href')).toBe('/attack#attempts');
  });

  it.each([
    ['the wallet is on Testnet', { ...shared, wallet: { network: 'testnet' } }, 200],
    ['nobody has tried', { ...shared, attempts: { ...shared.attempts, total: 0 } }, 200],
    ['nobody can count', { ...shared, attempts: undefined }, 200],
    ['the server has no such wallet', { mode: 'own' }, 200],
    ['the server fails', { error: 'The ledger does not answer' }, 502],
  ])('leaves its place to something else if %s', async (_why, answer, status) => {
    expect(await open(answer, status)).toBe('Something else');
  });
});
