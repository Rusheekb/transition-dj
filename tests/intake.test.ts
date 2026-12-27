import { describe, expect, it } from 'vitest';
import { camelotLabel, readKey } from '../src/lib/camelot';
import { MAX_INTAKE, NO_SONG, decodeText, parseLink, readCopiedPage, readIntake, readLength } from '../src/lib/intake';

const names = (text: string) => readIntake(text).songs.map((s) => [s.artist, s.title]);

describe('reading pasted songs', () => {
  it('reads tracklists however they are numbered or timed', () => {
    expect(
      names(`1. Daft Punk - Get Lucky (feat. Pharrell Williams) [Radio Edit]
[00:12:30] Fisher - Losing It [Catch & Release]
02) Bicep – Glue
• Overmono - So U Kno
3:45 Four Tet - Baby
12. 100 gecs - money machine
A-ha - Take On Me 3:48`),
    ).toEqual([
      ['Daft Punk', 'Get Lucky (feat. Pharrell Williams) [Radio Edit]'],
      ['Fisher', 'Losing It [Catch & Release]'],
      ['Bicep', 'Glue'],
      ['Overmono', 'So U Kno'],
      ['Four Tet', 'Baby'],
      ['100 gecs', 'money machine'],
      ['A-ha', 'Take On Me'],
    ]);
  });

  it('leaves names that only look like list numbers or notes alone', () => {
    expect(
      names(`99 Problems
50 Cent - In Da Club
blink-182 - All The Small Things
Stand By Me
Blinding Lights by The Weeknd
Bon Iver - 715 - CREEKS`),
    ).toEqual([
      ['', '99 Problems'],
      ['50 Cent', 'In Da Club'],
      ['blink-182', 'All The Small Things'],
      ['', 'Stand By Me'],
      ['The Weeknd', 'Blinding Lights'],
      ['Bon Iver', '715 - CREEKS'],
    ]);
  });

  const LIST = ['50 Cent - In Da Club', 'Daft Punk - One More Time', '99 Souls - The Girl Is Mine', 'FISHER - Losing It', 'Darude - Sandstorm'];
  const asNames = LIST.map((line) => line.split(' - '));

  it('takes the numbers off that count the songs, in whichever way they are written', () => {
    const ways: Record<string, (line: string, n: number) => string> = {
      '01 ': (line, n) => `0${n} ${line}`,
      '1 ': (line, n) => `${n} ${line}`,
      '1.': (line, n) => `${n}.${line}`,
      '01-': (line, n) => `0${n}-${line}`,
      '(1)': (line, n) => `(${n}) ${line}`,
      '[01]': (line, n) => `[0${n}] ${line}`,
      '#1': (line, n) => `#${n} ${line}`,
      '1 |': (line, n) => `${n} | ${line}`,
      'a cell of its own': (line, n) => `${n}\t${line}`,
      'a line of its own': (line, n) => `${n}\n${line}`,
      'a box of its own on a web page': (line, n) => `0${n}\n\n${line}\n`,
      'cells for everything': (line, n) => [n, ...line.split(' - ').reverse(), `4:0${n}`].join('\t'),
      'Track 1:': (line, n) => `Track ${n}: ${line}`,
      '1 in a box': (line, n) => `${n}\uFE0F\u20E3 ${line}`,
      '01 [00:00]': (line, n) => `0${n} [0${n}:00] ${line}`,
      'the sides of a record': (line, n) => `${'AABBC'[n - 1]}${n % 2 || 2} ${line}`,
      'from the middle of a list': (line, n) => `${n + 13} ${line}`,
      'with some taken out': (line, n) => `${[1, 2, 4, 5, 9][n - 1]} ${line}`,
      'names of files': (line, n) => `0${n} ${line}.mp3`,
      'paths of files': (line, n) => `"C:\\Music\\Set 1\\0${n}_${line.replace(/ /g, '_')}.wav"`,
    };
    for (const [way, write] of Object.entries(ways)) {
      const read = readIntake(LIST.map((line, i) => write(line, i + 1)).join('\n'));
      expect([read.songs.map((s) => [s.artist, s.title]), read.ordered], way).toEqual([asNames, true]);
    }
    // A chart is written from the last to the first.
    expect(names(LIST.map((line, i) => `${5 - i} ${line}`).join('\n'))).toEqual(asNames);
  });

  it('takes the list out of what stands around it, and keeps its order', () => {
    const read = readIntake(`2 hours of house from last night\n\n${LIST.map((line, i) => `0${i + 1} ${line}`).join('\n')}\n\nThanks for listening\nBook me for 2027`);
    expect([read.songs.map((s) => [s.artist, s.title]), read.ordered]).toEqual([asNames, true]);
    expect(read.skipped.map((s) => s.raw)).toEqual(['2 hours of house from last night', 'Thanks for listening', 'Book me for 2027']);
  });

  it('takes the key and the tempo off that DJ programs put in front of the names', () => {
    const [keys, tempi] = [['3A', '12B', '8A', '8A', '5A'], [124, 126.5, 124, 122, 128]];
    const both = (write: (line: string, i: number) => string) => {
      const { songs } = readIntake(LIST.map(write).join('\n'));
      expect(songs.map((s) => [s.artist, s.title])).toEqual(asNames);
      return [songs.map((s) => s.key && camelotLabel(s.key)), songs.map((s) => s.bpm)];
    };
    expect(both((line, i) => `${keys[i]} - ${tempi[i]} - ${line}`)).toEqual([keys, tempi]);
    expect(both((line, i) => `${i + 1}\t${tempi[i]}\t${keys[i]}\t${line}`)).toEqual([keys, tempi]);
    expect(both((line, i) => `[${keys[i]}] ${line}`)[0]).toEqual(keys);
    expect(both((line, i) => `${tempi[i]} ${line}`)[1]).toEqual(tempi);
    expect(names('8A - 124 - FISHER - Losing It')).toEqual([['FISHER', 'Losing It']]);
  });

  it('leaves names alone that begin with a number, also where there are several', () => {
    for (const lines of [
      ['50 Cent - In Da Club', '99 Souls - The Girl Is Mine', '112 - Dance With Me', '187 Lockdown - Gunman', '808 State - Pacific'],
      ['50 Cent - In Da Club', '50 Cent - Candy Shop', '50 Cent - P.I.M.P.', '50 Cent - 21 Questions'],
      ['2 Chainz - Birthday Song', '21 Savage - Bank Account', '6LACK - PRBLMS', 'U2 - One', 'U2 - Vertigo'],
      // From A to Z, they stand one after the other.
      ['2 Unlimited - No Limit', '3 Of A Kind - Baby Cakes', '4 Strings - Take Me Away', 'A-ha - Take On Me', 'Baccara - Yes Sir', 'Cher - Believe', 'Dido - Thank You'],
    ]) {
      expect(names(lines.join('\n'))).toEqual(lines.map((line) => line.split(' - ')));
    }
    expect(names('4 Minutes\n7 Rings\n9 to 5')).toEqual([['', '4 Minutes'], ['', '7 Rings'], ['', '9 to 5']]);
    expect(names('- [ ] FISHER - Losing It\n- [x] A-ha - Take On Me')).toEqual([['FISHER', 'Losing It'], ['A-ha', 'Take On Me']]);
  });

  it('picks up tempo and key notes without putting them in the name', () => {
    for (const line of ['Disclosure - Latch (8A, 122 BPM)', 'Disclosure - Latch [122 / 8A]', 'Disclosure - Latch | 122 bpm | 8A', 'Disclosure - Latch 8A 122 BPM', 'Disclosure - Latch 122 BPM 8A']) {
      const [song] = readIntake(line).songs;
      expect([song.artist, song.title, song.bpm, song.key && camelotLabel(song.key)], line).toEqual(['Disclosure', 'Latch', 122, '8A']);
    }
    // These are part of the name.
    expect(names('Artist - 7B')).toEqual([['Artist', '7B']]);
    expect(names('Artist - Song (2)')).toEqual([['Artist', 'Song (2)']]);
    expect(names('Artist - Song (Live 1999)')).toEqual([['Artist', 'Song (Live 1999)']]);
  });

  it('takes many links at once, with or without words beside them', () => {
    const read = readIntake(`https://open.spotify.com/track/0VjIjW4GlUZAMYd2vXMi3b?si=1
Kölsch - Grey https://youtu.be/5NV6Rdv1a3I
https://soundcloud.com/forss/flickermood, https://www.beatport.com/track/losing-it/10783519
https://open.spotify.com/playlist/37i9dQZF1DX4dyzvuaRJ0n
https://example.com/foo
w/ ID - ID`);
    expect(read.songs.map((s) => [s.link?.service, s.artist, s.title])).toEqual([
      ['spotify', '', ''],
      ['youtube', 'Kölsch', 'Grey'],
      ['soundcloud', 'forss', 'flickermood'],
      ['beatport', '', 'losing it'],
    ]);
    expect(read.collections.map((c) => c.link.kind)).toEqual(['playlist']);
    expect(read.skipped.map((s) => s.raw)).toEqual(['https://example.com/foo', 'w/ ID - ID']);
  });

  it('takes songs shared from an app, without what the app says about them', () => {
    const read = (text: string) => {
      const { songs, skipped } = readIntake(text);
      return [...songs.map((s) => [s.artist, s.title, s.link?.service, s.link?.id]), ...skipped.map((s) => s.reason)];
    };
    const losingIt = ['FISHER', 'Losing It', 'shazam', '1421265126'];
    expect(read('Losing It by FISHER https://www.shazam.com/song/1421265126/losing-it')).toEqual([losingIt]);
    expect(read('I used Shazam to discover Losing It by FISHER. https://www.shazam.com/en-us/song/1421265126/losing-it?tab=lyrics')).toEqual([losingIt]);
    expect(read('I just used #Shazam to discover Losing It by FISHER.\nhttp://shz.am/t415454085\n\nBicep - Glue')).toEqual([
      ['FISHER', 'Losing It', undefined, undefined],
      ['Bicep', 'Glue', undefined, undefined],
    ]);
    expect(read('Listen to Losing It by FISHER on #SoundCloud\nhttps://on.soundcloud.com/aBcD')).toEqual([['FISHER', 'Losing It', 'soundcloud', 'aBcD']]);
    // A song may be called that.
    expect(read('Listen to Your Heart by Roxette https://www.shazam.com/track/20095/listen-to-your-heart')).toEqual([['Roxette', 'Listen to Your Heart', 'shazam', 'track/20095']]);
    expect(read('Listen to Your Heart - Roxette\nhttps://youtu.be/5NV6Rdv1a3I')).toHaveLength(2);
    expect(read('https://www.shazam.com/gb/track/44291415/one-more-time-12-mix')).toEqual([['', 'one more time 12 mix', 'shazam', 'track/44291415']]);
    // Beside any other link, too, a name with an artist is a song. A word alone may be anything.
    expect(read('Fisher - Losing It https://1001.tl/abc')).toEqual([['Fisher', 'Losing It', undefined, undefined]]);
    expect(read('Tracklist: https://1001.tl/abc')).toEqual(['Not a link to a song, album or playlist this page knows']);
  });

  it('adds a song once however often it is pasted', () => {
    expect(readIntake('Bicep - Glue\nbicep  -  GLUE\nhttps://youtu.be/5NV6Rdv1a3I\nhttps://www.youtube.com/watch?v=5NV6Rdv1a3I&t=30').songs).toHaveLength(2);
  });

  it('reads a set that was copied from this page back in without what stands around the songs', () => {
    const list = [
      '01. FISHER - Losing It (125 BPM, 8A)',
      '    ↓ works, full mix at 3:10 into the next at 0:32: take the bass out early',
      '02. Bicep - Glue (130 BPM, 4A)',
      '03. Skepta - Shutdown',
      '',
      'Still to get:',
      '- FISHER - Losing It: https://music.apple.com/us/song/1',
      '- Bicep - Glue (not found on Apple Music)',
    ];
    const read = readIntake(list.join('\n'));
    expect(read.songs.map((s) => [s.artist, s.title, s.bpm, s.link])).toEqual([
      ['FISHER', 'Losing It', 125, undefined],
      ['Bicep', 'Glue', 130, undefined],
      ['Skepta', 'Shutdown', undefined, undefined],
    ]);
    expect([read.ordered, read.skipped]).toEqual([true, []]);
    // Somebody who copied only the songs that are still to get wants those.
    expect(readIntake(list.slice(5, 7).join('\r\n')).songs.map((s) => [s.artist, s.title, s.link?.id])).toEqual([['FISHER', 'Losing It', '1']]);
  });

  it('leaves out what stands above and between the songs of a list', () => {
    const read = (...lines: string[]) => {
      const { songs, skipped } = readIntake(lines.join('\n'));
      return [songs.map((s) => [s.artist, s.title].filter(Boolean).join(' - ')), skipped.map((s) => [s.raw, s.reason])];
    };
    expect(read('Tracklist:', '00:00 Inner City - Good Life', '03:45 Bicep - Glue', '07:30 ID - ID (Unreleased)', '11:10 ID - ID')).toEqual([
      ['Inner City - Good Life', 'Bicep - Glue'],
      [
        ['Tracklist:', NO_SONG],
        ['07:30 ID - ID (Unreleased)', 'An unidentified track'],
        ['11:10 ID - ID', 'An unidentified track'],
      ],
    ]);
    const songs = ['FISHER - Losing It', 'Strobe', 'Kölsch - Grey'];
    expect(read('SATURDAY @ THE BASEMENT', ...songs, '--- maybe later ---', 'Opus', '=== Set 2 ===', '## Closing', 'Encore (or not):', 'TRACK LIST', '-----')).toEqual([
      ['FISHER - Losing It', 'Strobe', 'Kölsch - Grey', 'Opus'],
      ['SATURDAY @ THE BASEMENT', '--- maybe later ---', '=== Set 2 ===', '## Closing', 'Encore (or not):', 'TRACK LIST'].map((raw) => [raw, NO_SONG]),
    ]);
    expect(read('00:00 Intro', '01:12 The xx - Intro', '05:30 Bicep - Glue', '[1:02:10] Outro')[1]).toEqual([['00:00 Intro', NO_SONG], ['[1:02:10] Outro', NO_SONG]]);
    // A line without an artist above songs that all have one is what the list is called.
    const four = ['A - One', 'B - Two', '-- warm up --', 'C - Three', 'https://youtu.be/5NV6Rdv1a3I'];
    expect(read('Birthday in Lisbon', ...four)[1]).toEqual([['Birthday in Lisbon', NO_SONG], ['-- warm up --', NO_SONG]]);
    expect(read('1. Strobe', ...four)[0]).toContain('Strobe');
    expect(read('Strobe', 'A - One', 'B - Two', 'Opus', 'C - Three', 'D - Four')[1]).toEqual([]);
  });

  it('finds the tracklist in what stands under a mix', () => {
    const read = readIntake(`🔥 SUMMER MIX 2024 🔥
Hope you enjoy this one!

Tracklist:
00:00 Intro
01:12 Fred again.. & Swedish House Mafia - Turn On The Lights again.. (feat. Future)
04:30 ID - ID [Afterlife]
07:45 Anyma & Chris Avantgarde - Eternity [AFTERLIFE]
w/ Empire Of The Sun - We Are The People (Acapella)
19:00 Tale Of Us & Vaal – Monument
23:40 Opus

Follow me:
Instagram: https://instagram.com/someone
Mixed live in one take, thank you for listening
#techno #melodictechno`);
    expect(read.songs.map((s) => s.title)).toEqual(['Turn On The Lights again.. (feat. Future)', 'Eternity [AFTERLIFE]', 'We Are The People (Acapella)', 'Monument', 'Opus']);
    expect(read.skipped.filter((s) => s.reason === NO_SONG)).toHaveLength(7);
    // Without times, what stands above the word is still about the list, and below it a song may have no artist.
    expect(readIntake('My new mix\nTRACKLIST\nBicep - Glue\nStrobe\nOpus').songs.map((s) => s.title)).toEqual(['Glue', 'Strobe', 'Opus']);
    expect(readIntake('Bicep - Glue\nStrobe\nTRACKLIST\nOpus').songs.map((s) => s.title)).toEqual(['Glue', 'Strobe', 'Opus']);
    // Text that was copied from a page can fall apart into lines, and then a length is no number in front of a song.
    expect(readIntake('1\nLosing It\nFISHER\n4:08\n2\nGlue\nBicep\n4:29\n3\nOpus\nEric Prydz\n9:03').songs).toHaveLength(6);
    expect(readIntake('1. Strobe\n2. Opus\n3. Glue\nBaby').songs).toHaveLength(4);
  });

  it('does not take songs for headings', () => {
    const songs = ['01. Warm Up:', '**FISHER - Losing It**', '- Bicep - Glue', '* Strobe', 'My Song', 'Song 2', 'B.O.T.A. (Baddest Of Them All)', '*NSYNC - Bye Bye Bye', '#1 Crush', '#Selfie', 'Unknown (To You)', 'Unknown T - Mission', 'Avicii - ID', 'Kygo - ID (Radio Edit)', 'ID (Someone Remix)', '50 Cent - In Da Club', '99 Luftballons', '- - Opus - -'];
    const read = readIntake(songs.join('\n'));
    expect(read.skipped).toEqual([]);
    expect(read.songs).toHaveLength(songs.length);
    // With nothing around it, it may be a song somebody looks for.
    for (const alone of ['Setlist', 'Losing It:', '-- Strobe --', 'Intro']) expect(readIntake(alone).songs).toHaveLength(1);
    expect(readIntake('FISHER - Losing It:\nhttps://tidal.com/browse/track/123456').songs[0]).toMatchObject({ artist: 'FISHER' });
  });

  it('says so when it leaves songs out', () => {
    const read = readIntake(Array.from({ length: MAX_INTAKE + 7 }, (_, i) => `Artist ${i} - Song ${i}`).join('\n'));
    expect(read.songs).toHaveLength(MAX_INTAKE);
    expect(read.skipped[0].raw).toBe('7 more');
  });

  it('takes a paragraph for a paragraph, and the first columns of a very wide row for the name', () => {
    const prose = 'It was a dark night and the DJ - who had played for six hours by then - put on another record. '.repeat(5);
    const { songs, skipped } = readIntake(`Fisher - Losing It\n${prose}\nhttps://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi ${prose}`);
    expect(songs.map((s) => [s.artist, s.title, s.link?.id])).toEqual([
      ['Fisher', 'Losing It', undefined],
      ['', '', '6ho0GyrWZN3mhi9zVRW7xi'],
    ]);
    expect(skipped).toEqual([{ raw: expect.stringMatching(/^It was a dark night.*…$/), reason: 'Too long to be the name of a song' }]);
    const row = ['Losing It', 'FISHER', 'Losing It - Single', '125.00', '4:08', ...Array.from({ length: 30 }, (_, i) => `C:/Music/Column ${i}`)].join('\t');
    expect(readIntake(row).songs).toMatchObject([{ title: 'Losing It', artist: 'FISHER' }]);
  });

  it('is not held up by lines that somebody leaned on a key for', () => {
    const began = performance.now();
    for (const sign of [' ', '-', ',', '.', '1 ', '(', '[a] ', '\t', 'https://x.test/', 'by '])
      for (const line of [`x${sign.repeat(8000)}a`, `x${sign.repeat(100)}a`, `https://youtu.be/dQw4w9WgXcQ${sign.repeat(8000)}a`]) readIntake(`${line}\nBicep - Glue`);
    readIntake('\n'.repeat(100_000));
    expect(performance.now() - began).toBeLessThan(2000);
  });

  it('reads nothing from nothing', () => {
    expect(readIntake('')).toEqual({ songs: [], collections: [], skipped: [] });
    expect(readIntake(' \n\n - \n').songs).toEqual([]);
  });
});

