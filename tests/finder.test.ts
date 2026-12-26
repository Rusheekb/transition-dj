import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioRef, ReadySong } from '../src/audio/shelf';
import { readIntake } from '../src/lib/intake';
import type { LibraryTrack } from '../src/lib/library';
import type { Resolution } from '../src/lib/resolve';
import type { FoundSong } from '../src/lib/sources/apple';
import { Finder, type FinderDeps } from '../src/set/finder';
import { addSongs, currentSet, fromIntake, notePair, pairKey, removeSong } from '../src/set/model';
import { SetStore } from '../src/set/store';

const measuredAs = (bpm: number) => ({ side: { analysis: { bpm, key: { pc: 9, mode: 'minor' }, energy: 6 }, phrase: 0, clip: true }, gain: 0 }) as unknown as ReadySong;

function recording(id: string, title: string, artist: string, more: Partial<FoundSong> = {}): FoundSong {
  return { id, title, artist, album: '', artwork: null, preview: `https://audio-ssl.itunes.apple.com/${id}.m4a`, page: `https://music.apple.com/us/song/${id}`, explicit: false, country: 'us', playable: true, ...more };
}

/** A stand-in for the outside world whose answers are released by hand. */
function world(text: string, more: Partial<FinderDeps> = {}) {
  const store = new SetStore(null);
  store.act('Added', (ws) => addSongs(ws, readIntake(text).songs.map(fromIntake)).ws);
  const lookups: { title: string; urgent: boolean; answer: (r: Partial<Resolution>) => void }[] = [];
  const measures: { url: string; done: (bpm?: number) => void; fail: () => void }[] = [];
  const dropped: string[] = [];
  const byIds = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, recording(id, `Song ${id}`, 'Someone')])));
  let next = 100;
  const finder = new Finder({
    store,
    resolver: {
      resolve: (song, { urgent = false } = {}) =>
        new Promise((resolve) => {
          const { title, artist } = song;
          lookups.push({
            title: title || song.link?.id || '',
            urgent,
            answer: (r) => resolve({ title, artist, match: recording(String(next++), title, artist), confidence: 1, check: false, others: [], problem: null, ...r }),
          });
        }),
      search: vi.fn(async () => []),
    },
    shelf: {
      measure: (ref: AudioRef) =>
        new Promise((resolve, reject) => measures.push({ url: ref.kind === 'preview' ? ref.url : `${ref.kind}:${ref.id}`, done: (bpm = 124) => resolve(measuredAs(bpm)), fail: () => reject(new Error('gone')) })),
      drop: (ref: AudioRef) => void dropped.push(ref.kind === 'preview' ? ref.url : ref.id),
    },
    apple: { byIds, waiting: 0 },
    ...more,
  });
  const order = () => currentSet(store.get()).order;
  const id = (title: string) => order().find((x) => store.get().songs[x].asked.title === title)!;
  return { store, finder, lookups, measures, dropped, byIds, order, id };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const list = (n: number) => Array.from({ length: n }, (_, i) => `Artist ${String.fromCharCode(65 + i)} - Title ${String.fromCharCode(65 + i)}`).join('\n');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('finding a whole pasted list', () => {
  it('works through it in order, a few at a time, and measures each clip as it is found', async () => {
    const w = world(list(10));
    w.finder.start();
    expect(w.lookups.map((l) => l.title)).toEqual(['Title A', 'Title B', 'Title C', 'Title D', 'Title E', 'Title F']);
    expect(w.finder.progress()).toMatchObject({ total: 10, ready: 0, busy: 10 });
    w.lookups[1].answer({});
    await settle();
    expect(w.lookups).toHaveLength(7);
    expect(w.measures).toHaveLength(1);
    expect(w.finder.phase(w.id('Title B'))).toBe('loading');
    w.measures[0].done(126.04);
    await settle();
    expect(w.finder.phase(w.id('Title B'))).toBe('ready');
    expect(w.store.get().songs[w.id('Title B')]).toMatchObject({ bpm: 126, numbers: 'measured', key: { pc: 9, mode: 'minor' } });
    expect(w.finder.progress()).toMatchObject({ ready: 1, busy: 9 });
  });

  it('does what is about to be played first', async () => {
    const w = world(list(12));
    w.finder.start();
    w.finder.prefer([w.id('Title K'), w.id('Title L')]);
    w.lookups[0].answer({});
    w.lookups[1].answer({});
    await settle();
    expect(w.lookups.slice(6).map((l) => [l.title, l.urgent])).toEqual([
      ['Title K', true],
      ['Title L', true],
    ]);
  });

  it('says why a song cannot be played, and does not hold up the others', async () => {
    const w = world(list(3));
    w.finder.start();
    w.lookups[0].answer({ match: null, problem: 'not-found', others: [recording('5', 'Title A (Live)', 'Artist A')] });
    w.lookups[1].answer({ match: recording('6', 'Title B', 'Artist B', { playable: false, preview: null }), problem: 'no-clip' });
    w.lookups[2].answer({ check: true });
    await settle();
    w.measures[0].done();
    await settle();
    expect(w.order().map((x) => w.finder.phase(x))).toEqual(['stuck', 'stuck', 'ready']);
    expect(w.order().map((x) => w.store.get().songs[x].problem)).toEqual(['not-found', 'no-clip', undefined]);
    expect(w.finder.progress()).toMatchObject({ ready: 1, stuck: 2, check: 1, busy: 0 });
    expect(w.finder.others(w.order()[0]).map((s) => s.id)).toEqual(['5']);
  });

  it('tries again by itself when the reason was a passing one', async () => {
    const w = world(list(2));
    w.finder.start();
    w.lookups[0].answer({ match: null, problem: 'offline' });
    w.lookups[1].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.lookups).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(w.lookups.slice(2).map((l) => l.title)).toEqual(['Title A']);
    w.lookups[2].answer({});
    await settle();
    w.measures[0].done();
    await settle();
    expect(w.finder.phase(w.order()[0])).toBe('ready');
    expect(w.store.get().songs[w.order()[0]].problem).toBeUndefined();
  });

  it('asks for a fresh address when a clip will not download', async () => {
    const w = world(list(1));
    w.finder.start();
    w.lookups[0].answer({});
    await settle();
    w.measures[0].fail();
    await settle();
    expect(w.finder.phase(w.order()[0])).toBe('stuck');
    expect(w.dropped).toEqual(['https://audio-ssl.itunes.apple.com/100.m4a']);
    w.finder.retry(w.order()[0]);
    await settle();
    expect(w.byIds).toHaveBeenCalledWith(['100'], 'us');
    w.measures[1].done();
    await settle();
    expect(w.finder.phase(w.order()[0])).toBe('ready');
  });

  it('ignores an answer for a song that has been removed', async () => {
    const w = world(list(2));
    w.finder.start();
    const gone = w.order()[0];
    w.store.act('Removed', (ws) => removeSong(ws, gone));
    w.lookups[0].answer({});
    await settle();
    expect(w.order()).not.toContain(gone);
    expect(w.finder.progress()).toMatchObject({ total: 1 });
  });

  it('joins songs that turn out to be the same, keeping what was decided', async () => {
    const w = world(`Artist A - Title A\nhttps://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi\nArtist B - Title B`);
    const [a, link, b] = w.order();
    w.store.act('Marked', (ws) => notePair(ws, link, b, { verdict: 'works' }));
    w.finder.start();
    w.lookups[0].answer({ match: recording('9', 'Title A', 'Artist A') });
    await settle();
    w.lookups[1].answer({ match: recording('9', 'Title A', 'Artist A') });
    await settle();
    expect(w.order()).toEqual([a, b]);
    expect(w.store.get().pairs[pairKey(a, b)].verdict).toBe('works');
    expect(w.measures).toHaveLength(1);
  });
});

