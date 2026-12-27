import { describe, expect, it } from 'vitest';
import { MAX_NAME } from '../src/lib/intake';
import { LinkError, likelyArtist, loadSongIndex, matchSongs, normalise, oembedUrl, parseSongIndex, parseSongLink, plainWords, readLinkInfo, resolveSongLink, searchSongs, stripUploadNoise } from '../src/lib/links';

describe('song links', () => {
  it('recognises track links and tidies them', () => {
    expect(parseSongLink('https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof?si=abc123')).toEqual({
      provider: 'spotify',
      url: 'https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof',
    });
    expect(parseSongLink('https://open.spotify.com/intl-de/track/2Foc5Q5nqNiosCNqttzHof')?.url).toBe('https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof');
    expect(parseSongLink('https://www.youtube.com/watch?v=5NV6Rdv1a3I&list=PL123&t=42s')).toEqual({ provider: 'youtube', url: 'https://www.youtube.com/watch?v=5NV6Rdv1a3I' });
    expect(parseSongLink('https://youtu.be/5NV6Rdv1a3I?si=x')?.url).toBe('https://www.youtube.com/watch?v=5NV6Rdv1a3I');
    expect(parseSongLink('https://music.youtube.com/watch?v=5NV6Rdv1a3I')?.provider).toBe('youtube');
    expect(parseSongLink(' https://soundcloud.com/forss/flickermood?in=forss/sets/soulhack ')).toEqual({ provider: 'soundcloud', url: 'https://soundcloud.com/forss/flickermood' });
  });

  it('rejects everything that is not a single track link', () => {
    for (const text of [
      'get lucky daft punk',
      'https://open.spotify.com/album/4m2880jivSbbyEGAKfITCa',
      'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      'https://www.youtube.com/@somechannel',
      'https://soundcloud.com/forss',
      'https://soundcloud.com/forss/sets/soulhack',
      'https://example.com/watch?v=5NV6Rdv1a3I',
      'https://open.spotify.com/track/abc and more words',
      'javascript:alert(1)',
    ]) {
      expect(parseSongLink(text), text).toBeNull();
    }
  });

  it('builds the lookup address for each service', () => {
    expect(oembedUrl({ provider: 'spotify', url: 'https://open.spotify.com/track/abc' })).toBe('https://open.spotify.com/oembed?url=https%3A%2F%2Fopen.spotify.com%2Ftrack%2Fabc');
    expect(oembedUrl({ provider: 'youtube', url: 'https://www.youtube.com/watch?v=abcdef' })).toContain('https://www.youtube.com/oembed?format=json&url=');
    expect(oembedUrl({ provider: 'soundcloud', url: 'https://soundcloud.com/a/b' })).toContain('https://soundcloud.com/oembed?format=json&url=');
  });

  it('turns upload titles into song and artist', () => {
    expect(stripUploadNoise('Daft Punk - Get Lucky (Official Audio) [HD]')).toBe('Daft Punk - Get Lucky');
    expect(stripUploadNoise('Song (Purple Disco Machine Remix)')).toBe('Song (Purple Disco Machine Remix)');
    expect(readLinkInfo('youtube', 'Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams', 'DaftPunkVEVO')).toEqual({
      artist: 'Daft Punk',
      title: 'Get Lucky ft. Pharrell Williams',
    });
    expect(readLinkInfo('youtube', 'Get Lucky', 'Daft Punk - Topic')).toEqual({ title: 'Get Lucky', artist: 'Daft Punk' });
    expect(readLinkInfo('soundcloud', 'Flickermood by Forss', 'Forss')).toEqual({ title: 'Flickermood', artist: 'Forss' });
    // What Spotify really returns for a track: the title only, with no artist.
    expect(readLinkInfo('spotify', 'Get Lucky (Radio Edit) [feat. Pharrell Williams and Nile Rodgers]', '')).toEqual({
      title: 'Get Lucky (Radio Edit) [feat. Pharrell Williams and Nile Rodgers]',
      artist: '',
    });
  });

  it('asks the service for the name and reports failures', async () => {
    const calls: string[] = [];
    const ok = (async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return new Response(JSON.stringify({ title: 'Daft Punk - Get Lucky (Official Audio)', author_name: 'DaftPunkVEVO' }), { status: 200 });
    }) as typeof fetch;
    const link = parseSongLink('https://youtu.be/5NV6Rdv1a3I')!;
    await expect(resolveSongLink(link, ok)).resolves.toEqual({ artist: 'Daft Punk', title: 'Get Lucky', raw: 'Daft Punk - Get Lucky (Official Audio)', by: 'DaftPunk' });
    expect(calls).toEqual(['https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D5NV6Rdv1a3I']);

    // Whoever names a song at such length is up to something, and nothing after this has to deal with it.
    const endless = (async () => new Response(JSON.stringify({ title: '('.repeat(80_000), author_name: 'x'.repeat(80_000) }))) as typeof fetch;
    const began = performance.now();
    expect((await resolveSongLink(link, endless)).raw).toHaveLength(MAX_NAME);
    expect(performance.now() - began).toBeLessThan(500);

    const reason = (f: typeof fetch) =>
      resolveSongLink(link, f).then(
        () => 'resolved',
        (err: unknown) => (err instanceof LinkError ? err.reason : 'other error'),
      );
    // The service answered, and said no: a private, removed or mistyped link.
    expect(await reason((async () => new Response('Not Found', { status: 404 })) as typeof fetch)).toBe('rejected');
    expect(await reason((async () => new Response('Bad Request', { status: 400 })) as typeof fetch)).toBe('rejected');
    expect(await reason((async () => new Response(JSON.stringify({ html: '<iframe>' }), { status: 200 })) as typeof fetch)).toBe('rejected');
    expect(await reason((async () => new Response('<html>', { status: 200 })) as typeof fetch)).toBe('rejected');
    expect(await reason((async () => new Response('null', { status: 200 })) as typeof fetch)).toBe('rejected');
    // The service could not be asked: blocked, offline or overloaded.
    const blocked = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    expect(await reason(blocked)).toBe('unreachable');
    expect(await reason((async () => new Response('busy', { status: 503 })) as typeof fetch)).toBe('unreachable');
  });
});

