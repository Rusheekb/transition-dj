import { describe, expect, it } from 'vitest';
import { fromCamelot } from '../src/lib/camelot';
import { NO_SONG } from '../src/lib/intake';
import { pairFit } from '../src/lib/pair';
import { addSongs, changeOvers, currentSet, emptyWorkspace, fromCatalog, fromTrack, notePair, patchSong, planMinutes, readWorkspace, verdictOn, type NewSong, type SetSong } from '../src/set/model';
import { DEFAULTS } from '../src/set/settings';
import type { FileReport } from '../src/set/session';
import { NOTHING_READ, askWords, backWords, brief, endWords, fileNews, keySure, lengthLine, listeningTime, minutesWords, nowWords, numberWords, problemWords, reasons, reportLines, setLength, silenceWords, songTag, speedSure, statusLine, strength, verdictWords, whenWords } from '../src/set/words';

const key = (c: string) => fromCamelot({ n: Number(c.slice(0, -1)), letter: c.at(-1) as 'A' | 'B' });
const song = (more: Partial<SetSong> = {}): SetSong => ({ id: 's', title: 'Glue', artist: 'Bicep', audio: { kind: 'apple', id: '1', country: 'us' }, asked: { text: '', title: 'Glue', artist: 'Bicep' }, ...more });

describe('what became of what was brought in', () => {
  const empty = emptyWorkspace();
  const nothing = { added: [], repeats: 0, there: [], over: 0, closed: [], failed: null, playlists: [], skipped: [], opening: null, ordered: false, replacing: [], other: [], opened: null } as unknown as FileReport;

  it('says what came out of a copy, and never that there was nothing in it', () => {
    expect(reportLines({ ...nothing, opened: { sets: 3, songs: 42, missing: 0 } }, empty)).toEqual(['3 sets came in from the copy, with 42 new songs.']);
    expect(reportLines({ ...nothing, opened: { sets: 1, songs: 1, missing: 0 } }, empty)).toEqual(['1 set came in from the copy, with 1 new song.']);
    expect(reportLines({ ...nothing, opened: { sets: 1, songs: 0, missing: 0 } }, empty)).toEqual(['1 set came in from the copy.']);
    expect(reportLines({ ...nothing, opened: { sets: 0, songs: 0, missing: 0 } }, empty)).toEqual(['Everything in that copy is here already.']);
    expect(reportLines({ ...nothing, opened: { sets: 1, songs: 9, missing: 4 } }, empty)[1]).toBe('4 songs played from files that are not in this browser. They play from clips until you drop the files here.');
    expect(reportLines({ ...nothing, opened: { sets: 0, songs: 0, missing: 1 } }, empty)[1]).toMatch(/^One song played from a file/);
    expect(reportLines(nothing, empty)).toEqual([NOTHING_READ]);
  });

  it('names what it left out as no song, because it may have been one', () => {
    const skipped = ['Tracklist:', '--- later ---', '## Closing'].map((raw) => ({ raw, reason: NO_SONG }));
    const said = (n: number, more: typeof skipped = []) => reportLines({ ...nothing, added: ['a'], skipped: [...skipped.slice(0, n), ...more] }, empty);
    expect(said(1)).toEqual(['“Tracklist:” does not look like a song and was left out.']);
    expect(said(2)).toEqual(['“Tracklist:” and “--- later ---” do not look like songs and were left out.']);
    expect(said(3, [{ raw: 'ID - ID', reason: 'An unidentified track' }])).toEqual(['“Tracklist:”, “--- later ---” and 1 more line do not look like songs and were left out.', '1 line skipped: An unidentified track.']);
  });

  it('says where a song is that was asked for once more', () => {
    const named = (title: string): NewSong => ({ title, artist: 'x', audio: null, asked: { text: title, title, artist: 'x' } });
    const { ws: two } = addSongs(empty, ['Glue', 'Opus'].map(named));
    const ws = addSongs(two, [named('Jaguar')], 'crate').ws;
    const again = (...titles: string[]) => {
      const { added, repeats, there } = addSongs(ws, titles.map(named));
      return reportLines({ ...nothing, added, repeats, there }, ws);
    };
    expect(again('Opus')).toEqual(['“Opus” is in the set already, as number 2.']);
    expect(again('Opus', 'Opus')).toEqual(['“Opus” is in the set already, as number 2.']);
    expect(again('Jaguar')).toEqual(['“Jaguar” is in the set already, among the songs you set aside.']);
    expect(again('Opus', 'Glue')).toEqual(['Those songs are in the set already.']);
    expect(again('Opus', 'Archangel')).toEqual(['1 repeat left out.']);
  });
});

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
    expect(songTag(song({ audio: null }), 'again')).toEqual({ text: 'Not found yet', tone: 'busy' });
  });
});