describe('reading exports', () => {
  it('reads a Spotify playlist exported as CSV', () => {
    const { songs } = readIntake(`"Track URI","Track Name","Album Name","Artist Name(s)","Energy","Key","Mode","Tempo"
"spotify:track:0VjIjW4GlUZAMYd2vXMi3b","Blinding Lights","After Hours","The Weeknd","0.73","1","1","171.005"
"spotify:track:2Foc5Q5nqNiosCNqttzHof","Say ""Yes"", Please","Alb","Some One;Other Two","0.8","9","0","124.0"`);
    expect(songs).toHaveLength(2);
    expect(songs[0]).toMatchObject({ title: 'Blinding Lights', artist: 'The Weeknd', bpm: 171.005, key: { pc: 1, mode: 'major' }, energy: 7 });
    expect(songs[0].link).toMatchObject({ service: 'spotify', id: '0VjIjW4GlUZAMYd2vXMi3b' });
    expect(songs[1]).toMatchObject({ title: 'Say "Yes", Please', artist: 'Some One', key: { pc: 9, mode: 'minor' }, energy: 8 });
  });

  it('finds the headings under a line about the file, as in the library of Shazam', () => {
    const read = readIntake('Shazam Library\nIndex,TagTime,Title,Artist,URL,TrackKey\n1,2026-11-03,"Losing It",FISHER,https://www.shazam.com/track/415454085/losing-it,415454085\n2,2026-11-02,"Glue",Bicep,https://www.shazam.com/song/1257126678/glue,1257126678\n');
    expect(read.songs.map((s) => [s.artist, s.title, s.link?.id])).toEqual([
      ['FISHER', 'Losing It', 'track/415454085'],
      ['Bicep', 'Glue', '1257126678'],
    ]);
    expect([read.ordered, read.skipped]).toEqual([undefined, []]);
  });

  it('reads rekordbox text and XML exports', () => {
    expect(readIntake(`#\tArtwork\tTrack Title\tArtist\tAlbum\tBPM\tTime\tKey\n1\t\tGlue\tBicep\tBicep\t129.98\t04:29\tDm`).songs[0]).toMatchObject({
      title: 'Glue',
      artist: 'Bicep',
      bpm: 129.98,
      key: { pc: 2, mode: 'minor' },
    });
    const xml = `<?xml version="1.0"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="1"><TRACK TrackID="1" Name="Rock &amp; Roll" Artist="A &quot;B&quot;" AverageBpm="124.00" Tonality="Am" Location="file://localhost/x.mp3"><TEMPO Inizio="0.1" Bpm="124.00"/></TRACK></COLLECTION><PLAYLISTS><NODE><TRACK Key="1"/></NODE></PLAYLISTS></DJ_PLAYLISTS>`;
    const { songs } = readIntake(xml);
    expect(songs).toHaveLength(1);
    expect(songs[0]).toMatchObject({ title: 'Rock & Roll', artist: 'A "B"', bpm: 124, key: { pc: 9, mode: 'minor' } });
  });

  it('reads playlist files and cells copied from a spreadsheet', () => {
    expect(names('#EXTM3U\n#EXTINF:269,Bicep - Glue\n/Music/bicep/glue.mp3\n/Music/Fisher - Losing It.mp3')).toEqual([
      ['Bicep', 'Glue'],
      ['Fisher', 'Losing It'],
    ]);
    expect(names('Get Lucky\tDaft Punk\nGlue\tBicep')).toEqual([
      ['Daft Punk', 'Get Lucky'],
      ['Bicep', 'Glue'],
    ]);
  });

  it('reads keys in every common notation', () => {
    const read = Object.fromEntries(['8A', '1m', '12d', 'Am', 'F#m', 'Db', 'Bbm', 'C# minor', 'A maj', 'B'].map((k) => [k, camelotLabel(readKey(k)!)]));
    expect(read).toEqual({ '8A': '8A', '1m': '8A', '12d': '7B', Am: '8A', 'F#m': '11A', Db: '3B', Bbm: '3A', 'C# minor': '12A', 'A maj': '11B', B: '1B' });
    expect(readKey('')).toBeUndefined();
    expect(readKey('Off Key')).toBeUndefined();
  });
});

