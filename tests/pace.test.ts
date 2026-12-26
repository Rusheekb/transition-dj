import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pace } from '../src/lib/sources/pace';

describe('spreading requests out', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const track = (pace: Pace, log: string[]) => (name: string, urgent = false) => void pace.turn(urgent).then(() => log.push(name));

  it('sends a burst at once and paces the rest', async () => {
    const pace = new Pace({ burst: 3, interval: 1000 });
    const log: string[] = [];
    const ask = track(pace, log);
    for (const n of ['a', 'b', 'c', 'd', 'e']) ask(n);
    await vi.advanceTimersByTimeAsync(10);
    expect(log).toEqual(['a', 'b', 'c']);
    expect(pace.waiting).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toEqual(['a', 'b', 'c', 'd']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(log).toHaveLength(5);
  });

  it('lets a request someone is waiting for go first', async () => {
    const pace = new Pace({ burst: 1, interval: 1000 });
    const log: string[] = [];
    const ask = track(pace, log);
    ask('first');
    ask('later');
    ask('last');
    ask('now', true);
    ask('now too', true);
    await vi.advanceTimersByTimeAsync(4200);
    expect(log).toEqual(['first', 'now', 'now too', 'later', 'last']);
  });

  it('holds everything while the service says to slow down', async () => {
    const pace = new Pace({ burst: 5, interval: 100 });
    const log: string[] = [];
    pace.pause(3000);
    track(pace, log)('a');
    await vi.advanceTimersByTimeAsync(2900);
    expect(log).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toEqual(['a']);
  });

  it('forgets a request that is no longer wanted', async () => {
    const pace = new Pace({ burst: 1, interval: 1000 });
    const log: string[] = [];
    track(pace, log)('a');
    const stop = new AbortController();
    const gone = pace.turn(false, stop.signal);
    track(pace, log)('b');
    stop.abort(new Error('removed'));
    await expect(gone).rejects.toThrow('removed');
    await vi.advanceTimersByTimeAsync(1100);
    expect(log).toEqual(['a', 'b']);
  });
});
