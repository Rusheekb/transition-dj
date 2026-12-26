import { describe, expect, it } from 'vitest';
import { fromCamelot } from '../src/lib/camelot';
import { pairFit } from '../src/lib/pair';
import { addSongs, currentSet, emptyWorkspace, fromCatalog, fromTrack, patchSong, readWorkspace, verdictOn, type NewSong, type SetSong } from '../src/set/model';
import { DEFAULTS } from '../src/set/settings';
import { endWords, listeningTime, reasons, setLength, songTag, statusLine, strength, verdictWords } from '../src/set/words';

const key = (c: string) => fromCamelot({ n: Number(c.slice(0, -1)), letter: c.at(-1) as 'A' | 'B' });
const song = (more: Partial<SetSong> = {}): SetSong => ({ id: 's', title: 'Glue', artist: 'Bicep', audio: { kind: 'apple', id: '1', country: 'us' }, asked: { text: '', title: 'Glue', artist: 'Bicep' }, ...more });

describe('how well two songs go together, in words', () => {
  const side = (bpm: number, k: string, more = {}) => ({ bpm, key: key(k), energy: 5, ...more });

  it('names what matters, and nothing nobody would notice', () => {
    expect(reasons(pairFit(side(124, '8A'), side(124, '8A')))).toBe('same key · same speed');
    expect(reasons(pairFit(side(124, '8A'), side(122, '9A', { energy: 6 })))).toBe('keys go together · 2% faster');
    expect(reasons(pairFit(side(124, '8A'), side(126, '3B', { energy: 8 })))).toBe('keys clash · 2% slower · more energy');
    expect(reasons(pairFit(side(172, '8A'), side(124, '8A')))).toMatch(/speeds too far apart/);
  });

  it('says less when a key may be wrong', () => {
    const unsure = pairFit(side(124, '8A', { keyTrust: 0.4 }), side(124, '8A'));
    expect(reasons(unsure)).toBe('probably the same key · same speed');
    expect(reasons(pairFit(side(124, '8A', { keyTrust: 0.4 }), side(124, '3B')))).toMatch(/^keys may clash/);
  });

  it('shows as many bars as the words say', () => {
    expect(strength(pairFit(side(124, '8A'), side(124, '8A')))).toBe(4);
    expect(strength(pairFit(side(172, '8A'), side(124, '3B')))).toBe(1);
  });
});

describe('what a song is called on the list', () => {
  it('does not trouble anybody with sound that is fetched when it is needed', () => {
    expect(songTag(song({ numbers: 'measured' }), 'ready').text).toBe('Clip');
    expect(songTag(song({ numbers: 'measured' }), 'resting').text).toBe('Clip');
    expect(songTag(song({ numbers: 'measured' }), 'loading').text).toBe('Clip');
    expect(songTag(song(), 'loading').text).toBe('Loading…');
    expect(songTag(song({ audio: { kind: 'file', id: 'f' } }), 'ready').text).toBe('Your file');
    expect(songTag(song({ audio: { kind: 'demo', id: 'd' } }), 'ready').text).toBe('Example');
  });

  it('asks when it is not sure, and says what is wrong when there is no sound', () => {
    expect(songTag(song({ check: true }), 'ready')).toEqual({ text: 'Right song?', tone: 'ask' });
    expect(songTag(song({ audio: null, problem: 'no-clip' }), 'stuck').text).toBe('No clip');
    expect(songTag(song({ audio: null, problem: 'busy' }), 'stuck')).toEqual({ text: 'Waiting for Apple', tone: 'busy' });
  });
});

describe('what was answered', () => {
  const two: NewSong[] = [song(), song({ title: 'Opus', artist: 'Eric Prydz', audio: { kind: 'file', id: 'f' }, asked: { text: '', title: 'Opus', artist: 'Eric Prydz' } })];

  it('is marked as heard on clips once both songs are whole', () => {
    expect(verdictWords(undefined, true)).toBeNull();
    expect(verdictWords({ heard: true }, true)).toBeNull();
    expect(verdictWords({ verdict: 'works', clips: true }, false)).toBe('Works');
    expect(verdictWords({ verdict: 'works', clips: true }, true)).toBe('Works, on clips');
    expect(verdictWords({ verdict: 'no' }, true)).toBe('Doesn’t work');
  });

  it('is kept with the set', () => {
    const { ws, added } = addSongs(emptyWorkspace(), two);
    const [a, b] = added;
    expect(verdictOn(ws, a, b, 'works')).toEqual({ verdict: 'works', heard: true, clips: true });
    const whole = patchSong(ws, a, { audio: { kind: 'file', id: 'g' } });
    expect(verdictOn(whole, a, b, 'works').clips).toBeUndefined();
    const saved = { ...ws, pairs: { [`${a}>${b}`]: { verdict: 'works', heard: true, clips: true }, [`${b}>${a}`]: { heard: true, clips: true } } };
    const read = readWorkspace(JSON.parse(JSON.stringify(saved)))!;
    expect(read.pairs[`${a}>${b}`]).toEqual({ verdict: 'works', heard: true, clips: true });
    expect(read.pairs[`${b}>${a}`]).toEqual({ heard: true });
  });
});