describe('reading exports from more programs', () => {
  it('keeps the link and the length whichever columns they are in', () => {
    // Soundiiz puts an id column before the link.
    const [a] = readIntake('title,artist,album,isrc,platform,trackId,duration,addedDate,addedBy,url\nGlue,Bicep,Bicep,GBCFB1700123,deezer,908604612,269,,,https://www.deezer.com/track/908604612').songs;
    expect(a).toMatchObject({ title: 'Glue', artist: 'Bicep', isrc: 'GBCFB1700123', seconds: 269 });
    expect(a.link?.url).toBe('https://www.deezer.com/track/908604612');
    // TuneMyMusic has only a bare id.
    const [b] = readIntake('Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id\nGlue,Bicep,Bicep,Night,Playlist,,2aJDlirz6v2a4HREki98cP').songs;
    expect(b.link).toMatchObject({ service: 'spotify', kind: 'song', id: '2aJDlirz6v2a4HREki98cP' });
    // Exportify counts in milliseconds.
    expect(readIntake('Track URI,Track Name,Artist Name(s),Track Duration (ms)\nspotify:track:2aJDlirz6v2a4HREki98cP,Glue,Bicep,269000').songs[0].seconds).toBe(269);
    // The version has a column of its own in some.
    expect(readIntake('Title,Mix Name,Artist\nLosing It,Extended Mix,FISHER\nGlue,,Bicep').songs.map((x) => x.title)).toEqual(['Losing It (Extended Mix)', 'Glue']);
    expect(['4:29', '1:02:03', '269', '269000', '12', '', 'x', '0:05'].map((t) => readLength(t))).toEqual([269, 3723, 269, 269, undefined, undefined, undefined, undefined]);
    expect(readIntake('A-ha - Take On Me 3:48').songs[0].seconds).toBe(228);
  });

  it('offers the playlists inside a rekordbox collection, in their own order', () => {
    const track = (id: number, name: string) => `<TRACK TrackID="${id}" Name="${name}" Artist="Artist ${id}" AverageBpm="12${id}.00" Tonality="8A" TotalTime="24${id}" Location="file://localhost/${id}.mp3"/>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><DJ_PLAYLISTS Version="1.0.0"><PRODUCT Name="rekordbox"/><COLLECTION Entries="3">${track(1, 'One')}${track(2, 'Two')}${track(3, 'Three')}</COLLECTION>
<PLAYLISTS><NODE Type="0" Name="ROOT" Count="2"><NODE Name="Gigs" Type="0" Count="1"><NODE Name="Friday &amp; Saturday" Type="1" KeyType="0" Entries="2"><TRACK Key="3"/><TRACK Key="1"/></NODE></NODE>
<NODE Name="Empty" Type="1" KeyType="0" Entries="0"/><NODE Name="By file" Type="1" KeyType="1" Entries="1"><TRACK Key="file://localhost/2.mp3"/></NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>`;
    const read = readIntake(xml);
    expect(read.songs.map((x) => x.title)).toEqual(['One', 'Two', 'Three']);
    expect(read.songs[0]).toMatchObject({ bpm: 121, seconds: 241 });
    expect(read.playlists?.map((l) => [l.name, l.songs.map((x) => x.title)])).toEqual([
      ['Gigs / Friday & Saturday', ['Three', 'One']],
      ['By file', ['Two']],
    ]);
  });

  it('reads a Traktor collection', () => {
    const nml = `<?xml version="1.0"?><NML VERSION="19"><COLLECTION ENTRIES="2"><ENTRY TITLE="Glue" ARTIST="Bicep"><LOCATION DIR="/:Music/:" FILE="glue.mp3"/><INFO PLAYTIME="269" KEY="4m"/><TEMPO BPM="129.999863" BPM_QUALITY="100"/><MUSICAL_KEY VALUE="14"/></ENTRY>
<ENTRY TITLE="B&amp;B" ARTIST=""><INFO PLAYTIME="200"/></ENTRY></COLLECTION></NML>`;
    const { songs } = readIntake(nml);
    expect(songs[0]).toMatchObject({ title: 'Glue', artist: 'Bicep', bpm: 130, key: { pc: 2, mode: 'minor' }, seconds: 269 });
    expect(songs[1]).toMatchObject({ title: 'B&B', artist: '', bpm: undefined, key: undefined });
  });

  it('puts songs copied from a playlist page back together', () => {
    const row = (id: string, title: string, artist: string) =>
      `<div role="row"><span>1</span><a href="https://open.spotify.com/track/${id}"><img src="x.jpg"></a><a tabindex="-1" href="https://open.spotify.com/track/${id}"><div dir="auto">${title}</div></a><span><a href="https://open.spotify.com/artist/abc">${artist}</a>, <a href="https://open.spotify.com/artist/def">Somebody Else</a></span><a href="https://open.spotify.com/album/x1">The Album</a><div>4:29</div></div>`;
    const read = readCopiedPage(`<meta charset='utf-8'>${row('0VjIjW4GlUZAMYd2vXMi3b', 'Rock &amp; Roll', 'Bicep')}${row('2aJDlirz6v2a4HREki98cP', 'Losing It', 'FISHER')}`);
    expect(read?.songs.map((x) => [x.artist, x.title, x.link?.id])).toEqual([
      ['Bicep', 'Rock & Roll', '0VjIjW4GlUZAMYd2vXMi3b'],
      ['FISHER', 'Losing It', '2aJDlirz6v2a4HREki98cP'],
    ]);
    // One link in a sentence, or links whose text is only an address, are better read as text.
    expect(readCopiedPage('<p>Try <a href="https://youtu.be/5NV6Rdv1a3I">this one</a></p>')).toBeNull();
    expect(readCopiedPage('<a href="https://youtu.be/5NV6Rdv1a3I">https://youtu.be/5NV6Rdv1a3I</a><a href="https://youtu.be/5NV6Rdv1a3J">https://youtu.be/5NV6Rdv1a3J</a>')).toBeNull();
    expect(readCopiedPage('')).toBeNull();
  });

  it('puts them together too when a name stands open somewhere before, or a mark stands in the text', () => {
    const read = readCopiedPage('<a name="top"><a class="x" HREF=\'https://youtu.be/5NV6Rdv1a3I\'>Get Lucky < 3 <b>Mix</b></A><a href="https://youtu.be/dQw4w9WgXcQ" title="b">Never</a><a href="https://youtu.be/5NV6Rdv1a3J">');
    expect(read?.songs.map((x) => [x.title, x.link?.id])).toEqual([
      ['Get Lucky < 3 Mix', '5NV6Rdv1a3I'],
      ['Never', 'dQw4w9WgXcQ'],
    ]);
  });

  it('is done soon with files and pages that are broken all the way through', () => {
    const [xml, traktor] = ['<?xml version="1.0"?><DJ_PLAYLISTS><COLLECTION>', '<?xml version="1.0"?><NML><COLLECTION>'];
    const full = (part: string) => part.repeat(Math.ceil(300_000 / part.length));
    const files = [
      xml + full('<TRACK Name="x" '),
      `${xml}<TRACK ${full(' ')}`,
      `${xml}${full('<PLAYLISTS>')}`,
      `${xml}<TRACK Name="x"/><PLAYLISTS>${full('<NODE Name="x" ')}</PLAYLISTS>`,
      traktor + full('<ENTRY TITLE="x" ARTIST="y">'),
      traktor + full('<ENTRY TITLE="x" '),
      `#EXTM3U\n#EXTINF:${full('1')}`,
      `Title,Artist\nx,a${full(' ')}b`,
      full('https://a.b '),
      full(`${'?'.repeat(290)}a\n`),
      full(`${'- '.repeat(140)}a\n`),
    ];
    const link = '<a href="https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof">';
    const pages = [full(link), full('<a href '), full('<a href="x" ').replaceAll('<a h', ' h').replace(' h', '<a h'), `${link}${full('<')}</a>`, full('<')];
    for (const text of files) {
      const began = performance.now();
      readIntake(text);
      expect(performance.now() - began, text.slice(0, 90)).toBeLessThan(1000);
    }
    for (const html of pages) {
      const began = performance.now();
      readCopiedPage(html);
      expect(performance.now() - began, html.slice(0, 90)).toBeLessThan(1000);
    }
  });

  it('knows a track that nobody has named', () => {
    const { songs, skipped } = readIntake('ID - ID\nUnknown\n???\n[ID]\nID?\nAvicii - ID\nКино - ID\nUnknown T - Mission');
    expect(skipped.map((s) => s.raw)).toEqual(['ID - ID', 'Unknown', '???', '[ID]', 'ID?']);
    expect(songs.map((s) => `${s.artist} - ${s.title}`)).toEqual(['Avicii - ID', 'Кино - ID', 'Unknown T - Mission']);
  });

  it('decodes the encodings DJ programs write', () => {
    const text = '#\tTrack Title\tArtist\nÜber\tKölsch';
    const utf16 = (bom: boolean, big = false) => {
      const out = new Uint8Array((text.length + (bom ? 1 : 0)) * 2);
      const view = new DataView(out.buffer);
      if (bom) view.setUint16(0, 0xfeff, !big);
      for (let i = 0; i < text.length; i++) view.setUint16((i + (bom ? 1 : 0)) * 2, text.charCodeAt(i), !big);
      return out.buffer;
    };
    expect(decodeText(utf16(true))).toBe(text);
    expect(decodeText(utf16(true, true))).toBe(text);
    expect(decodeText(utf16(false))).toBe(text);
    expect(decodeText(new TextEncoder().encode(text).buffer as ArrayBuffer)).toBe(text);
    // "Kölsch" in the old Windows encoding is not valid UTF-8.
    expect(decodeText(new Uint8Array([0x4b, 0xf6, 0x6c, 0x73, 0x63, 0x68]).buffer)).toBe('Kölsch');
  });
});

