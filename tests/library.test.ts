import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { FEATURE_VERSION, MemoryLibrary, fileId, linkId, looksLikeAudio, nameFromFile, openLibrary, summarise, type LibraryStore, type LibraryTrack } from '../src/lib/library';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { catalogFromLibrary, recommend } from '../src/lib/recommend';
import { demoFeatures } from './helpers';
import { buildWaveform } from '../src/lib/dsp/features';

function track(id: string, over: Partial<LibraryTrack> = {}): LibraryTrack {
  return {
    id,
    kind: 'audio',
    title: `Track ${id}`,
    artist: '',
    addedAt: 1000,
    bpm: 124,
    key: { pc: 9, mode: 'minor' },
    energy: 7,
    duration: 180,
    bars: 96,
    options: {},
    hasAudio: false,
    v: FEATURE_VERSION,
    ...over,
  };
}

describe('library helpers', () => {
  it('gives the same file the same id and different files different ids', () => {
    const f = { name: 'Artist - Song.mp3', size: 8_000_000, lastModified: 1700000000000 };
    expect(fileId(f)).toBe(fileId({ ...f }));
    expect(fileId(f)).not.toBe(fileId({ ...f, size: 8_000_001 }));
    expect(fileId(f)).not.toBe(fileId({ ...f, name: 'Artist - Song (1).mp3' }));
    expect(linkId({ title: 'A', artist: 'B', url: 'https://x/1' })).not.toBe(linkId({ title: 'A', artist: 'B', url: 'https://x/2' }));
    expect(linkId({ title: 'Song', artist: 'Band' })).toBe(linkId({ title: 'SONG', artist: 'band' }));
  });

  it('reads artist and title from file names', () => {
    expect(nameFromFile('03 - Daft Punk - Get Lucky.mp3')).toEqual({ artist: 'Daft Punk', title: 'Get Lucky' });
    expect(nameFromFile('Dua_Lipa_-_Levitating.flac')).toEqual({ artist: 'Dua Lipa', title: 'Levitating' });
    expect(nameFromFile('untitled mix.wav')).toEqual({ artist: '', title: 'untitled mix' });
    expect(nameFromFile('12. Intro.m4a')).toEqual({ artist: '', title: 'Intro' });
  });

  it('tells audio files from the rest of a folder', () => {
    expect(looksLikeAudio({ name: 'a.mp3', type: '' })).toBe(true);
    expect(looksLikeAudio({ name: 'a.FLAC', type: '' })).toBe(true);
    expect(looksLikeAudio({ name: 'noext', type: 'audio/mpeg' })).toBe(true);
    expect(looksLikeAudio({ name: 'cover.jpg', type: 'image/jpeg' })).toBe(false);
    expect(looksLikeAudio({ name: 'set.cue', type: '' })).toBe(false);
  });
});

function storeSuite(name: string, open: () => Promise<LibraryStore>, persistent: boolean) {
  describe(name, () => {
    it('saves, lists, patches and removes tracks', async () => {
      const s = await open();
      expect(s.persistent).toBe(persistent);
      expect(await s.list()).toEqual([]);

      await s.put(track('one', { addedAt: 1 }));
      await s.put(track('two', { addedAt: 2, kind: 'link', title: 'Linked', bpm: 100 }));
      expect((await s.list()).map((t) => t.id)).toEqual(['two', 'one']);
      expect((await s.get('one'))?.title).toBe('Track one');
      expect(await s.get('missing')).toBeNull();

      const patched = await s.patch('one', { bpm: 62, options: { tempoMultiplier: 0.5 } });
      expect(patched?.bpm).toBe(62);
      expect((await s.get('one'))?.options).toEqual({ tempoMultiplier: 0.5 });
      expect(await s.patch('missing', { bpm: 1 })).toBeNull();

      await s.remove('one');
      expect((await s.list()).map((t) => t.id)).toEqual(['two']);
      await s.clear();
      expect(await s.list()).toEqual([]);
    });

    it('keeps the analysis and the audio file with a track', async () => {
      const s = await open();
      const features = demoFeatures('slow-lantern');
      const waveform = buildWaveform(features, 400);
      const analysis = analyzeFeatures(features);
      const audio = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });

      const saved = await s.put(track('full', { ...summarise(analysis), hasAudio: false }), { features, waveform }, audio);
      expect(saved.hasAudio).toBe(true);
      expect((await s.get('full'))?.hasAudio).toBe(true);

      const payload = await s.payload('full');
      expect(payload).not.toBeNull();
      // The saved features give the same analysis as the originals.
      const again = analyzeFeatures(payload!.features);
      expect(again.bpm).toBeCloseTo(analysis.bpm, 6);
      expect(again.key).toEqual(analysis.key);
      expect(Array.from(again.barTimes)).toEqual(Array.from(analysis.barTimes));
      expect(again.sections).toEqual(analysis.sections);
      expect(payload!.waveform.n).toBe(400);
      expect(Array.from(payload!.waveform.low)).toEqual(Array.from(waveform.low));

      const blob = await s.audio('full');
      expect(blob).not.toBeNull();
      expect(blob!.size).toBe(4);

      // Saving the summary again without the file must not lose the "has audio" flag.
      const resaved = await s.put({ ...saved, bpm: 46 });
      expect(resaved.hasAudio).toBe(true);
      // A record that claims audio it does not have is corrected.
      const liar = await s.put(track('liar', { hasAudio: true }));
      expect(liar.hasAudio).toBe(false);

      await s.remove('full');
      expect(await s.payload('full')).toBeNull();
      expect(await s.audio('full')).toBeNull();
    });
  });
}

