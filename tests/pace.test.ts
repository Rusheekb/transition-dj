import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pace } from '../src/lib/sources/pace';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('spreading requests out', () => {
  const track = (pace: Pace, log: string[]) => (name: string, urgent?: () => boolean) => void pace.turn(urgent).then(() => log.push(name));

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

  it('lets a request someone is waiting for go first, also when they only begin to wait while it is in line', async () => {
    const pace = new Pace({ burst: 1, interval: 1000 });
    const log: string[] = [];
    const ask = track(pace, log);
    let hurry = false;
    ask('first');
    ask('later');
    ask('last', () => hurry);
    ask('now', () => true);
    ask('now too', () => true);
    await vi.advanceTimersByTimeAsync(1500);
    hurry = true;
    await vi.advanceTimersByTimeAsync(2700);
    expect(log).toEqual(['first', 'now', 'last', 'now too', 'later']);
  });

  it('forgets a request that is no longer wanted', async () => {
    const pace = new Pace({ burst: 1, interval: 1000 });
    const log: string[] = [];
    track(pace, log)('a');
    const stop = new AbortController();
    const gone = pace.turn(undefined, stop.signal);
    track(pace, log)('b');
    stop.abort(new Error('removed'));
    await expect(gone).rejects.toThrow('removed');
    await vi.advanceTimersByTimeAsync(1100);
    expect(log).toEqual(['a', 'b']);
  });
});

describe('being turned away', () => {
  /** A service that answers or refuses as told, and requests that are tried again until they are answered. */
  function service(pace: Pace, answers: (n: number) => boolean) {
    const sent: [string, number][] = [];
    const started = Date.now();
    const ask = async (name: string) => {
      for (let again = false; ; again = true) {
        const after = await pace.turn(undefined, undefined, again);
        sent.push([name, Math.round((Date.now() - started) / 100) / 10]);
        if (answers(sent.length)) return pace.answered(after);
        pace.refused(after);
      }
    };
    return { sent, ask };
  }

  it('sends nothing for a few seconds and then one request, however many are waiting', async () => {
    const pace = new Pace({ burst: 3, interval: 1000, careful: 5000 });
    const { sent, ask } = service(pace, (n) => n > 3);
    for (const n of ['a', 'b', 'c', 'd', 'e']) void ask(n);
    await vi.advanceTimersByTimeAsync(2900);
    // Three went together and were all turned away: that is one refusal, not three.
    expect(sent.map(([, at]) => at)).toEqual([0, 0, 0]);
    expect(pace.refusals).toBe(1);
    expect(pace.free).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.slice(3)).toEqual([['c', 3]]);
    expect(pace.refusals).toBe(0);
    // Then one by one, and those that were turned away before the ones that have not been sent yet.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent.slice(4).map(([, at]) => at)).toEqual([8, 13, 18, 23]);
    expect(sent.slice(4).map(([n]) => n)).toEqual(['b', 'a', 'd', 'e']);
  });

  it('waits longer each time in a row, and no longer than half a minute', async () => {
    const pace = new Pace({ burst: 1, interval: 1000 });
    const { sent, ask } = service(pace, () => false);
    void ask('a');
    await vi.advanceTimersByTimeAsync(120_000);
    const gaps = sent.slice(1).map(([, at], i) => Math.round(at - sent[i][1]));
    expect(gaps).toEqual([3, 5, 8, 12, 20, 30, 30]);
  });

  it('is back at the usual pace a minute later', async () => {
    const pace = new Pace({ burst: 3, interval: 1000, careful: 5000 });
    pace.refused(await pace.turn());
    await vi.advanceTimersByTimeAsync(3000);
    expect(pace.free).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pace.free).toBe(1);
    await vi.advanceTimersByTimeAsync(33_000);
    expect(pace.free).toBe(3);
  });
});
