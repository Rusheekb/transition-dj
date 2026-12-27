import { describe, expect, it, vi } from 'vitest';
import { AudioCache } from '../src/audio/audioCache';

/** Stands in for a decoded clip of the given size in bytes. */
const clip = (bytes: number) => ({ length: bytes / 8, numberOfChannels: 2 }) as unknown as AudioBuffer;

describe('the decoded audio cache', () => {
  it('decodes a song once while it is kept', async () => {
    const cache = new AudioCache(1000);
    const load = vi.fn(async () => clip(400));
    const [a, b] = await Promise.all([cache.get('x', load), cache.get('x', load)]);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('drops the songs used least recently once over budget', async () => {
    const cache = new AudioCache(1000, 1);
    for (const id of ['a', 'b']) await cache.get(id, async () => clip(400));
    await cache.get('a', async () => clip(400)); // used again, so b is now the oldest
    await cache.get('c', async () => clip(400));
    expect(['a', 'b', 'c'].map((id) => cache.has(id))).toEqual([true, false, true]);
  });

  it('always keeps the last few, however big', async () => {
    const cache = new AudioCache(100, 3);
    for (const id of ['a', 'b', 'c', 'd']) await cache.get(id, async () => clip(4000));
    expect(['a', 'b', 'c', 'd'].map((id) => cache.has(id))).toEqual([false, true, true, true]);
  });

  it('forgets a failure, so it can be tried again', async () => {
    const cache = new AudioCache(1000);
    await expect(
      cache.get('x', async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    await expect(cache.get('x', async () => clip(8))).resolves.toBeTruthy();
  });
});
