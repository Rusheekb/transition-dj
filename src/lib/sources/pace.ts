/**
 * Spreads requests out so that pasting forty songs does not trip a service's
 * limit: a few go straight away, then one every `interval` ms. Requests
 * someone is waiting for can jump the queue.
 *
 * Nobody outside the service knows its limit, so the pace learns from being
 * turned away: nothing is sent for a few seconds, longer each time it happens
 * again, then one request goes to see how things are, and for a while after
 * that they go one by one. Nothing piles up during a pause, because a burst
 * right after one only gets turned away as well.
 */
export interface PaceOptions {
  /** How many may go at once before pacing starts. */
  burst: number;
  /** Milliseconds for one more request to become available. */
  interval: number;
  /** The same for a while after something was turned away. */
  careful?: number;
}

/** Milliseconds of silence after one refusal, after two in a row, and so on. */
const PAUSES = [3000, 5000, 8000, 12_000, 20_000, 30_000];
/** How long to be careful after a pause. */
const CAREFUL_MS = 60_000;

/** Whether somebody is waiting for the answer. It may become true while a request is in line. */
export type Urgent = () => boolean;

interface Waiting {
  urgent: Urgent;
  start: (sentAfter: number) => void;
}

export class Pace {
  private tokens: number;
  private last: number;
  private queue: Waiting[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = -Infinity;
  /** Pauses so far. A request is told how many there were when it was sent. */
  private pauses = 0;
  private inARow = 0;

  constructor(
    private options: PaceOptions,
    private now: () => number = () => Date.now(),
  ) {
    this.tokens = options.burst;
    this.last = now();
  }

  /**
   * Resolves when a request may be sent, with a number to give back to
   * `refused` or `answered`. Rejects if the signal is aborted first. `again` is
   * for one that was turned away: it goes before the others.
   */
  turn(urgent: Urgent = () => false, signal?: AbortSignal, again = false): Promise<number> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const entry: Waiting = { urgent, start: resolve };
      signal?.addEventListener(
        'abort',
        () => {
          const i = this.queue.indexOf(entry);
          if (i < 0) return;
          this.queue.splice(i, 1);
          reject(signal.reason);
        },
        { once: true },
      );
      if (again) this.queue.unshift(entry);
      else this.queue.push(entry);
      this.run();
    });
  }

  /** A request was turned away. Several sent at the same time that are all turned away count once. Returns how long nothing will be sent, in ms. */
  refused(sentAfter: number): number {
    if (sentAfter === this.pauses) {
      this.pauses++;
      this.pausedUntil = this.now() + PAUSES[Math.min(this.inARow, PAUSES.length - 1)];
      this.inARow++;
      // One may go when it is over, and only then do more become available.
      this.tokens = 1;
      this.last = this.pausedUntil;
    }
    return this.pausedFor;
  }

  /** A request was answered. */
  answered(sentAfter: number): void {
    if (sentAfter === this.pauses) this.inARow = 0;
  }

  /** Requests still waiting. */
  get waiting(): number {
    return this.queue.length;
  }

  /** How many requests could go right now. */
  get free(): number {
    return this.pausedFor > 0 ? 0 : Math.floor(this.available(this.now()));
  }

  /** Milliseconds until a pause is over, 0 when there is none. */
  get pausedFor(): number {
    return Math.max(0, this.pausedUntil - this.now());
  }

  /** How many times in a row something was turned away. */
  get refusals(): number {
    return this.inARow;
  }

  private isCareful(t: number): boolean {
    return t < this.pausedUntil + CAREFUL_MS;
  }

  private interval(t: number): number {
    return this.isCareful(t) ? (this.options.careful ?? this.options.interval) : this.options.interval;
  }

  private available(t: number): number {
    if (t <= this.last) return this.tokens;
    return Math.min(this.isCareful(t) ? 1 : this.options.burst, this.tokens + (t - this.last) / this.interval(t));
  }

  private run(): void {
    if (this.timer) return;
    const t = this.now();
    this.tokens = this.available(t);
    this.last = Math.max(this.last, t);
    while (this.queue.length && t >= this.pausedUntil && this.tokens >= 1) {
      this.tokens -= 1;
      const urgent = this.queue.findIndex((w) => w.urgent());
      this.queue.splice(Math.max(0, urgent), 1)[0].start(this.pauses);
    }
    if (!this.queue.length) return;
    const wait = Math.max(this.pausedUntil - t, (1 - this.tokens) * this.interval(t), 5);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, wait);
  }
}
