import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioRef, ReadySong } from '../src/audio/shelf';
import { readIntake, type IntakeSong } from '../src/lib/intake';
import type { LibraryTrack } from '../src/lib/library';
import type { Resolution } from '../src/lib/resolve';
import { NoSound, Unreadable, type FoundSong } from '../src/lib/sources/apple';
import { Finder, type FinderDeps } from '../src/set/finder';
import { addSongs, createSet, currentSet, fromIntake, notePair, openSet, pairKey, patchSong, removeSong } from '../src/set/model';
import { SetStore } from '../src/set/store';

const measuredAs = (bpm: number) => ({ side: { analysis: { bpm, key: { pc: 9, mode: 'minor', confidence: 0.6 }, energy: 6, barConfidence: 0.5, tempoConfidence: 1 }, phrase: 0, clip: true }, gain: 0 }) as unknown as ReadySong;

function recording(id: string, title: string, artist: string, more: Partial<FoundSong> = {}): FoundSong {
  return { id, title, artist, album: '', artwork: null, preview: `https://audio-ssl.itunes.apple.com/${id}.m4a`, page: `https://music.apple.com/us/song/${id}`, explicit: false, country: 'us', playable: true, ...more };
}

/** A stand-in for the outside world whose answers are released by hand. */
function world(text: string, { quick = false, ...more }: Partial<FinderDeps> & { quick?: boolean } = {}) {
  const store = new SetStore(null);
  store.act('Added', (ws) => addSongs(ws, readIntake(text).songs.map(fromIntake)).ws);
  const lookups: { title: string; urgent: boolean; deep: boolean; answer: (r: Partial<Resolution>) => void }[] = [];
  const quickly: { title: string; urgent: boolean; answer: (r: Partial<Resolution> | null) => void }[] = [];
  const measures: { url: string; done: (bpm?: number) => void; fail: (why?: Error) => void }[] = [];
  const dropped: string[] = [];
  const byIds = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, recording(id, `Song ${id}`, 'Someone')])));
  let next = 100;
  const resolution = (song: IntakeSong, r: Partial<Resolution>): Resolution => ({ title: song.title, artist: song.artist, match: recording(String(next++), song.title, song.artist), confidence: 1, check: false, others: [], problem: null, ...r });
  const finder = new Finder({
    store,
    resolver: {
      resolve: (song, { urgent = () => false, deep = false } = {}) =>
        new Promise((resolve) => {
          lookups.push({ title: song.title || song.link?.id || '', urgent: urgent(), deep, answer: (r) => resolve(resolution(song, r)) });
        }),
      search: vi.fn(async () => []),
      asked: 0,
      ...(quick && {
        quick: (song, { urgent = () => false } = {}) =>
          new Promise((resolve) => {
            quickly.push({ title: song.title || song.link?.id || '', urgent: urgent(), answer: (r) => resolve(r && resolution(song, r)) });
          }),
      }),
    },
    shelf: {
      measure: (ref: AudioRef) =>
        new Promise((resolve, reject) => measures.push({ url: ref.kind === 'preview' ? ref.url : `${ref.kind}:${ref.id}`, done: (bpm = 124) => resolve(measuredAs(bpm)), fail: (why = new Error('gone')) => reject(why) })),
      drop: (ref: AudioRef) => void dropped.push(ref.kind === 'preview' ? ref.url : ref.id),
    },
    apple: { byIds, waiting: 0 },
    ...more,
  });
  const order = () => currentSet(store.get()).order;
  const id = (title: string) => order().find((x) => store.get().songs[x].asked.title === title)!;
  return { store, finder, lookups, quickly, measures, dropped, byIds, order, id };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const list = (n: number) => Array.from({ length: n }, (_, i) => `Artist ${String.fromCharCode(65 + i)} - Title ${String.fromCharCode(65 + i)}`).join('\n');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A song in the library. */
const track = (title: string, artist: string): LibraryTrack =>
  ({ id: `a-${title}`, kind: 'audio', title, artist, hasAudio: true, bpm: 125, key: { pc: 0, mode: 'minor' }, energy: 7, duration: 300, bars: 100, options: {}, addedAt: 0, v: 1 }) as LibraryTrack;

