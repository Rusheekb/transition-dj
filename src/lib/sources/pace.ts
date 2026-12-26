/**
 * Spreads requests out so that pasting forty songs does not trip a service's
 * rate limit: a burst goes straight away, then one every `interval` ms.
 * Requests someone is waiting for can jump the queue.
 */
export interface PaceOptions {
  /** How many may go at once before pacing starts. */
  burst: number;
  /** Milliseconds for one more request to become available. */
  interval: number;
}

interface Waiting {
  urgent: boolean;
  start: () => void;
  signal?: AbortSignal;
}

export class Pace {
  private tokens: number;
  private last: number;
  private queue: Waiting[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = 0;

  constructor(
    private options: PaceOptions,
    private now: () => number = () => Date.now(),
  ) {
    this.tokens = options.burst;
    this.last = now();
  }

  /** Resolves when a request may be sent. Rejects if the signal is aborted first. */
  turn(urgent = false, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const entry: Waiting = { urgent, start: resolve, signal };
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
      // Urgent requests go ahead of the others, in the order they were made.
      const at = urgent ? this.queue.findIndex((w) => !w.urgent) : -1;
      if (at >= 0) this.queue.splice(at, 0, entry);
      else this.queue.push(entry);
      this.run();
    });
  }

  /** The service said to slow down: send nothing for a while. */
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
    this.tokens = Math.min(this.tokens, 1);
  }

  /** Requests still waiting. */
  get waiting(): number {
    return this.queue.length;
  }

  /** How many requests could go right now. */
  get free(): number {
    const t = this.now();
    return t < this.pausedUntil ? 0 : Math.floor(Math.min(this.options.burst, this.tokens + (t - this.last) / this.options.interval));
  }

  /** Milliseconds until a pause is over, 0 when there is none. */
  get pausedFor(): number {
    return Math.max(0, this.pausedUntil - this.now());
  }

  private run(): void {
    if (this.timer) return;
    const t = this.now();
    this.tokens = Math.min(this.options.burst, this.tokens + (t - this.last) / this.options.interval);
    this.last = t;
    while (this.queue.length && t >= this.pausedUntil && this.tokens >= 1) {
      this.tokens -= 1;
      this.queue.shift()!.start();
    }
    if (!this.queue.length) return;
    const wait = Math.max(this.pausedUntil - t, (1 - this.tokens) * this.options.interval, 5);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, wait);
  }
}
