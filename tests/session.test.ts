import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { analysisClient } from '../src/audio/analysisClient';
import type { MixEngine } from '../src/audio/engine';
import type { ReadySong } from '../src/audio/shelf';
import { FEATURE_VERSION, fileId, trackName, type LibraryTrack } from '../src/lib/library';
import { parseSongIndex } from '../src/lib/links';
import type { AppleSource, FoundSong } from '../src/lib/sources/apple';
import { readTags } from '../src/lib/tags';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import type { MusicalKey } from '../src/lib/camelot';
import type { FrameFeatures } from '../src/lib/types';
import { saveCopy } from '../src/set/backup';
import { addSongs, createSet, currentSet, fromTrack, notePair, openSet, patchSong, placeSong, renameSet, type SetSong } from '../src/set/model';
import { Session, type LibraryPort } from '../src/set/session';
import type { ImportedFile } from '../src/useLibrary';
import { demoExcerpts } from './helpers';

const decodeFile = vi.hoisted(() => vi.fn());
vi.mock('../src/audio/engine', async (real) => ({ ...(await real<typeof import('../src/audio/engine')>()), decodeFile }));

let features: FrameFeatures;
/** The key that is heard in every file that is measured here. */
let heard: MusicalKey;
beforeAll(() => {
  ({ features } = demoExcerpts('glasshouse', 40)[0]);
  const { pc, mode } = analyzeFeatures(features).key;
  heard = { pc, mode };
});
afterEach(() => void vi.useRealTimers());

const letters = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));
/** An MP3 file that says this about itself. */
function mp3(name: string, { title = '', artist = '', bpm = '', key = '' } = {}): File {
  const frame = (id: string, text: string) => (text ? [...letters(id), 0, 0, 0, text.length + 1, 0, 0, 0, ...letters(text)] : []);
  const frames = [...frame('TIT2', title), ...frame('TPE1', artist), ...frame('TBPM', bpm), ...frame('TKEY', key)];
  return new File([new Uint8Array([...letters('ID3'), 3, 0, 0, 0, 0, frames.length >> 7, frames.length & 127, ...frames])], name, { lastModified: 1 });
}

const am = { pc: 9, mode: 'minor' } as const;
const em = { pc: 4, mode: 'minor' } as const;
const gm = { pc: 7, mode: 'minor' } as const;
/** What every clip turns out to be: 124 beats a minute, in A minor. */
const clip = { side: { analysis: { bpm: 124, key: { ...am, confidence: 0.6 }, energy: 6, barConfidence: 0.5, tempoConfidence: 1 }, phrase: 0, clip: true }, gain: 0 } as unknown as ReadySong;

/** What the shop has clips of. */
const SHOP = ['FISHER - Losing It', 'Bicep - Glue', 'Gala - Freed From Desire'].map((name, i): FoundSong => {
  const [artist, title] = name.split(' - ');
  return { id: `${i + 1}`, title, artist, seconds: 300, album: '', artwork: null, preview: `https://audio-ssl.itunes.apple.com/${i + 1}.m4a`, page: 'https://music.apple.com/us/song/1', explicit: false, country: 'us', playable: true };
});
const LIST = SHOP.map((s) => `${s.artist} - ${s.title}`).join('\n');

/** A track of the library, by default one whose file says nothing about itself. */
const track = (id: string, more: Partial<LibraryTrack> = {}): LibraryTrack => ({ id, kind: 'audio', title: id, artist: '', addedAt: 1, bpm: 126, key: em, energy: 7, duration: 300, bars: 150, options: {}, tags: {}, hasAudio: true, v: FEATURE_VERSION, ...more });

