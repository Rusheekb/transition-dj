import { describe, expect, it, vi } from 'vitest';
import { readIntake, type IntakeSong } from '../src/lib/intake';
import { LinkError, readLinkInfo, type LinkProvider } from '../src/lib/links';
import { Resolver, readings } from '../src/lib/resolve';
import { SourceError, type FoundSong } from '../src/lib/sources/apple';

let next = 1;
const song = (artist: string, title: string, more: Partial<FoundSong> = {}): FoundSong => ({
  id: String(next++),
  title,
  artist,
  album: title,
  seconds: 240,
  artwork: null,
  preview: 'https://audio-ssl.itunes.apple.com/x.m4a',
  playable: true,
  page: 'https://music.apple.com/us/song/1',
  explicit: false,
  country: 'us',
  ...more,
});
const SHOP = [
  song('FISHER', 'Losing It'),
  song('Anna Clendening', 'Losing It'),
  song('Bicep', 'Glue'),
  song('Bicep', 'Glue (Hammer Remix)'),
  song('Forss', 'Flickermood'),
  song('The Weeknd', 'Blinding Lights', { id: '1488408568' }),
  song('Peggy Gou', 'Starry Night'),
  song('Silent Band', 'No Clip Here', { playable: false, preview: null }),
];
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ');

/** Answers like a real music search: every word has to be somewhere in the name. */
function shop(more: Partial<{ search: () => Promise<FoundSong[]> }> = {}) {
  const asked: string[] = [];
  const batches: string[][] = [];
  return {
    asked,
    batches,
    search: async (text: string) => {
      asked.push(text);
      if (more.search) return more.search();
      return SHOP.filter((s) => {
        const have = plain(`${s.title} ${s.artist}`);
        return plain(text).every((w) => have.includes(w));
      });
    },
    byIds: async (ids: string[]) => {
      batches.push(ids);
      return new Map(SHOP.filter((s) => ids.includes(s.id)).map((s) => [s.id, s]));
    },
  };
}
const says = (names: Record<string, [string, string]>) => async (link: { provider: LinkProvider; url: string }) => {
  const [title, by] = names[link.url] ?? [];
  if (!title) throw new LinkError('rejected', 'no such song');
  return { ...readLinkInfo(link.provider, title, by ?? ''), raw: title, by };
};
const one = (text: string): IntakeSong => readIntake(text).songs[0];
const make = (apple = shop(), names: Record<string, [string, string]> = {}, more = {}) => new Resolver({ apple, country: 'us', nameOf: says(names), sleep: async () => undefined, ...more });
const brief = (r: Awaited<ReturnType<Resolver['resolve']>>) => [r.match && `${r.match.artist} – ${r.match.title}`, r.check, r.problem];

