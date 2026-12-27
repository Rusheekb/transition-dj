import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppleSource, KNOWN_SONGS, SourceError, fetchPreview, likelyCountry, readSong } from '../src/lib/sources/apple';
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

  it('tells explicit and cleaned versions apart, and says whose song it is', () => {
    const [explicit, cleaned, plain] = ['explicit', 'cleaned', 'notExplicit'].map((trackExplicitness) => readSong(raw(1, { trackExplicitness, artistId: 480113 }), 'us')!);
    expect([explicit.explicit, explicit.clean]).toEqual([true, undefined]);
    expect([cleaned.explicit, cleaned.clean]).toEqual([false, true]);
    expect([plain.explicit, plain.clean]).toEqual([false, undefined]);
    expect(plain.artistId).toBe('480113');
  });

  it('lists everything by an artist, the explicit songs included', async () => {
    const calls: string[] = [];
    const apple = source(async (url) => {
      calls.push(String(url));
      return answer([{ wrapperType: 'artist', artistId: 480113, artistName: 'FISHER' }, raw(1), raw(2, { trackExplicitness: 'explicit' })]);
    });
    // The first row is the artist, not a song.
    expect((await apple.songsBy(['480113'], 'gb')).get('480113')!.map((s) => [s.id, s.explicit, s.country])).toEqual([
      ['1', false, 'gb'],
      ['2', true, 'gb'],
    ]);
    const sent = new URL(calls[0]);
    expect(sent.pathname).toBe('/lookup');
    expect(Object.fromEntries(sent.searchParams)).toEqual({ id: '480113', entity: 'song', limit: '200', country: 'GB' });
    expect(await apple.songsBy(['not-an-id'], 'gb')).toEqual(new Map());
    expect(calls).toHaveLength(1);
  });

  it('tells the songs of several artists apart by their place in the answer, not by the number on them', async () => {
    const calls: URL[] = [];
    const apple = source(async (url) => {
      calls.push(new URL(String(url)));
      return answer([
        { wrapperType: 'artist', artistId: 5, artistName: 'Fred again..' },
        raw(1, { artistId: 5 }),
        // Made with somebody who is named first, and so filed under them.
        raw(2, { artistId: 77 }),
        { wrapperType: 'artist', artistId: 6, artistName: 'Bicep' },
        raw(3, { artistId: 6 }),
      ]);
    });
    const lists = await apple.songsBy(['5', '6', '5', '9'], 'us', { each: 50 });
    expect([...lists].map(([artist, songs]) => [artist, songs.map((s) => s.id)])).toEqual([
      ['5', ['1', '2']],
      ['6', ['3']],
    ]);
    expect([calls[0].searchParams.get('id'), calls[0].searchParams.get('limit')]).toEqual(['5,6,9', '50']);
  });

  it('finds artists by name', async () => {
    const calls: string[] = [];
    const apple = source(async (url) => {
      calls.push(String(url));
      return answer([{ wrapperType: 'artist', artistId: 480113, artistName: 'FISHER' }, { wrapperType: 'artist', artistName: 'No Id' }, { wrapperType: 'artist', artistId: 9 }]);
    });
    expect(await apple.artists('Fisher', 'us')).toEqual([{ id: '480113', name: 'FISHER' }]);
    const sent = new URL(calls[0]);
    expect(sent.pathname).toBe('/search');
    expect(Object.fromEntries(sent.searchParams)).toEqual({ term: 'Fisher', entity: 'musicArtist', limit: '5', country: 'US' });
    expect(await apple.artists(' ', 'us')).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('works out a storefront from the browser’s languages', () => {
    expect(likelyCountry(['en-GB', 'en'])).toBe('gb');
    expect(likelyCountry(['fr', 'fr-CA'])).toBe('ca');
    expect(likelyCountry(['en'])).toBe('us');
    expect(likelyCountry([])).toBe('us');
  });

  it('takes the shop next door for countries that have none', () => {
    expect(likelyCountry(['en-IM', 'en-US'])).toBe('gb');
    expect(likelyCountry(['fr-MC'])).toBe('fr');
    expect(likelyCountry(['de-LI'])).toBe('ch');
    expect(likelyCountry(['fa-IR'])).toBe('us');
    expect(likelyCountry(['bn-BD'])).toBe('us');
    expect(likelyCountry(['zh-Hant-TW'])).toBe('tw');
  });
});