describe('reading links', () => {
  it('keeps the secret part of a private SoundCloud link', () => {
    expect(parseLink('https://soundcloud.com/someone/unreleased/s-AbC123?si=x')).toMatchObject({ id: 'someone/unreleased/s-AbC123', url: 'https://soundcloud.com/someone/unreleased/s-AbC123' });
    expect(parseLink('https://soundcloud.com/forss/flickermood/recommended')?.id).toBe('forss/flickermood');
  });

  it('says what to do about links it cannot follow', () => {
    const why = readIntake('https://spotify.link/abc123\nhttps://open.spotify.com/artist/abc\nhttps://example.com/x').skipped.map((s) => s.reason);
    expect(why[0]).toMatch(/short link/i);
    expect(why[1]).toMatch(/artist/i);
    expect(why[2]).toMatch(/not a link to a song/i);
  });

  it('knows songs from playlists and albums', () => {
    const kinds = [
      'https://open.spotify.com/intl-de/track/2Foc5Q5nqNiosCNqttzHof',
      'spotify:album:1ATL5GLyefJaxhQzSPVrLX',
      'https://music.apple.com/us/album/blinding-lights/1488408555?i=1488408568',
      'https://music.apple.com/us/album/after-hours/1499378108',
      'https://www.deezer.com/en/track/908604612',
      'https://www.deezer.com/us/playlist/1111143121',
      'https://www.youtube.com/watch?v=4NRXx6U8ABQ&list=PLxyzxyz',
      'https://music.youtube.com/playlist?list=PLabcdefghijk',
      'https://soundcloud.com/forss/sets/soulhack',
      'https://bicep.bandcamp.com/track/glue',
    ].map((u) => {
      const l = parseLink(u);
      return l && `${l.service} ${l.kind} ${l.id}`;
    });
    expect(kinds).toEqual([
      'spotify song 2Foc5Q5nqNiosCNqttzHof',
      'spotify album 1ATL5GLyefJaxhQzSPVrLX',
      'apple song 1488408568',
      'apple album 1499378108',
      'deezer song 908604612',
      'deezer playlist 1111143121',
      'youtube song 4NRXx6U8ABQ',
      'youtube playlist PLabcdefghijk',
      'soundcloud playlist forss/sets/soulhack',
      'bandcamp song bicep.bandcamp.com/glue',
    ]);
  });

  it('refuses everything else', () => {
    for (const u of ['https://example.com/track/1', 'https://soundcloud.com/forss/likes', 'https://soundcloud.com/forss', 'https://open.spotify.com/artist/1', 'javascript:alert(1)', 'not a link', 'https://www.youtube.com/', 'https://evil.com/open.spotify.com/track/abc'])
      expect(parseLink(u), u).toBeNull();
  });
});

