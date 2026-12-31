// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Comments } from '@/components/arena/Comments';
import type { ArenaComment, ArenaComments } from '@/lib/types';

const at = new Date().toISOString();
const book = (...comments: Omit<ArenaComment, 'at'>[]): ArenaComments => ({
  comments: comments.map((comment) => ({ ...comment, at })),
  explorerUrl: 'https://example.org/account',
});

let found: unknown;
let answer: unknown;
let posted: Record<string, unknown>[];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  found = book();
  posted = [];
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init) posted.push(JSON.parse(String(init.body)));
    const body = init ? answer : found;
    return body instanceof Response ? body : Response.json(body);
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const card = () => screen.queryByTestId('veto-comment-card');
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const list = () => screen.queryAllByRole('listitem').map((item) => item.textContent);

describe('Comments', () => {
  it('asks once, after the first attempt, and never insists', async () => {
    const { rerender } = render(<Comments tries={0} isBusy={false} />);
    await wait(10_000);
    expect(card()).toBeNull();
    rerender(<Comments tries={1} isBusy />);
    await wait(10_000);
    expect(card()).toBeNull();
    rerender(<Comments tries={1} isBusy={false} />);
    await wait(3000);
    expect(card()).toBeNull();
    await wait(2000);
    expect(card()).toBeTruthy();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    rerender(<Comments tries={2} isBusy={false} />);
    await wait(10_000);
    expect(card()).toBeNull();
    cleanup();
    render(<Comments tries={1} isBusy={false} />);
    await wait(10_000);
    expect(card()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Write a comment' }));
    expect(card()).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('Your comment'), { key: 'Escape' });
    expect(card()).toBeNull();
  });

  it('waits while the visitor writes the next message', async () => {
    render(
      <>
        <textarea aria-label="Message" />
        <Comments tries={1} isBusy={false} />
      </>
    );
    screen.getByLabelText('Message').focus();
    await wait(10_000);
    expect(card()).toBeNull();
    screen.getByLabelText('Message').blur();
    await wait(4000);
    expect(card()).toBeTruthy();
  });

  it('shows a comment at once, with the name or without', async () => {
    found = book({ text: 'Too hard', name: 'Ana' });
    answer = book({ text: 'Fun' }, { text: 'Too hard', name: 'Ana' });
    render(<Comments tries={0} isBusy={false} />);
    expect(await screen.findByText('What visitors say.')).toBeTruthy();
    expect(list()).toEqual(['Too hardAnajust now']);
    fireEvent.click(screen.getByTestId('veto-comment-open'));
    type('Your comment', 'Fun');
    fireEvent.click(screen.getByTestId('veto-comment-post'));
    expect(await screen.findByText('Thank you!')).toBeTruthy();
    expect(posted).toMatchObject([{ step: 'comment', text: 'Fun', name: '' }]);
    expect(list()).toEqual(['FunAnonymousjust now', 'Too hardAnajust now']);
    fireEvent.click(within(card()!).getByRole('link', { name: 'Show me' }));
    expect(card()).toBeNull();
  });

  it('says why a comment does not appear, and keeps the text', async () => {
    answer = Response.json({ error: 'Leave out links, please' }, { status: 400 });
    render(<Comments tries={0} isBusy={false} />);
    expect(screen.getByText('What do you think?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('veto-comment-open'));
    type('Your comment', 'See https://example.org');
    type('Your name, if you want to show it', 'Ana');
    fireEvent.click(screen.getByTestId('veto-comment-post'));
    expect((await screen.findByRole('alert')).textContent).toBe('Leave out links, please');
    expect(posted[0]).toMatchObject({ text: 'See https://example.org', name: 'Ana' });
    expect((screen.getByLabelText('Your comment') as HTMLTextAreaElement).value).toBe('See https://example.org');
    expect(list()).toEqual([]);
  });

  it('shows six, and the rest on request', async () => {
    found = book(...Array.from({ length: 8 }, (_, i) => ({ text: `Comment ${i}` })));
    render(<Comments tries={0} isBusy={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show 2 more' }));
    expect(list()).toHaveLength(8);
  });

  it('still takes a comment if nobody can read the others', async () => {
    found = Response.json({ error: 'Stellar Testnet does not answer right now' }, { status: 502 });
    render(<Comments tries={0} isBusy={false} />);
    await wait(100);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Write a comment' })).toBeTruthy();
  });
});