describe('from pasted text to a song that plays', () => {
  it('finds a typed name in one search', async () => {
    const apple = shop();
    expect(brief(await make(apple).resolve(one('Fisher - Losing It')))).toEqual(['FISHER – Losing It', false, null]);
    expect(apple.asked).toEqual(['Fisher Losing It']);
    expect(brief(await make().resolve(one('glue bicep')))).toEqual(['Bicep – Glue', false, null]);
  });

  it('searches with fewer words when the full name finds nothing', async () => {
    const apple = shop();
    const r = await make(apple).resolve(one('Bicep & Somebody - Glue (Unreleased Dubplate)'));
    expect(brief(r)[0]).toBe('Bicep – Glue');
    expect(apple.asked).toEqual(['Bicep & Somebody Glue Unreleased Dubplate', 'Bicep Glue']);
  });

  it('asks for a second look when only a title is known and several artists have a song of that name', async () => {
    const names = { 'https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof': ['Losing It', ''] as [string, string], 'https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b': ['Blinding Lights', ''] as [string, string] };
    const r = await make(shop(), names).resolve(one('https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof'));
    expect(brief(r)).toEqual(['FISHER – Losing It', true, null]);
    expect(r.others.map((o) => o.artist)).toEqual(['Anna Clendening']);
    // Only one song is called this, so there is nothing to choose between.
    expect(brief(await make(shop(), names).resolve(one('https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b')))).toEqual(['The Weeknd – Blinding Lights', false, null]);
    // Knowing which artist is famous for the title makes a better first guess, not a certain one.
    const guess = await make(shop(), names, { likelyArtist: async () => ({ artist: 'Anna Clendening', alone: false }) }).resolve(one('https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof'));
    expect(brief(guess)).toEqual(['Anna Clendening – Losing It', true, null]);
  });

  it('reads upload titles the way people write them', async () => {
    const video = 'https://www.youtube.com/watch?v=5NV6Rdv1a3I';
    const upload = (title: string, by: string) => make(shop(), { [video]: [title, by] }).resolve(one(video));
    for (const [title, by, expected] of [
      ['FISHER - Losing It (Official Audio)', 'FISHER', 'FISHER – Losing It'],
      ['BICEP | GLUE (Official Video)', 'Feel My Bicep', 'Bicep – Glue'],
      ['Glue', 'Bicep - Topic', 'Bicep – Glue'],
      ['Peggy Gou "Starry Night"', 'Some Label Records', 'Peggy Gou – Starry Night'],
      ['Losing It - Fisher', 'Festival Clips', 'FISHER – Losing It'],
      ['Bicep - Glue - Official Video', 'Ninja', 'Bicep – Glue'],
    ])
      expect(brief(await upload(title, by))[0], title).toBe(expected);
  });

  it('uses the words beside a link when the service does not answer', async () => {
    const r = await make(shop(), {}).resolve(one('Bicep - Glue https://youtu.be/5NV6Rdv1a3J'));
    expect(brief(r)).toEqual(['Bicep – Glue', false, null]);
    // SoundCloud links carry a name of their own.
    expect(brief(await make(shop(), {}).resolve(one('https://soundcloud.com/forss/flickermood')))[0]).toBe('Forss – Flickermood');
  });

  it('looks up Apple links by id, all in one request', async () => {
    const apple = shop();
    const r = make(apple);
    const links = ['1488408568', '999', '1488408568'].map((id) => r.resolve({ title: '', artist: '', text: '', raw: '', link: { service: 'apple', kind: 'song', id, url: '', country: 'gb' } }));
    expect((await Promise.all(links)).map(brief)).toEqual([
      ['The Weeknd – Blinding Lights', false, null],
      [null, false, 'bad-link'],
      ['The Weeknd – Blinding Lights', false, null],
    ]);
    expect(apple.batches).toEqual([['1488408568', '999']]);
    expect(apple.asked).toEqual([]);
  });

  it('finds songs by the number in a Shazam link, and by the name in the older ones, which have another', async () => {
    const apple = shop();
    const r = make(apple);
    const links = ['https://www.shazam.com/en-us/song/1488408568/blinding-lights', 'https://www.shazam.com/track/20095/starry-night'];
    expect((await Promise.all(links.map((l) => r.resolve(one(l))))).map(brief)).toEqual([
      ['The Weeknd – Blinding Lights', false, null],
      ['Peggy Gou – Starry Night', false, null],
    ]);
    expect([apple.batches, apple.asked]).toEqual([[['1488408568']], ['starry night']]);
  });

  it('says what is wrong with each song that cannot be played', async () => {
    const r = make(shop(), { 'https://www.youtube.com/watch?v=5NV6Rdv1a3I': ['Zzyzx Nothing Like It', 'Nobody'] });
    expect((await r.resolve(one('https://youtu.be/5NV6Rdv1a3I'))).problem).toBe('not-found');
    expect((await r.resolve(one('https://youtu.be/AAAAAAAAAAA'))).problem).toBe('bad-link');
    expect((await r.resolve(one('https://tidal.com/browse/track/12345'))).problem).toBe('no-name');
    const silent = await r.resolve(one('Silent Band - No Clip Here'));
    expect([silent.problem, silent.match?.title]).toEqual(['no-clip', 'No Clip Here']);
    const down = (reason: 'busy' | 'offline') => make(shop({ search: async () => Promise.reject(new SourceError(reason, '')) })).resolve(one('Bicep - Glue'));
    expect([(await down('busy')).problem, (await down('offline')).problem]).toEqual(['busy', 'offline']);
  });

  it('tries an overloaded service twice, and never asks for the same words twice', async () => {
    const nameOf = vi.fn().mockRejectedValueOnce(new LinkError('unreachable', '')).mockResolvedValue({ title: 'Glue', artist: 'Bicep', raw: 'Bicep - Glue', by: 'Bicep' });
    const apple = shop();
    const r = new Resolver({ apple, country: 'us', nameOf, sleep: async () => undefined });
    expect(brief(await r.resolve(one('https://youtu.be/5NV6Rdv1a3I')))[0]).toBe('Bicep – Glue');
    expect(nameOf).toHaveBeenCalledTimes(2);
    await Promise.all([r.resolve(one('Bicep - Glue')), r.resolve(one('BICEP - glue'))]);
    expect(apple.asked).toHaveLength(1);
  });

  it('asks once what a link is called that comes twice, and leaves a service in peace that wants a rest', async () => {
    vi.useFakeTimers();
    try {
      const nameOf = vi.fn().mockResolvedValue({ title: 'Glue', artist: 'Bicep', raw: 'Bicep - Glue', by: 'Bicep' });
      const r = new Resolver({ apple: shop(), country: 'us', nameOf, sleep: async () => undefined });
      await Promise.all([1, 2].map(() => r.resolve(one('https://youtu.be/5NV6Rdv1a3I'))));
      expect(nameOf).toHaveBeenCalledTimes(1);
      nameOf.mockRejectedValueOnce(new LinkError('busy', ''));
      const problem = async (link: string) => (await r.resolve(one(link))).problem;
      expect(await problem('https://youtu.be/aaaaaaaaaaa')).toBe('unnamed');
      // Nobody asks it for another one now, while other services go on.
      expect(await problem('https://youtu.be/bbbbbbbbbbb')).toBe('unnamed');
      expect(nameOf).toHaveBeenCalledTimes(2);
      expect(await problem('https://soundcloud.com/bicepmusic/glue')).toBeNull();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await problem('https://youtu.be/bbbbbbbbbbb')).toBeNull();
      expect(nameOf).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops when it is no longer wanted', async () => {
    const stop = new AbortController();
    const apple = { ...shop(), search: () => new Promise<FoundSong[]>((_, no) => stop.signal.addEventListener('abort', () => no(new Error('aborted')))) };
    const waiting = new Resolver({ apple, country: 'us', nameOf: says({}) }).resolve(one('Bicep - Glue'), { signal: stop.signal });
    stop.abort();
    await expect(waiting).rejects.toThrow('aborted');
  });
});

