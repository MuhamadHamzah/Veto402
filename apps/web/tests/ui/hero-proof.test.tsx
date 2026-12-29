// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeroProof } from '@/components/HeroProof';

const PURCHASE = 'https://example.org/purchase';
const wallet = { network: 'mainnet', asset: 'USDC', balance: '10000000' };
const attempts = { total: 1234, stolen: 0, latest: [] };

/** The line after the server has answered. */
async function line(answer: unknown, status = 200) {
  const fetched = vi.fn(async () => Response.json(answer, { status }));
  vi.stubGlobal('fetch', fetched);
  render(<HeroProof purchaseUrl={PURCHASE} />);
  await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 20));
  const link = screen.getByRole('link');
  return `${link.textContent} -> ${link.getAttribute('href')}`;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('HeroProof', () => {
  it('says how much real money is at stake, and how many thefts worked', async () => {
    expect(await line({ mode: 'shared', wallet, attempts })).toBe(
      'Our agent’s wallet holds 1 USDC on Stellar Mainnet. 1,234 thefts tried, 0 worked -> /attack'
    );
  });

  it('invites the first visitor', async () => {
    expect(await line({ mode: 'shared', wallet, attempts: { ...attempts, total: 0 } })).toBe(
      'Our agent’s wallet holds 1 USDC on Stellar Mainnet. If you can take it, it is yours -> /attack'
    );
  });

  it.each([
    ['the wallet is on Testnet', { mode: 'shared', wallet: { ...wallet, network: 'testnet' }, attempts }],
    ['the wallet is empty', { mode: 'shared', wallet: { ...wallet, balance: '0' }, attempts }],
    ['the server has no such wallet', { mode: 'own' }],
  ])('shows a purchase instead if %s', async (_why, answer) => {
    expect(await line(answer)).toMatch(/^Live on Stellar Mainnet.* -> https:\/\/example.org\/purchase$/);
  });

  it('shows a purchase instead if the server fails', async () => {
    expect(await line({ error: 'The ledger does not answer' }, 502)).toContain(PURCHASE);
  });
});