describe('telling a running order from a pile of songs', () => {
  const ordered = (text: string) => readIntake(text).ordered === true;
  it('believes numbers, cue times and playlist files', () => {
    expect(ordered('1. Fisher - Losing It\n2. Bicep - Glue\n3. Eric Prydz - Opus')).toBe(true);
    expect(ordered('01 - Fisher - Losing It\n02 - Bicep - Glue\n03 - Eric Prydz - Opus')).toBe(true);
    expect(ordered('[00:00] Fisher - Losing It\n[04:12] Bicep - Glue\n[1:09:30] Eric Prydz - Opus')).toBe(true);
    expect(ordered('My tracklist\n1) Fisher - Losing It\n2) Bicep - Glue\n3) Eric Prydz - Opus')).toBe(true);
    expect(ordered('#EXTM3U\n#EXTINF:213,Fisher - Losing It\n/a.mp3')).toBe(true);
    expect(ordered('position,title,artist\n1,Losing It,FISHER\n2,Glue,Bicep')).toBe(true);
  });
  it('treats everything else as a pile', () => {
    expect(ordered('Fisher - Losing It\nBicep - Glue\nEric Prydz - Opus')).toBe(false);
    expect(ordered('Track Name,Artist Name(s)\nLosing It,FISHER\nGlue,Bicep')).toBe(false);
    // Names that begin with a number, and lengths at the end.
    expect(ordered('50 Cent - In Da Club 3:13\n2Pac - Changes 4:29\n112 - Peaches & Cream 3:13')).toBe(false);
    expect(ordered('https://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi\nhttps://youtu.be/dQw4w9WgXcQ')).toBe(false);
  });
});
