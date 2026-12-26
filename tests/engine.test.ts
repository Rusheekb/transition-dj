import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MixEngine, SoundBlocked, type PreviewRequest } from '../src/audio/engine';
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
  connect<T>(to: T): T {
    return to;
  }
}
type Mode = 'allowed' | 'blocked' | 'slow';
let mode: Mode = 'allowed';
let contexts: FakeContext[] = [];
class FakeContext {
  state = 'suspended';
  currentTime = 10;
  destination = new FakeNode();
  sources: FakeNode[] = [];
  closed = false;
  constructor() {
    contexts.push(this);
  }
  resume(): Promise<void> {
    if (mode === 'blocked') return new Promise(() => undefined);
    if (mode === 'slow') return new Promise((r) => setTimeout(() => r(this.run()), 300));
    return Promise.resolve(this.run());
  }
  private run(): void {
    this.state = 'running';
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  createGain = () => new FakeNode();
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
const song = { bpm: 120, duration: 30, barTimes: Float32Array.from({ length: 16 }, (_, i) => i * 2) } as unknown as TrackAnalysis;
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
  contexts = [];
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeContext);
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
    // One bar of A is heard first: bar 3 starts at 6 s, the blend at 8 s.
    expect(offsetA).toBe(6);
    expect(offsetB).toBe(4);
    expect(startB - startA).toBeCloseTo(plan.aStart - offsetA, 6);
    const heard = engine.progress()!;
    expect([heard.inAt, heard.outAt, Math.round(heard.total * 1000) / 1000]).toEqual([2, 10, 12]);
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

  it('asks an iPhone to play even when its silent switch is on', async () => {
    const audioSession = { type: 'auto' };
    vi.stubGlobal('navigator', { audioSession });
    await new MixEngine().playDeck(buffer, 0, 'a');
    expect(audioSession.type).toBe('playback');
  });
});