describe('finding a whole pasted list', () => {
  it('works through it in order, a few at a time, and measures each clip as it is found', async () => {
    const w = world(list(10));
    w.finder.start();
    expect(w.lookups.map((l) => l.title)).toEqual(['Title A', 'Title B', 'Title C', 'Title D']);
    expect(w.finder.progress()).toMatchObject({ total: 10, ready: 0, busy: 10 });
    w.lookups[1].answer({});
    await settle();
    expect(w.lookups).toHaveLength(5);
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
    // They do not wait until one of the others is done.
    w.finder.prefer([w.id('Title K'), w.id('Title L')]);
    expect(w.lookups.slice(4).map((l) => [l.title, l.urgent])).toEqual([
      ['Title K', true],
      ['Title L', true],
    ]);
    w.lookups[0].answer({});
    await settle();
    expect(w.lookups).toHaveLength(6);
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

  it('tries again as well what another set was waiting for', async () => {
    const w = world(list(2));
    const first = currentSet(w.store.get()).id;
    w.finder.start();
    for (const l of [...w.lookups]) l.answer({ match: null, problem: 'busy' });
    await settle();
    expect(w.order().map(w.finder.phase)).toEqual(['stuck', 'stuck']);
    const asked = w.lookups.length;
    // Somebody goes to another set, and the time to try again passes there.
    w.store.act('Started a new set', (ws) => createSet(ws));
    w.finder.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(w.lookups).toHaveLength(asked);
    w.store.act('Opened', (ws) => openSet(ws, first));
    w.finder.start();
    await settle();
    expect(w.lookups).toHaveLength(asked + 2);
  });

  it('looks harder for what was not found only after everything else has had its turn', async () => {
    const w = world(list(9));
    w.finder.start();
    w.lookups[0].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.lookups.at(-1)).toMatchObject({ title: 'Title E', deep: false });
    expect(w.finder.phase(w.id('Title A'))).toBe('again');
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

  it('believes that a clip is gone when it is gone at a fresh address too, and others can be heard', async () => {
    const w = world(list(2));
    w.finder.start();
    for (const l of w.lookups) l.answer({});
    await settle();
    w.measures[1].done();
    w.measures[0].fail(new NoSound('404'));
    await settle();
    const [a] = w.order();
    const says = () => [w.finder.phase(a), w.store.get().songs[a].problem];
    expect(says()).toEqual(['stuck', 'offline']);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(w.byIds).toHaveBeenCalledTimes(1);
    w.measures[2].fail(new NoSound('404'));
    await settle();
    expect(says()).toEqual(['stuck', 'no-clip']);
    // Nobody asks about it any more.
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([w.measures.length, w.byIds.mock.calls.length]).toEqual([3, 1]);
  });

  it('waits longer each time that nothing has come of it, and starts afresh when the connection is back', async () => {
    const w = world(list(1));
    w.finder.start();
    const gaps: number[] = [];
    let last = Date.now();
    /** Turned away again and again, and how long it was until the next attempt. */
    const until = async (tries: number) => {
      while (w.lookups.length < tries) await vi.advanceTimersByTimeAsync(1000);
      gaps.push(Math.round((Date.now() - last) / 1000));
      last = Date.now();
    };
    for (let i = 0; i < 6; i++) {
      w.lookups[i].answer({ match: null, problem: 'offline' });
      await settle();
      last = Date.now();
      await until(i + 2);
    }
    expect(gaps).toEqual([45, 90, 180, 360, 360, 360]);
    w.lookups[6].answer({ match: null, problem: 'offline' });
    await settle();
    w.finder.retryPassing();
    expect(w.lookups).toHaveLength(8);
    w.lookups[7].answer({ match: null, problem: 'offline' });
    await settle();
    last = Date.now();
    await until(9);
    expect(gaps.at(-1)).toBeLessThanOrEqual(45);
  });

  it('knows a browser that cannot play clips at all from a bad connection, and leaves it in peace', async () => {
    const w = world(list(6));
    w.finder.start();
    for (let i = 0; i < 6; i++) {
      await settle();
      w.lookups[i].answer({});
    }
    await settle();
    const problems = () => w.order().map((id) => w.store.get().songs[id].problem);
    // One may be damaged, and two.
    for (const m of w.measures.slice(0, 2)) m.fail(new Unreadable('not a sound'));
    await settle();
    expect(problems().slice(0, 2)).toEqual(['offline', 'offline']);
    w.measures[2].fail(new Unreadable('not a sound'));
    await settle();
    for (const m of w.measures.slice(3)) m.fail(new Unreadable('not a sound'));
    await settle();
    expect(problems()).toEqual(Array(6).fill('cannot-play'));
    expect(w.finder.toCheck()).toEqual([]);
    const asked = w.measures.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([w.measures.length, w.byIds.mock.calls.length]).toEqual([asked, 0]);
    expect(asked).toBeLessThanOrEqual(6);
  });

  it('plays what was chosen by hand without waiting for the search that is under way', async () => {
    const w = world(list(1));
    w.finder.start();
    const [id] = w.order();
    w.finder.choose(id, recording('77', 'Title A', 'Artist A'), 'Chose');
    await settle();
    expect(w.measures.map((m) => m.url)).toEqual(['https://audio-ssl.itunes.apple.com/77.m4a']);
    w.measures[0].done();
    await settle();
    expect(w.finder.phase(id)).toBe('ready');
    // The answer comes all the same, and changes nothing.
    w.lookups[0].answer({});
    await settle();
    expect([w.finder.phase(id), w.store.get().songs[id].audio, w.measures.length]).toEqual(['ready', { kind: 'apple', id: '77', country: 'us' }, 1]);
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
    // One at a time, because with the first it may turn out what else this artist has made.
    for (const answer of [{ match: glue }, { match: glue, check: true, standsInFor: 'Hammer Remix' }, { match: glue, standsInFor: 'Extended Mix' }]) {
      expect(w.lookups.filter((l) => !l.deep)).toHaveLength(w.lookups.length);
      w.lookups.at(-1)!.answer(answer);
      await settle();
    }
    expect(w.lookups).toHaveLength(3);
    expect(w.order()).toHaveLength(3);
    expect(w.order().map((x) => w.store.get().songs[x].standsInFor)).toEqual([undefined, 'Hammer Remix', 'Extended Mix']);
  });
});

describe('the quick way', () => {
  it('is tried for every song at once, and only what it does not find is searched for', async () => {
    const w = world(list(12), { quick: true });
    w.finder.prefer([w.id('Title A'), w.id('Title B')]);
    expect(w.quickly).toHaveLength(12);
    expect(w.quickly.filter((l) => l.urgent).map((l) => l.title)).toEqual(['Title A', 'Title B']);
    expect(w.lookups).toHaveLength(0);
    expect(w.finder.progress()).toMatchObject({ busy: 12, secondsLeft: 5 });
    for (const l of w.quickly.slice(0, 5)) l.answer({});
    await settle();
    expect(w.measures).toHaveLength(4);
    expect(w.lookups).toHaveLength(0);
    for (const l of w.quickly.slice(5)) l.answer(null);
    await settle();
    expect(w.lookups.map((l) => l.title)).toEqual(['Title F', 'Title G', 'Title H', 'Title I']);
    // Seven searches at one every few seconds: the estimate is about these alone.
    expect(w.finder.progress().secondsLeft).toBeGreaterThan(15);
    w.lookups[0].answer({});
    await settle();
    expect(w.lookups).toHaveLength(5);
    expect(w.quickly).toHaveLength(12);
  });

  it('does not search for something that has an answer already, such as a link that leads nowhere', async () => {
    const w = world('https://music.apple.com/us/song/1\nArtist B - Title B', { quick: true });
    w.finder.start();
    w.quickly[0].answer({ match: null, problem: 'bad-link' });
    w.quickly[1].answer({ match: null, problem: 'offline' });
    await settle();
    expect(w.order().map((x) => w.store.get().songs[x].problem)).toEqual(['bad-link', 'offline']);
    expect(w.lookups).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(w.quickly.slice(2).map((l) => l.title)).toEqual(['Title B']);
  });

  it('looks further for what a search did not find only when nothing else is under way', async () => {
    const w = world(list(3), { quick: true });
    w.finder.start();
    w.quickly[0].answer(null);
    await settle();
    w.lookups[0].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.lookups).toHaveLength(1);
    w.quickly[1].answer({});
    w.quickly[2].answer({});
    await settle();
    expect(w.lookups.at(-1)).toMatchObject({ title: 'Title A', deep: true });
  });
});

describe('a song that is hard to find', () => {
  it('says that it has not been found yet, while the longer search is still to come', async () => {
    const w = world(list(2));
    w.finder.start();
    w.lookups[0].answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.finder.phase(w.id('Title A'))).toBe('again');
    // It is still being worked on, and still counts as that.
    expect(w.finder.progress()).toMatchObject({ busy: 2, stuck: 0 });
    w.lookups[1].answer({});
    await settle();
    expect(w.lookups.at(-1)).toMatchObject({ title: 'Title A', deep: true });
    expect(w.finder.phase(w.id('Title A'))).toBe('again');
    w.lookups.at(-1)!.answer({ match: null, problem: 'not-found' });
    await settle();
    expect(w.finder.phase(w.id('Title A'))).toBe('stuck');
  });

  it('is looked for once more on another day, and then left in peace', async () => {
    const w = world(list(2));
    w.store.learn((ws) => patchSong(ws, w.id('Title A'), { problem: 'not-found', askedOn: Math.floor(Date.now() / 86_400_000) - 1 }));
    w.finder.start();
    for (let i = 0; i < 6; i++) {
      for (const l of w.lookups.splice(0)) l.answer(l.title === 'Title A' ? { match: null, problem: 'not-found' } : {});
      await settle();
      if (i < 1) expect(w.finder.phase(w.id('Title A'))).toBe('again');
    }
    expect(w.lookups).toHaveLength(0);
    expect(w.finder.phase(w.id('Title A'))).toBe('stuck');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(w.lookups).toHaveLength(0);
  });
});

describe('a list of songs that are all in the library', () => {
  it('asks nobody about them', async () => {
    const library = [...'ABCDEFGHIJKL'].map((l) => track(`Title ${l}`, `Artist ${l}`));
    for (const quick of [true, false]) {
      const w = world(list(12), { quick, library: () => library });
      w.finder.start();
      await settle();
      expect(w.lookups).toHaveLength(0);
      expect(w.quickly).toHaveLength(0);
      expect(w.order().map((x) => w.store.get().songs[x].audio?.kind)).toEqual(Array(12).fill('file'));
    }
  });
});

describe('two tabs', () => {
  it('leaves the songs of another tab to that one, until somebody looks here', async () => {
    let asleep = true;
    const w = world(list(3), { asleep: () => asleep });
    w.finder.start();
    expect(w.lookups).toHaveLength(0);
    asleep = false;
    w.finder.start();
    expect(w.lookups).toHaveLength(3);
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
    w.finder.attach(a, track('Title A', 'Artist A'), (change) => w.store.act('Used your own file', change));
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
    const apple: FinderDeps['apple'] & { heldFor: number; held: boolean } = { byIds: vi.fn(), waiting: 0, heldFor: 0, held: false, onWait: null };
    const w = world(list(8), { apple });
    let told = 0;
    w.finder.subscribe(() => told++);
    w.finder.start();
    expect(w.finder.progress().held).toBeUndefined();
    const before = w.finder.progress().secondsLeft;
    // A short pause only makes it take a little longer.
    apple.heldFor = 3000;
    expect(w.finder.progress()).toMatchObject({ secondsLeft: before + 3 });
    expect(w.finder.progress().held).toBeUndefined();
    told = 0;
    apple.heldFor = 20_000;
    apple.held = true;
    apple.onWait!(20_000);
    expect(told).toBe(1);
    expect(w.finder.progress()).toMatchObject({ held: true, secondsLeft: before + 20 });
    apple.heldFor = 0;
    apple.held = false;
    await vi.advanceTimersByTimeAsync(20_100);
    expect(told).toBe(2);
    expect(w.finder.progress().held).toBeUndefined();
    // The songs that are still being looked for are what it is about.
    for (let i = 0; i < 8; i++) {
      w.lookups[i].answer({});
      await settle();
    }
    apple.heldFor = 8000;
    apple.held = true;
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