/** The set page without a browser. The shop, the speakers and the library are stand-ins, and a dropped file has been read when a test says so. */
async function visit(pasted = LIST, saved: LibraryTrack[] = [], { libraryLate = false } = {}) {
  const session = new Session({
    storage: null,
    apple: { waiting: 0, answering: async () => true, search: async (words: string) => SHOP.filter((s) => `${s.artist} ${s.title}` === words), byIds: async (ids: string[]) => new Map(SHOP.filter((s) => ids.includes(s.id)).map((s) => [s.id, s])) } as unknown as AppleSource,
    engine: { stop: () => undefined } as unknown as MixEngine,
    country: 'us',
    table: async () => parseSongIndex({ source: 'test', songs: [] }),
  });
  const measure = session.shelf.measure.bind(session.shelf);
  vi.spyOn(session.shelf, 'measure').mockImplementation(async (ref, hint) => (ref.kind === 'file' ? measure(ref, hint) : clip));

  const stored = new Map(saved.map((t) => [t.id, t]));
  const waiting = new Map<string, (done: ImportedFile) => void>();
  const saveReanalysed = vi.fn(async () => undefined);
  const port: LibraryPort = {
    tracks: [],
    persistent: true,
    open: async (id) => (stored.get(id)?.hasAudio ? { track: stored.get(id)!, payload: { features, waveform: {} as ReadySong['waveform'] }, audio: new Blob() } : null),
    addFiles: (files, onFile) => files.forEach((file) => waiting.set(file.name, onFile!)),
    saveReanalysed,
  };
  /** The page hears of every change of the library a moment after it. */
  const hear = () => session.useLibrary({ ...port, tracks: [...stored.values()] }, true);
  if (!libraryLate) hear();

  const songs = (): SetSong[] => currentSet(session.store.get()).order.map((id) => session.store.get().songs[id]);
  const named = (title: string): SetSong => songs().find((s) => s.title === title)!;
  /** Every song can be played, or could be if its file was in. */
  const settled = () => vi.waitFor(() => expect(songs().filter((s) => !session.isReading(s.id) && !['ready', 'resting'].includes(session.finder.phase(s.id)))).toEqual([]));

  session.bringText(pasted);
  await settled();
  return {
    session,
    songs,
    named,
    settled,
    hear,
    saveReanalysed,
    /** Where the sound of each song comes from. */
    sources: () => songs().map((s) => `${s.title}: ${s.audio?.kind ?? 'nothing'}`),
    /** These files have been read and saved, or read and found to be too large to keep for another visit. */
    arrive: async (files: File[], { heardFirst = true, onlyNow = undefined as LibraryTrack['onlyNow'] } = {}) => {
      for (const file of files) {
        const { bpm, key, ...name } = await readTags(file);
        const id = fileId(file);
        stored.set(id, stored.get(id) ?? track(id, { ...trackName(file.name, name), key: key ?? em, tags: { bpm, key }, onlyNow }));
        if (heardFirst) hear();
        waiting.get(file.name)!({ file, track: stored.get(id)!, problem: null });
        if (!heardFirst) hear();
      }
      await settled();
    },
    fail: (file: File, problem: string) => waiting.get(file.name)!({ file, track: null, problem }),
    /** Something else happens in the library. */
    another: async () => {
      stored.set('another', track('another', { title: `Another ${stored.size}` }));
      hear();
      await settled();
    },
    /** Measured in full, as if it was about to be played. */
    measured: async (title: string) => {
      session.finder.prefer([named(title).id]);
      await vi.waitFor(() => expect(session.finder.ready(named(title).id)).not.toBeNull());
      return session.finder.ready(named(title).id)!.side.analysis;
    },
  };
}

const CLIPS = ['Losing It: apple', 'Glue: apple', 'Freed From Desire: apple'];