storeSuite('library in browser storage', () => openLibrary(new IDBFactory()), true);
storeSuite('library in memory', async () => new MemoryLibrary(), false);

describe('library storage', () => {
  it('survives being closed and opened again', async () => {
    const factory = new IDBFactory();
    const first = await openLibrary(factory);
    await first.put(track('kept', { title: 'Kept', options: { downbeatShift: 2 } }), undefined, new Blob(['abc']));
    const second = await openLibrary(factory);
    const list = await second.list();
    expect(list.map((t) => t.title)).toEqual(['Kept']);
    expect(list[0].options).toEqual({ downbeatShift: 2 });
    expect(list[0].hasAudio).toBe(true);
    expect((await second.audio('kept'))?.size).toBe(3);
  });

  it('falls back to memory when the browser has no storage', async () => {
    const none = await openLibrary(undefined);
    expect(none.persistent).toBe(false);
    const broken = {
      open() {
        throw new Error('denied');
      },
    } as unknown as IDBFactory;
    const fallback = await openLibrary(broken);
    expect(fallback.persistent).toBe(false);
    await fallback.put(track('x'));
    expect((await fallback.list()).length).toBe(1);
  });

  it('ignores damaged records instead of failing to list', async () => {
    const factory = new IDBFactory();
    const s = await openLibrary(factory);
    await s.put(track('good'));
    await s.put({ id: 'bad', kind: 'audio', title: 'No tempo' } as unknown as LibraryTrack);
    expect((await s.list()).map((t) => t.id)).toEqual(['good']);
    expect(await s.get('bad')).toBeNull();
  });

  it('records grid corrections in the summary', () => {
    const features = demoFeatures('redshift');
    const normal = summarise(analyzeFeatures(features));
    const half = summarise(analyzeFeatures(features, { tempoMultiplier: 0.5, downbeatShift: 1 }));
    expect(normal.options).toEqual({});
    expect(half.options).toEqual({ tempoMultiplier: 0.5, downbeatShift: 1 });
    expect(half.bpm).toBeCloseTo(normal.bpm / 2, 0);
  });
});

describe('suggestions from the library', () => {
  const tracks: LibraryTrack[] = [
    track('same-key', { title: 'Same key', bpm: 124, key: { pc: 9, mode: 'minor' } }),
    track('neighbour', { title: 'Neighbour', bpm: 126, key: { pc: 4, mode: 'minor' } }),
    track('clash', { title: 'Clash', bpm: 124, key: { pc: 3, mode: 'minor' } }),
    track('too-fast', { title: 'Too fast', bpm: 150, key: { pc: 9, mode: 'minor' } }),
    track('half', { title: 'Half time', bpm: 62, key: { pc: 9, mode: 'minor' } }),
    track('linked', { title: 'Linked', kind: 'link', bpm: 123, key: { pc: 0, mode: 'major' } }),
  ];
  const seed = { bpm: 124, key: { pc: 9, mode: 'minor' as const }, energy: 7 };

  it('ranks saved tracks by fit and keeps tracks with no artist', () => {
    const catalog = catalogFromLibrary(tracks);
    const out = recommend(catalog, seed, { direction: 'hold', genres: [], keyLock: true, limit: 12 });
    const titles = out.map((r) => r.song.title);
    // More than two artist-less tracks survive (the per-artist cap must not apply to them).
    expect(titles.length).toBe(5);
    expect(titles[0]).toBe('Same key');
    expect(titles).not.toContain('Too fast');
    expect(titles.indexOf('Clash')).toBeGreaterThan(titles.indexOf('Neighbour'));
    // A 62 BPM track is counted in double time against 124.
    expect(out.find((r) => r.song.title === 'Half time')?.metric).toBe('double');
    expect(out.find((r) => r.song.title === 'Linked')?.song.subgenre).toBe('tempo and key only');
    // The id is the position in the list, so a result leads back to its saved track.
    for (const r of out) expect(tracks[r.song.id].title).toBe(r.song.title);
  });

  it('leaves out the track the suggestions are for', () => {
    const catalog = catalogFromLibrary(tracks);
    const out = recommend(catalog, seed, { direction: 'hold', genres: [], keyLock: true, limit: 12, skip: (s) => tracks[s.id].id === 'same-key' });
    expect(out.map((r) => r.song.title)).not.toContain('Same key');
    expect(out.length).toBe(4);
  });
});