/**
 * A shop that behaves the way Apple's is reported to: results only have to share
 * half of the words, songs marked explicit are missing from every search though
 * they are in their artist's list, and some songs are sold in one country only.
 */
function appleLike(songs: FoundSong[], { silent = false, only = '' } = {}) {
  const asked: string[] = [];
  const sold = (country: string) => (silent || (only && only !== country) ? [] : songs.map((s) => ({ ...s, country })));
  return {
    asked,
    answerAgain: () => void (silent = false),
    answering: async () => !silent,
    byIds: async () => new Map<string, FoundSong>(),
    search: async (text: string, country: string) => {
      asked.push(`songs like “${text}” in ${country}`);
      const want = plain(text);
      const share = (s: FoundSong) => want.filter((w) => plain(`${s.title} ${s.artist}`).includes(w)).length / want.length;
      return sold(country)
        .filter((s) => !s.explicit && share(s) >= 0.5)
        .sort((a, b) => share(b) - share(a));
    },
    artists: async (name: string, country: string) => {
      asked.push(`artists like “${name}” in ${country}`);
      const names = new Map(sold(country).map((s) => [s.artistId!, s.artist]));
      return [...names].filter(([, n]) => plain(n).some((w) => plain(name).includes(w))).map(([id, n]) => ({ id, name: n }));
    },
    songsBy: async (artistIds: string[], country: string, { each = 200 } = {}) => {
      asked.push(`${each} songs by ${artistIds.join(' and by ')} in ${country}`);
      return new Map(artistIds.map((id) => [id, sold(country).filter((s) => s.artistId === id).slice(0, each)]));
    },
  };
}
const from = (apple: ReturnType<typeof appleLike>, country = 'us') => new Resolver({ apple, country, nameOf: says({}), sleep: async () => undefined });

