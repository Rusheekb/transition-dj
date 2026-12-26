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
  const lookups: { title: string; urgent: boolean; deep: boolean; answer: (r: Partial<Resolution>) => void }[] = [];
  const measures: { url: string; done: (bpm?: number) => void; fail: () => void }[] = [];
  const dropped: string[] = [];
  const byIds = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, recording(id, `Song ${id}`, 'Someone')])));
  let next = 100;
  const finder = new Finder({
    store,
    resolver: {
      resolve: (song, { urgent = false, deep = false } = {}) =>
        new Promise((resolve) => {
          const { title, artist } = song;
          lookups.push({
            title: title || song.link?.id || '',
            urgent,
            deep,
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
    // Looked for once more, further afield, now that every other song has had its turn.
    expect(w.lookups[3]).toMatchObject({ title: 'Title A', deep: true });
    w.lookups[3].answer({ match: null, problem: 'not-found', others: [recording('5', 'Title A (Live)', 'Artist A')] });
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
    w.lookups[2].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.lookups.map((l) => l.title)).toEqual(['Title A', 'Title B', 'Title B']);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(w.lookups.slice(3).map((l) => l.title)).toEqual(['Title A']);
    w.lookups[3].answer({});
    await settle();
    w.measures[0].done();
    await settle();
    expect(w.finder.phase(w.order()[0])).toBe('ready');
    expect(w.store.get().songs[w.order()[0]].problem).toBeUndefined();
  });

  it('looks harder for what was not found only after everything else has had its turn', async () => {
    const w = world(list(9));
    w.finder.start();
    w.lookups[0].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.lookups.at(-1)).toMatchObject({ title: 'Title G', deep: false });
    expect(w.finder.phase(w.id('Title A'))).toBe('waiting');
    for (let i = 1; i < 9; i++) {
      w.lookups[i].answer({});
      await settle();
    }
    expect(w.lookups.at(-1)).toMatchObject({ title: 'Title A', deep: true });
    w.lookups.at(-1)!.answer({});
    await settle();
    expect(w.store.get().songs[w.id('Title A')].audio).not.toBeNull();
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

  it('keeps two versions of a song apart when there is only one recording to play for both', async () => {
    const w = world('Bicep - Glue\nBicep - Glue (Hammer Remix)\nBicep - Glue (Extended Mix)');
    w.finder.start();
    const glue = recording('9', 'Glue', 'Bicep');
    w.lookups[0].answer({ match: glue });
    w.lookups[1].answer({ match: glue, check: true, standsInFor: 'Hammer Remix' });
    w.lookups[2].answer({ match: glue, standsInFor: 'Extended Mix' });
    await settle();
    expect(w.order()).toHaveLength(3);
    expect(w.order().map((x) => w.store.get().songs[x].standsInFor)).toEqual([undefined, 'Hammer Remix', 'Extended Mix']);
  });
});

describe('coming back another day', () => {
  it('fetches no clip until one is about to be heard, though all are ready to be put in order', async () => {
    const w = world(list(8));
    w.finder.start();
    for (let i = 0; i < 8; i++) {
      w.lookups[i].answer({});
      await settle();
      w.measures[i].done();
      await settle();
    }
    const saved = new SetStore({ getItem: () => JSON.stringify(w.store.get()), setItem: () => undefined, removeItem: () => undefined });
    const again = world('', { store: saved });
    again.finder.start();
    await settle();
    expect(again.finder.progress()).toMatchObject({ total: 8, ready: 8, busy: 0, stuck: 0 });
    expect([again.lookups.length, again.byIds.mock.calls.length, again.measures.length]).toEqual([0, 0, 0]);
    const { order } = currentSet(saved.get());
    const waiting = again.finder.whenReady(order[2]);
    again.finder.prefer([order[2]]);
    await settle();
    // One request tells where all of them are; only the one that is wanted is fetched.
    expect(again.byIds.mock.calls.map(([ids]) => ids.length)).toEqual([8]);
    expect(again.measures).toHaveLength(1);
    again.measures[0].done();
    expect(await waiting).not.toBeNull();
    expect(order.map((id) => again.finder.phase(id))).toEqual(order.map((_, i) => (i === 2 ? 'ready' : 'resting')));
  });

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

  it('leaves alone a recording that was chosen by hand', async () => {
    const w = world('Artist A - Title A', { library: () => [] });
    w.finder.start();
    w.lookups[0].answer({});
    await settle();
    w.finder.choose(w.order()[0], recording('77', 'Title A (Live)', 'Artist A'), 'Changed the recording');
    const tracks = [track('Title A', 'Artist A')];
    const later = world('', { store: w.store, library: () => tracks });
    later.finder.checkLibrary();
    later.finder.start();
    await settle();
    expect(w.store.get().songs[w.order()[0]].audio).toMatchObject({ kind: 'apple', id: '77' });
  });

  it('goes back to the recording and the answers there were before, when that is undone', async () => {
    const w = world('Artist A - Title A\nArtist B - Title B');
    w.finder.start();
    w.store.onSwitched = () => w.finder.recheck();
    w.lookups[0].answer({});
    w.lookups[1].answer({});
    await settle();
    w.measures.forEach((m) => m.done(124));
    await settle();
    const [a, b] = w.order();
    w.store.act('Kept', (ws) => notePair(ws, a, b, { verdict: 'works' }));
    w.finder.choose(a, recording('77', 'Title A (Live)', 'Artist A'), 'Changed the recording');
    await settle();
    w.measures.at(-1)!.done(150);
    await settle();
    expect(w.store.get().songs[a]).toMatchObject({ title: 'Title A (Live)', bpm: 150 });
    expect(w.store.get().pairs[pairKey(a, b)]).toBeUndefined();
    expect(w.store.undo()).toBe('Changed the recording');
    await settle();
    expect(w.store.get().songs[a]).toMatchObject({ title: 'Title A', bpm: 124, audio: { id: '100' } });
    expect(w.store.get().pairs[pairKey(a, b)].verdict).toBe('works');
    expect(w.finder.ready(a)).not.toBeNull();
    expect(w.finder.phase(a)).toBe('ready');
    w.store.redo();
    await settle();
    expect(w.store.get().songs[a]).toMatchObject({ title: 'Title A (Live)', bpm: 150 });
    // Giving it a file is undone in the same way.
    w.finder.attach(a, track('Title A', 'Artist A'), { label: 'Used your own file' });
    await settle();
    w.measures.at(-1)!.done(125);
    await settle();
    expect(w.finder.phase(a)).toBe('ready');
    expect(w.store.undo()).toBe('Used your own file');
    await settle();
    expect(w.store.get().songs[a]).toMatchObject({ audio: { kind: 'apple', id: '77' }, bpm: 150 });
    expect(w.finder.phase(a)).toBe('ready');
  });
});

describe('being asked to slow down', () => {
  it('is said while it lasts, and only when something is still being looked for', async () => {
    const apple: FinderDeps['apple'] & { heldFor: number } = { byIds: vi.fn(), waiting: 0, heldFor: 0, onWait: null };
    const w = world(list(8), { apple });
    let told = 0;
    w.finder.subscribe(() => told++);
    w.finder.start();
    expect(w.finder.progress().held).toBeUndefined();
    const before = w.finder.progress().secondsLeft;
    told = 0;
    apple.heldFor = 20_000;
    apple.onWait!(20_000);
    expect(told).toBe(1);
    expect(w.finder.progress()).toMatchObject({ held: true, secondsLeft: before + 20 });
    apple.heldFor = 0;
    await vi.advanceTimersByTimeAsync(20_100);
    expect(told).toBe(2);
    expect(w.finder.progress().held).toBeUndefined();
    // The songs that are still being looked for are what it is about.
    for (let i = 0; i < 8; i++) {
      w.lookups[i].answer({});
      await settle();
    }
    apple.heldFor = 8000;
    expect(w.finder.progress().held).toBeUndefined();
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
    w.lookups[1].answer({ match: null, problem: 'no-name' });
    await settle();
    expect(answers).toEqual({ b: null });
    w.measures[0].done();
    giveUp.abort();
    await settle();
    expect(answers.a).toMatchObject({ gain: 0 });
    expect(answers.c).toBeNull();
  });
});
