import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioRef, ShelfDeps } from '../src/audio/shelf';

/** Few enough that a whole song is quick to make up. */
const RATE = 1000;
/** Every sample says which one of its song it is, so a part shows where it was taken from. */
class FakeBuffer {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length: number;
  private channels: Float32Array[];
  constructor(o: { length: number; numberOfChannels: number; sampleRate: number }, whole?: Float32Array) {
    [this.length, this.numberOfChannels, this.sampleRate] = [o.length, o.numberOfChannels, o.sampleRate];
    this.channels = Array.from({ length: o.numberOfChannels }, () => whole ?? new Float32Array(o.length));
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData = (c: number): Float32Array => this.channels[c];
  copyToChannel = (samples: Float32Array, c: number): void => this.channels[c].set(samples);
}
/** What every file and clip turns out to hold. */
let song: FakeBuffer;
const lasting = (seconds: number, sampleRate = RATE) => {
  const length = seconds * sampleRate;
  return new FakeBuffer({ length, numberOfChannels: 2, sampleRate }, Float32Array.from({ length }, (_, i) => i));
};
let decoded: number;
class FakeOffline {
  async decodeAudioData(): Promise<FakeBuffer> {
    decoded++;
    return song;
  }
}

const file = (id: string): AudioRef => ({ kind: 'file', id });
const clip = (n: number): AudioRef => ({ kind: 'preview', url: `https://audio-ssl.itunes.apple.com/${n}.m4a` });
const found = { audio: new Blob(['sound']), payload: {}, options: {}, outdated: false } as unknown as NonNullable<Awaited<ReturnType<ShelfDeps['openFile']>>>;
/** A shelf as it is on a computer, or on a device with little memory. */
async function shelf(openFile: ShelfDeps['openFile'] = async () => found, deviceMemory = 8) {
  vi.stubGlobal('navigator', { deviceMemory, hardwareConcurrency: 4 });
  vi.resetModules();
  const { Shelf } = await import('../src/audio/shelf');
  return new Shelf({ openFile, remeasured: () => ({}) });
}
const ends = (b: AudioBuffer) => [b.getChannelData(1)[0], b.getChannelData(1)[b.length - 1]];
/** Counts how many of these are going on at the same time. */
function crowd() {
  const count = { now: 0, most: 0 };
  return {
    count,
    visit: async () => {
      count.most = Math.max(count.most, ++count.now);
      await new Promise((r) => setTimeout(r, 2));
      count.now--;
    },
  };
}

beforeEach(() => {
  song = lasting(240);
  decoded = 0;
  vi.stubGlobal('AudioBuffer', FakeBuffer);
  vi.stubGlobal('OfflineAudioContext', FakeOffline);
  vi.stubGlobal('fetch', async () => new Response('sound'));
});
afterEach(() => vi.unstubAllGlobals());

describe('the sound of a file', () => {
  it('keeps only the part that is asked for, and says where in the song it begins', async () => {
    const { buffer, from } = await (await shelf()).part(file('a'), 153.024, 162.94);
    expect(from).toBe(153);
    // From 153 s up to 163 s, on both channels.
    expect(ends(buffer)).toEqual([153_000, 162_999]);
    expect([buffer.length, buffer.numberOfChannels, buffer.sampleRate]).toEqual([10_000, 2, RATE]);
  });

  it('never begins later or ends sooner than asked', async () => {
    const s = await shelf();
    for (let k = 0; k < 60; k++) {
      const [asked, until] = [k * 3.37, k * 3.37 + 11.11];
      const { buffer, from } = await s.part(file('a'), asked, until);
      const [first, last] = ends(buffer);
      expect(first, `from ${asked}`).toBe(Math.round(from * RATE));
      expect(from, `from ${asked}`).toBeLessThanOrEqual(asked);
      expect(asked - from, `from ${asked}`).toBeLessThan(0.11);
      expect((last + 1) / RATE, `until ${until}`).toBeGreaterThanOrEqual(until);
    }
  });

  it('stops at the end of the song', async () => {
    const { buffer, from } = await (await shelf()).part(file('a'), 230, 260);
    expect([from, ...ends(buffer)]).toEqual([230, 230_000, 239_999]);
    expect((await (await shelf()).part(file('a'), -2, 1)).from).toBe(0);
  });

  it('reads the file once for the same part, however often it is wanted', async () => {
    const s = await shelf();
    const [a, b] = await Promise.all([s.part(file('a'), 10.01, 20), s.part(file('a'), 10.04, 20)]);
    expect(a.buffer).toBe(b.buffer);
    expect((await s.part(file('a'), 10, 20)).buffer).toBe(a.buffer);
    expect(decoded).toBe(1);
    await s.part(file('a'), 100, 110);
    await s.part(file('b'), 10, 20);
    expect(decoded).toBe(3);
  });

  it('has room for the parts of a long evening, even where memory is short', async () => {
    // Whole, each of these would take 100 MB.
    song = lasting(300, 44_100);
    const s = await shelf(undefined, 4);
    const change = (n: number) => s.part(file(`song ${n}`), 200 + n, 212 + n);
    for (let n = 0; n < 12; n++) await change(n);
    for (let n = 0; n < 12; n++) await change(n);
    expect(decoded).toBe(12);
  });

  it('can be asked for again when the file was missing', async () => {
    let there = false;
    const s = await shelf(async () => (there ? found : null));
    await expect(s.part(file('a'), 0, 10)).rejects.toThrow('That file is no longer in your library.');
    there = true;
    await expect(s.part(file('a'), 0, 10)).resolves.toMatchObject({ from: 0 });
  });

  it('is read for two songs at a time, or one where memory is short', async () => {
    for (const [memory, most] of [
      [8, 2],
      [4, 1],
    ]) {
      const { count, visit } = crowd();
      const s = await shelf(async () => (await visit(), found), memory);
      await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => s.part(file(id), 0, 10)));
      expect(count.most, `${memory} GB`).toBe(most);
    }
  });
});

describe('the sound of a clip', () => {
  it('comes whole, whichever part is asked for', async () => {
    song = lasting(30);
    const s = await shelf();
    const { buffer, from } = await s.part(clip(1), 12.5, 20);
    expect([from, ...ends(buffer)]).toEqual([0, 0, 29_999]);
    expect((await s.part(clip(1), 3, 9)).buffer).toBe(buffer);
    expect(await s.sound(clip(1))).toBe(buffer);
    expect(decoded).toBe(1);
  });

  it('is fetched again after it was dropped, or when it did not come', async () => {
    const s = await shelf();
    await s.sound(clip(1));
    s.drop(clip(1));
    await s.sound(clip(1));
    expect(decoded).toBe(2);
    vi.stubGlobal('fetch', async () => new Response('gone', { status: 404 }));
    await expect(s.sound(clip(2))).rejects.toThrow();
    vi.stubGlobal('fetch', async () => new Response('sound'));
    await expect(s.sound(clip(2))).resolves.toBeTruthy();
  });

  it('is fetched for four songs at a time', async () => {
    const { count, visit } = crowd();
    const s = await shelf();
    vi.stubGlobal('fetch', async () => (await visit(), new Response('sound')));
    await Promise.all(Array.from({ length: 10 }, (_, n) => s.sound(clip(n))));
    expect(count.most).toBe(4);
  });
});