describe('when Apple does not answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits when told to slow down, then carries on', async () => {
    let n = 0;
    const waits: number[] = [];
    const apple = source(async () => (++n <= 3 ? answer([], 403) : answer([raw(1)])));
    apple.onWait = (ms) => waits.push(ms);
    const result = apple.search('x', 'us');
    await vi.advanceTimersByTimeAsync(7000);
    // Two short pauses are nothing to bother anybody with.
    expect([apple.heldFor > 0, apple.held]).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(apple.held).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await result).length).toBe(1);
    expect(waits).toEqual([3000, 5000, 8000]);
    expect(apple.held).toBe(false);
  });

  it('gives up after half a minute and says why', async () => {
    let n = 0;
    const apple = source(async () => (n++, answer([], 403)));
    const result = apple.search('x', 'us').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(29_000);
    const err = await result;
    expect(err).toBeInstanceOf(SourceError);
    expect((err as SourceError).reason).toBe('busy');
    expect(n).toBe(5);
  });

  it('goes on looking things up by number while searches are turned away', async () => {
    const asked: string[] = [];
    const apple = new AppleSource({
      sleep: async () => undefined,
      fetch: async (url) => {
        const { pathname } = new URL(String(url));
        asked.push(pathname);
        return pathname === '/search' ? answer([], 403) : answer([raw(1)]);
      },
    });
    void apple.search('x', 'us').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(apple.heldFor).toBeGreaterThan(0);
    const found = apple.byIds(['1'], 'us');
    await vi.advanceTimersByTimeAsync(100);
    expect((await found).size).toBe(1);
    expect(asked).toEqual(['/search', '/lookup']);
  });

  it('tells an empty answer about one song from no answers at all', async () => {
    const calls: string[] = [];
    let silent = false;
    const apple = source(async (url) => {
      calls.push(new URL(String(url)).search);
      return answer(silent || String(url).includes('nowhere') ? [] : [raw(1)]);
    });
    const known = `?id=${KNOWN_SONGS.join('%2C')}&entity=song&country=US`;

    // Nothing has been heard from Apple yet, so a song that is certainly there is asked for.
    expect(await apple.search('nowhere', 'us')).toEqual([]);
    expect(await apple.answering()).toBe(true);
    expect(calls.slice(1)).toEqual([known]);

    // That answer is still fresh, so there is no need to ask again.
    silent = true;
    expect(await apple.search('x', 'us')).toEqual([]);
    expect(await apple.answering()).toBe(true);
    expect(calls).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(await apple.answering()).toBe(false);
    silent = false;
    expect(await apple.answering()).toBe(true);
    expect(calls.slice(3)).toEqual([known, known]);
  });

  it('believes an empty answer for good only between two full ones without a minute of silence', async () => {
    let silent = false;
    const apple = source(async (url) => answer(silent || String(url).includes('nowhere') ? [] : [raw(1)]));
    const empty = async () => {
      await apple.search('nowhere', 'us');
      return Date.now();
    };
    // Before the first full answer, nobody knows.
    const first = await empty();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await apple.wasAnswering(first, first)).toBe(false);

    const second = await empty();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await apple.wasAnswering(second, second)).toBe(true);
    expect(await apple.wasAnswering(first, second)).toBe(false);

    // A minute of silence, and an answer again after it: what came back empty in that minute may be there.
    silent = true;
    const third = await empty();
    expect(await apple.wasAnswering(third, third)).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    silent = false;
    expect(await apple.wasAnswering(third, third)).toBe(false);
    const fourth = await empty();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await apple.wasAnswering(fourth, fourth)).toBe(true);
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
  });

  it('fetches a clip a second time when the connection broke off, and no more often than that', async () => {
    const clip = 'https://audio-ssl.itunes.apple.com/x.m4a';
    /** Gives these answers one after the other. */
    const giving = (...answers: (number | 'broken')[]) => {
      const get = async () => {
        const answer = answers[Math.min(get.asked++, answers.length - 1)];
        if (answer === 'broken') throw new TypeError('Failed to fetch');
        return new Response('sound', { status: answer });
      };
      get.asked = 0;
      return get;
    };
    for (const first of ['broken', 503] as const) {
      const once = giving(first, 200);
      const sound = fetchPreview(clip, undefined, once);
      await vi.advanceTimersByTimeAsync(400);
      expect(once.asked).toBe(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(new TextDecoder().decode(await sound)).toBe('sound');
      const always = giving(first);
      const none = expect(fetchPreview(clip, undefined, always)).rejects.toMatchObject({ name: 'SourceError', reason: 'offline' });
      await vi.advanceTimersByTimeAsync(5000);
      await none;
      expect([once.asked, always.asked]).toEqual([2, 2]);
    }
    // This one is gone for good, and no waiting brings it back.
    const gone = giving(404);
    await expect(fetchPreview(clip, undefined, gone)).rejects.toMatchObject({ name: 'NoSound' });
    // Nobody is waiting for this one any more.
    const stop = new AbortController();
    const left = giving('broken');
    stop.abort();
    await expect(fetchPreview(clip, stop.signal, left)).rejects.not.toMatchObject({ name: 'SourceError' });
    expect([gone.asked, left.asked]).toEqual([1, 1]);
  });
});