describe('song database lookup', () => {
  const index = parseSongIndex({
    source: 'test',
    songs: [
      ['Get Lucky (feat. Pharrell Williams & Nile Rodgers) - Radio Edit', 'Daft Punk', 116, 6, 0, 81, 80],
      ['Get Lucky', 'Some Cover Band', 118, 2, 1, 60, 20],
      ['Lucky', 'Britney Spears', 95, 1, 1, 70, 60],
      ['Don’t Start Now', 'Dua Lipa', 124, 11, 0, 79, 97],
      ['Bésame Mucho', 'Andrea Bocelli', 100, 2, 0, 30, 40],
      ['Dancing With A Stranger (with Normani)', 'Sam Smith', 102, 8, 1, 52, 85],
    ],
  });

  it('normalises names for comparison', () => {
    expect(normalise('Get Lucky (feat. Pharrell Williams & Nile Rodgers) - Radio Edit')).toBe('get lucky');
    expect(normalise('Don’t Start Now')).toBe('don t start now');
    expect(normalise("Don't Start Now")).toBe('don t start now');
    expect(normalise('Bésame Mucho')).toBe('besame mucho');
    expect(normalise('Dancing With A Stranger (with Normani)')).toBe('dancing with a stranger');
  });

  it('keeps names apart in every alphabet', () => {
    expect(plainWords('Héllo — Wörld & (Friends)')).toBe('hello world and friends');
    expect(plainWords('Кино — Группа крови!')).toBe('кино группа крови');
    const names = ['夜に駆ける', '群青', 'ガラス', 'カラス', 'Кино', '방탄소년단', 'दिल', 'दुल', 'ليلى'];
    expect(new Set(names.map(plainWords)).size).toBe(names.length);
    expect(names.map(plainWords)).not.toContain('');
  });

  it('matches a link’s title and artist to the right song', () => {
    const m = matchSongs(index, 'Get Lucky ft. Pharrell Williams', 'Daft Punk');
    expect(m[0].song.artist).toBe('Daft Punk');
    expect(m[0].confidence).toBeGreaterThanOrEqual(0.9);
    // A different artist's song of the same name is not offered when the artist is known.
    expect(m.some((x) => x.song.artist === 'Some Cover Band')).toBe(false);
    expect(m.some((x) => x.song.title === 'Lucky')).toBe(false);
  });

  it('offers every version when the artist is unknown, best known first', () => {
    const m = matchSongs(index, 'Get Lucky (Radio Edit) [feat. Pharrell Williams and Nile Rodgers]', '');
    expect(m.map((x) => x.song.artist)).toEqual(['Daft Punk', 'Some Cover Band']);
  });

  it('says whose song a title most likely is, and whether it could as well be somebody else’s', () => {
    const songs = parseSongIndex({
      source: 'test',
      songs: [
        ['One More Time', 'Daft Punk', 123, 2, 1, 70, 82],
        ['One More Time', 'Craig David', 102, 9, 1, 80, 41],
        ['Hello', 'Adele', 79, 5, 0, 44, 84],
        ['Hello', 'Martin Solveig', 128, 0, 1, 90, 70],
        ['Hello', 'Adele, Somebody', 79, 5, 0, 44, 83],
        ['Glue', 'Bicep', 129, 4, 0, 60, 66],
      ],
    });
    expect(likelyArtist(songs, 'One More Time')).toEqual({ artist: 'Daft Punk', alone: true });
    expect(likelyArtist(songs, 'Hello')).toEqual({ artist: 'Adele', alone: false });
    expect(likelyArtist(songs, 'glue')).toEqual({ artist: 'Bicep', alone: true });
    expect(likelyArtist(songs, 'A Song Released In 2025')).toBeNull();
  });

  it('finds nothing for a song that is not in the table', () => {
    expect(matchSongs(index, 'A Song Released In 2025', 'New Artist')).toEqual([]);
    expect(matchSongs(index, '', '')).toEqual([]);
  });

  it('finds in the whole table exactly what comparing with every song would find', async () => {
    const whole = await loadSongIndex();
    expect(whole.songs.length).toBeGreaterThan(20_000);
    const overlap = (a: string, b: string) => {
      const [x, y] = [new Set(a.split(' ')), new Set(b.split(' '))];
      return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size);
    };
    const title = (want: string, have: string) => (want === have ? 1 : !want || !have ? 0 : want.startsWith(`${have} `) || have.startsWith(`${want} `) ? 0.85 : 0.8 * overlap(want, have));
    const artist = (want: string, have: string) => (!want ? 0.5 : want === have ? 1 : have.includes(want) || want.includes(have) ? 0.85 : !have ? 0 : overlap(want, have));
    const slowly = (t: string, a: string) => {
      const [wantTitle, wantArtist] = [normalise(t), normalise(a)];
      if (!wantTitle) return [];
      return whole.songs
        .map((song, i) => ({ song, t: title(wantTitle, whole.titles[i]), a: artist(wantArtist, whole.artists[i]) }))
        .filter((m) => m.t >= 0.6 && (!wantArtist || m.a >= 0.3))
        .map(({ song, t, a }) => ({ song, confidence: wantArtist ? 0.6 * t + 0.4 * a : 0.75 * t }))
        .sort((x, y) => y.confidence - x.confidence || y.song.popularity - x.song.popularity)
        .slice(0, 5);
    };
    const asked: [string, string][] = [];
    for (let i = 7; i < whole.songs.length; i += 1301) {
      const s = whole.songs[i];
      const words = s.title.split(' ');
      asked.push([s.title, s.artist], [s.title, ''], [`${s.title} (Extended Mix)`, `${s.artist} & Somebody`], [`${s.title} Live 2011`, s.artist], [words.slice(0, -1).join(' '), s.artist], [words.reverse().join(' '), s.artist]);
    }
    asked.push(['The', ''], ['You', 'Drake'], ['I Love You', ''], ['*', ''], ['Nothing Like This At All Anywhere', 'Nobody']);
    for (const [t, a] of asked) expect(matchSongs(whole, t, a), `${t} / ${a}`).toEqual(slowly(t, a));
  });

  it('searches by words in the title or artist, ignoring accents and case', () => {
    expect(searchSongs(index, 'dua start').map((s) => s.title)).toEqual(['Don’t Start Now']);
    expect(searchSongs(index, 'BESAME')[0].artist).toBe('Andrea Bocelli');
    expect(searchSongs(index, 'radio edit lucky')[0].artist).toBe('Daft Punk');
    expect(searchSongs(index, 'zzzz')).toEqual([]);
    expect(searchSongs(index, '   ')).toEqual([]);
  });

  it('reads tempo, key and energy from the table', () => {
    const dua = searchSongs(index, 'dua lipa')[0];
    expect(dua.bpm).toBe(124);
    expect(dua.key).toEqual({ pc: 11, mode: 'minor' });
    expect(dua.energy).toBe(8);
  });
});
