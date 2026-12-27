import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MixEngine, SoundBlocked, monoMix, type PreviewRequest } from '../src/audio/engine';
import type { TransitionPlan } from '../src/lib/planner';
import type { TrackAnalysis } from '../src/lib/types';

/** Just enough of Web Audio to see what the engine asks for, and when. */
class Param {
  value = 0;
  setValueAtTime = vi.fn();
  linearRampToValueAtTime = vi.fn();
  exponentialRampToValueAtTime = vi.fn();
  setTargetAtTime = vi.fn();
  setValueCurveAtTime = vi.fn();
  cancelScheduledValues = vi.fn();
}
class FakeNode {
  gain = new Param();
  frequency = new Param();
  Q = new Param();
  delayTime = new Param();
  playbackRate = new Param();
  threshold = new Param();
  knee = new Param();
  ratio = new Param();
  attack = new Param();
  release = new Param();
  type = '';
  buffer: unknown = null;
  onended: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  disconnect = vi.fn();
  connect<T>(to: T): T {
    return to;
  }
}
/** The least time a fader takes to open for a song that is cut in, in seconds. */
const RUN_UP = 0.006;
type Mode = 'allowed' | 'blocked' | 'slow';
let mode: Mode = 'allowed';
let refusesRate = false;
let contexts: FakeContext[] = [];
class FakeContext {
  state = 'suspended';
  currentTime = 10;
  destination = new FakeNode();
  sources: FakeNode[] = [];
  gains: FakeNode[] = [];
  closed = false;
  onstatechange: (() => void) | null = null;
  constructor(readonly options: { sampleRate?: number } = {}) {
    if (options.sampleRate && refusesRate) throw new DOMException('That rate is not supported', 'NotSupportedError');
    contexts.push(this);
  }
  resume(): Promise<void> {
    if (mode === 'blocked') return new Promise(() => undefined);
    if (mode === 'slow') return new Promise((r) => setTimeout(() => r(this.run()), 300));
    return Promise.resolve(this.run());
  }
  private run(): void {
    this.become('running');
  }
  become(state: string): void {
    this.state = state;
    this.onstatechange?.();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  createGain = () => {
    const g = new FakeNode();
    this.gains.push(g);
    return g;
  };
  createBiquadFilter = () => new FakeNode();
  createDynamicsCompressor = () => new FakeNode();
  createDelay = () => new FakeNode();
  createBufferSource = () => {
    const s = new FakeNode();
    this.sources.push(s);
    return s;
  };
}

const buffer = { duration: 30, sampleRate: 44100, length: 30 * 44100, numberOfChannels: 1, getChannelData: () => new Float32Array(30 * 44100) } as unknown as AudioBuffer;
const RATE = 1000;
/** From one second of the song to another. Every sample says which one of the song it is. */
const part = (from: number, to: number) => {
  const samples = Float32Array.from({ length: Math.round((to - from) * RATE) }, (_, i) => Math.round(from * RATE) + i);
  return { duration: to - from, sampleRate: RATE, length: samples.length, numberOfChannels: 2, getChannelData: () => samples } as unknown as AudioBuffer;
};
const song = { bpm: 120, duration: 30, beats: Float32Array.from({ length: 61 }, (_, i) => i / 2), barTimes: Float32Array.from({ length: 16 }, (_, i) => i * 2) } as unknown as TrackAnalysis;
const plan = { technique: 'bass-swap', bars: 4, aStartBar: 4, aStart: 8, aEnd: 16, bStart: 4, bEnd: 12, swapTime: 12, rate: 1 } as unknown as TransitionPlan;
const request = (more: Partial<PreviewRequest> = {}): PreviewRequest => ({
  bufferA: buffer,
  bufferB: buffer,
  a: song,
  b: song,
  plan,
  keyLock: true,
  stretch: async (channels) => channels,
  leadBars: 1,
  tailBars: 1,
  ...more,
});

beforeEach(() => {
  mode = 'allowed';
  refusesRate = false;
  contexts = [];
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('AudioBuffer', class { copyToChannel = () => undefined; });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('playing a transition', () => {
  it('starts both songs so that the bar lines meet', async () => {
    const engine = new MixEngine();
    await engine.playTransition(request());
    const [a, b] = contexts[0].sources;
    const [startA, offsetA] = a.start.mock.calls[0] as [number, number];
    const [startB, offsetB] = b.start.mock.calls[0] as [number, number];
    // One bar of A is heard first: bar 3 starts at 6 s, the blend at 8 s. B is started a moment early, and by as much too early in its song.
    expect(offsetA).toBe(6);
    expect(offsetB).toBeCloseTo(4 - RUN_UP, 6);
    expect(startB - startA).toBeCloseTo(plan.aStart - offsetA - RUN_UP, 6);
    const heard = engine.progress()!;
    expect([heard.inAt, heard.outAt, Math.round(heard.total * 1000) / 1000]).toEqual([2, 10, 12]);
  });

  it('plays the same moments when it is handed only a part of each song', async () => {
    for (const keyLock of [true, false]) {
      contexts = [];
      // Slightly slower, which is a matter for the stretcher or for the speed of the deck.
      const slower = { ...plan, rate: 0.98 } as TransitionPlan;
      await new MixEngine().playTransition(request({ keyLock, plan: slower }));
      await new MixEngine().playTransition(request({ keyLock, plan: slower, bufferA: part(5.5, 16.2), fromA: 5.5, bufferB: part(3.9, 14.6), fromB: 3.9 }));
      const [whole, parts] = contexts.map((c) => c.sources.map((s) => ({ when: s.start.mock.calls[0][0] as number, until: s.stop.mock.calls[0][0] as number, offset: s.start.mock.calls[0][1] as number, speed: s.playbackRate.value })));
      const [a, b] = whole;
      expect(parts[0]).toEqual({ ...a, offset: expect.closeTo(a.offset - 5.5, 6) });
      expect(parts[1]).toEqual({ ...b, when: expect.closeTo(b.when, 3), offset: expect.closeTo(b.offset, 3) });
      // What is played has been slowed down already.
      expect([b.offset, b.speed]).toEqual([expect.closeTo(0, 3), 0]);
    }
  });

  it('stretches the piece of the song that will be heard, wherever the part begins', async () => {
    for (const [bufferB, fromB] of [
      [part(0, 30), undefined],
      [part(3.9, 14.6), 3.9],
    ] as const) {
      const stretch = vi.fn(async (channels: Float32Array[]) => channels);
      const engine = new MixEngine();
      const req = request({ plan: { ...plan, rate: 0.98 } as TransitionPlan, bufferB, fromB, stretch });
      await engine.prepare(req);
      const [[channels, rate, speed, beats]] = stretch.mock.calls as unknown as [[Float32Array[], number, number, number[]]];
      // Bar 2 starts at 4 s, and a moment before it is needed too. The blend and the bar after it last 10 s, a little less on B's own clock, and half a second is spare.
      expect([channels.length, rate, speed]).toEqual([2, RATE, 0.98]);
      expect([channels[1][0], channels[1].length]).toEqual([3994, 10_306]);
      // Every beat, counted from where this piece begins.
      expect(beats.filter((t) => t >= 0 && t < 1.1).map((t) => Math.round(t * 1000))).toEqual([6, 506, 1006]);
      // What was prepared is used, and not made again.
      await engine.playTransition(req);
      expect(stretch).toHaveBeenCalledTimes(1);
    }
  });

  it('leaves a song of the same speed alone, however the numbers were rounded', async () => {
    for (const rate of [1, 1 - 5e-7, 1.00001]) {
      const stretch = vi.fn(async (channels: Float32Array[]) => channels);
      const engine = new MixEngine();
      const ready = await engine.prepare(request({ plan: { ...plan, rate } as TransitionPlan, stretch }));
      expect([ready.buffer, ready.at]).toEqual([buffer, 4]);
      expect(stretch).not.toHaveBeenCalled();
    }
    const stretch = vi.fn(async (channels: Float32Array[]) => channels);
    await new MixEngine().prepare(request({ plan: { ...plan, rate: 1.0005 } as TransitionPlan, stretch }));
    expect(stretch).toHaveBeenCalledTimes(1);
  });

  it('asks for the sound of a record when the pitch may move, and keeps the two apart', async () => {
    const stretch = vi.fn(async (channels: Float32Array[], _rate: number, _speed: number, _beats: number[] | null) => channels);
    const engine = new MixEngine();
    const req = request({ plan: { ...plan, rate: 0.98 } as TransitionPlan, stretch });
    await engine.prepare(req);
    await engine.prepare({ ...req, keyLock: false });
    await engine.prepare(req);
    expect(stretch.mock.calls.map((c) => c[3] === null)).toEqual([false, true]);
  });

  it('opens the fader for a cut before the first beat, so that nothing clicks', async () => {
    for (const technique of ['cut', 'echo-out']) {
      for (const [bStart, runUp] of [[4, RUN_UP], [0, 0]]) {
        contexts = [];
        await new MixEngine().playTransition(request({ plan: { ...plan, technique, bars: 0, aStart: 8, aEnd: 8, bStart, bEnd: bStart } as unknown as TransitionPlan }));
        const [{ sources, gains, currentTime }] = contexts;
        const cut = currentTime + 0.08 + 2;
        expect(sources[1].start.mock.calls[0]).toEqual([expect.closeTo(cut - runUp, 6), expect.closeTo(bStart - runUp, 6)]);
        // The faders come right after the loudness trims of the two decks, which come after the three of the master.
        const [faderA, faderB] = [gains[4], gains[6]].map((g) => g.gain);
        expect(faderA.linearRampToValueAtTime.mock.calls.at(-1)).toEqual([0, expect.closeTo(cut, 6)]);
        expect(faderB.setValueAtTime.mock.calls).toEqual([[0, expect.any(Number)], [0, expect.closeTo(cut - runUp, 6)]]);
        const [level, when] = faderB.linearRampToValueAtTime.mock.calls[0] as [number, number];
        expect(level).toBe(1);
        expect(when).toBeGreaterThan(cut - runUp + 0.0015);
        expect(when).toBeLessThan(cut + 0.0025);
      }
    }
  });

  it('plays at the rate that songs are decoded at, or at whatever the browser allows', async () => {
    await new MixEngine().playTransition(request());
    expect(contexts[0].options.sampleRate).toBe(44100);
    refusesRate = true;
    contexts = [];
    const engine = new MixEngine();
    await engine.playTransition(request());
    expect(contexts[0].options.sampleRate).toBeUndefined();
    expect(engine.isPlaying).toBe(true);
  });

  it('never starts after being stopped while the browser was still deciding', async () => {
    mode = 'slow';
    const engine = new MixEngine();
    const play = engine.playTransition(request());
    engine.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await play;
    expect(engine.isPlaying).toBe(false);
    expect(contexts[0].sources).toHaveLength(0);

    const deck = engine.playDeck(buffer, 0, 'a');
    engine.stop();
    await vi.advanceTimersByTimeAsync(1000);
    await deck;
    expect(engine.isPlaying).toBe(false);
  });

  it('plays only the last thing asked for', async () => {
    mode = 'slow';
    const engine = new MixEngine();
    const first = engine.playTransition(request());
    const second = engine.playDeck(buffer, 3, 'b');
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
    expect(contexts[0].sources).toHaveLength(1);
    expect(engine.position()).toMatchObject({ a: null });
  });

  it('stops waiting for a stretch that is no longer wanted', async () => {
    let finish: (() => void) | undefined;
    const engine = new MixEngine();
    const play = engine.playTransition(
      request({
        plan: { ...plan, rate: 1.02 } as TransitionPlan,
        stretch: (channels) => new Promise((r) => (finish = () => r(channels))),
        // A buffer the engine has not seen, so nothing is ready in advance.
        bufferB: { ...(buffer as object), getChannelData: () => new Float32Array(30 * 44100) } as unknown as AudioBuffer,
      }),
    );
    await vi.advanceTimersByTimeAsync(10);
    engine.stop();
    vi.stubGlobal(
      'AudioBuffer',
      class {
        copyToChannel() {}
      },
    );
    finish?.();
    await play;
    expect(contexts[0].sources).toHaveLength(0);
  });
});

describe('all channels as one', () => {
  const sound = (...channels: number[][]) => ({ numberOfChannels: channels.length, getChannelData: (c: number) => Float32Array.from(channels[c]) }) as unknown as AudioBuffer;
  it('is their mean, however many there are', () => {
    const mixes = [sound([1, 0.5]), sound([1, 0.5], [0, 0.5]), sound([1, 0], [0.5, 0], [0, 0], [0.5, -1])].map((s) => [...monoMix(s)]);
    expect(mixes).toEqual([[1, 0.5], [0.5, 0.5], [0.5, -0.25]]);
  });
});

describe('stopping', () => {
  it('fades out in a moment, from whatever the level is', async () => {
    const engine = new MixEngine();
    for (const play of [() => engine.playTransition(request()), () => engine.playDeck(buffer, 0, 'a')]) {
      contexts.at(-1)?.gains.splice(0);
      await play();
      const [, out, end] = contexts[0].gains.map((g) => g.gain);
      const faded = [out.cancelScheduledValues, out.setTargetAtTime].map((f) => f.mock.calls.length);
      engine.stop();
      // Cancelling a fade that is under way would make the sound jump back up for a moment.
      expect([out.cancelScheduledValues, out.setTargetAtTime].map((f) => f.mock.calls.length)).toEqual(faded);
      expect(end.setTargetAtTime.mock.calls).toEqual([[0, 10, expect.any(Number)]]);
      expect(contexts[0].sources.at(-1)!.stop.mock.calls.at(-1)![0]).toBeGreaterThan(10.05);
    }
  });

  it('gives back what the browser keeps ready for sound when the page is left', async () => {
    const engine = new MixEngine();
    engine.close();
    await engine.playTransition(request());
    engine.close();
    expect(contexts[0].closed).toBe(true);
    expect(engine.isPlaying).toBe(false);
    await engine.playTransition(request());
    expect(contexts).toHaveLength(2);
    expect(engine.isPlaying).toBe(true);
  });
});

describe('a browser that holds sound back', () => {
  it('says so instead of waiting for ever, and starts afresh on the next press', async () => {
    mode = 'blocked';
    const engine = new MixEngine();
    const result = engine.playTransition(request()).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBeInstanceOf(SoundBlocked);
    expect(contexts[0].closed).toBe(true);

    mode = 'allowed';
    await engine.playTransition(request());
    expect(contexts).toHaveLength(2);
    expect(engine.isPlaying).toBe(true);
  });

  it('notices when something else takes the sound away', async () => {
    const engine = new MixEngine();
    const interrupted = vi.fn();
    engine.onInterrupted = interrupted;
    await engine.playTransition(request());
    expect(interrupted).not.toHaveBeenCalled();
    contexts[0].become('interrupted');
    expect(interrupted).toHaveBeenCalledTimes(1);
    expect(engine.isPlaying).toBe(false);
    // Its clock stands still, so a fade would be heard when the sound comes back, and what plays goes on from there.
    expect(contexts[0].gains[2].disconnect).toHaveBeenCalledTimes(1);
    // It does not start again by itself, and what happens while nothing plays is nobody's business.
    contexts[0].become('running');
    contexts[0].become('suspended');
    expect(engine.isPlaying).toBe(false);
    expect(interrupted).toHaveBeenCalledTimes(1);
    await engine.playTransition(request());
    expect(engine.isPlaying).toBe(true);
  });

  it('asks an iPhone to play even when its silent switch is on', async () => {
    const audioSession = { type: 'auto' };
    vi.stubGlobal('navigator', { audioSession });
    await new MixEngine().playDeck(buffer, 0, 'a');
    expect(audioSession.type).toBe('playback');
  });
});
