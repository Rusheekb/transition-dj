import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PartMissing } from '../src/audio/analysisClient';
import { SoundBlocked, type PreviewRequest } from '../src/audio/engine';
import type { ReadySong } from '../src/audio/shelf';
import { readIntake } from '../src/lib/intake';
import type { FoundSong } from '../src/lib/sources/apple';
import { addSongs, currentSet, fromIntake, notePair, pairKey } from '../src/set/model';
import { Player, tellingMoment, type PlayerDeps } from '../src/set/player';
import { SetStore } from '../src/set/store';
import { phraseOffset } from '../src/lib/pair';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { demoAnalysis, demoExcerpts, demoFeatures } from './helpers';
import { silenceWords } from '../src/set/words';

let clips: ReadySong[] = [];
beforeAll(() => {
  clips = ['glasshouse', 'northern-line', 'paper-suns'].map((id) => {
    const { features } = demoExcerpts(id, 40)[1];
    const analysis = analyzeFeatures(features);
    return { side: { analysis, phrase: phraseOffset(features, analysis), clip: true }, features, waveform: {} as ReadySong['waveform'], gain: 2 };
  });
}, 60_000);

function stage(known = 3) {
  const store = new SetStore(null);
  store.act('Added', (ws) => addSongs(ws, readIntake('A One - Song One\nB Two - Song Two\nC Three - Song Three').songs.map(fromIntake)).ws);
  const order = currentSet(store.get()).order;
  const ready = new Map(order.slice(0, known).map((id, i) => [id, clips[i]]));
  const waiting = new Map<string, (song: ReadySong | null) => void>();
  let wakeAnswer: () => Promise<void> = () => Promise.resolve();
  const played: PreviewRequest[] = [];
  const engine = {
    playTransition: vi.fn(async (req: PreviewRequest) => void played.push(req)),
    playDeck: vi.fn(async () => undefined),
    prepare: vi.fn(async () => ({}) as never),
    stop: vi.fn(),
    wake: vi.fn(() => wakeAnswer()),
    progress: () => ({ total: 12, inAt: 4, outAt: 8, elapsed: 0 }),
    position: () => ({ a: 1, b: null }),
    onEnded: null as (() => void) | null,
    onInterrupted: null as (() => void) | null,
  };
  const player = new Player({
    engine,
    store,
    stretch: vi.fn(),
    shelf: {
      part: vi.fn(async (ref) => ({ buffer: { name: 'url' in ref ? ref.url : ref.id } as unknown as AudioBuffer, from: 0 })),
      recording: vi.fn(async (url) => ({ buffer: { name: url } as unknown as AudioBuffer, gain: -3 })),
    },
    finder: {
      ready: (id: string) => ready.get(id) ?? null,
      whenReady: (id: string, signal?: AbortSignal) =>
        ready.has(id)
          ? Promise.resolve(ready.get(id)!)
          : new Promise((resolve) => {
              waiting.set(id, resolve);
              signal?.addEventListener('abort', () => resolve(null));
            }),
      prefer: vi.fn(),
      ref: (song) => ({ kind: 'preview', url: song.title }),
    },
  } satisfies PlayerDeps);
  return {
    store,
    player,
    engine,
    played,
    order,
    arrive: (id: string, i: number) => {
      ready.set(id, clips[i]);
      waiting.get(id)?.(clips[i]);
    },
    fail: (id: string) => waiting.get(id)?.(null),
    wake: (answer: () => Promise<void>) => (wakeAnswer = answer),
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('playing a change-over', () => {
  it('asks for sound inside the click, then plays with both songs brought to one loudness', async () => {
    const s = stage();
    const done = s.player.playPair(s.order[0], s.order[1]);
    // Before anything is awaited: later would be outside the click, and a browser would refuse.
    expect(s.engine.wake).toHaveBeenCalledTimes(1);
    expect(s.player.get().phase).toBe('getting-ready');
    await done;
    expect(s.player.get().phase).toBe('playing');
    expect(s.player.isOn(s.order[0], s.order[1])).toBe(true);
    const req = s.played[0];
    expect((req.bufferA as unknown as { name: string }).name).toBe('Song One');
    expect((req.bufferB as unknown as { name: string }).name).toBe('Song Two');
    expect(req).toMatchObject({ gainA: 2, gainB: 2, keyLock: true });
    expect(((req.leadBars! + req.plan.bars + req.tailBars!) * 240) / req.a.bpm).toBeLessThan(14.1);
  });

  it('starts by itself once a song that is still being looked up arrives', async () => {
    const s = stage(1);
    void s.player.playPair(s.order[0], s.order[1]);
    await settle();
    expect(s.player.get().phase).toBe('getting-ready');
    expect(s.played).toHaveLength(0);
    s.arrive(s.order[1], 1);
    await settle();
    expect(s.player.get().phase).toBe('playing');
    expect(s.played).toHaveLength(1);
  });

  it('stays silent when stopped while getting ready', async () => {
    const s = stage(1);
    void s.player.playPair(s.order[0], s.order[1]);
    await settle();
    s.player.stop();
    s.arrive(s.order[1], 1);
    await settle();
    expect(s.played).toHaveLength(0);
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: null });
  });

  it('plays only the last of several quick requests', async () => {
    const s = stage();
    void s.player.playPair(s.order[0], s.order[1]);
    void s.player.playPair(s.order[1], s.order[2]);
    void s.player.playPair(s.order[0], s.order[2]);
    await settle();
    expect(s.played).toHaveLength(1);
    expect(s.player.isOn(s.order[0], s.order[2])).toBe(true);
  });

  it('says which song has no sound', async () => {
    const s = stage(1);
    void s.player.playPair(s.order[0], s.order[1]);
    await settle();
    s.fail(s.order[1]);
    await settle();
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: 'no-sound', about: [s.order[1]] });
  });

  it('says which song is too short to be mixed', async () => {
    const s = stage();
    const [first] = clips;
    const { analysis } = first.side;
    clips = [first, { ...first, side: { ...first.side, analysis: { ...analysis, duration: 5, barTimes: analysis.barTimes.slice(0, 2), beats: analysis.beats.slice(0, 5) } } }, clips[2]];
    s.arrive(s.order[1], 1);
    clips = [first, stage().player.take(s.order[0], s.order[2])?.b ?? clips[2], clips[2]];
    await s.player.playPair(s.order[0], s.order[1]);
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: 'too-short', about: [s.order[1]] });
    await s.player.playPair(s.order[1], s.order[2]);
    expect(s.player.get()).toMatchObject({ problem: 'too-short', about: [s.order[1]] });
  });

  it('says so when the browser holds the sound back, and clears that on the next try', async () => {
    const s = stage();
    s.wake(() => Promise.reject(new SoundBlocked()));
    await s.player.playPair(s.order[0], s.order[1]);
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: 'blocked' });
    expect(s.played).toHaveLength(0);
    s.wake(() => Promise.resolve());
    await s.player.playPair(s.order[0], s.order[1]);
    expect(s.player.get()).toMatchObject({ phase: 'playing', problem: null });
  });

  it('says so when a part of the page has not come, for which pressing Play again is no help', async () => {
    const s = stage();
    s.wake(() => Promise.reject(new PartMissing('gone')));
    await s.player.playPair(s.order[0], s.order[1]);
    expect(silenceWords(s.player.get(), {})).toMatch(/load the page again/i);
    s.wake(() => Promise.reject(new Error('who knows')));
    await s.player.playPair(s.order[0], s.order[1]);
    expect(silenceWords(s.player.get(), {})).toMatch(/press play/i);
  });

  it('says so when something else takes the sound away', async () => {
    const s = stage();
    const told = vi.fn();
    s.player.onInterrupted = told;
    await s.player.playPair(s.order[0], s.order[1]);
    s.engine.onInterrupted!();
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: 'interrupted', now: { kind: 'pair' } });
    expect(told).toHaveBeenCalledTimes(1);
    // It was not heard to the end, so it does not count as heard.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.store.get().pairs).toEqual({});
    await s.player.playPair(s.order[0], s.order[1]);
    expect(s.player.get()).toMatchObject({ phase: 'playing', problem: null });
  });

  it('counts as heard only once both songs have played together', async () => {
    const s = stage();
    const [a, b, c] = s.order;
    await s.player.playPair(a, b);
    await vi.advanceTimersByTimeAsync(5000);
    s.player.stop();
    await vi.advanceTimersByTimeAsync(9000);
    expect(s.store.get().pairs[pairKey(a, b)]).toBeUndefined();
    await s.player.playPair(b, c);
    await vi.advanceTimersByTimeAsync(6500);
    expect(s.store.get().pairs[pairKey(b, c)]).toEqual({ heard: true });
    // Hearing something is not a decision, so there is nothing to undo.
    expect(s.store.undoLabel).toBe('Added');
  });

  it('tells when it has played to the end, but not when it was stopped', async () => {
    const s = stage();
    const finished = vi.fn();
    s.player.onFinished = finished;
    await s.player.playPair(s.order[0], s.order[1]);
    s.player.stop();
    expect(finished).not.toHaveBeenCalled();
    await s.player.playPair(s.order[0], s.order[1]);
    s.engine.onEnded!();
    expect(finished).toHaveBeenCalledWith({ kind: 'pair', from: s.order[0], to: s.order[1] });
    expect(s.player.get().phase).toBe('idle');
  });

  it('uses the style and spot kept for the pair', () => {
    const s = stage();
    const [a, b] = s.order;
    const first = s.player.take(a, b)!;
    expect(s.player.take(a, b)).toBe(first);
    expect(first.pair.spots).toBeGreaterThan(1);
    s.store.act('Another spot', (ws) => notePair(ws, a, b, { spot: 1 }));
    const second = s.player.take(a, b)!;
    expect([second.pair.plan.aStartBar, second.pair.plan.bStartBar]).not.toEqual([first.pair.plan.aStartBar, first.pair.plan.bStartBar]);
    s.store.act('Cut', (ws) => notePair(ws, a, b, { style: 'cut', spot: undefined }));
    expect(s.player.take(a, b)!.pair.plan.technique).toBe('cut');
  });

  it('gets the next ones ready without playing them, and stops when something else is asked for', async () => {
    const s = stage();
    const [a, b, c] = s.order;
    await s.player.anticipate([
      [a, b],
      [b, c],
    ]);
    expect(s.engine.prepare).toHaveBeenCalledTimes(2);
    expect(s.played).toHaveLength(0);
    const ahead = s.player.anticipate([
      [a, c],
      [c, a],
    ]);
    s.player.stop();
    await ahead;
    expect(s.engine.prepare).toHaveBeenCalledTimes(3);
  });
});