describe('songs that come with their number at Apple', () => {
  it('asks each country once, and does without only those of a country that does not answer', async () => {
    const asked: string[] = [];
    const apple = {
      search: async () => [],
      byIds: async (ids: string[], country: string) => {
        asked.push(`${ids.join(',')} in ${country}`);
        if (country === 'gb') throw new SourceError('offline', 'No answer');
        return new Map(ids.map((id) => [id, { ...song('Artist', `Song ${id}`), id }]));
      },
    };
    const r = new Resolver({ apple, country: 'us', nameOf: says({}), sleep: async () => undefined });
    const links = ['us/song/1', 'gb/song/2', 'us/song/3', 'de/song/4'].map((path) => readIntake(`https://music.apple.com/${path}`).songs[0]);
    const found = await Promise.all(links.map((l) => r.resolve(l)));
    expect(found.map((f) => f.match?.title ?? f.problem)).toEqual(['Song 1', 'offline', 'Song 3', 'Song 4']);
    expect(asked).toEqual(['1,3 in us', '2 in gb', '4 in de']);
  });
});

describe('songs the search does not show', () => {
  const shutdown = song('Skepta', 'Shutdown', { artistId: '7', explicit: true });

  it('finds a song marked explicit in the list of its artist, asking for that list once', async () => {
    const apple = appleLike([song('Skepta', 'That’s Not Me', { artistId: '7' }), shutdown, song('Skepta', 'Man', { artistId: '7', explicit: true })]);
    const r = from(apple);
    const found = await r.resolve(one('Skepta - Shutdown'));
    expect(brief(found)).toEqual(['Skepta – Shutdown', false, null]);
    expect(found.match?.explicit).toBe(true);
    expect(apple.asked).toEqual(['songs like “Skepta Shutdown” in us', '200 songs by 7 in us']);
    // By now it is known who Skepta is, and what they have made.
    expect(brief(await r.resolve(one('Skepta - Man')))[0]).toBe('Skepta – Man');
    expect(apple.asked).toHaveLength(2);
  });

  it('does not ask for the list when the search has the song', async () => {
    const apple = appleLike([song('Skepta', 'That’s Not Me', { artistId: '7' })]);
    expect(brief(await from(apple).resolve(one('Skepta - That’s Not Me')))).toEqual(['Skepta – That’s Not Me', false, null]);
    expect(apple.asked).toHaveLength(1);
  });

  it('prefers an explicit remix from the list to the plain song the search came up with', async () => {
    const apple = appleLike([song('Bicep', 'Glue', { artistId: '3' }), song('Bicep', 'Glue (Hammer Remix)', { artistId: '3', explicit: true })]);
    const r = await from(apple).resolve(one('Bicep - Glue (Hammer Remix)'));
    expect(brief(r)).toEqual(['Bicep – Glue (Hammer Remix)', false, null]);
    expect(r.standsInFor).toBeUndefined();
  });

  it('looks for the artist by name when nothing of theirs turned up, but only when it may go to more trouble', async () => {
    const apple = appleLike([song('Skepta Tribute Band', 'Shutdown', { artistId: '8', explicit: true }), shutdown]);
    const r = from(apple);
    expect(brief(await r.resolve(one('Skepta - Shutdown')))).toEqual([null, false, 'not-found']);
    expect(apple.asked).toEqual(['songs like “Skepta Shutdown” in us']);
    expect(brief(await r.resolve(one('Skepta - Shutdown'), { deep: true }))).toEqual(['Skepta – Shutdown', false, null]);
    // The search is made once more, because an empty answer may have been a refusal. An artist who only sounds alike is passed over.
    expect(apple.asked.slice(1)).toEqual(['songs like “Skepta Shutdown” in us', 'artists like “Skepta” in us', '200 songs by 7 in us']);
  });

  it('looks in one other country last, and remembers which', async () => {
    for (const [home, abroad] of [
      ['us', 'gb'],
      ['gb', 'us'],
      ['de', 'us'],
    ]) {
      const apple = appleLike([song('Overmono', 'So U Kno', { artistId: '9' })], { only: abroad });
      const r = from(apple, home);
      expect((await r.resolve(one('Overmono - So U Kno'))).problem, home).toBe('not-found');
      const found = await r.resolve(one('Overmono - So U Kno'), { deep: true });
      expect(brief(found), home).toEqual(['Overmono – So U Kno', false, null]);
      // Its clip has to be asked for there on every later visit.
      expect(found.match?.country, home).toBe(abroad);
      expect(apple.asked.at(-1)).toBe(`songs like “Overmono So U Kno” in ${abroad}`);
    }
  });

  it('gives up on a song that is nowhere after a handful of requests', async () => {
    const apple = appleLike([song('Bicep', 'Glue', { artistId: '3' })]);
    expect((await from(apple).resolve(one('Nobody & Someone - Zzyzx (Dub)'), { deep: true })).problem).toBe('not-found');
    expect(apple.asked).toEqual(['songs like “Nobody & Someone Zzyzx Dub” in us', 'songs like “Nobody Zzyzx” in us', 'artists like “Nobody & Someone” in us', 'songs like “Nobody & Someone Zzyzx Dub” in gb']);
  });
});

