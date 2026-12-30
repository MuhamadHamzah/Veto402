import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusyError, FairQueue, RateLimit, type QueueLimits } from '../src/queue.js';

/** A job that ends when the test says so. */
function job(name: string, log: string[]) {
  let end!: () => void;
  const ended = new Promise<void>((done) => (end = done));
  const run = async () => {
    log.push(name);
    await ended;
    return name;
  };
  return { run, end };
}
const settle = () => new Promise((done) => setImmediate(done));

describe('A fair queue', () => {
  afterEach(() => void vi.restoreAllMocks());

  /** Starts these jobs, each for the caller in its first letter, and lets each of them take a second. */
  function busy(limits: QueueLimits) {
    const queue = new FairQueue(limits);
    const log: string[] = [];
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const run = (name: string, seconds = 1, cost = 0) => {
      const work = async () => {
        log.push(name);
        await settle();
        now += seconds * 1000;
        return name;
      };
      return queue.run(name[0]!, work, cost);
    };
    return { log, run, pass: (seconds: number) => void (now += seconds * 1000) };
  }

  it('goes on with whoever has used it the least, however much the others ask', async () => {
    const { log, run } = busy({ slots: 1 });
    const crowd = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1'].map((name) => run(name));
    await crowd[0];
    await crowd[3];
    // Everybody else has waited longer than this one, but has also had something already.
    const visitor = run('v1');
    await Promise.all([...crowd, visitor]);
    expect(log).toEqual(['a1', 'b1', 'c1', 'v1', 'a2', 'b2', 'a3']);
  });

  it('begins with small jobs when many come at once', async () => {
    const { log, run } = busy({ slots: 1 });
    await Promise.all([run('a1'), run('b1', 1, 500), run('c1', 1, 500), run('v1', 1, 20), run('d1', 1, 20)]);
    expect(log).toEqual(['a1', 'v1', 'd1', 'b1', 'c1']);
  });

  it('counts how long the jobs took, and forgets it after a minute', async () => {
    const { log, run, pass } = busy({ slots: 1 });
    await Promise.all([run('a1', 5), run('b1', 1), run('b2', 1), run('b3', 1), run('a2'), run('c1')]);
    expect(log).toEqual(['a1', 'b1', 'c1', 'b2', 'b3', 'a2']);
    pass(61);
    await Promise.all([run('c2'), run('a3'), run('b4')]);
    expect(log.slice(6)).toEqual(['c2', 'a3', 'b4']);
  });

  it('lets somebody of the crowd go when too many wait, and not somebody who has just come', async () => {
    const { log, run } = busy({ slots: 1, waiting: 2 });
    await run('a1');
    const crowd = ['a2', 'a3', 'a4'].map((name) => run(name).catch((err: Error) => err.message));
    const visitor = run('v1');
    await expect(run('a5')).rejects.toThrow(/Too many are waiting/);
    expect(await Promise.all(crowd)).toEqual(['a2', 'a3', 'Too many are waiting. Try again soon']);
    expect(await visitor).toBe('v1');
    expect(log).toEqual(['a1', 'a2', 'v1', 'a3']);
    expect(await run('a6')).toBe('a6');
  });

  it('runs only as many jobs at once as there are slots, and frees a slot after an error', async () => {
    const queue = new FairQueue({ slots: 2 });
    const log: string[] = [];
    const [first, second, third] = ['1', '2', '3'].map((name) => job(name, log));
    const failing = queue.run('a', async () => {
      await first!.run();
      throw new Error('failed');
    });
    const others = [queue.run('b', second!.run), queue.run('c', third!.run)];
    await settle();
    expect(log).toEqual(['1', '2']);
    first!.end();
    await expect(failing).rejects.toThrow('failed');
    await settle();
    expect(log).toEqual(['1', '2', '3']);
    second!.end();
    third!.end();
    expect(await Promise.all(others)).toEqual(['2', '3']);
    // Nothing is left behind.
    expect(await queue.run('a', async () => 'again')).toBe('again');
  });

  it('refuses more than a share, but only while those jobs last', async () => {
    const queue = new FairQueue({ slots: 1, perCaller: 2 });
    const jobs = ['1', '2'].map((name) => job(name, []));
    const running = jobs.map(({ run }) => queue.run('a', run));
    await expect(queue.run('a', async () => 0)).rejects.toThrow(/Only 2 at a time/);
    for (const { end } of jobs) end();
    await Promise.all(running);
    expect(await queue.run('a', async () => 0)).toBe(0);
  });
});

describe('A limit per minute', () => {
  afterEach(() => void vi.useRealTimers());

  it('counts each caller alone, and forgets', () => {
    vi.useFakeTimers();
    const limit = new RateLimit(2);
    const ask = (caller: string) => () => limit.take(caller);
    ask('a')();
    vi.advanceTimersByTime(30_000);
    ask('a')();
    expect(ask('a')).toThrow(/Only 2 per minute/);
    expect(ask('b')).not.toThrow();
    // The first one was a minute ago, the second one was not.
    vi.advanceTimersByTime(30_000);
    expect(ask('a')).not.toThrow();
    expect(ask('a')).toThrow(BusyError);
    // Whoever never comes back takes up no memory.
    vi.advanceTimersByTime(60_000);
    ask('c')();
    expect([...(limit as never as { times: Map<string, unknown> }).times.keys()]).toEqual(['c']);
  });
});