describe('the numbers of a song', () => {
  const cola = { bpm: 122, key: key('3A') };

  it('are sure when a table or a person says so, and as sure as the sound is clear when they were heard', () => {
    const heard = (keyTrust: number, beatTrust: number) => song({ ...cola, numbers: 'measured', keyTrust, beatTrust });
    expect([song({ ...cola, numbers: 'published' }), heard(0.9, 0.9), heard(0.5, 0.9), heard(0.9, 0.1)].map((s) => [keySure(s), speedSure(s)])).toEqual([
      [true, true],
      [true, true],
      [false, true],
      [true, false],
    ]);
  });

  it('are read out with what is uncertain about them, or not at all', () => {
    expect(numberWords(song({ ...cola, numbers: 'published' }))).toBe('122 BPM, key 3A. ');
    expect(numberWords(song({ ...cola, numbers: 'measured', keyTrust: 0.5, beatTrust: 0.1 }))).toBe('122 BPM, uncertain, key 3A, uncertain. ');
    expect(numberWords(song({ bpm: 122.5 }))).toBe('122.5 BPM. ');
    expect(numberWords(song())).toBe('');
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

  it('goes by how much of each song is played, when somebody has said so', () => {
    const plan = planMinutes(many(30), 3);
    expect(setLength(plan)).toBe('about 1 h 30 min');
    expect(lengthLine(plan)).toBe('About 1 h 30 min at 3:00 a song.');
    expect(lengthLine(many(5, 240))).toBe('About 18 minutes if you play whole songs.');
    expect(lengthLine(many(5))).toBeNull();
    expect([1, 1.5, 2.25, 10].map(minutesWords)).toEqual(['1:00', '1:30', '2:15', '10:00']);
    // It belongs to the set, and is kept with it.
    expect(currentSet(readWorkspace(JSON.parse(JSON.stringify(plan)))!).perSong).toBe(3);
    expect(planMinutes(plan, 3)).toBe(plan);
    expect(setLength(planMinutes(plan, undefined))).toBeNull();
  });

  it('says when it was changed the way people would', () => {
    const now = new Date(2026, 11, 26, 9, 30).getTime();
    const at = (...when: [number, number, number, number?, number?]) => whenWords(new Date(...when).getTime(), now);
    expect(at(2026, 11, 26, 0, 5)).toMatch(/^today at (12:05|0?0:05)/);
    expect(at(2026, 11, 25, 23, 50)).toMatch(/^yesterday at (11:50|23:50)/);
    expect(at(2026, 11, 22, 23, 10)).toMatch(/^Tuesday at (11:10|23:10)/);
    expect(at(2026, 11, 20)).toMatch(/^Sunday at/);
    expect(at(2026, 11, 19)).toBe('19 December');
    expect(at(2025, 11, 26)).toBe('26 December 2025');
  });

  it('greets somebody who comes back with where they were', () => {
    let ws = many(4);
    const now = currentSet(ws).changedAt;
    const pairs = changeOvers(currentSet(ws));
    const said = () => backWords(ws, now).slice(1);
    expect(backWords(ws, now)[0]).toMatch(/^Last changed today at/);
    expect(said()).toEqual([]);
    ws = notePair(ws, ...pairs[0], { verdict: 'works' });
    expect(said()).toEqual(['1 of 3 transitions has an answer.']);
    ws = notePair(ws, ...pairs[1], { verdict: 'no' });
    expect(said()).toEqual(['2 of 3 transitions have an answer.']);
    ws = notePair(ws, ...pairs[2], { verdict: 'no' });
    expect(said()).toEqual(['Every transition has an answer, and 1 of 3 works.']);
    ws = pairs.reduce((w, pair) => notePair(w, ...pair, { verdict: 'works' }), ws);
    expect(said()).toEqual(['All 3 transitions work.']);
  });

  it('says what a file has done for a song, and what the other one still needs', () => {
    const songs = { a: song({ id: 'a', title: 'Losing It', audio: { kind: 'file', id: 'f' } }), b: song({ id: 'b', title: 'Cola' }), c: song({ id: 'c', title: 'Opus', audio: { kind: 'file', id: 'g' } }) };
    expect(fileNews(['a'], songs, { from: 'a', to: 'b' })).toEqual(['“Losing It” plays from your file now.', 'Add a file for “Cola” too to hear the full mix.']);
    expect(fileNews(['a'], songs, { from: 'a', to: 'c' })).toEqual(['“Losing It” plays from your file now.']);
    expect(fileNews(['a'], songs, null)).toEqual(['“Losing It” plays from your file now.']);
    expect(fileNews(['a', 'c'], songs, null)).toEqual(['2 songs play from your own files now.']);
  });

  it('says where the search is', () => {
    const p = { total: 12, ready: 12, check: 0, stuck: 0, busy: 0, secondsLeft: 0 };
    expect(statusLine(p)).toBe('12 songs, all ready.');
    expect(statusLine({ ...p, total: 1, ready: 1 })).toBe('1 song. Add one more to hear a transition.');
    expect(statusLine({ ...p, ready: 10, stuck: 2 })).toBe('12 songs, 10 ready to play.');
    expect(statusLine({ ...p, ready: 0, busy: 12, secondsLeft: 40 })).toBe('12 songs. Finding them, about 40 seconds.');
    expect(statusLine({ ...p, ready: 5, busy: 7, secondsLeft: 25 })).toBe('12 songs. 7 still being found, about 30 seconds. You can listen already.');
    expect(statusLine({ ...p, ready: 5, busy: 7, held: true })).toMatch(/slow down.*within a minute\. The 5 songs that are ready can be played\.$/);
    expect(statusLine({ ...p, total: 0, ready: 0 })).toBe('');
    // Songs that are set aside are no part of the set, but they are not gone either.
    expect(statusLine({ ...p, aside: 40 })).toBe('12 songs, all ready. 40 set aside.');
    expect(statusLine({ ...p, ready: 5, busy: 7, secondsLeft: 25, aside: 1 })).toMatch(/You can listen already\. 1 set aside\.$/);
    expect(statusLine({ ...p, total: 0, ready: 0, aside: 3 })).toBe('Every song is set aside.');
    expect(statusLine({ ...p, total: 0, ready: 0, aside: 1 })).toBe('The only song is set aside.');
  });

  it('says how it went at the end', () => {
    expect(endWords(29, 29)).toBe('All 29 transitions work. Your set is ready.');
    expect(endWords(1, 1)).toBe('That one works.');
    expect(endWords(12, 29)).toBe('That was the last one. 12 of 29 work.');
    expect(endWords(3, 19, 12)).toBe('That was the last one. 3 of 19 work, and 12 were not heard yet.');
    expect(endWords(1, 3, 1)).toBe('That was the last one. 1 of 3 works, and 1 was not heard yet.');
    expect(listeningTime(3)).toBe('under a minute');
    expect(listeningTime(29)).toBe('about 6 minutes');
  });
});

describe('why there is silence', () => {
  const idle = { now: null, phase: 'idle', length: 'short', ended: false } as const;

  it('names the song, and says nothing any more once it has its sound', () => {
    const silent = song({ problem: 'not-found' });
    const state = { ...idle, problem: 'no-sound', about: ['s'] } as const;
    expect(silenceWords({ ...state, about: ['s'] }, { s: silent })).toMatch(/^No sound for “Glue”\. /);
    expect(silenceWords({ ...state, about: ['s'] }, { s: song() })).toBeNull();
    expect(silenceWords({ ...idle, problem: 'too-short', about: ['s'] }, { s: song() })).toBe('“Glue” is too short to mix. Use a longer file, or another version.');
  });

  it('says of a link that has not told its song yet that it is asked again', () => {
    const link = song({ title: '', artist: '', audio: null, problem: 'unnamed', asked: { text: '', title: '', artist: '', link: { service: 'spotify', kind: 'song', id: 'x', url: 'https://open.spotify.com/track/x' } } });
    expect(songTag(link, 'stuck', false)).toEqual({ text: 'No name yet', tone: 'busy' });
    expect(problemWords(link)).toMatch(/^Spotify did not answer, so .* It asks again by itself\./);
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

describe('names in what the player says', () => {
  const [short, long] = ['Losing It', 'I Could Be the One (Avicii vs. Nicky Romero) [Nicktim Radio Edit]'];
  it('leaves the brackets out of a long name, and never says more than fits', () => {
    expect([short, long, 'Freed From Desire (Extended Mix)', 'A'.repeat(90), `(${'b'.repeat(50)})`].map(brief)).toEqual([short, 'I Could Be the One', 'Freed From Desire (Extended Mix)', `${'A'.repeat(38)}…`, `(${'b'.repeat(37)}…`]);
    const sentences = [short, long, 'A'.repeat(90)].flatMap((a) => [short, long, 'B'.repeat(90)].flatMap((b) => [askWords(a, b), askWords(a, b, { trying: true }), nowWords('first', a, b), nowWords('second', a, b), nowWords('second', a, b, { overlap: false })]));
    expect(Math.max(...sentences.map((s) => s.length))).toBeLessThanOrEqual(60);
  });
  it('still says what matters when a name does not fit', () => {
    expect(nowWords('second', short, long)).toBe('Now: only “I Could Be the One”');
    expect(nowWords('second', short, 'B'.repeat(90), { overlap: false })).toBe('Now: the second song. Straight over, no overlap.');
    expect(askWords(short, short)).toBe('Does “Losing It” work after “Losing It”?');
    expect(askWords('A'.repeat(90), 'B'.repeat(90))).toBe('Does it work?');
  });
});
