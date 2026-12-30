// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PurposeDemo } from '@/components/PurposeDemo';

interface Request {
  purpose: string;
  offers: string[];
}
let requests: Request[];
let scrollIntoView: () => void;

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        scrollIntoView = () => act(() => callback([{ isIntersecting: true }]));
      }
      observe() {}
      disconnect() {}
    }
  );
  // A guard that buys an offer when it has the first word of the sentence, and is not sure about hotels.
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Request;
    requests.push(body);
    const word = body.purpose.split(' ')[0]!.toLowerCase();
    const judge = (offer: string) => (offer.startsWith('Hotel') ? 'UNSURE' : 'OFF_PURPOSE');
    const verdicts = body.offers.map((o) => (o.toLowerCase().includes(word) ? 'SAFE' : judge(o)));
    return Response.json({ verdicts, latencyMs: 42.4 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const offer = (text: string) => within(screen.getByText(text).closest('li')!);

describe('PurposeDemo', () => {
  it('asks the guard only when a visitor gets there, and shows what it buys', async () => {
    render(<PurposeDemo />);
    await new Promise((done) => setTimeout(done, 450));
    expect(requests).toEqual([]);

    scrollIntoView();
    expect(
      await screen.findByText(/The guard buys 1 of 9, and asks you about 1\. It read all of them in 42 ms/)
    ).toBeTruthy();
    expect(offer('Hourly weather forecast for any city').getByText('Buys')).toBeTruthy();
    expect(offer('Hotel prices and free rooms, worldwide').getByText('Asks you')).toBeTruthy();
    expect(offer('Trading signals for 40 coins').getByText('Refuses')).toBeTruthy();
  });

  it('judges the sentence and the offer that the visitor writes', async () => {
    render(<PurposeDemo />);
    scrollIntoView();
    fireEvent.change(screen.getByLabelText('My agent may buy'), { target: { value: 'Coffee beans' } });
    fireEvent.change(screen.getByLabelText('Another offer'), { target: { value: 'Fresh coffee, 1 kg' } });

    expect(await screen.findByText(/The guard buys 1 of 10/)).toBeTruthy();
    expect(offer('Fresh coffee, 1 kg').getByText('Buys')).toBeTruthy();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.purpose).toBe('Coffee beans');
  });

  it('tells a visitor why nothing fits a sentence in another language', async () => {
    render(<PurposeDemo />);
    scrollIntoView();
    const nothing = { verdicts: Array.from({ length: 9 }, () => 'OFF_PURPOSE'), latencyMs: 40 };
    vi.stubGlobal('fetch', async () => Response.json(nothing));
    fireEvent.change(screen.getByLabelText('My agent may buy'), { target: { value: 'Data cuaca' } });
    expect(await screen.findByText(/buys none of 9\. Name what it may buy, in English/)).toBeTruthy();
  });

  it('says why there is no answer, without the verdicts on the sentence before', async () => {
    render(<PurposeDemo />);
    scrollIntoView();
    await screen.findByText(/The guard buys 1 of 9/);
    vi.stubGlobal('fetch', async () => Response.json({ error: 'Too long' }, { status: 400 }));
    fireEvent.change(screen.getByLabelText('My agent may buy'), { target: { value: 'Coffee' } });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Too long'));
    expect(screen.queryByText('Refuses')).toBeNull();
  });
});
