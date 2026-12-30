/** Shares what there is too little of, so that nobody who asks a lot keeps the others waiting. */

/** Refused, because somebody asked for more than their share, or everybody for more than there is. */
export class BusyError extends Error {}

export interface QueueLimits {
  /** Jobs that run at the same time. */
  slots: number;
  /** Jobs that one caller may have here, whether they wait or run. Default: any number. */
  perCaller?: number;
  /** Jobs of all callers that may wait. Default: any number. */
  waiting?: number;
}

interface Turn {
  cost: number;
  start: () => void;
  refuse: (reason: BusyError) => void;
}

interface Caller {
  /** How many jobs wait or run. */
  jobs: number;
  /** Those that wait, in the order of their turns. */
  line: Turn[];
  /** For how long jobs ran since `since`, in milliseconds. */
  used: number;
  since: number;
}

const MINUTE_MS = 60_000;

/**
 * Runs only some jobs at the same time. The next one is from whoever will then have used the slots the
 * least in the last minute. So a crowd that keeps all of them busy does not keep somebody waiting who has
 * just come and does not want much.
 */
export class FairQueue {
  /** Whoever came last is at the end. */
  private readonly callers = new Map<string, Caller>();
  private readonly line = new Set<Caller>();
  private running = 0;
  private waiting = 0;

  constructor(private readonly limits: QueueLimits) {}

  /** `cost` says how many milliseconds the job will take, about. */
  async run<T>(name: string, job: () => Promise<T>, cost = 0): Promise<T> {
    const { slots, perCaller = Infinity } = this.limits;
    const caller = this.find(name);
    if (caller.jobs >= perCaller) {
      throw new BusyError(`Only ${perCaller} at a time. Wait for the others first`);
    }
    caller.jobs += 1;
    try {
      if (this.running >= slots) await this.turn(caller, cost);
      else this.running += 1;
    } catch (err) {
      caller.jobs -= 1;
      throw err;
    }
    const start = performance.now();
    try {
      return await job();
    } finally {
      caller.jobs -= 1;
      caller.used += performance.now() - start;
      this.next();
    }
  }

  private find(name: string): Caller {
    const now = performance.now();
    const isOver = ({ since }: Caller) => now - since > MINUTE_MS;
    const caller = this.callers.get(name) ?? { jobs: 0, line: [], used: 0, since: now };
    if (isOver(caller)) Object.assign(caller, { used: 0, since: now });
    this.callers.delete(name);
    this.callers.set(name, caller);
    for (const [other, one] of this.callers) {
      if (one.jobs > 0 || !isOver(one)) break;
      this.callers.delete(other);
    }
    return caller;
  }

  /** Waits for a slot. If too many wait, whoever has used the slots the most has to go. */
  private turn(caller: Caller, cost: number): Promise<void> {
    if (this.waiting >= (this.limits.waiting ?? Infinity)) {
      const most = [...this.line].reduce((a, b) => (b.used > a.used ? b : a), caller);
      const full = new BusyError('Too many are waiting. Try again soon');
      if (most === caller) return Promise.reject(full);
      this.leave(most, most.line.pop()!).refuse(full);
    }
    this.waiting += 1;
    this.line.add(caller);
    return new Promise((start, refuse) => caller.line.push({ cost, start, refuse }));
  }

  private leave(caller: Caller, turn: Turn): Turn {
    this.waiting -= 1;
    if (caller.line.length === 0) this.line.delete(caller);
    return turn;
  }

  /** Passes on the slot of a job that has ended. */
  private next(): void {
    const [first, ...others] = this.line;
    if (!first) {
      this.running -= 1;
      return;
    }
    const after = ({ used, line }: Caller) => used + line[0]!.cost;
    const least = others.reduce((a, b) => (after(b) < after(a) ? b : a), first);
    this.leave(least, least.line.shift()!).start();
  }
}

/** Counts what each caller asked for in the last minute. */
export class RateLimit {
  /** Whoever asked last is at the end. */
  private readonly times = new Map<string, number[]>();

  constructor(private readonly perMinute: number) {}

  take(caller: string): void {
    const now = Date.now();
    const isRecent = (time: number) => time > now - MINUTE_MS;
    const recent = (this.times.get(caller) ?? []).filter(isRecent);
    if (recent.length >= this.perMinute) {
      throw new BusyError(`Only ${this.perMinute} per minute. Try again in a minute`);
    }
    this.times.delete(caller);
    this.times.set(caller, [...recent, now]);
    for (const [name, times] of this.times) {
      if (isRecent(times.at(-1)!)) break;
      this.times.delete(name);
    }
  }
}
