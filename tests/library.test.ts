import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { FEATURE_VERSION, MemoryLibrary, fileId, linkId, looksLikeAudio, measureTrack, nameFromFile, openLibrary, otherNames, summarise, trackName, type LibraryStore, type LibraryTrack } from '../src/lib/library';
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

  it('leaves out of a name what iTunes and DJ programs put in front of it', () => {
    for (const name of ['1-04 Glue.m4a', '04 - Glue.mp3', '4A - Glue.mp3', '4A - 130 - Glue.mp3']) expect(nameFromFile(name)).toEqual({ artist: '', title: 'Glue' });
    expect(nameFromFile('2-11 Bicep - Glue.m4a')).toEqual({ artist: 'Bicep', title: 'Glue' });
    expect(nameFromFile('24-7 Love.mp3')).toEqual({ artist: '', title: '24-7 Love' });
    // A tempo behind the name, and a song that is called by a number no one dances to.
    expect(nameFromFile('Bicep - Glue - 130.mp3')).toEqual({ artist: 'Bicep', title: 'Glue' });
    expect(nameFromFile('MK - 17.mp3')).toEqual({ artist: 'MK', title: '17' });
  });

  it('leaves out what stands behind the song on a video site', () => {
    for (const name of ['Bicep - Glue _ Feel My Bicep.m4a', 'Bicep - Glue ｜ Feel My Bicep.opus', 'Bicep - Glue.mp3']) expect(nameFromFile(name)).toEqual({ artist: 'Bicep', title: 'Glue' });
    expect(nameFromFile('Sub Focus - Solar_System.mp3')).toEqual({ artist: 'Sub Focus', title: 'Solar System' });
  });

  it('knows what else a name may mean', () => {
    expect(otherNames({ artist: 'fisher', title: 'losing it final2' })).toEqual([{ artist: 'fisher', title: 'losing it' }]);
    expect(otherNames({ artist: '', title: '10 Baby' })).toEqual([{ artist: '', title: 'Baby' }]);
    expect(otherNames({ artist: '07 Bicep', title: 'Glue v2 320kbps' })).toEqual([
      { artist: '07 Bicep', title: 'Glue' },
      { artist: 'Bicep', title: 'Glue' },
    ]);
    expect(otherNames({ artist: 'Bicep', title: 'Glue' })).toEqual([]);
    expect(otherNames({ artist: '', title: 'Final Countdown' })).toEqual([]);
  });

  it('does not take a version for a song', () => {
    expect(nameFromFile('Losing It - Extended Mix.mp3')).toEqual({ artist: '', title: 'Losing It (Extended Mix)' });
    expect(nameFromFile('FISHER - Losing It - Extended Mix.mp3')).toEqual({ artist: 'FISHER', title: 'Losing It (Extended Mix)' });
  });

  it('calls a track what its file says about itself, and otherwise what the file is called', () => {
    const shop = '15235483_Losing_It_(Original_Mix).mp3';
    expect(trackName(shop, { title: 'Losing It (Original Mix)', artist: 'FISHER (OZ)' })).toEqual({ artist: 'FISHER (OZ)', title: 'Losing It (Original Mix)' });
    expect(trackName(shop, { artist: 'FISHER' })).toEqual({ artist: 'FISHER', title: 'Losing It (Original Mix)' });
    expect(trackName('FISHER - Losing It.mp3', { title: 'Losing It (Extended Mix)' })).toEqual({ artist: 'FISHER', title: 'Losing It (Extended Mix)' });
    expect(trackName('FISHER - Losing It.mp3', {})).toEqual({ artist: 'FISHER', title: 'Losing It' });
  });

  it('takes the artist out of a title that has both', () => {
    for (const title of ['FISHER - Losing It', 'FISHER - Losing It.mp3']) {
      expect(trackName('audio.mp3', { title, artist: 'Fisher' })).toEqual({ artist: 'Fisher', title: 'Losing It' });
      expect(trackName('audio.mp3', { title })).toEqual({ artist: 'FISHER', title: 'Losing It' });
    }
    expect(trackName('audio.mp3', { title: 'Glue - Remastered', artist: 'Bicep' })).toEqual({ artist: 'Bicep', title: 'Glue - Remastered' });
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

  /** A library whose connections a test can get hold of. */
  async function watched() {
    const factory = new IDBFactory();
    const opened: IDBDatabase[] = [];
    const s = await openLibrary({
      open: (...args: Parameters<IDBFactory['open']>) => {
        const request = factory.open(...args);
        request.addEventListener('success', () => opened.push(request.result));
        return request;
      },
    } as globalThis.IDBFactory);
    return { s, factory, opened };
  }

  it('is opened again when the browser has closed it', async () => {
    const { s, opened } = await watched();
    await s.put(track('here'), undefined, new Blob(['abc']));
    // Closed and nobody told, as after a crash of the database.
    opened[0].close();
    expect((await s.list()).map((t) => t.id)).toEqual(['here']);
    expect(opened).toHaveLength(2);
    // Closed by the browser, which says so.
    opened[1].close();
    opened[1].onclose?.(new Event('close'));
    expect((await s.audio('here'))?.size).toBe(3);
    // All at once are content with one connection.
    opened[2].close();
    await Promise.all([s.get('here'), s.put(track('new'), undefined, new Blob(['de'])), s.payload('here')]);
    expect(opened).toHaveLength(4);
    expect((await s.list()).map((t) => t.id).sort()).toEqual(['here', 'new']);
  });

  it('makes way for a later version of the page in another tab, and says so when that has changed the library', async () => {
    const { s, factory } = await watched();
    await s.put(track('here'));
    await new Promise<void>((resolve, reject) => {
      const later = factory.open('transition-dj-library', 99);
      later.onsuccess = () => resolve(later.result.close());
      later.onblocked = later.onerror = () => reject(new Error('This tab is in the way'));
    });
    await expect(s.get('here')).rejects.toThrow();
  });

  it('plays what the browser has no room for until the page is closed', async () => {
    const { s, factory, opened } = await watched();
    await s.put(track('old', { addedAt: 1 }), undefined, new Blob(['abc']));
    // No room for files of ten bytes and more. The browser says so when it is about to write.
    const db = opened[0];
    const start = db.transaction.bind(db);
    let full = true;
    let why = 'QuotaExceededError';
    db.transaction = ((...args: Parameters<IDBDatabase['transaction']>) => {
      const tx = start(...args);
      const store = tx.objectStore.bind(tx);
      tx.objectStore = (name) => {
        const real = store(name);
        const put = real.put.bind(real);
        const no = () => {
          Object.defineProperty(tx, 'error', { value: new DOMException('', why) });
          tx.abort();
        };
        if (name === 'audio') real.put = (value, key) => (full && (value as Blob).size > 9 && queueMicrotask(no), put(value, key));
        return real;
      };
      return tx;
    }) as IDBDatabase['transaction'];

    const payload = { features: demoFeatures('slow-lantern'), waveform: buildWaveform(demoFeatures('slow-lantern'), 100) };
    const saved = await s.put(track('large', { addedAt: 2 }), payload, new Blob(['0123456789']));
    expect([saved.hasAudio, saved.onlyNow]).toEqual([true, 'no-room']);
    expect((await s.audio('large'))?.size).toBe(10);
    expect((await s.payload('large'))?.waveform.n).toBe(100);
    expect((await s.list()).map((t) => [t.id, t.onlyNow])).toEqual([['large', 'no-room'], ['old', undefined]]);
    expect((await s.patch('large', { bpm: 99 }))?.bpm).toBe(99);
    expect((await s.get('large'))?.bpm).toBe(99);

    // On the next visit it is known, and the file has to be added again.
    const next = await openLibrary(factory);
    expect((await next.get('large'))?.hasAudio).toBe(false);
    expect(await next.audio('large')).toBeNull();

    // Safari keeps no files in a private window, however much room there is.
    why = 'UnknownError';
    expect((await s.put(track('private', { addedAt: 3 }), undefined, new Blob(['0123456789']))).onlyNow).toBe('refused');

    // Room has been made meanwhile.
    full = false;
    const kept = await s.put({ ...(await s.get('large'))!, title: 'Kept' }, undefined, new Blob(['0123456789']));
    expect([kept.hasAudio, kept.onlyNow]).toEqual([true, undefined]);
    expect((await next.audio('large'))?.size).toBe(10);
    await s.remove('large');
    expect(await s.get('large')).toBeNull();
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

describe('the tempo and key that a file gives', () => {
  const features = demoFeatures('slow-lantern'); // 92 beats a minute
  const bpm = (tag?: number, corrected = {}) => Math.round(measureTrack(features, { bpm: tag }, corrected).bpm);

  it('settle whether to count at half or double the speed', () => {
    expect([bpm(), bpm(92), bpm(184), bpm(183.2), bpm(46)]).toEqual([92, 92, 184, 184, 46]);
    // Neither the tempo that is heard, nor half or double of it.
    expect([bpm(138), bpm(61), bpm(100)]).toEqual([92, 92, 92]);
  });

  it('do not undo what a person has put right', () => {
    const { options } = summarise(measureTrack(features, { bpm: 184 }), { bpm: 184 });
    expect(options).toEqual({ bpmHint: 184, tempoMultiplier: 2 });
    expect(bpm(184, options)).toBe(184);
    // On a deck the person has gone back to counting it as it was heard.
    const back = summarise(analyzeFeatures(features, { ...options, tempoMultiplier: 1 }), { bpm: 184 });
    expect([back.bpm, bpm(184, back.options)]).toEqual([92, 92]);
  });

  it('go before the key that is heard here', () => {
    const analysis = measureTrack(features, {});
    const heard = { pc: analysis.key.pc, mode: analysis.key.mode };
    const said = { pc: (heard.pc + 1) % 12, mode: 'minor' as const };
    expect(summarise(analysis).key).toEqual(heard);
    expect(summarise(analysis, { bpm: 92 }).key).toEqual(heard);
    expect(summarise(analysis, { key: said }).key).toEqual(said);
  });

  it('are kept with the track, and are missing from one that an earlier version saved', async () => {
    const factory = new IDBFactory();
    const first = await openLibrary(factory);
    await first.put(track('tagged', { addedAt: 2, tags: { bpm: 92, key: { pc: 1, mode: 'minor' } } }));
    await first.put(track('earlier', { addedAt: 1 }));
    const [tagged, earlier] = await (await openLibrary(factory)).list();
    expect(tagged.tags).toEqual({ bpm: 92, key: { pc: 1, mode: 'minor' } });
    expect(earlier).toEqual(track('earlier', { addedAt: 1 }));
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

  it('names a well-known song once, though there are two recordings of it, but every file of a library', () => {
    const versions = ['Dream On', 'Dream On - Live', 'Walk This Way'].map((title, i) => track(`v${i}`, { title, artist: 'Aerosmith' }));
    const own = catalogFromLibrary(versions);
    const known = { ...own, songs: own.songs.map((s) => ({ ...s, genre: 'rock' })) };
    const titles = (catalog: typeof own) => recommend(catalog, seed, { direction: 'hold', genres: [], keyLock: true, limit: 12 }).map((r) => r.song.title);
    expect(titles(known)).toEqual(['Dream On', 'Walk This Way']);
    expect(titles(own)).toEqual(['Dream On', 'Dream On - Live']);
  });

  it('leaves out the track the suggestions are for', () => {
    const catalog = catalogFromLibrary(tracks);
    const out = recommend(catalog, seed, { direction: 'hold', genres: [], keyLock: true, limit: 12, skip: (s) => tracks[s.id].id === 'same-key' });
    expect(out.map((r) => r.song.title)).not.toContain('Same key');
    expect(out.length).toBe(4);
  });
});