describe('a file dropped on the set', () => {
  it('takes the place of the clip of the song it is named like, and Undo brings the clip back', async () => {
    const v = await visit();
    const before = v.named('Glue');
    const file = mp3('Bicep - Glue (Original Mix).mp3');
    expect(await v.session.bringFiles([file])).toMatchObject({ added: [], repeats: 0, replacing: [before.id] });
    expect(v.session.isReading(before.id)).toBe(true);
    // The clip can be heard until the file is there.
    expect(v.sources()).toEqual(CLIPS);
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: file', 'Freed From Desire: apple']);
    expect(v.named('Glue')).toMatchObject({ id: before.id, audio: { id: fileId(file) }, key: heard });
    expect(v.session.reading()).toBe(0);
    expect(v.session.store.undoLabel).toBe('Used your own file for “Glue”');
    v.session.store.undo();
    await v.settled();
    expect(v.sources()).toEqual(CLIPS);
    expect(v.named('Glue')).toMatchObject({ id: before.id, audio: before.audio, key: am });
  });

  it('is undone together with the others of the same drop, under a label that counts them', async () => {
    const v = await visit();
    const files = [mp3('FISHER - Losing It.mp3'), mp3('Bicep - Glue.flac'), mp3('Gala - Freed From Desire.wav')];
    await v.session.bringFiles(files);
    await v.arrive(files);
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: file', 'Freed From Desire: file']);
    expect(v.session.store.undoLabel).toBe('Used your own files for 3 songs');
    v.session.store.undo();
    expect(v.sources()).toEqual(CLIPS);
    expect(v.session.store.undoLabel).toBe('Added 3 songs');
  });

  it('comes in as a song of its own when it only may belong to one, and goes over to it when someone says so', async () => {
    const v = await visit();
    const file = mp3('Gala - Freed From Desire (Mochakk Edit).mp3', { key: '6A' });
    const report = await v.session.bringFiles([file]);
    const row = v.songs()[3].id;
    expect(report).toMatchObject({ added: [row], replacing: [] });
    await v.arrive([file]);
    const doubts = v.session.doubtful();
    expect(doubts).toEqual([{ fileName: file.name, row, song: v.named('Freed From Desire').id }]);
    expect(v.sources()).toEqual([...CLIPS, 'Freed From Desire (Mochakk Edit): file']);
    v.session.settleDoubts([doubts[0]], true);
    expect(v.session.doubtful()).toEqual([]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: apple', 'Freed From Desire: file']);
    expect(v.named('Freed From Desire').asked.key).toEqual(gm);
    await v.settled();
    // One step takes back both: the file for the song, and the row that went.
    expect(v.session.store.undo()).toBe('Used your own file for “Freed From Desire”');
    expect(v.sources()).toEqual([...CLIPS, 'Freed From Desire (Mochakk Edit): file']);
  });

  it('goes over in one step as well when that is said while it is still being read', async () => {
    const v = await visit();
    const file = mp3('Gala - Freed From Desire (Mochakk Edit).mp3');
    await v.session.bringFiles([file]);
    v.session.settleDoubts(v.session.doubtful(), true);
    expect(v.sources()).toEqual(CLIPS);
    expect(v.session.isReading(v.named('Freed From Desire').id)).toBe(true);
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: apple', 'Freed From Desire: file']);
    v.session.store.undo();
    expect(v.sources()).toEqual([...CLIPS, 'Freed From Desire (Mochakk Edit): file']);
  });

  it('finds its song under a name that somebody has saved it under', async () => {
    const v = await visit();
    const files = [mp3('fisher_-_losing_it_final2.mp3'), mp3('10 Bicep - Glue.mp3'), mp3('gala - freed from desire v3 320kbps.mp3')];
    expect(await v.session.bringFiles(files)).toMatchObject({ added: [], replacing: [v.named('Losing It').id, v.named('Glue').id, v.named('Freed From Desire').id] });
  });

  it('is not taken for the song of somebody who is called nearly the same', async () => {
    const v = await visit();
    // Robin S and Robin Schulz both have a "Show Me Love". Here it is one letter more, or a name that goes on differently.
    const files = [mp3('Gal Costa - Freed From Desire.mp3'), mp3('Galantis - Freed From Desire.mp3')];
    expect(await v.session.bringFiles(files)).toMatchObject({ replacing: [] });
    expect(v.songs()).toHaveLength(5);
  });

  it('is known by its title where only one song is called that, but not by a single word', async () => {
    const v = await visit();
    const files = [mp3('Freed From Desire.mp3'), mp3('02 Losing It.mp3'), mp3('Glue.mp3')];
    expect(await v.session.bringFiles(files)).toMatchObject({ replacing: [v.named('Freed From Desire').id, v.named('Losing It').id] });
    expect(v.session.doubtful().map((d) => [d.fileName, d.song])).toEqual([['Glue.mp3', v.named('Glue').id]]);
  });

  it('is asked about once for all when many are named a little differently', async () => {
    const v = await visit();
    const files = [mp3('FISHER - Losing It (Mochakk Edit).mp3'), mp3('10 Glue.mp3'), mp3('Gala - Freed From Desire (Mochakk Edit).mp3')];
    await v.session.bringFiles(files);
    expect(v.session.doubtful().map((d) => d.song)).toEqual([v.named('Losing It').id, v.named('Glue').id, v.named('Freed From Desire').id]);
    // Two have been read by the time the answer comes, and one has not.
    await v.arrive(files.slice(0, 2));
    v.session.settleDoubts(v.session.doubtful(), true);
    expect(v.session.doubtful()).toEqual([]);
    expect(v.songs()).toHaveLength(3);
    await v.arrive(files.slice(2));
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: file', 'Freed From Desire: file']);
    while (v.session.store.undoLabel?.startsWith('Used')) v.session.store.undo();
    expect(v.sources()).toEqual([...CLIPS, 'Losing It (Mochakk Edit): file', '10 Glue: file', 'Freed From Desire (Mochakk Edit): file']);
  });

  it('stays a song of its own when it is another one after all', async () => {
    const v = await visit();
    // As long as the song, too. The page would take it for the same if nobody had been asked.
    const file = mp3('Galla - Free From Desires.mp3');
    await v.session.bringFiles([file]);
    await v.arrive([file]);
    expect(v.sources()).toEqual([...CLIPS, 'Free From Desires: file']);
    v.session.settleDoubts(v.session.doubtful(), false);
    await v.another();
    expect(v.session.doubtful()).toEqual([]);
    expect(v.sources()).toEqual([...CLIPS, 'Free From Desires: file']);
  });

  it('is used for the song it was given to on purpose, whatever its name', async () => {
    const v = await visit();
    const file = mp3('Audio 04 final (2).mp3', { title: 'Something Else', artist: 'Someone' });
    const { id } = v.named('Glue');
    expect(await v.session.bringFiles([file], id)).toMatchObject({ added: [], replacing: [id] });
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: file', 'Freed From Desire: apple']);
    expect(v.named('Glue')).toMatchObject({ id, artist: 'Bicep', audio: { id: fileId(file) } });
    v.session.store.undo();
    expect(v.sources()).toEqual(CLIPS);
  });

  it('leaves the clip in place when it cannot be read, and is reported', async () => {
    const v = await visit();
    const [known, fresh] = [mp3('Bicep - Glue.m4a'), mp3('Overmono - So U Kno.m4a')];
    const before = v.songs();
    await v.session.bringFiles([known, fresh]);
    expect(v.songs()).toHaveLength(4);
    v.fail(known, 'is Apple Lossless, which this browser cannot play. A FLAC, WAV or MP3 copy will work');
    v.fail(fresh, 'could not be read as audio');
    expect(v.songs()).toEqual(before);
    expect(v.session.reading()).toBe(0);
    expect(v.session.fileTroubles()).toEqual([
      '“Bicep - Glue.m4a” is Apple Lossless, which this browser cannot play. A FLAC, WAV or MP3 copy will work.',
      '“Overmono - So U Kno.m4a” could not be read as audio.',
    ]);
  });

  it.each([
    ['no-room', 'This browser has no room left to keep all of your files. Those it could not keep play until you close the page. Add them again next time.'],
    ['refused', 'This browser does not let this page keep your files. They play until you close the page. Add them again next time.'],
  ] as const)('plays as well when this browser does not keep it (%s), which is said once', async (onlyNow, words) => {
    const v = await visit('Bicep - Glue');
    const files = [mp3('Bicep - Glue.wav'), mp3('FISHER - Losing It.wav')];
    await v.session.bringFiles(files);
    await v.arrive(files, { onlyNow });
    expect(v.sources()).toEqual(['Glue: file', 'Losing It: file']);
    expect(v.songs().map((s) => v.session.finder.phase(s.id))).toEqual(['ready', 'ready']);
    expect(v.session.fileTroubles()).toEqual([words]);
  });

  it('leaves nothing behind when it cannot be read, although another set has been opened meanwhile', async () => {
    const v = await visit();
    const { current } = v.session.store.get();
    const file = mp3('Overmono - So U Kno.mp3');
    await v.session.bringFiles([file, file]);
    v.session.store.act('Began another set', (ws) => createSet(ws, 'Another'));
    for (let twice = 0; twice < 2; twice++) v.fail(file, 'could not be read as audio');
    v.session.store.act('Went back', (ws) => openSet(ws, current));
    expect(v.sources()).toEqual(CLIPS);
    expect(v.session.fileTroubles()).toEqual(['“Overmono - So U Kno.mp3” could not be read as audio.']);
    // Nor does it come back with a step from the time when nobody knew that yet.
    v.session.store.undo();
    expect(v.session.store.undo()).toBe('Began another set');
    expect(v.sources()).toEqual(CLIPS);
  });

  it('comes in although a list beside it cannot be read, or is something else by its name only', async () => {
    const v = await visit();
    const away = Object.assign(new File([], 'Friday.txt'), { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('It is in the cloud, and there is no connection.')) }) });
    const sheet = new File([new Uint8Array([80, 75, 3, 4, 20, 0, 6, 0]), 'Bicep - Apricots\nBicep - Atlas\n'], 'Saturday.csv');
    const report = await v.session.bringFiles([away, sheet, mp3('Overmono - So U Kno.mp3')]);
    expect(report).toMatchObject({ added: [v.named('So U Kno').id], other: ['Friday.txt', 'Saturday.csv'] });
    expect(v.songs()).toHaveLength(4);
  });

  it('is left out when another file of the same song came in with it', async () => {
    const v = await visit();
    const files = [mp3('Overmono - So U Kno.mp3'), mp3('Overmono - So U Kno.wav')];
    expect(await v.session.bringFiles(files)).toMatchObject({ added: [v.named('So U Kno').id], repeats: 1 });
    await v.arrive(files);
    expect(v.named('So U Kno').audio).toEqual({ kind: 'file', id: fileId(files[0]) });
    expect(v.session.store.undoLabel).toBe('Added 2 songs');
  });

  it('is asked about once, and only while the set that is open has both songs', async () => {
    const v = await visit();
    const file = mp3('Gala - Freed From Desire (Mochakk Edit).mp3');
    const drop = async () => {
      await v.session.bringFiles([file]);
      await v.arrive([file]);
      return v.session.doubtful().map((d) => d.fileName);
    };
    expect(await drop()).toEqual([file.name]);
    v.session.store.undo();
    expect(v.session.doubtful()).toEqual([]);
    expect(await drop()).toEqual([file.name]);
    const { current } = v.session.store.get();
    v.session.store.act('Began another set', (ws) => createSet(ws, 'Another'));
    expect(v.session.doubtful()).toEqual([]);
    v.session.store.act('Went back', (ws) => openSet(ws, current));
    expect(v.session.doubtful()).toHaveLength(1);
  });

  it('is taken back only after what was done while it was being read', async () => {
    const v = await visit();
    const { store } = v.session;
    const files = [mp3('FISHER - Losing It.mp3'), mp3('Bicep - Glue.mp3'), mp3('Gala - Freed From Desire.mp3')];
    await v.session.bringFiles(files);
    await v.arrive(files.slice(0, 1));
    store.act('Moved Losing It to 3', (ws) => placeSong(ws, v.named('Losing It').id, 2));
    await v.arrive(files.slice(1));
    expect([store.undo(), store.undoLabel]).toEqual(['Moved Losing It to 3', 'Used your own files for 3 songs']);
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: file', 'Freed From Desire: file']);
    store.undo();
    expect(v.sources()).toEqual(CLIPS);
    expect([store.redo(), store.redo()]).toEqual(['Used your own files for 3 songs', 'Moved Losing It to 3']);
    expect(v.sources()).toEqual(['Glue: file', 'Freed From Desire: file', 'Losing It: file']);
  });

  it('leaves Undo to what somebody has just done, also when it is the first of its drop', async () => {
    const v = await visit();
    const { store } = v.session;
    const files = [mp3('FISHER - Losing It.mp3'), mp3('Bicep - Glue.mp3')];
    await v.session.bringFiles(files);
    const [a, b] = v.songs();
    store.act('Does not work', (ws) => notePair(ws, a.id, b.id, { verdict: 'no' }));
    await v.arrive(files.slice(0, 1));
    expect(store.undo()).toBe('Does not work');
    // Taken back, it can be done again, whatever has been read meanwhile.
    await v.arrive(files.slice(1));
    expect([store.redoLabel, store.undoLabel, Object.values(store.get().pairs).some((p) => p.verdict)]).toEqual(['Does not work', 'Used your own files for 2 songs', false]);
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: file', 'Freed From Desire: apple']);
    store.redo();
    expect(Object.values(store.get().pairs).filter((p) => p.verdict)).toHaveLength(1);
    // None of them counts as taken back by hand.
    await v.another();
    expect(v.songs().filter((s) => s.byHand)).toEqual([]);
  });

  it('leaves Undo also to what was taken back and done again meanwhile', async () => {
    const v = await visit();
    const { store } = v.session;
    const [a, b] = v.songs();
    store.act('Works', (ws) => notePair(ws, a.id, b.id, { verdict: 'works' }));
    const file = mp3('Gala - Freed From Desire.mp3');
    await v.session.bringFiles([file]);
    store.undo();
    store.redo();
    await v.arrive([file]);
    expect([store.undo(), store.undo()]).toEqual(['Works', 'Used your own file for “Freed From Desire”']);
    expect(v.sources()).toEqual(CLIPS);
    expect([store.redo(), store.redo(), store.redo()]).toEqual(['Used your own file for “Freed From Desire”', 'Works', null]);
  });

  it('is taken back before the files that were dropped earlier, whichever comes in first', async () => {
    for (const first of [0, 1]) {
      const v = await visit();
      const { store } = v.session;
      const files = [mp3('FISHER - Losing It.mp3'), mp3('Bicep - Glue.mp3')];
      for (const file of files) await v.session.bringFiles([file]);
      store.act('Moved Losing It to 3', (ws) => placeSong(ws, v.named('Losing It').id, 2));
      await v.arrive([files[first]]);
      await v.arrive([files[1 - first]]);
      expect([store.undo(), store.undo(), store.undo()], `${first}`).toEqual(['Moved Losing It to 3', 'Used your own file for “Glue”', 'Used your own file for “Losing It”']);
      expect(v.sources()).toEqual(CLIPS);
    }
  });

  it('is taken back first where the song was changed by hand while it was being read', async () => {
    const v = await visit();
    const { store } = v.session;
    const file = mp3('Bicep - Glue.mp3');
    await v.session.bringFiles([file]);
    const { id, audio } = v.named('Glue');
    v.session.finder.choose(id, SHOP[1], 'Changed the recording');
    await v.arrive([file]);
    expect(store.undo()).toBe('Used your own file for “Glue”');
    expect(v.songs().find((s) => s.id === id)?.audio).toEqual({ kind: 'apple', id: SHOP[1].id, country: 'us' });
    expect(store.undo()).toBe('Changed the recording');
    expect(v.songs().find((s) => s.id === id)?.audio).toEqual(audio);
  });


  it('does not stand in the way of Redo when its song was undone before it had been read', async () => {
    const v = await visit('Bicep - Glue');
    v.session.bringText('FISHER - Losing It');
    await v.settled();
    const file = mp3('FISHER - Losing It.mp3');
    await v.session.bringFiles([file]);
    v.session.store.undo();
    await v.arrive([file]);
    expect(v.session.store.redo()).toBe('Added 1 song');
    expect(v.sources()).toEqual(['Glue: apple', 'Losing It: file']);
  });

  it('can be undone whichever the page hears of first, the file or the longer library', async () => {
    for (const heardFirst of [true, false]) {
      const v = await visit();
      const file = mp3('Bicep - Glue.mp3');
      await v.session.bringFiles([file]);
      await v.arrive([file], { heardFirst });
      expect(v.session.store.undo()).toBe('Used your own file for “Glue”');
      expect(v.sources()).toEqual(CLIPS);
    }
  });

  it('is not given to the song again by itself once it was taken back', async () => {
    const v = await visit();
    const file = mp3('Bicep - Glue.mp3');
    await v.session.bringFiles([file]);
    await v.arrive([file]);
    v.session.store.undo();
    await v.another();
    expect(v.sources()).toEqual(CLIPS);
    v.session.store.redo();
    expect(v.named('Glue').audio?.kind).toBe('file');
    v.session.store.undo();
    // Dropping it once more is another matter.
    await v.session.bringFiles([file]);
    await v.arrive([file]);
    expect(v.named('Glue').audio?.kind).toBe('file');
  });

  it('changes nothing when it is in the set already', async () => {
    const v = await visit();
    const files = [mp3('Bicep - Glue.mp3'), mp3('Overmono - So U Kno.mp3')];
    await v.session.bringFiles(files);
    // Dropped again before it has been read, and afterwards.
    expect(await v.session.bringFiles(files)).toMatchObject({ added: [], repeats: 2, replacing: [] });
    await v.arrive(files);
    await v.measured('So U Kno');
    v.session.finder.fix(v.named('So U Kno').id, { shift: 1 });
    const [before, label] = [v.songs(), v.session.store.undoLabel];
    expect(await v.session.bringFiles(files)).toMatchObject({ added: [], repeats: 2, replacing: [] });
    await v.arrive(files);
    expect(v.songs()).toEqual(before);
    expect(v.session.store.undoLabel).toBe(label);
  });
});