describe('when Apple sends empty answers instead of a refusal', () => {
  const glue = (silent: boolean) => appleLike([song('Bicep', 'Glue', { artistId: '3' })], { silent });

  it('says “busy”, because nothing was learnt about the song', async () => {
    for (const deep of [false, true]) {
      const r = await from(glue(true)).resolve(one('Bicep - Glue'), { deep });
      expect([r.match, r.problem]).toEqual([null, 'busy']);
    }
  });

  it('finds the song once Apple answers again', async () => {
    const apple = glue(true);
    const r = from(apple);
    expect((await r.resolve(one('Bicep - Glue'))).problem).toBe('busy');
    apple.answerAgain();
    expect(brief(await r.resolve(one('Bicep - Glue')))).toEqual(['Bicep – Glue', false, null]);
  });

  it('says “not-found” when Apple does answer, and keeps only the answers with something in them', async () => {
    const apple = glue(false);
    const r = from(apple);
    for (let i = 0; i < 2; i++) expect((await r.resolve(one('Nobody - Zzyzx'))).problem).toBe('not-found');
    expect(apple.asked).toHaveLength(2);
    for (let i = 0; i < 2; i++) expect(brief(await r.resolve(one('Bicep - Glue')))).toEqual(['Bicep – Glue', false, null]);
    expect(r.asked).toBe(3);
  });

  /** The search still answers; the very next request, for the list of the artist, is the first to come back empty. */
  const goneQuiet = () => {
    const state = { silent: true, lists: 0 };
    const apple = {
      search: async () => [song('Skepta', 'That’s Not Me', { artistId: '7' })],
      byIds: async () => new Map<string, FoundSong>(),
      artists: async () => [{ id: '7', name: 'Skepta' }],
      songsBy: async () => {
        state.lists++;
        return new Map(state.silent ? [] : [['7', [song('Skepta', 'Shutdown', { artistId: '7', explicit: true })]]]);
      },
      answering: async () => !state.silent,
    };
    return { state, r: new Resolver({ apple, country: 'us', nameOf: says({}), sleep: async () => undefined }) };
  };

  it('does not take the empty list of an artist for a missing song, and asks for the list again', async () => {
    const { state, r } = goneQuiet();
    expect((await r.resolve(one('Skepta - Shutdown'))).problem).toBe('busy');
    state.silent = false;
    expect(brief(await r.resolve(one('Skepta - Shutdown'), { deep: true }))).toEqual(['Skepta – Shutdown', false, null]);
    expect(state.lists).toBe(2);
  });

  it('believes empty answers for good only if Apple was answering all the while', async () => {
    const asked: [number, number][] = [];
    let steady = false;
    const apple = {
      ...appleLike([song('Bicep', 'Glue', { artistId: '3' })]),
      wasAnswering: async (from: number, to: number) => {
        asked.push([from, to]);
        return steady;
      },
    };
    const r = from(apple);
    // The first time round it is asked again anyway, so that it answers just now is enough.
    expect((await r.resolve(one('Nobody - Zzyzx'))).problem).toBe('not-found');
    expect(asked).toHaveLength(0);
    expect((await r.resolve(one('Nobody - Zzyzx'), { deep: true })).problem).toBe('busy');
    steady = true;
    expect((await r.resolve(one('Nobody - Zzyzx'), { deep: true })).problem).toBe('not-found');
    for (const [from, to] of asked) expect(from).toBeLessThanOrEqual(to);
    expect(asked).toHaveLength(2);
  });
});

