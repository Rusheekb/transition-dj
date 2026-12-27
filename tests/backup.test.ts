import { describe, expect, it, vi } from 'vitest';
import type { AudioRef, ReadySong } from '../src/audio/shelf';
import { readIntake } from '../src/lib/intake';
import { fileId, type LibraryTrack } from '../src/lib/library';
import type { Resolution } from '../src/lib/resolve';
import type { FoundSong } from '../src/lib/sources/apple';
import { mergeCopy, readCopy, saveCopy } from '../src/set/backup';
import { fromFoundSong } from '../src/set/bring';
import { Finder } from '../src/set/finder';
import {
  addSongs, attachFile, changeRecording, copySet, createSet, currentSet, deleteSet, emptyWorkspace, fromIntake, keptPairs, notePair, openSet, pairKey, patchSong, pin, placeSong, readWorkspace, removeSong, renameSet, setAside, splitPair, tidy,
  type DjSet, type PairNote, type SetSong, type Workspace,
} from '../src/set/model';
import { SetStore } from '../src/set/store';
import { problemWords, songTag } from '../src/set/words';

const adding = (ws: Workspace, text: string): Workspace => addSongs(ws, readIntake(text).songs.map(fromIntake)).ws;
const set = (text: string, name = 'My set'): Workspace => renameSet(adding(emptyWorkspace(), text), name);
const ids = (ws: Workspace) => currentSet(ws).order;
const titles = (ws: Workspace, one: DjSet = currentSet(ws)) => one.order.map((id) => ws.songs[id].title);
const named = (ws: Workspace, name: string) => ws.sets.find((s) => s.name === name)!;
const setNames = (ws: Workspace) => ws.sets.map((s) => s.name);
const clip = (id: string): Partial<SetSong> => ({ audio: { kind: 'apple', id, country: 'us' }, page: `https://music.apple.com/us/song/${id}` });
const recording = (id: string, title: string): FoundSong => ({ id, title, artist: 'Someone', album: '', artwork: null, preview: 'https://audio-ssl.itunes.apple.com/x.m4a', page: `https://music.apple.com/us/song/${id}`, explicit: false, country: 'us', playable: true });
const track = (id: string) => ({ id, title: 'From a file', artist: 'Someone', bpm: 124, key: { pc: 9, mode: 'minor' as const }, energy: 7, duration: 300 });
/** What comes out of the file after everything has gone into it. */
const copyOf = (ws: Workspace): Workspace => readCopy(saveCopy(ws).text)!;
const written = (what: object, more: object = {}): string => JSON.stringify({ app: 'transition-dj', version: 1, workspace: what, ...more });

/** A workspace with some of everything in it. */
function busy(): Workspace {
  let ws = set('FISHER - Losing It (125 BPM, 8A)\nBicep - Glue\nEric Prydz - Opus\nBurial - Archangel\nhttps://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof', 'Friday');
  const [a, b, c, d] = ids(ws);
  ws = patchSong(ws, a, { ...clip('11'), numbers: 'measured', keyTrust: 0.8, fix: { count: 2 }, energy: 6 });
  ws = attachFile(ws, b, track('a-glue'));
  ws = patchSong(ws, c, { ...clip('33'), check: true, standsInFor: 'Extended Mix' });
  ws = notePair(ws, a, b, { verdict: 'works', heard: true, clips: true, style: 'cut', spot: 1, note: 'wait for the vocal' });
  ws = notePair(ws, b, c, { verdict: 'no' });
  ws = pin(setAside(ws, d), a, 'opener', true);
  ws = adding(createSet(ws, 'Saturday'), 'Bicep - Glue\nRobyn - Honey');
  return openSet(ws, ws.sets[0].id);
}

/** The same throws of the dice at every run, so that whatever fails can be looked at again. */
function dice(seed: number) {
  let n = seed;
  const upTo = (most: number) => (n = (n * 48271) % 2147483647) % most;
  return { upTo, one: <T>(of: readonly T[]): T => of[upTo(of.length)] };
}

/**
 * Everything the page relies on: every id has its song, no song is in a set
 * twice, and pins are at the ends. A set that is being worked on may still name
 * songs that have left it.
 */
function expectSound(ws: Workspace, workedOn: DjSet[] = []): void {
  const here = (id: string) => Object.hasOwn(ws.songs, id);
  expect(ws.sets.length).toBeGreaterThan(0);
  expect(new Set(ws.sets.map((s) => s.id)).size).toBe(ws.sets.length);
  expect(ws.sets.some((s) => s.id === ws.current)).toBe(true);
  for (const s of ws.sets) {
    const all = [...s.order, ...s.crate];
    expect(all.every(here)).toBe(true);
    expect(new Set(all).size).toBe(all.length);
    expect(s.name.trim()).not.toBe('');
    expect(s.name.length).toBeLessThanOrEqual(80);
    if (workedOn.includes(s)) continue;
    expect(new Set(s.pasted).size).toBe(s.pasted.length);
    expect(s.pasted.every((id) => all.includes(id))).toBe(true);
    if (s.opener !== undefined) expect(s.opener).toBe(s.order[0]);
    if (s.closer !== undefined) expect(s.closer).toBe(s.order.at(-1));
  }
  for (const [id, song] of Object.entries(ws.songs)) {
    expect(song.id).toBe(id);
    for (const address of [song.page, song.artwork]) if (address) expect(new URL(address).hostname).toMatch(/(^|\.)(apple|mzstatic)\.com$/);
  }
  for (const key of Object.keys(ws.pairs)) expect(splitPair(key).every(here)).toBe(true);
}

