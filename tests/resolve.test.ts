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
    const guess = await make(shop(), names, { likelyArtist: () => 'Anna Clendening' }).resolve(one('https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof'));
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
    songsBy: async (artistId: string, country: string) => {
      asked.push(`everything by ${artistId} in ${country}`);
      return sold(country).filter((s) => s.artistId === artistId);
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
    expect(apple.asked).toEqual(['songs like “Skepta Shutdown” in us', 'everything by 7 in us']);
    expect(brief(await r.resolve(one('Skepta - Man')))[0]).toBe('Skepta – Man');
    expect(apple.asked.slice(2)).toEqual(['songs like “Skepta Man” in us']);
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
    expect(apple.asked.slice(1)).toEqual(['songs like “Skepta Shutdown” in us', 'artists like “Skepta” in us', 'everything by 7 in us']);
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
    expect([apple.asked.length, r.asked]).toEqual([3, 3]);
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
        return state.silent ? [] : [song('Skepta', 'Shutdown', { artistId: '7', explicit: true })];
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

describe('readings of an upload title', () => {
  it('keeps the likeliest first', () => {
    expect(readings({ title: '', artist: '', raw: 'Bicep - Glue (Official Video)', by: 'Ninja Tune' })[0]).toMatchObject({ artist: 'Bicep', title: 'Glue' });
    expect(readings({ title: '', artist: '', raw: 'BICEP | GLUE', by: 'Feel My Bicep' })[0]).toMatchObject({ artist: '', title: 'BICEP GLUE' });
    expect(readings({ title: '', artist: '', raw: 'Glue', by: 'Bicep' }).map((w) => w.artist)).toEqual(['Bicep', '']);
  });
});