describe('a version that is not there', () => {
  const find = (text: string) => from(appleLike([song('Bicep', 'Glue', { artistId: '3' }), song('Bicep', 'Glue (Hammer Remix)', { artistId: '3' }), song('FISHER', 'Losing It', { artistId: '4' })])).resolve(one(text));

  it('gives the original for it, says so, and asks for a second look', async () => {
    for (const [asked, title, version] of [
      ['FISHER - Losing It (Somebody Remix)', 'Losing It', 'Somebody Remix'],
      // A remix by somebody else would be further from what was meant than the original is.
      ['Bicep - Glue (Chris Lake Remix)', 'Glue', 'Chris Lake Remix'],
      ['Bicep - Glue (Live)', 'Glue', 'Live'],
    ]) {
      const r = await find(asked);
      expect([r.match?.title, r.standsInFor, r.check, r.problem], asked).toEqual([title, version, true, null]);
    }
  });

  it('needs no second look when it is the same recording at another length', async () => {
    const r = await find('FISHER - Losing It (Extended Mix)');
    expect([r.match?.title, r.standsInFor, r.check]).toEqual(['Losing It', 'Extended Mix', false]);
  });

  it('says nothing of the kind when it is the version that was meant', async () => {
    for (const [asked, title] of [
      ['Bicep - Glue', 'Glue'],
      ['Bicep - Glue (Original Mix)', 'Glue'],
      ['Bicep - Glue (Hammer Remix)', 'Glue (Hammer Remix)'],
    ]) {
      const r = await find(asked);
      expect([r.match?.title, r.standsInFor, r.check], asked).toEqual([title, undefined, false]);
    }
  });
});