describe('saving a copy', () => {
  it('is called after the day it was made, by the clock of the person', () => {
    expect(saveCopy(emptyWorkspace(), new Date(2026, 11, 26, 23, 59)).name).toBe('transition-dj-sets-2026-12-26.json');
    expect(saveCopy(emptyWorkspace(), new Date(2027, 0, 3, 0, 1)).name).toBe('transition-dj-sets-2027-01-03.json');
    expect(saveCopy(emptyWorkspace()).name).toMatch(/^transition-dj-sets-\d{4}-\d\d-\d\d\.json$/);
  });

  it('holds all that this browser keeps, and nothing else', () => {
    /** What is there on the next visit. */
    const kept = (ws: Workspace) => readWorkspace(JSON.parse(JSON.stringify(tidy(ws))));
    const ws = busy();
    expect(copyOf(ws)).toEqual(kept(ws));
    expect(setNames(copyOf(ws))).toEqual(['Friday', 'Saturday']);
    expect(Object.keys(copyOf(ws).songs)).toHaveLength(6);
    // Nothing was said about the last song, so nothing of it is left once it is taken out.
    const [, , c, last] = ids(ws);
    expect(Object.keys(copyOf(removeSong(ws, last)).songs)).toHaveLength(5);
    // Something was said about this one, whether the browser goes on keeping that or not.
    const without = removeSong(ws, c);
    expect(copyOf(without)).toEqual(kept(without));
  });
});

describe('reading a copy', () => {
  it('refuses every other file', () => {
    const ws = busy();
    const others = ['', ' ', 'null', '5', '"transition-dj"', '[]', '{}', 'Artist - Title', '{"app":"transition-dj"', JSON.stringify(ws), '{"name":"transition-dj","version":"0.1.0"}', '{"type":"FeatureCollection","features":[]}'];
    for (const text of others) expect(readCopy(text)).toBeNull();
    expect(readCopy(written(ws, { app: 'another-app' }))).toBeNull();
    expect(readCopy(written(ws, { version: 2 }))).toBeNull();
    for (const what of [null, [], 'text', { ...ws, v: 2 }, { ...ws, sets: 'none' }, { ...ws, songs: null }]) expect(readCopy(written({}, { workspace: what }))).toBeNull();
    expect(readCopy(written(ws))).not.toBeNull();
  });

  it('reads one that another program has saved again', () => {
    const text = saveCopy(busy()).text;
    expect(readCopy(`\uFEFF${JSON.stringify(JSON.parse(text))}\r\n`)).toEqual(readCopy(text));
  });

  it('takes nothing out of a stranger’s copy that would break the page or lead elsewhere', () => {
    const song = (more: object) => ({ title: 'A', artist: 'B', audio: null, asked: { text: 'B - A', title: 'A', artist: 'B' }, ...more });
    const text = `{"app":"transition-dj","version":1,"workspace":{"v":1,"current":"constructor","songs":{
      "__proto__":${JSON.stringify(song({}))},
      "constructor":${JSON.stringify(song({}))},
      "a>b":${JSON.stringify(song({}))},
      "good":${JSON.stringify(song({ page: 'https://apple.com.evil.example/', artwork: 'https://evil.example/pixel.png' }))},
      "nice":${JSON.stringify(song({ page: 'https://music.apple.com/us/song/1', artwork: 'https://is1-ssl.mzstatic.com/a.jpg' }))},
      "list":${JSON.stringify(song({ asked: { text: 'B - A', link: { service: 'spotify', kind: 'song', id: '1', url: 'https://open.spotify.com/playlist/37i9dQZF1DX4dyzvuaRJ0n' } } }))},
      "odd":${JSON.stringify(song({ asked: { text: '', link: { service: 'myspace', kind: { a: 1 }, id: '1', url: 'https://evil.example/1', country: 5 } } }))},
      "gone":${JSON.stringify(song({ title: '', asked: { link: { service: 'spotify', id: '1', url: 'https://evil.example/1' } } }))}},
      "sets":[{"id":"constructor","name":"x","order":["good"]},
              {"id":"s","name":"Mine","order":["constructor","good","title","__proto__","a>b","toString","nice","gone","odd","good"],"crate":["asked"],"pasted":["good","good","nice","valueOf"],"opener":"constructor","closer":"odd"},
              {"id":"t","name":"Other","order":["nice","constructor"],"closer":"constructor"}],
      "pairs":{"good>nice":{"verdict":"works"},"constructor>toString":{"verdict":"works"},"goodnice":{"verdict":"no"}}}}`;
    const copy = readCopy(text)!;
    expectSound(copy);
    expect(setNames(copy)).toEqual(['Mine', 'Other']);
    expect(copy.sets[1]).toMatchObject({ order: ['nice'], closer: undefined });
    expect(copy.sets[0]).toMatchObject({ name: 'Mine', order: ['good', 'nice', 'odd'], crate: [], pasted: ['good', 'nice'], closer: 'odd' });
    expect(copy.sets[0].opener).toBeUndefined();
    expect(Object.keys(copy.songs)).toEqual(['good', 'nice', 'list', 'odd']);
    expect(copy.songs.good).toMatchObject({ page: undefined, artwork: undefined });
    expect(copy.songs.nice).toMatchObject({ page: 'https://music.apple.com/us/song/1', artwork: 'https://is1-ssl.mzstatic.com/a.jpg' });
    expect(copy.songs.odd.asked.link).toBeUndefined();
    expect(copy.songs.list.asked.link).toBeUndefined();
    expect(copy.pairs).toEqual({ 'good>nice': { verdict: 'works' } });
  });

  it('cuts words that go on for ever, which would keep the page busy for minutes at every visit', () => {
    const long = `A${' '.repeat(50_000)}B`;
    const ws = set('A - One\nB - Two');
    const [a, b] = ids(ws);
    const { songs } = copyOf(patchSong(ws, a, { asked: { text: long, title: long, artist: long } }));
    for (const words of [songs[a].asked.text, songs[a].asked.title, songs[a].asked.artist]) expect(words).toHaveLength(1000);
    expect(songs[b]).toEqual(ws.songs[b]);
  });

  it('gives something sound or nothing at all, whatever has happened to the file', () => {
    const { upTo, one } = dice(5);
    const names = ['', 'constructor', '__proto__', '>', 'a>b'];
    const junk = [...names, null, 0, -1, 1e99, [], {}, [null], [[1]], { id: 5 }, true, 'https://evil.example', { service: 'apple', id: '1', url: 'https://x.example' }];
    /** Put something else in the place of one thing, somewhere in it. */
    const spoil = (node: unknown): unknown => {
      if (!node || typeof node !== 'object' || !Object.keys(node).length || upTo(6) === 0) return one(junk);
      const key = one(Object.keys(node));
      const other = spoil((node as Record<string, unknown>)[key]);
      if (Array.isArray(node)) return node.map((item: unknown, i) => (String(i) === key ? other : item));
      // Defined, not assigned, so that "__proto__" ends up in the file like any other name.
      return Object.defineProperty({ ...node }, upTo(12) ? key : one(names), { value: other, enumerable: true, configurable: true, writable: true });
    };
    const here = busy();
    const { workspace } = JSON.parse(saveCopy(here).text) as { workspace: unknown };
    let read = 0;
    for (let round = 0; round < 600; round++) {
      let spoilt = workspace;
      for (let hits = 1 + upTo(4); hits > 0; hits--) spoilt = spoil(spoilt);
      const copy = readCopy(JSON.stringify({ app: 'transition-dj', version: 1, workspace: spoilt }));
      if (!copy) continue;
      read++;
      expectSound(copy);
      expectSound(mergeCopy(here, copy).ws);
      expect(readCopy(saveCopy(copy).text)).not.toBeNull();
    }
    expect(read).toBeGreaterThan(200);
  });
});