describe('playing one song', () => {
  it('plays a recording that is only being looked at as loud as the songs of the set', async () => {
    const s = stage();
    const recording = { id: '77', title: 'Song One (Extended)', artist: 'A One', page: 'https://music.apple.com/us/song/77', preview: 'https://audio-ssl.itunes.apple.com/77.m4a' } as unknown as FoundSong;
    await s.player.playRecording(recording);
    expect(s.engine.playDeck).toHaveBeenLastCalledWith({ name: recording.preview }, 0, 'a', -3);
    // Whoever says where it is from has all of it.
    expect(s.player.get()).toMatchObject({ phase: 'playing', now: { kind: 'recording', id: '77', recording } });
    expect(s.player.isOnSong('77')).toBe(true);
    await s.player.playRecording({ ...recording, preview: null });
    expect(s.player.get()).toMatchObject({ phase: 'idle', problem: 'no-sound', about: ['77'] });
  });

  it('starts a clip at the top and a whole track where it gets going', () => {
    expect(tellingMoment(clips[0])).toBe(0);
    const analysis = demoAnalysis('glasshouse');
    const at = tellingMoment({ side: { analysis, phrase: 0, clip: false }, features: demoFeatures('glasshouse') } as ReadySong);
    expect(at).toBeGreaterThan(10);
    expect(at).toBeLessThan(analysis.duration * 0.7);
    const bar = [...analysis.barTimes].findIndex((t) => Math.abs(t - at) < 0.01);
    expect(analysis.barEnergy[bar + 1]).toBeGreaterThan(0.7);
  });
});