describe('a file dropped while there is another set', () => {
  it('is there for a song of the set that is opened before it has been read', async () => {
    const v = await visit('FISHER - Losing It');
    const file = mp3('Bicep - Glue (Original Mix).mp3');
    await v.session.bringFiles([file]);
    v.session.store.act('Began another set', (ws) => createSet(ws));
    v.session.bringText('Bicep - Glue');
    await v.settled();
    expect(v.sources()).toEqual(['Glue: apple']);
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Glue: file']);
  });

  it('is used for a song that comes along from the other set, even where its clip was chosen by hand', async () => {
    const v = await visit();
    const { id } = v.named('Glue');
    v.session.finder.choose(id, SHOP[1], 'Chose another recording');
    v.session.store.act('Began another set', (ws) => createSet(ws, 'Another'));
    const file = mp3('Bicep - Glue.mp3');
    expect(await v.session.bringFiles([file])).toMatchObject({ added: [id], repeats: 0 });
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Glue: file']);
    v.session.store.undo();
    expect(v.sources()).toEqual(CLIPS.slice(1, 2));
  });

  it('comes along from the other set, and can be played there at once', async () => {
    const file = mp3('Bicep - Glue.mp3');
    const own = track(fileId(file), { title: 'Glue', artist: 'Bicep' });
    const v = await visit('FISHER - Losing It', [own]);
    v.session.store.act('Added', (ws) => addSongs(ws, [fromTrack(own)]).ws);
    const { id } = v.named('Glue');
    v.session.store.act('Began another set', (ws) => createSet(ws));
    expect(await v.session.bringFiles([file])).toMatchObject({ added: [id], repeats: 0 });
    await v.arrive([file]);
    expect(v.sources()).toEqual(['Glue: file']);
  });
});