describe('songs by artists whose number is known', () => {
  const filler = (artist: string, artistId: string, n: number) => Array.from({ length: n }, (_, i) => song(artist, `${artist} Number ${i + 1}`, { artistId }));
  const SONGS = [
    song('FISHER', 'Losing It', { artistId: '4', explicit: true }),
    song('Fisher', 'I Will Love You', { artistId: '40' }),
    song('Bicep', 'Glue', { artistId: '3' }),
    ...filler('Bicep', '3', 60),
    song('Bicep', 'Atlas', { artistId: '3' }),
    song('The Weeknd', 'Blinding Lights', { artistId: '5' }),
    song('CamelPhat & Elderbrook', 'Cola', { artistId: '6' }),
    song('CamelPhat', 'Constellations', { artistId: '6' }),
    song('Four Tet', 'Baby', { artistId: '8' }),
  ];
  const TABLE: Record<string, string[]> = { fisher: ['4', '40'], bicep: ['3'], 'the weeknd': ['5'], 'four tet': ['8'] };
  const known = (more = {}) => {
    const apple = appleLike(SONGS);
    return { apple, r: new Resolver({ apple, country: 'us', nameOf: says({}), artists: async () => (name) => TABLE[name] ?? [], sleep: async () => undefined, ...more }) };
  };

  it('finds a whole list without a single search, a few artists to a request', async () => {
    const { apple, r } = known();
    const found = await Promise.all(readIntake('FISHER - Losing It\nBicep - Glue\nThe Weeknd - Blinding Lights\nBicep - Bicep Number 7\nSomebody Else - Something').songs.map((s) => r.quick(s)));
    expect(found.map((f) => f && brief(f)[0])).toEqual(['FISHER – Losing It', 'Bicep – Glue', 'The Weeknd – Blinding Lights', 'Bicep – Bicep Number 7', null]);
    expect(apple.asked).toEqual(['50 songs by 4 and by 40 and by 3 and by 5 in us']);
  });

  it('asks first, and by itself, for what somebody is waiting for', async () => {
    const { apple, r } = known();
    const songs = readIntake('Bicep - Glue\nFISHER - Losing It\nFour Tet - Baby').songs;
    await Promise.all(songs.map((s, i) => r.quick(s, { urgent: () => i === 2 })));
    expect(apple.asked).toEqual(['50 songs by 8 in us', '50 songs by 3 and by 4 and by 40 in us']);
  });

  it('cuts a long list of artists into requests that go side by side', async () => {
    const asked: string[][] = [];
    const apple = { ...appleLike([]), songsBy: async (ids: string[]) => (asked.push(ids), new Map<string, FoundSong[]>()) };
    const r = new Resolver({ apple, country: 'us', artists: async () => (name) => [name.replace(/\D/g, '')].filter(Boolean), sleep: async () => undefined });
    await Promise.all(readIntake(Array.from({ length: 80 }, (_, i) => `Artist ${i + 1} - Title ${i + 1}`).join('\n')).songs.map((s) => r.quick(s)));
    const first = asked.filter((_, i) => i < 8);
    expect(first.map((ids) => ids.length)).toEqual(Array(8).fill(10));
    expect(first.flat()).toEqual(Array.from({ length: 80 }, (_, i) => String(i + 1)));
  });

  it('looks further down the list of the artist before it searches', async () => {
    const { apple, r } = known();
    expect(brief(await r.resolve(one('Bicep - Atlas')))).toEqual(['Bicep – Atlas', false, null]);
    expect(apple.asked).toEqual(['50 songs by 3 in us', '200 songs by 3 in us']);
    // Both lists are kept for the next song.
    expect(brief((await r.quick(one('Bicep - Bicep Number 58')))!)[0]).toBe('Bicep – Bicep Number 58');
    expect(await r.quick(one('Bicep - Not By Them'))).toBeNull();
    expect(apple.asked).toHaveLength(2);
  });

  it('goes on looking when an artist only has a song that is called nearly the same', async () => {
    const all = ['Stay High', 'Beautiful Now', 'Stay'].map((title) => song('Zedd', title, { artistId: '11' }));
    const apple = { ...appleLike(all), songsBy: async (ids: string[], _country: string, { each = 200 } = {}) => new Map(ids.map((id) => [id, each === 50 ? all.slice(0, 2) : all])) };
    const r = new Resolver({ apple, country: 'us', artists: async () => (name) => (name === 'zedd' ? ['11'] : []), sleep: async () => undefined });
    expect((await r.quick(one('Zedd - Stay')))?.match?.title).toBe('Stay');
    // A slip of the pen is only believed when a search has nothing better.
    expect(await r.quick(one('Zedd - Beautifull Now'))).toBeNull();
    expect((await r.resolve(one('Zedd - Beautifull Now'))).match?.title).toBe('Beautiful Now');
  });

  it('remembers whose song a search has found', async () => {
    const { apple, r } = known();
    expect(await r.quick(one('CamelPhat - Constellations'))).toBeNull();
    expect(brief(await r.resolve(one('CamelPhat & Elderbrook - Cola')))[0]).toBe('CamelPhat & Elderbrook – Cola');
    expect(apple.asked).toEqual(['songs like “CamelPhat & Elderbrook Cola” in us']);
    // The number on that song is that of the artist who is named first.
    expect(brief((await r.quick(one('CamelPhat - Constellations')))!)[0]).toBe('CamelPhat – Constellations');
    expect(apple.asked.slice(1)).toEqual(['50 songs by 6 in us']);
  });

  it('understands the two names the other way round, and without anything between them', async () => {
    for (const text of ['Losing It - Fisher', 'fisher losing it', 'losing it fisher', 'FISHER (OZ) - Losing It', 'Weeknd - Blinding Lights']) {
      const { apple, r } = known({ artists: async () => (name: string) => TABLE[name] ?? TABLE[`the ${name}`] ?? [] });
      const found = await r.quick(one(text));
      expect(found && brief(found), text).toEqual([/weeknd/i.test(text) ? 'The Weeknd – Blinding Lights' : 'FISHER – Losing It', false, null]);
      expect(apple.asked, text).toHaveLength(1);
    }
  });

  it('works out the artist from a title alone, and asks for a second look when others have a song of that name', async () => {
    for (const alone of [true, false]) {
      const { r } = known({ likelyArtist: async (title: string) => (title === 'Losing It' ? { artist: 'FISHER', alone } : null), nameOf: says({ 'https://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi': ['Losing It', ''] }) });
      const found = await r.quick(one('https://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi'));
      expect(found && brief(found)).toEqual(['FISHER – Losing It', !alone, null]);
    }
  });

  it('asks for the name of a link once, though the song has to be searched for', async () => {
    const url = 'https://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi';
    const nameOf = vi.fn(says({ [url]: ['Constellations', 'CamelPhat'] }));
    const { r } = known({ nameOf });
    expect(await r.quick(one(url))).toBeNull();
    expect(brief(await r.resolve(one(url)))[0]).toBe('CamelPhat – Constellations');
    expect(nameOf).toHaveBeenCalledTimes(1);
  });

  it('searches when the table of numbers does not arrive', async () => {
    const { apple, r } = known({
      artists: async () => {
        throw new Error('offline');
      },
    });
    expect(await r.quick(one('Bicep - Glue'))).toBeNull();
    expect(brief(await r.resolve(one('Bicep - Glue')))[0]).toBe('Bicep – Glue');
    expect(apple.asked[0]).toBe('songs like “Bicep Glue” in us');
  });
});

describe('readings of an upload title', () => {
  it('keeps the likeliest first', () => {
    expect(readings({ title: '', artist: '', raw: 'Bicep - Glue (Official Video)', by: 'Ninja Tune' })[0]).toMatchObject({ artist: 'Bicep', title: 'Glue' });
    expect(readings({ title: '', artist: '', raw: 'BICEP | GLUE', by: 'Feel My Bicep' })[0]).toMatchObject({ artist: '', title: 'BICEP GLUE' });
    expect(readings({ title: '', artist: '', raw: 'Glue', by: 'Bicep' }).map((w) => w.artist)).toEqual(['Bicep', '']);
  });
});
