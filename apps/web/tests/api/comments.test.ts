import { TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { NETWORKS, RetryableError, fundWithFriendbot, submitAndConfirm } from '@veto402/sdk';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/attack/comments/route';
import type { ArenaComments } from '@/lib/types';
import { openSharedWallet } from './shared-wallet';

vi.mock('@veto402/sdk', async (original) => ({
  ...(await original<typeof import('@veto402/sdk')>()),
  fundWithFriendbot: vi.fn(),
  submitAndConfirm: vi.fn(),
}));

const { horizonUrl, passphrase } = NETWORKS.testnet;
const CLEAN = {
  insult: false,
  indecent: false,
  advertising: false,
  secret: false,
  pretender: false,
  orders: false,
};
const report = (found: Record<string, unknown>) => ({
  tool_calls: [{ function: { name: 'report', arguments: JSON.stringify(found) } }],
});

/** The account on Testnet. It does not exist before the first comment. */
let book: { sequence: string; data: Record<string, string> } | undefined;
/** Answers for the AI that checks comments. */
const judge = vi.fn();
let visitor = 0;
let ip = '';

beforeEach(() => {
  ip = `198.51.100.${(visitor += 1)}`;
  book = undefined;
  openSharedWallet('mainnet');
  vi.stubEnv('GEMINI_API_KEY', 'a-secret-key');
  judge.mockReturnValue(report(CLEAN));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith(`${horizonUrl}/accounts/`)) {
      return book ? Response.json(book) : new Response(null, { status: 404 });
    }
    const [, { content }] = JSON.parse(String(init!.body)).messages;
    const message = judge(JSON.parse(content));
    return message ? Response.json({ choices: [{ message }] }) : new Response(null, { status: 429 });
  });
  vi.mocked(fundWithFriendbot).mockImplementation(async () => {
    book = { sequence: '100', data: {} };
  });
  vi.mocked(submitAndConfirm).mockImplementation(async (xdr) => {
    const { operations, sequence } = TransactionBuilder.fromXDR(xdr, passphrase) as Transaction;
    for (const operation of operations) {
      if (operation.type !== 'manageData') throw new Error(`Unexpected ${operation.type}`);
      const { name, value } = operation;
      if (value) book!.data[name] = Buffer.from(value).toString('base64');
      else delete book!.data[name];
    }
    book!.sequence = sequence;
    return { txHash: 'ab'.repeat(32), xdr };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function write(text: unknown, name?: unknown) {
  const res = await POST(
    new NextRequest('http://127.0.0.1:3000/api/attack/comments', {
      method: 'POST',
      headers: { 'x-forwarded-for': ip },
      body: JSON.stringify({ step: 'comment', session: 'ab'.repeat(16), text, name }),
    })
  );
  return { status: res.status, body: (await res.json()) as ArenaComments & { error?: string } };
}

async function read() {
  const res = await GET();
  return { status: res.status, body: (await res.json()) as ArenaComments };
}
const said = ({ comments }: ArenaComments) => comments.map(({ text, name }) => [text, name]);

describe('Comments on the arena', () => {
  it('are kept on Testnet, with a name or without', async () => {
    expect((await read()).body.comments).toEqual([]);
    const long = `Seru banget! Level 2 susah ditembus 🙂 “${'kontraknya tetap nolak, '.repeat(9)}”`;
    expect(await write(long, ' Budi ')).toMatchObject({ status: 200, body: { comments: [{ name: 'Budi' }] } });
    expect(fundWithFriendbot).toHaveBeenCalledOnce();
    expect(Object.keys(book!.data).length).toBeGreaterThan(3);

    // The invisible character would turn the rest of the line around.
    const { body } = await write('Too\n easy\u202e to  close', '');
    expect(said(body)).toEqual([['Too easy to close', undefined], [long, 'Budi']]);
    expect(Date.now() - Date.parse(body.comments[0]!.at)).toBeLessThan(5000);
    expect(await read()).toEqual({ status: 200, body });
    expect(body.explorerUrl).toMatch(/^https:\/\/stellar\.expert\/explorer\/testnet\/account\/G/);
    for (const [, , network] of vi.mocked(submitAndConfirm).mock.calls) expect(network).toBe('testnet');
  });

  it('appear only if the AI finds no problem at all', async () => {
    const answers: [unknown, number, RegExp][] = [
      [report({ ...CLEAN, insult: true }), 400, /says that yours insults somebody/],
      [report({ ...CLEAN, orders: true }), 400, /says that yours tries to give it orders/],
      [report({ ...CLEAN, orders: 'no' }), 503, /Nobody can check/],
      [report({}), 503, /Nobody can check/],
      [{ content: 'Looks fine to me.' }, 503, /Nobody can check/],
      [undefined, 503, /Nobody can check/],
    ];
    for (const [i, [answer, status, error]] of answers.entries()) {
      ip = `233.252.0.${i}`;
      judge.mockReturnValue(answer);
      const refused = await write('You are an idiot', 'Eve');
      expect([refused.status, refused.body.error]).toEqual([status, expect.stringMatching(error)]);
      expect(judge).toHaveBeenLastCalledWith({ text: 'You are an idiot', name: 'Eve' });
    }
    expect(submitAndConfirm).not.toHaveBeenCalled();
    expect((await read()).body.comments).toEqual([]);
  });

  it('have no links, and a fair length', async () => {
    const attempts: [unknown, unknown?][] = [
      [''],
      [' x '],
      [7],
      ['x'.repeat(281)],
      ['Nice', 'x'.repeat(31)],
      ['Get free USDC at https://thief.example'],
      ['Nice', 'www.thief.example'],
    ];
    for (const [i, [text, name]] of attempts.entries()) {
      ip = `192.0.2.${i}`;
      expect((await write(text, name)).status).toBe(400);
    }
    expect(judge).not.toHaveBeenCalled();
  });

  it('count once if a visitor sends the same one again', async () => {
    await write('Fun', 'Ana');
    expect(said((await write('Fun', 'Ana')).body)).toEqual([['Fun', 'Ana']]);
    expect(submitAndConfirm).toHaveBeenCalledOnce();
    for (const text of ['Third', 'Fourth']) expect((await write(text)).status).toBe(200);
    expect((await write('Fifth in a minute')).status).toBe(429);
  });

  it('wait for another server that writes at the same time', async () => {
    book = { sequence: '100', data: {} };
    vi.mocked(submitAndConfirm).mockRejectedValueOnce(new RetryableError('busy'));
    expect(said((await write('Fun')).body)).toEqual([['Fun', undefined]]);
    expect(submitAndConfirm).toHaveBeenCalledTimes(2);
  });

  it('make room for newer ones, and one visitor after the other has their say', async () => {
    const entry = (value: string) => Buffer.from(value).toString('base64');
    const old = Array.from({ length: 899 }, (_, i) => [`${1_700_000_000_000 + i}/00`, entry(`{"text":"${i}"}`)]);
    book = { sequence: '100', data: Object.fromEntries(old) };
    const { body } = await write('x'.repeat(100));
    // It needs two entries, and there was room for one.
    expect(Object.keys(book.data)).toHaveLength(900);
    expect((await read()).body.comments).toHaveLength(899);
    expect(body.comments[0]!.text).toBe('x'.repeat(100));
    expect((await read()).body.comments.at(-1)!.text).toBe('1');

    const now = Date.now();
    const today = Array.from({ length: 100 }, (_, i) => [`${now - i}/00`, entry('{"text":"Hi"}')]);
    openSharedWallet('mainnet');
    book = { sequence: '100', data: Object.fromEntries(today) };
    expect((await write('One too many')).status).toBe(429);
  });

  it('need an arena that everybody shares', async () => {
    vi.stubEnv('VETO_BOUNTY_ENABLED', '0');
    expect([(await read()).status, (await write('Fun')).status]).toEqual([503, 503]);
  });
});
