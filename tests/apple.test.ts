import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppleSource, SourceError, fetchPreview, likelyCountry, readSong } from '../src/lib/sources/apple';
import { Pace } from '../src/lib/sources/pace';

const raw = (id: number, more: Record<string, unknown> = {}) => ({
  wrapperType: 'track',
  kind: 'song',
  trackId: id,
  artistName: 'FISHER',
  collectionName: 'Losing It - Single',
  trackName: 'Losing It',
  previewUrl: `https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview/${id}.plus.aac.p.m4a`,
  artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg',
  trackViewUrl: `https://music.apple.com/us/album/losing-it/1?i=${id}&uo=4`,
  trackTimeMillis: 248036,
  trackExplicitness: 'notExplicit',
  ...more,
});
const answer = (results: unknown[], status = 200) =>
  // Apple labels its JSON as a script and starts it with blank lines.
  new Response(status === 200 ? `\n\n\n${JSON.stringify({ resultCount: results.length, results })}` : '', { status, headers: { 'content-type': 'text/javascript; charset=utf-8' } });

const source = (fetchImpl: typeof fetch, more = {}) => new AppleSource({ fetch: fetchImpl, pace: new Pace({ burst: 100, interval: 1 }), sleep: async () => undefined, ...more });

describe('reading Apple’s answers', () => {
  it('keeps what the app needs from a song', async () => {
    const calls: string[] = [];
    const apple = source(async (url) => {
      calls.push(String(url));
      return answer([raw(1), { wrapperType: 'track', kind: 'music-video', trackId: 9, trackName: 'Losing It' }]);
    });
    const songs = await apple.search('Fisher Losing It', 'us');
    expect(songs).toHaveLength(1);
    expect(songs[0]).toMatchObject({ id: '1', title: 'Losing It', artist: 'FISHER', seconds: 248.036, playable: true, explicit: false, country: 'us' });
    const sent = new URL(calls[0]);
    expect(sent.origin + sent.pathname).toBe('https://itunes.apple.com/search');
    expect(Object.fromEntries(sent.searchParams)).toEqual({ term: 'Fisher Losing It', entity: 'song', limit: '12', country: 'US' });
    // This parameter makes iPhones open the Music app instead of answering.
    expect(sent.searchParams.has('media')).toBe(false);
  });

  it('marks songs without a clip, and refuses addresses that are not Apple’s', () => {
    expect(readSong(raw(1, { previewUrl: undefined }), 'us')).toMatchObject({ playable: false, preview: null });
    expect(readSong(raw(1, { previewUrl: 'https://evil.example/x.m4a', trackViewUrl: 'javascript:alert(1)', artworkUrl100: 'https://apple.com.evil.example/a.jpg' }), 'us')).toMatchObject({
      playable: false,
      artwork: null,
      page: 'https://music.apple.com/us/song/1',
    });
    expect(readSong(raw(1, { previewUrl: 'http://audio.itunes.apple.com/x.m4a' }), 'us')?.preview).toBe('https://audio.itunes.apple.com/x.m4a');
    expect(readSong({ kind: 'song' }, 'us')).toBeNull();
  });

  it('looks up many ids in as few requests as possible', async () => {
    const calls: URL[] = [];
    const apple = source(async (url) => {
      const u = new URL(String(url));
      calls.push(u);
      return answer(
        u.searchParams
          .get('id')!
          .split(',')
          .filter((id) => id !== '7')
          .map((id) => raw(Number(id))),
      );
    });
    const ids = Array.from({ length: 200 }, (_, i) => String(i + 1));
    const found = await apple.byIds([...ids, '5', 'not-an-id'], 'gb');
    expect(calls.map((c) => c.searchParams.get('id')!.split(',').length)).toEqual([150, 50]);
    expect(calls[0].searchParams.get('country')).toBe('GB');
    expect(found.size).toBe(199);
    expect(found.has('7')).toBe(false);
  });

  it('opens an album and says how many songs it should have', async () => {
    const apple = source(async () => answer([{ wrapperType: 'collection', collectionId: 5, trackCount: 3 }, raw(1), raw(2)]));
    const { songs, total } = await apple.album('5', 'us');
    expect([songs.length, total]).toEqual([2, 3]);
  });

  it('works out a storefront from the browser’s languages', () => {
    expect(likelyCountry(['en-GB', 'en'])).toBe('gb');
    expect(likelyCountry(['fr', 'fr-CA'])).toBe('ca');
    expect(likelyCountry(['en'])).toBe('us');
    expect(likelyCountry([])).toBe('us');
  });
});

describe('when Apple does not answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits when told to slow down, then carries on', async () => {
    let n = 0;
    const waits: number[] = [];
    const apple = source(async () => (++n <= 2 ? answer([], 403) : answer([raw(1)])));
    apple.onWait = (ms) => waits.push(ms);
    const result = apple.search('x', 'us');
    await vi.advanceTimersByTimeAsync(60000);
    expect((await result).length).toBe(1);
    expect(waits).toEqual([8000, 20000]);
  });

  it('gives up in the end and says why', async () => {
    const apple = source(async () => answer([], 403));
    const result = apple.search('x', 'us').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200000);
    const err = await result;
    expect(err).toBeInstanceOf(SourceError);
    expect((err as SourceError).reason).toBe('busy');
  });

  it('switches to the sandboxed fallback when direct requests are refused', async () => {
    let direct = 0;
    const asked: string[] = [];
    const apple = source(
      async () => {
        direct++;
        throw new TypeError('Failed to fetch');
      },
      {
        jsonp: async (url: string) => {
          asked.push(url);
          return { resultCount: 1, results: [raw(3)] };
        },
      },
    );
    expect((await apple.search('a', 'us'))[0].id).toBe('3');
    expect((await apple.search('b', 'us'))[0].id).toBe('3');
    // Two tries, then straight to the fallback from there on.
    expect(direct).toBe(2);
    expect(asked).toHaveLength(2);
  });

  it('reports a dead connection as such', async () => {
    const apple = source(
      async () => {
        throw new TypeError('Failed to fetch');
      },
      {
        jsonp: async () => {
          throw new Error('timed out');
        },
      },
    );
    await expect(apple.search('a', 'us')).rejects.toMatchObject({ name: 'SourceError', reason: 'offline' });
    await expect(fetchPreview('https://audio-ssl.itunes.apple.com/x.m4a', undefined, async () => new Response('', { status: 404 }))).rejects.toMatchObject({ reason: 'offline' });
  });
});
