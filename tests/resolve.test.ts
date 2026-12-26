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

describe('readings of an upload title', () => {
  it('keeps the likeliest first', () => {
    expect(readings({ title: '', artist: '', raw: 'Bicep - Glue (Official Video)', by: 'Ninja Tune' })[0]).toMatchObject({ artist: 'Bicep', title: 'Glue' });
    expect(readings({ title: '', artist: '', raw: 'BICEP | GLUE', by: 'Feel My Bicep' })[0]).toMatchObject({ artist: '', title: 'BICEP GLUE' });
    expect(readings({ title: '', artist: '', raw: 'Glue', by: 'Bicep' }).map((w) => w.artist)).toEqual(['Bicep', '']);
  });
});