describe('the whole set, in words', () => {
  const many = (n: number, seconds?: number) => addSongs(emptyWorkspace(), Array.from({ length: n }, (_, i) => song({ title: `Song ${i}`, audio: null, seconds, asked: { text: '', title: `Song ${i}`, artist: 'Bicep' } }))).ws;

  it('says how long it would last', () => {
    expect(setLength(many(1, 240))).toBeNull();
    expect(setLength(many(5))).toBeNull();
    // 5 songs of 4 minutes overlap 4 times.
    expect(setLength(many(5, 240))).toBe('about 18 minutes');
    expect(setLength(many(30, 240))).toBe('about 1 h 50 min');
    expect(setLength(many(17, 240))).toBe('about 1 h');
    const some = many(5, 240);
    const ids = currentSet(some).order;
    expect(setLength(patchSong(some, ids[0], { seconds: undefined }))).toBe('about 18 minutes');
    expect(setLength(ids.slice(0, 3).reduce((ws, id) => patchSong(ws, id, { seconds: undefined }), some))).toBeNull();
  });

  it('says where the search is', () => {
    const p = { total: 12, ready: 12, check: 0, stuck: 0, busy: 0, secondsLeft: 0 };
    expect(statusLine(p)).toBe('12 songs, all ready.');
    expect(statusLine({ ...p, total: 1, ready: 1 })).toBe('1 song. Add one more to hear a transition.');
    expect(statusLine({ ...p, ready: 10, stuck: 2 })).toBe('12 songs, 10 ready to play.');
    expect(statusLine({ ...p, ready: 0, busy: 12, secondsLeft: 40 })).toBe('12 songs. Finding them, about 40 seconds.');
    expect(statusLine({ ...p, ready: 5, busy: 7, secondsLeft: 25 })).toBe('12 songs. 7 still being found, about 30 seconds. You can listen already.');
    expect(statusLine({ ...p, ready: 5, busy: 7 }, true)).toMatch(/slow down.*The 5 songs that are ready can be played\.$/);
    expect(statusLine({ ...p, total: 0, ready: 0 })).toBe('');
  });

  it('says how it went at the end', () => {
    expect(endWords(29, 29)).toBe('All 29 transitions work. Your set is ready.');
    expect(endWords(1, 1)).toBe('That one works.');
    expect(endWords(12, 29)).toBe('That was the last one. 12 of 29 work.');
    expect(listeningTime(3)).toBe('under a minute');
    expect(listeningTime(29)).toBe('about 6 minutes');
  });
});

describe('songs from elsewhere on the site', () => {
  it('come from the library with their file, and from the catalogue without sound', () => {
    const track = { id: 'x1', title: 'Opus', artist: 'Eric Prydz', bpm: 126, key: key('3A'), energy: 7, duration: 543, hasAudio: true };
    expect(fromTrack(track)).toMatchObject({ title: 'Opus', artist: 'Eric Prydz', audio: { kind: 'file', id: 'x1' }, bpm: 126, seconds: 543, numbers: 'measured' });
    // Without its file only the name is left, which can be looked up like any other.
    expect(fromTrack({ ...track, hasAudio: false }).audio).toBeNull();
    const known = fromCatalog({ title: 'Glue', artist: 'Bicep', bpm: 129, key: key('10A'), energy: 6 });
    expect(known).toMatchObject({ title: 'Glue', artist: 'Bicep', audio: null });
    const { ws, added, repeats } = addSongs(emptyWorkspace(), [fromTrack(track), known, fromTrack(track)]);
    expect(added).toHaveLength(2);
    expect(repeats).toBe(1);
    expect(ws.songs[added[1]].asked).toMatchObject({ title: 'Glue', artist: 'Bicep' });
  });
});

describe('choices', () => {
  it('start with one change-over at a time', () => {
    expect(DEFAULTS.goOn).toBe(false);
  });
});