describe('opening a copy', () => {
  it('brings everything back into a browser that has lost it', () => {
    const copy = copyOf(busy());
    const done = mergeCopy(emptyWorkspace(), copy);
    expect(done).toMatchObject({ sets: 2, songs: 6 });
    expect(done.ws).toEqual(copy);
    // Someone who has only listened to the examples has nothing of their own there either.
    const examples = addSongs(emptyWorkspace(), [{ title: 'Paper Suns', artist: 'Example song', audio: { kind: 'demo', id: 'paper-suns' }, asked: { text: 'Paper Suns', title: 'Paper Suns', artist: '' } }]).ws;
    expect(setNames(mergeCopy(examples, copy).ws)).toEqual(['Friday', 'Saturday']);
  });

  it('puts its sets beside those that are here, under names of their own', () => {
    const here = set('Robyn - Honey');
    const copy = copyOf(createSet(set('A - One\nB - Two'), 'Sunday'));
    const done = mergeCopy(here, copy);
    expect(done).toMatchObject({ sets: 2, songs: 2 });
    expect(setNames(done.ws)).toEqual(['My set', 'My set (from the copy)', 'Sunday']);
    expect(done.ws.sets[0]).toBe(here.sets[0]);
    // It opens at the set the copy was made at.
    expect(currentSet(done.ws).name).toBe('Sunday');
    expect(titles(done.ws, done.ws.sets[1])).toEqual(['One', 'Two']);

    const third = mergeCopy(done.ws, copyOf(set('C - Three')));
    expect(setNames(third.ws).at(-1)).toBe('My set (from the copy) 2');
    const fourth = mergeCopy(third.ws, copyOf(set('D - Four', 'My set (from the copy)')));
    expect(setNames(fourth.ws).at(-1)).toBe('My set (from the copy) 3');
    const long = 'n'.repeat(80);
    const twin = copyOf(set('B - Two', long));
    const both = mergeCopy(set('A - One', long), twin).ws;
    expect(setNames(both)[1]).toBe(`${'n'.repeat(80 - ' (from the copy)'.length)} (from the copy)`);
    // The set has lost the end of its name to that, and is known again all the same.
    expect(mergeCopy(both, twin).ws).toBe(both);
  });

  it('changes nothing at all when everything in it is here already', () => {
    const ws = busy();
    const copy = copyOf(ws);
    expect(mergeCopy(ws, copy)).toEqual({ ws, sets: 0, songs: 0 });
    expect(mergeCopy(ws, copy).ws).toBe(ws);
    // Nor when it is opened twice beside other sets, or by someone who has moved to another set.
    const other = mergeCopy(set('Robyn - Honey', 'Friday'), copy).ws;
    expect(setNames(other)).toEqual(['Friday', 'Friday (from the copy)', 'Saturday']);
    const moved = openSet(other, other.sets[0].id);
    expect(mergeCopy(moved, copy).ws).toBe(moved);
  });

  it('knows a set again after songs were taken out of it', () => {
    let ws = set('A - One\nB - Two\nC - Three\nD - Four');
    const [a, b, , d] = ids(ws);
    ws = pin(pin(ws, a, 'opener', true), d, 'closer', true);
    // Until it is saved, a set still names songs that have left it.
    ws = removeSong(removeSong(removeSong(ws, a), b), d);
    expect(mergeCopy(ws, copyOf(ws)).ws).toBe(ws);
  });

  it('does not bring in sets that nobody has put anything into', () => {
    const here = set('Robyn - Honey', 'Mine');
    expect(mergeCopy(here, copyOf(createSet(emptyWorkspace()))).ws).toBe(here);
    // A name is something.
    expect(setNames(mergeCopy(here, copyOf(renameSet(emptyWorkspace(), 'New Year'))).ws)).toEqual(['Mine', 'New Year']);
    expect(setNames(mergeCopy(renameSet(emptyWorkspace(), 'New Year'), copyOf(here)).ws)).toEqual(['New Year', 'Mine']);
  });

  it('gives ids that mean something else here new ones, in every place', () => {
    /** Two people whose browsers happened to make up the same ids. */
    const build = (songs: Record<string, string>, name: string): Workspace => ({
      v: 1,
      songs: Object.fromEntries(Object.entries(songs).map(([id, title]) => [id, { id, title, artist: 'X', audio: null, asked: { text: title, title, artist: 'X' } }])),
      sets: [{ id: 'set1', name, order: ['s1', 's2', 's3'], crate: ['s4'], opener: 's1', closer: 's3', arc: 'peak', auto: false, pasted: ['s4', 's3', 's2', 's1'], changedAt: 1 }],
      current: 'set1',
      pairs: { 's1>s2': { verdict: 'works', note: name }, 's3>s4': { verdict: 'no' } },
    });
    const here = build({ s1: 'One', s2: 'Two', s3: 'Three', s4: 'Four' }, 'Mine');
    const { ws, sets, songs } = mergeCopy(here, copyOf(build({ s1: 'Uno', s2: 'Two', s3: 'Tres', s4: 'Cuatro' }, 'Theirs')));
    expectSound(ws);
    expect([sets, songs]).toEqual([1, 3]);
    expect(ws.sets[0]).toEqual(here.sets[0]);
    for (const [id, song] of Object.entries(here.songs)) expect(ws.songs[id]).toEqual(song);
    const theirs = named(ws, 'Theirs');
    const call = (id?: string) => id && ws.songs[id].title;
    expect(theirs.id).not.toBe('set1');
    expect(ws.current).toBe(theirs.id);
    expect(theirs.order.map(call)).toEqual(['Uno', 'Two', 'Tres']);
    expect(theirs.crate.map(call)).toEqual(['Cuatro']);
    expect(theirs.pasted.map(call)).toEqual(['Cuatro', 'Tres', 'Two', 'Uno']);
    expect([call(theirs.opener), call(theirs.closer)]).toEqual(['Uno', 'Tres']);
    // The one song that is the same is used again. The others are not mixed up with it.
    expect(theirs.order[1]).toBe('s2');
    expect(ws.pairs[pairKey(theirs.order[0], 's2')]).toEqual({ verdict: 'works', note: 'Theirs' });
    expect(ws.pairs[pairKey(theirs.order[2], theirs.crate[0])]).toEqual({ verdict: 'no' });
    expect(ws.pairs['s1>s2']).toEqual({ verdict: 'works', note: 'Mine' });
  });

  it('uses a song again when it is plainly the same recording, and for one song only', () => {
    let here = set('FISHER - Losing It\nBicep - Glue\nEric Prydz - Opus');
    let other = set('fisher losing it\nbicep glue\nPrydz, Opus (Extended Mix)\nHoney', 'Theirs');
    [clip('11'), clip('22'), clip('33')].forEach((what, i) => (here = patchSong(here, ids(here)[i], what)));
    [clip('11'), clip('11'), { ...clip('33'), standsInFor: 'Extended Mix' }].forEach((what, i) => (other = patchSong(other, ids(other)[i], what)));
    const { ws, songs } = mergeCopy(here, copyOf(other));
    const { order } = named(ws, 'Theirs');
    expect(order[0]).toBe(ids(here)[0]);
    // Two rows stay two rows, even where both play the same clip, and another version is another song.
    expect(new Set(order).size).toBe(4);
    expect(songs).toBe(3);
    expect(ws.songs[order[2]]).toMatchObject({ standsInFor: 'Extended Mix', audio: { id: '33' } });
  });

  it('keeps apart what was said about another recording of the same song', () => {
    let ws = set('A - One\nB - Two');
    const [a, b] = ids(ws);
    ws = patchSong(patchSong(ws, a, clip('11')), b, clip('22'));
    ws = notePair(ws, a, b, { verdict: 'works', clips: true });
    const copy = copyOf(ws);
    const since = changeRecording(ws, a, recording('99', 'One (Live)'));
    const done = mergeCopy(since, copy);
    expect(done).toMatchObject({ sets: 1, songs: 1 });
    expect(done.ws.songs[a]).toEqual(since.songs[a]);
    expect(done.ws.pairs[pairKey(a, b)]).toBeUndefined();
    const { order } = named(done.ws, 'My set (from the copy)');
    expect(done.ws.songs[order[0]]).toMatchObject({ audio: { id: '11' } });
    expect(done.ws.pairs[pairKey(order[0], b)]).toEqual({ verdict: 'works', clips: true });
    expect(mergeCopy(done.ws, copy).ws).toBe(done.ws);
  });

  it('knows a song that has been found or been given a file since, and one that the copy knows more about', () => {
    let ws = set('A - One\nB - Two\nC - Three');
    const [a, b, c] = ids(ws);
    ws = patchSong(patchSong(ws, b, clip('22')), c, clip('33'));
    const copy = copyOf(ws);
    // Here the first has been found and the second plays from a file by now.
    const later = attachFile(patchSong(ws, a, clip('11')), b, track('a-two'));
    expect(mergeCopy(later, copy).ws).toBe(later);
    // The other way round, the copy knows where to find the third and what was wrong with its beats.
    const lost = patchSong(ws, c, { audio: null, page: undefined, problem: 'not-found' });
    const richer = copyOf(patchSong(ws, b, { check: undefined, fix: { count: 2 }, bpm: 150, key: { pc: 1, mode: 'major' }, keyTrust: 1 }));
    const done = mergeCopy(patchSong(lost, b, { check: true, bpm: 75 }), richer);
    expect(done).toMatchObject({ sets: 0, songs: 0 });
    expect(done.ws.songs[c]).toMatchObject({ id: c, audio: { id: '33' }, problem: undefined });
    expect(done.ws.songs[b]).toMatchObject({ check: undefined, fix: { count: 2 }, bpm: 150, key: { pc: 1, mode: 'major' } });
    // What was put right here is not put wrong again.
    const fixed = patchSong(ws, b, { fix: { shift: 1 }, bpm: 128 });
    expect(mergeCopy(fixed, richer).ws).toBe(fixed);
  });

  it('knows a file again that has got another date on its way to another computer', () => {
    const given = (ws: Workspace, change: object = {}) => attachFile(ws, ids(ws)[0], track(fileId({ name: 'Bicep - Glue.mp3', size: 8_000_000, lastModified: 1_700_000_001_000, ...change })));
    const friday = () => set('Bicep - Glue\nRobyn - Honey', 'Friday');
    const start = friday();
    const copy = copyOf(given(start));
    // Many memory sticks keep the time in steps of two seconds, and a download is as old as the download.
    for (const ws of [given(start, { lastModified: 1_700_000_002_000 }), given(friday(), { lastModified: 1_750_000_000_000 })]) expect(mergeCopy(ws, copy).ws).toBe(ws);
    // A file by another name or of another size is another recording.
    for (const other of [{ name: 'Bicep - Glue (Extended Mix).mp3' }, { size: 8_000_001 }]) {
      const here = given(start, other);
      const { ws, sets, songs } = mergeCopy(here, copy);
      expect({ sets, songs }).toEqual({ sets: 1, songs: 1 });
      expect(ws.sets.map((one) => ws.songs[one.order[0]].audio)).toEqual([here, copy].map((one) => one.songs[ids(start)[0]].audio));
    }
  });

  it('knows a song from an album again, whichever way its address is written', () => {
    const page = 'https://music.apple.com/us/album/some-album/1?i=11&uo=4';
    const found = fromFoundSong({ ...recording('11', 'One'), page });
    const ws = addSongs(emptyWorkspace(), [found, { ...fromFoundSong({ ...recording('12', 'Two'), playable: false }) }]).ws;
    const copy = copyOf(ws);
    const [a, b] = ids(ws);
    // Since then the first plays from a file, and a file was found for the one without a clip.
    const later = attachFile(attachFile(ws, a, track('a-one')), b, track('a-two'));
    expect(mergeCopy(later, copy).ws).toBe(later);
  });

  it('does not take a song at one shop for one that has the same number at another', () => {
    const here = set('https://www.deezer.com/track/123456', 'Friday');
    const { ws, sets, songs } = mergeCopy(here, copyOf(set('https://tidal.com/browse/track/123456', 'Friday')));
    expect({ sets, songs }).toEqual({ sets: 1, songs: 1 });
    expect(ws.sets.map((one) => ws.songs[one.order[0]].asked.link?.service)).toEqual(['deezer', 'tidal']);
  });

  it('remembers the clip that a file has taken the place of', () => {
    // The same file: here it came in by itself, over there it was given to a song that had been found.
    const here = addSongs(emptyWorkspace(), [{ title: 'One', artist: 'Someone', audio: { kind: 'file', id: 'a-one' }, asked: { text: 'Someone One', title: 'One', artist: 'Someone' } }]).ws;
    const over = addSongs(emptyWorkspace(), [{ ...fromFoundSong(recording('11', 'One')), album: 'An album' }]).ws;
    const { ws, songs } = mergeCopy(here, copyOf(attachFile(over, ids(over)[0], track('a-one'))));
    expect(songs).toBe(0);
    expect(ws.songs[ids(here)[0]]).toMatchObject({ audio: { id: 'a-one' }, clip: { id: '11' }, album: 'An album', page: 'https://music.apple.com/us/song/11', asked: here.songs[ids(here)[0]].asked });
  });

  it('lets the answers that are here stand, and adds what only the copy knows', () => {
    const ws = set('A - One\nB - Two\nC - Three\nD - Four\nE - Five');
    const [a, b, c, d, e] = ids(ws);
    const say = (from: Workspace, notes: [string, string, PairNote][]) => notes.reduce((next, [x, y, note]) => notePair(next, x, y, note), from);
    const here = say(ws, [
      [a, b, { verdict: 'no', heard: true }],
      [b, c, { note: 'too slow' }],
      [c, d, { style: 'cut' }],
      [d, e, { verdict: 'works', note: 'loud, then quiet' }],
      [a, c, { verdict: 'works', clips: true }],
      [c, a, { verdict: 'works' }],
      [b, a, { verdict: 'no', clips: true }],
    ]);
    const copy = say(ws, [
      [a, b, { verdict: 'works', clips: true, style: 'echo', spot: 2 }],
      [b, c, { verdict: 'works', clips: true, note: 'try the second drop' }],
      [c, d, { style: 'blend', spot: 3, heard: true }],
      [d, e, { note: 'loud' }],
      [e, a, { verdict: 'works' }],
      [a, c, { verdict: 'works' }],
      [c, a, { verdict: 'works', clips: true }],
      [b, a, { verdict: 'works' }],
    ]);
    const done = mergeCopy(here, copyOf(copy));
    expect(done).toMatchObject({ sets: 0, songs: 0 });
    expect(done.ws.pairs).toEqual({
      // "On clips" belongs to the other answer, and a spot to the other style.
      [pairKey(a, b)]: { verdict: 'no', heard: true, style: 'echo', spot: 2 },
      [pairKey(b, c)]: { verdict: 'works', clips: true, note: 'too slow / try the second drop' },
      [pairKey(c, d)]: { style: 'cut', heard: true },
      [pairKey(d, e)]: { verdict: 'works', note: 'loud, then quiet' },
      [pairKey(e, a)]: { verdict: 'works' },
      // Heard as whole songs on one of the two sides, which nobody has to do again.
      [pairKey(a, c)]: { verdict: 'works' },
      [pairKey(c, a)]: { verdict: 'works' },
      [pairKey(b, a)]: { verdict: 'no', clips: true },
    });
    expect(mergeCopy(done.ws, copyOf(copy)).ws).toBe(done.ws);
  });

  it('cuts two long notes only where they no longer fit', () => {
    const ws = set('A - One\nB - Two');
    const [a, b] = ids(ws);
    const copy = copyOf(notePair(ws, a, b, { note: 'y'.repeat(300) }));
    const done = mergeCopy(notePair(ws, a, b, { note: 'x'.repeat(300) }), copy);
    expect(done.ws.pairs[pairKey(a, b)].note).toBe(`${'x'.repeat(300)} / ${'y'.repeat(197)}`);
    expect(mergeCopy(done.ws, copy).ws).toBe(done.ws);
  });

  it('takes along what was said about songs that are in no set any more', () => {
    const over = set('A - One\nB - Two\nC - Three');
    const [a, b] = ids(over);
    // As a copy that was made by hand has it, or one by a page that keeps such songs.
    const said = notePair(over, a, b, { verdict: 'works', note: 'perfect' });
    const copy = { ...said, sets: said.sets.map((s) => ({ ...s, order: s.order.slice(2), pasted: s.pasted.slice(2) })) };
    const done = mergeCopy(set('D - Four', 'Mine'), copy);
    expect(done).toMatchObject({ sets: 1, songs: 1 });
    expect(done.ws.pairs[pairKey(a, b)]).toEqual({ verdict: 'works', note: 'perfect' });
    expect(done.ws.songs[a]).toMatchObject({ title: 'One' });
    // Pasted once more, the songs still have their answer.
    expect(keptPairs(adding(done.ws, 'A - One\nB - Two'))).toEqual([[a, b]]);
    // Even when there is nothing else in the copy. A set to work on is still there then.
    const only = mergeCopy(emptyWorkspace(), { ...said, sets: emptyWorkspace().sets });
    expect(only).toMatchObject({ sets: 0, songs: 0 });
    expectSound(only.ws);
    expect(only.ws.pairs).toEqual(said.pairs);
  });

  it('joins two sets with the same id only when they are the same', () => {
    const ws = set('A - One\nB - Two\nC - Three', 'Friday');
    const copy = copyOf(ws);
    const sorted = placeSong(ws, ids(ws)[2], 0);
    const done = mergeCopy(sorted, copy);
    expect(done).toMatchObject({ sets: 1, songs: 0 });
    expect(titles(done.ws, named(done.ws, 'Friday'))).toEqual(['Three', 'One', 'Two']);
    expect(titles(done.ws, named(done.ws, 'Friday (from the copy)'))).toEqual(['One', 'Two', 'Three']);
    // Only the time it was last touched is different: moved there and back.
    expect(mergeCopy({ ...ws, sets: ws.sets.map((s) => ({ ...s, changedAt: 5 })) }, copy).sets).toBe(0);
    // Renamed since: both names stay as they are.
    expect(setNames(mergeCopy(renameSet(ws, 'Saturday'), copy).ws)).toEqual(['Saturday', 'Friday']);
  });

  it('brings back a set that was deleted, and leaves its songs to the other sets', () => {
    const ws = busy();
    const saturday = named(ws, 'Saturday');
    const done = mergeCopy(deleteSet(ws, saturday.id), copyOf(ws));
    expect(done).toMatchObject({ sets: 1, songs: 0 });
    expect(named(done.ws, 'Saturday').order).toEqual(saturday.order);
  });

  it('is one step to undo', () => {
    const store = new SetStore(null);
    store.act('Added', () => set('A - One\nB - Two'));
    const before = store.get();
    const copy = copyOf(busy());
    store.act('Opened a copy', (ws) => mergeCopy(ws, copy).ws);
    expect(store.get().sets).toHaveLength(3);
    expect(store.act('Opened a copy', (ws) => mergeCopy(ws, copy).ws)).toBe(false);
    expect(store.undo()).toBe('Opened a copy');
    expect(tidy(store.get())).toEqual({ ...tidy(before), last: expect.any(String) });
  });

  it('loses and changes nothing, whatever has been done here and there since', () => {
    const { upTo, one } = dice(3);
    const toOne = (change: (ws: Workspace, id: string) => Workspace) => (ws: Workspace) => (ids(ws).length ? change(ws, one(ids(ws))) : ws);
    let notes = 0;
    const steps: ((ws: Workspace) => Workspace)[] = [
      (ws) => adding(ws, `Artist ${upTo(30)} - Song ${upTo(3)}\nArtist ${upTo(30)} - Song ${upTo(3)}`),
      (ws) => createSet(ws),
      (ws) => copySet(ws),
      (ws) => renameSet(ws, `Set ${upTo(4)}`),
      (ws) => deleteSet(ws, one(ws.sets).id),
      (ws) => openSet(ws, one(ws.sets).id),
      toOne((ws, id) => placeSong(ws, id, upTo(6))),
      toOne((ws, id) => setAside(ws, id)),
      toOne((ws, id) => pin(ws, id, one(['opener', 'closer'] as const), true)),
      toOne((ws, id) => removeSong(ws, id)),
      toOne((ws, id) => patchSong(ws, id, { ...clip(String(upTo(25))), check: upTo(3) ? undefined : true, standsInFor: upTo(5) ? undefined : 'Dub Mix' })),
      toOne((ws, id) => changeRecording(ws, id, recording(String(upTo(25)), 'By hand'))),
      toOne((ws, id) => attachFile(ws, id, track(fileId({ name: `${upTo(9)}.mp3`, size: 8_000_000, lastModified: upTo(3) })))),
      toOne((ws, id) => patchSong(ws, id, { fix: { shift: 1 }, bpm: 100 + upTo(9) })),
      toOne((ws, id) => (id === ids(ws)[0] ? ws : notePair(ws, ids(ws)[0], id, { verdict: one(['works', 'no'] as const), clips: upTo(2) ? true : undefined, note: `note ${notes++}` }))),
    ];
    const live = (ws: Workspace, times: number) => Array.from({ length: times }).reduce<Workspace>((next) => one(steps)(next), ws);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const isUntouched = (s: DjSet) => /^My set( \d+)?$/.test(s.name) && !s.order.length && !s.crate.length;
    /** Where the sound comes from. Only the last part of a file’s id, which is its date, may be another. */
    const source = ({ audio }: SetSong) => audio && { ...audio, id: audio.kind === 'file' ? audio.id.replace(/[^-]+$/, '') : audio.id };
    /** Whether a song is the one in the copy, which may have been found or been given a file by now. */
    const isThe = (was: SetSong, now: SetSong) =>
      (was.audio !== null && same(source(was), source(now)) && (!was.fix || now.fix !== undefined)) || (same(was.asked, now.asked) && (was.audio === null || (now.audio?.kind === 'file' && now.page === was.page)));

    let [joined, apart] = [0, 0];
    for (let round = 0; round < 300; round++) {
      const start = live(emptyWorkspace(), 12);
      const here = live(start, upTo(12));
      const copy = copyOf(live(upTo(3) ? start : emptyWorkspace(), upTo(12)));
      const { ws, sets, songs } = mergeCopy(here, copy);
      expectSound(ws, here.sets);

      // What was here is here as it was. Only a set that nobody has touched may make room.
      for (const s of here.sets) if (here.sets.length > 1 || !isUntouched(s)) expect(ws.sets).toContain(s);
      for (const [id, { audio, title, asked, fix, bpm }] of Object.entries(here.songs)) if (audio) expect(ws.songs[id]).toMatchObject({ audio, title, asked, ...(fix && { fix, bpm }) });
      for (const [key, said] of Object.entries(here.pairs)) {
        if (said.verdict) expect(ws.pairs[key].verdict).toBe(said.verdict);
        // What was said of whole songs is never taken for something said of clips.
        if (said.verdict && !said.clips) expect(ws.pairs[key].clips).toBeUndefined();
        if (said.note) expect(ws.pairs[key].note).toContain(said.note);
      }

      // What was in the copy is here as well: every set, with the same songs in the same places and the same answers about them.
      const has = (now: DjSet, was: DjSet) => {
        const [before, after] = [was, now].map((s) => [...s.order, ...s.crate]);
        const became = new Map(before.map((id, i) => [id, after[i]]));
        return (
          now.name.replace(/ \(from the copy\)( \d+)?$/, '') === was.name &&
          now.order.length === was.order.length &&
          after.length === before.length &&
          before.every((id) => isThe(copy.songs[id], ws.songs[became.get(id)!])) &&
          Object.entries(copy.pairs).every(([key, said]) => {
            const [from, to] = splitPair(key).map((id) => became.get(id));
            if (!from || !to) return true;
            const at = pairKey(from, to);
            return ws.pairs[at]?.verdict === (here.pairs[at]?.verdict ?? said.verdict) && ws.pairs[at].note?.includes(said.note!);
          })
        );
      };
      for (const was of copy.sets) if (!isUntouched(was)) expect(ws.sets.some((now) => has(now, was))).toBe(true);
      // That goes for songs that are in no set any more as well. No two notes are alike, so each can be told by its words.
      for (const [key, said] of Object.entries(copy.pairs)) {
        const isHere = ([at, now]: [string, PairNote]) => now.note?.includes(said.note!) && splitPair(at).every((id, i) => isThe(copy.songs[splitPair(key)[i]], ws.songs[id]));
        expect(Object.entries(ws.pairs).some(isHere)).toBe(true);
      }

      const fresh = ws.sets.filter((s) => !here.sets.includes(s));
      expect(sets).toBe(fresh.length);
      expect(fresh.some((s) => s.id === ws.current)).toBe(sets > 0);
      expect(songs).toBe(new Set(fresh.flatMap((s) => [...s.order, ...s.crate]).filter((id) => !here.songs[id])).size);
      if (sets) apart++;
      else joined++;

      // Once more changes nothing, and neither does a copy of what is here by now.
      expect(mergeCopy(ws, copy).ws).toBe(ws);
      expect(mergeCopy(ws, copyOf(ws))).toEqual({ ws, sets: 0, songs: 0 });
    }
    expect(Math.min(joined, apart)).toBeGreaterThan(30);
  });

  it('plays songs from clips whose files are not in this browser, and knows the files when they come', async () => {
    let theirs = set('A - One\nB - Two\nC - Three\nD - Four');
    ids(theirs).forEach((id, i) => {
      // The first one had been found before it got its file.
      if (!i) theirs = patchSong(theirs, id, { audio: { kind: 'apple', id: '11', country: 'us' } });
      theirs = attachFile(theirs, id, track(`a-${i}`));
    });
    const store = new SetStore(null);
    const measured: string[] = [];
    const measure = vi.fn(async (ref: AudioRef): Promise<ReadySong> => {
      const name = ref.kind === 'preview' ? ref.url : ref.id;
      // The third file is in this browser as well.
      if (ref.kind === 'file' && name !== 'a-2') throw new Error('That file is no longer in your library.');
      measured.push(name);
      return { side: { analysis: { bpm: 124, key: { pc: 9, mode: 'minor', confidence: 1 }, energy: 6, barConfidence: 1, tempoConfidence: 1 } }, gain: 0 } as unknown as ReadySong;
    });
    const shop = (id: string, title: string): FoundSong => ({ id, title, artist: 'B', album: '', artwork: null, preview: `clip-${id}`, page: '', explicit: false, country: 'us', playable: true });
    const resolve = vi.fn(async ({ title }: { title: string }): Promise<Resolution> => ({ title, artist: '', match: title === 'Two' ? shop('12', title) : null, confidence: 1, check: false, others: [], problem: title === 'Two' ? null : 'not-found' }));
    const library: LibraryTrack[] = [];
    const finder = new Finder({ store, shelf: { measure, drop: () => undefined }, resolver: { resolve: resolve as never, search: vi.fn() }, apple: { byIds: async (all) => new Map(all.map((id) => [id, shop(id, 'One')])), waiting: 0 }, library: () => library });
    store.act('Opened a copy', (ws) => mergeCopy(ws, copyOf(theirs)).ws);
    finder.start();
    const all = ids(store.get());
    // Measured before the copy was made, so there is nothing to do until one of them is wanted.
    expect(finder.progress()).toMatchObject({ total: 4, ready: 4, stuck: 0 });
    expect(measure).not.toHaveBeenCalled();
    finder.prefer(all);
    await vi.waitFor(() => expect(all.map(finder.phase)).toEqual(['ready', 'ready', 'ready', 'stuck']));
    expect(measured.sort()).toEqual(['a-2', 'clip-11', 'clip-12']);
    expect(songTag(store.get().songs[all[3]], 'stuck').text).toBe('File missing');
    expect(problemWords(store.get().songs[all[3]])).toMatch(/^Your file is not in this browser/);
    // The same copy once more: they are these songs still.
    expect(mergeCopy(store.get(), copyOf(theirs))).toMatchObject({ sets: 0, songs: 0 });
    // The files arrive in the library, whatever they are called.
    library.push(...[0, 1, 3].map((i) => ({ ...track(`a-${i}`), kind: 'audio' as const, hasAudio: true, title: 'x', artist: 'y' }) as LibraryTrack));
    finder.checkLibrary();
    expect(all.map((id) => store.get().songs[id].audio)).toEqual(all.map((_, i) => ({ kind: 'file', id: `a-${i}` })));
    expect(all.map((id) => store.get().songs[id].file)).toEqual([undefined, undefined, undefined, undefined]);
    expect(titles(store.get())).toEqual(['One', 'Two', 'Three', 'Four']);
  });
});