describe('what a file says about itself', () => {
  it('names it, where a shop has left the artist out of the name of the file', async () => {
    const v = await visit();
    const { id } = v.named('Losing It');
    const known = mp3('15235483_Losing_It_(Original_Mix).mp3', { title: 'Losing It (Original Mix)', artist: 'FISHER (OZ)' });
    const fresh = mp3('16110021_So_U_Kno_(Original_Mix).mp3', { title: 'So U Kno (Original Mix)', artist: 'Overmono' });
    expect(await v.session.bringFiles([known, fresh])).toMatchObject({ replacing: [id] });
    expect(v.session.doubtful()).toEqual([]);
    await v.arrive([known, fresh]);
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: apple', 'Freed From Desire: apple', 'So U Kno (Original Mix): file']);
    expect(v.songs()[3].artist).toBe('Overmono');
  });

  it('keeps it from being taken for a song of the same name by somebody else', async () => {
    const v = await visit();
    const file = mp3('Losing It.mp3', { title: 'Losing It', artist: 'Anna Clendening' });
    expect(await v.session.bringFiles([file])).toMatchObject({ replacing: [] });
    await v.arrive([file]);
    expect(v.session.doubtful()).toEqual([]);
    expect(v.sources()).toEqual([...CLIPS, 'Losing It: file']);
  });

  it('does not hide a song that the name of the file gives away', async () => {
    const v = await visit();
    const file = mp3('Bicep - Glue.mp3', { title: 'Bicep | GLUE Official Video HD', artist: 'Feel My Channel' });
    expect(await v.session.bringFiles([file])).toMatchObject({ replacing: [v.named('Glue').id] });
  });

  it('does not lose a version that calls itself the same as another', async () => {
    const v = await visit();
    const files = ['Overmono - So U Kno.mp3', 'Overmono - So U Kno (Extended Mix).mp3'].map((name) => mp3(name, { title: 'So U Kno', artist: 'Overmono' }));
    expect((await v.session.bringFiles(files)).added).toHaveLength(2);
    expect(v.songs().slice(3).map((s) => s.title)).toEqual(['So U Kno', 'So U Kno (Extended Mix)']);
  });

  it('is what it is called, even when it is there twice and has no name to speak of', async () => {
    const v = await visit();
    const file = mp3('01.mp3', { title: 'So U Kno', artist: 'Overmono' });
    expect(await v.session.bringFiles([file, file])).toMatchObject({ added: [v.named('So U Kno').id], repeats: 1 });
  });

  it('settles the key, over what is heard in the sound', async () => {
    const v = await visit();
    const files = [mp3('Bicep - Glue.mp3', { bpm: '130', key: '6A' }), mp3('Overmono - So U Kno.mp3', { bpm: '131.00', key: 'Gm' })];
    await v.session.bringFiles(files);
    // It can be seen, and sorted by, before the sound has been read.
    expect(v.named('So U Kno')).toMatchObject({ bpm: 131, key: gm, numbers: 'published' });
    await v.arrive(files);
    for (const title of ['Glue', 'So U Kno']) {
      expect((await v.measured(title)).key).toMatchObject(gm);
      expect(v.named(title)).toMatchObject({ numbers: 'measured', key: gm, keyTrust: 1, asked: { key: gm } });
    }
    expect(v.named('Glue').asked).toMatchObject({ title: 'Glue', artist: 'Bicep', bpm: 130 });
    v.session.store.undo();
    expect([v.named('Glue').key, v.named('Glue').asked.key, v.named('Glue').asked.bpm]).toEqual([am, undefined, undefined]);
  });

  it('does not overrule the list that a person brought along', async () => {
    const v = await visit('FISHER - Losing It (8A)\nBicep - Glue');
    const file = mp3('FISHER - Losing It.mp3', { bpm: '126', key: '6A' });
    await v.session.bringFiles([file]);
    await v.arrive([file]);
    expect(v.named('Losing It').asked).toMatchObject({ key: am, bpm: 126 });
    expect((await v.measured('Losing It')).key).toMatchObject(am);
  });

  it('goes with it when another file takes its place', async () => {
    const v = await visit();
    const { id } = v.named('Glue');
    const asked = [];
    for (const file of [mp3('wrong.mp3', { bpm: '140', key: '9A' }), mp3('right.mp3', { bpm: '130', key: 'Gm' }), mp3('plain.mp3')]) {
      await v.session.bringFiles([file], id);
      await v.arrive([file]);
      asked.push([v.named('Glue').asked.bpm, v.named('Glue').asked.key]);
    }
    expect(asked).toEqual([[140, em], [130, gm], [undefined, undefined]]);
  });

  it('goes when the song is played from a clip again', async () => {
    const v = await visit('FISHER - Losing It (8A)\nBicep - Glue');
    const files = [mp3('FISHER - Losing It.mp3', { bpm: '126', key: '6A' }), mp3('Bicep - Glue.mp3', { bpm: '130', key: '6A' })];
    await v.session.bringFiles(files);
    await v.arrive(files);
    const [listed, plain] = [v.named('Losing It').id, v.named('Glue').id];
    expect(v.songs().map((s) => s.asked.key)).toEqual([am, gm]);
    v.session.finder.detach(listed, 'Went back to the clip');
    v.session.finder.detach(plain, 'Went back to the clip');
    await v.settled();
    expect(v.songs().map((s) => [s.audio?.kind, s.asked.key, s.asked.bpm])).toEqual([['apple', am, undefined], ['apple', undefined, undefined]]);
    expect((await v.measured('Glue')).key).toMatchObject(am);
    v.session.store.undo();
    expect(v.named('Glue')).toMatchObject({ audio: { kind: 'file' }, asked: { key: gm, bpm: 130 } });
    v.session.finder.choose(plain, SHOP[1], 'Chose another recording');
    expect(v.named('Glue').asked.key).toBeUndefined();
  });

  it('is not waited for when a drive takes too long', async () => {
    const v = await visit();
    vi.useFakeTimers();
    const slice = vi.fn(() => ({ arrayBuffer: () => new Promise(() => undefined) }));
    const files = Array.from({ length: 30 }, (_, i) => Object.assign(mp3(`Bicep - Song ${i}.mp3`), { slice }));
    const report = v.session.bringFiles(files);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await report).added).toHaveLength(30);
    expect(v.songs()[3]).toMatchObject({ title: 'Song 0', artist: 'Bicep' });
    // Nor is such a drive asked for everything at once.
    expect(slice).toHaveBeenCalledTimes(8);
  });
});