describe('coming back another day', () => {
  it('asks where all the clips are in one request, and never searches again', async () => {
    const w = world(list(8));
    w.finder.start();
    for (let i = 0; i < 8; i++) {
      w.lookups[i].answer({});
      await settle();
    }
    const saved = new SetStore({ getItem: () => JSON.stringify(w.store.get()), setItem: () => undefined, removeItem: () => undefined });
    const again = world('', { store: saved });
    const finder = again.finder;
    finder.start();
    await settle();
    expect(again.lookups).toHaveLength(0);
    expect(again.byIds).toHaveBeenCalledTimes(1);
    expect(again.byIds.mock.calls[0][0]).toHaveLength(8);
    expect(again.measures).toHaveLength(4); // as many at once as is sensible
  });

  it('says so when a clip has been withdrawn since', async () => {
    const w = world(list(1));
    w.finder.start();
    w.lookups[0].answer({});
    await settle();
    const saved = new SetStore({ getItem: () => JSON.stringify(w.store.get()), setItem: () => undefined, removeItem: () => undefined });
    const again = world('', { store: saved });
    again.byIds.mockResolvedValue(new Map());
    again.finder.start();
    await settle();
    const [id] = currentSet(saved.get()).order;
    expect(again.finder.phase(id)).toBe('stuck');
    expect(saved.get().songs[id].problem).toBe('no-clip');
  });
});

describe('songs the person owns', () => {
  const track = (title: string, artist: string): LibraryTrack =>
    ({ id: `a-${title}`, kind: 'audio', title, artist, hasAudio: true, bpm: 125, key: { pc: 0, mode: 'minor' }, energy: 7, duration: 300, bars: 100, options: {}, addedAt: 0, v: 1 }) as LibraryTrack;

  it('plays them from the file without asking anyone', async () => {
    const w = world('Artist A - Title A\nArtist B - Title B', { library: () => [track('Title A', 'Artist A')] });
    w.finder.start();
    await settle();
    expect(w.lookups.map((l) => l.title)).toEqual(['Title B']);
    expect(w.measures.map((m) => m.url)).toEqual(['file:a-Title A']);
  });

  it('swaps a clip for the file when one is added later', async () => {
    const tracks: LibraryTrack[] = [];
    const w = world('Artist A - Title A', { library: () => tracks });
    w.finder.start();
    w.lookups[0].answer({});
    await settle();
    w.measures[0].done();
    await settle();
    tracks.push(track('Title A', 'Artist A'));
    w.finder.checkLibrary();
    await settle();
    expect(w.store.get().songs[w.order()[0]].audio).toEqual({ kind: 'file', id: 'a-Title A' });
    expect(w.measures.at(-1)!.url).toBe('file:a-Title A');
  });
});

describe('waiting for a song', () => {
  it('answers when it is ready, when it cannot be, and when nobody is waiting any more', async () => {
    const w = world(list(3));
    w.finder.start();
    const [a, b, c] = w.order();
    const answers: Record<string, unknown> = {};
    const giveUp = new AbortController();
    void w.finder.whenReady(a).then((r) => (answers.a = r));
    void w.finder.whenReady(b).then((r) => (answers.b = r));
    void w.finder.whenReady(c, giveUp.signal).then((r) => (answers.c = r));
    w.lookups[0].answer({});
    w.lookups[1].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(answers).toEqual({ b: null });
    w.measures[0].done();
    giveUp.abort();
    await settle();
    expect(answers.a).toMatchObject({ gain: 0 });
    expect(answers.c).toBeNull();
  });
});