describe('the saved library', () => {
  const glue = fromTrack(track('another', { title: 'Glue', artist: 'Bicep' }));

  it('is waited for by the first songs of a set, which are asked for a moment before it is there', async () => {
    const v = await visit('', [track('another')], { libraryLate: true });
    v.session.store.learn((ws) => addSongs(ws, [glue]).ws);
    const { id } = v.named('Glue');
    v.session.finder.prefer([id]);
    await new Promise((resolve) => setTimeout(resolve));
    v.hear();
    await vi.waitFor(() => expect(v.session.finder.ready(id)).not.toBeNull());
    expect(v.named('Glue').problem).toBeUndefined();
  });

  it('plays a song from its clip while its file is missed, and from the file again when that is back', async () => {
    const v = await visit('');
    v.session.store.learn((ws) => addSongs(ws, [glue]).ws);
    v.session.finder.prefer([v.named('Glue').id]);
    await vi.waitFor(() => expect(v.sources()).toEqual(['Glue: apple']));
    await v.settled();
    expect(v.named('Glue')).toMatchObject({ file: 'another', problem: undefined });
    await v.another();
    expect(v.sources()).toEqual(['Glue: file']);
    expect(v.named('Glue').file).toBeUndefined();
  });

  it('measures a track again that an older version has saved', async () => {
    const old = track('old', { title: 'Glue', artist: 'Bicep', v: FEATURE_VERSION - 1, options: { downbeatShift: 1 }, tags: { bpm: 128 } });
    decodeFile.mockResolvedValue({ numberOfChannels: 1, length: 1, sampleRate: 44100, getChannelData: () => new Float32Array(1) });
    const newer = { features: { ...features }, waveform: { n: 3 } as ReadySong['waveform'], sampleRate: 44100 };
    const measure = vi.spyOn(analysisClient, 'file').mockResolvedValue(newer);
    const v = await visit(LIST, [old]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: file', 'Freed From Desire: apple']);
    // What was put right about the old bar lines may not fit the new ones.
    expect((await v.measured('Glue')).options).toMatchObject({ tempoMultiplier: 1, downbeatShift: 0, bpmHint: 128 });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(v.saveReanalysed).toHaveBeenCalledWith('old', newer.features, newer.waveform);
  });

  it('opens a track from before files were asked about themselves as it was', async () => {
    const v = await visit(LIST, [track('before', { title: 'Glue', artist: 'Bicep', options: { downbeatShift: 1 }, tags: undefined })]);
    expect((await v.measured('Glue')).options).toMatchObject({ tempoMultiplier: 1, downbeatShift: 1 });
    expect(v.named('Glue').asked.key).toBeUndefined();
    expect(v.saveReanalysed).not.toHaveBeenCalled();
  });

  it('passes on what a file says to a song that has found it by itself', async () => {
    const v = await visit(LIST, [track('own', { title: 'Glue', artist: 'Bicep', key: gm, tags: { bpm: 130, key: gm } })]);
    expect((await v.measured('Glue')).key).toMatchObject(gm);
    expect(v.named('Glue')).toMatchObject({ audio: { id: 'own' }, key: gm, keyTrust: 1, asked: { bpm: 130, key: gm } });
  });
});

describe('a copy of all sets', () => {
  const copyOf = ({ session }: { session: Session }, ws = session.store.get()): File => {
    const { name, text } = saveCopy(ws);
    return new File([text], name, { type: 'application/json' });
  };

  it('opens its sets beside those that are here, and Undo closes them again', async () => {
    const [before, v] = [await visit('Bicep - Glue'), await visit('FISHER - Losing It')];
    before.session.store.act('Renamed the set', (ws) => renameSet(ws, 'Friday'));
    const stop = vi.spyOn(v.session.player, 'stop');
    const file = copyOf(before);
    expect(await v.session.bringFiles([file])).toMatchObject({ added: [], repeats: 0, opened: { sets: 1, songs: 1 }, other: [] });
    expect(currentSet(v.session.store.get()).name).toBe('Friday');
    expect(v.sources()).toEqual(['Glue: apple']);
    expect(stop).toHaveBeenCalledTimes(1);
    await v.settled();
    // The same copy once more has nothing new in it, and disturbs nobody.
    expect(await v.session.bringFiles([file])).toMatchObject({ opened: { sets: 0, songs: 0 }, other: [] });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(v.session.store.undo()).toBe('Opened a copy');
    expect(v.sources()).toEqual(['Losing It: apple']);
    expect(v.session.store.get().sets).toHaveLength(1);
  });

  it.each(['together with it', 'later on', 'after they have been missed'])('gives its songs their files again when those are dropped %s', async (when) => {
    const before = await visit();
    // One of them was given to its song on purpose, and nothing in it says which song it is.
    const files = [mp3('FISHER - Losing It.mp3', { key: '6A' }), mp3('Audio 04 final (2).mp3')];
    await before.session.bringFiles([files[0]]);
    await before.session.bringFiles([files[1]], before.named('Glue').id);
    await before.arrive(files);
    // On another computer, where the page has never been.
    const v = await visit('');
    const report = await v.session.bringFiles(when === 'together with it' ? [...files, copyOf(before)] : [copyOf(before)]);
    expect(report).toMatchObject({ added: [], opened: { sets: 1, songs: 3 } });
    if (when === 'after they have been missed') {
      // They play from their clips meanwhile.
      expect(report.opened?.missing).toBe(2);
      v.session.finder.prefer([v.named('Losing It').id, v.named('Glue').id]);
      await v.settled();
      expect(v.sources()).toEqual(CLIPS);
    }
    const { replacing } = when === 'together with it' ? report : await v.session.bringFiles(files);
    expect(replacing).toEqual([v.named('Losing It').id, v.named('Glue').id]);
    await v.arrive(files);
    expect(v.sources()).toEqual(['Losing It: file', 'Glue: file', 'Freed From Desire: apple']);
    expect(v.songs().map((s) => s.problem)).toEqual([undefined, undefined, undefined]);
    expect((await v.measured('Losing It')).key).toMatchObject(gm);
    expect((await v.measured('Glue')).key).toMatchObject(heard);
    // The songs were to play from these files before, so there is nothing to take back.
    expect(v.session.store.undoLabel).toBe('Opened a copy');
  });

  it('plays a song from its clip when its file cannot be read here', async () => {
    const before = await visit();
    const file = mp3('Bicep - Glue.m4a');
    await before.session.bringFiles([file]);
    await before.arrive([file]);
    const v = await visit('');
    await v.session.bringFiles([copyOf(before)]);
    await v.session.bringFiles([file]);
    v.fail(file, 'is Apple Lossless, which this browser cannot play. A FLAC, WAV or MP3 copy will work');
    expect(v.sources()).toEqual(CLIPS);
    expect(v.session.fileTroubles()).toHaveLength(1);
  });

  it('has its songs played from files that are here already', async () => {
    const v = await visit('', [track('t', { title: 'Glue', artist: 'Bicep' })]);
    await v.session.bringFiles([copyOf(await visit())]);
    expect(v.sources()).toEqual(['Losing It: apple', 'Glue: file', 'Freed From Desire: apple']);
    await v.settled();
  });

  it('helps out with a song that was looked for here in vain', async () => {
    const v = await visit('');
    v.session.bringText('Overmono - So U Kno');
    const { id } = v.named('So U Kno');
    await vi.waitFor(() => expect(v.session.finder.phase(id)).toBe('stuck'));
    const found = patchSong(v.session.store.get(), id, { audio: { kind: 'apple', id: '2', country: 'us' }, problem: undefined });
    v.session.finder.know(SHOP);
    expect(await v.session.bringFiles([copyOf(v, found)])).toMatchObject({ opened: { sets: 0, songs: 0 } });
    await v.settled();
    expect(v.sources()).toEqual(['So U Kno: apple']);
  });

  it('is not seen in any other JSON file, and that one is named', async () => {
    const v = await visit();
    expect(await v.session.bringFiles([new File(['{"name":"something else"}'], 'package.json')])).toMatchObject({ added: [], opened: null, other: ['package.json'] });
    expect(v.sources()).toEqual(CLIPS);
    expect(v.session.store.undoLabel).toBe('Added 3 songs');
  });
});
