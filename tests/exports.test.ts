import { describe, expect, it } from 'vitest';
import { parseDelimited, parseLink, readIntake } from '../src/lib/intake';
import { readShareHash, setCsv, setListText, shareHash, stillToGet, type SharedSet } from '../src/set/exports';
import { addSongs, attachFile, currentSet, emptyWorkspace, fromIntake, keptPairs, notePair, openSet, pairKey, patchSong, renameSet, setAside, type SetSong, type Workspace } from '../src/set/model';
import { withExamples } from '../src/set/examples';
import { openShared, sharedWords } from '../src/set/shared';

function set(text: string): Workspace {
  return addSongs(emptyWorkspace(), readIntake(text).songs.map(fromIntake)).ws;
}
const names = (ws: Workspace) => currentSet(ws).order.map((id) => [ws.songs[id].artist, ws.songs[id].title, ws.songs[id].bpm, ws.songs[id].key]);
/** The same set, with more known about the song at a place. */
const knowing = (ws: Workspace, i: number, what: Partial<SetSong>): Workspace => patchSong(ws, currentSet(ws).order[i], what);
const clip = (id: string, country = 'us'): Partial<SetSong> => ({ audio: { kind: 'apple', id, country }, page: `https://music.apple.com/${country}/album/some-album/1?i=${id}&uo=4` });
const file = (id: string): Partial<SetSong> => ({ audio: { kind: 'file', id } });
const allFiles = (ws: Workspace): Workspace => currentSet(ws).order.reduce((next, _id, i) => knowing(next, i, file(`f${i}`)), ws);

const AWKWARD = [
  'FISHER - Losing It (125 BPM, 8A)',
  'Fred again.. - Marea (we’ve lost dancing) (123 BPM, 9A)',
  'Eric Prydz - Opus - Four Tet Remix (126 BPM, 4A)',
  'Ed Sheeran - = (Deluxe)',
  'RÜFÜS DU SOL - Innerbloom, "live" (122 BPM, 9B)',
  '50 Cent - In Da Club (90 BPM)',
  'blink-182 - What’s My Age Again?',
].join('\n');

/** The same throws of the dice at every run, so that whatever fails can be looked at again. */
function dice(seed: number) {
  let n = seed;
  const throwOne = () => (n = (n * 48271) % 2147483647) / 2147483647;
  const upTo = (most: number) => Math.floor(throwOne() * most);
  return { upTo, one: <T>(of: ArrayLike<T>): T => of[upTo(of.length)] };
}

describe('a set list as text', () => {
  it('gives every song its number, name, tempo and key', () => {
    const lines = setListText(allFiles(set(AWKWARD))).split('\n');
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe('01. FISHER - Losing It (125 BPM, 8A)');
    expect(lines[5]).toBe('06. 50 Cent - In Da Club (90 BPM)');
    expect(lines[6]).toBe('07. blink-182 - What’s My Age Again?');
  });

  it('says between two songs that they work, and what was noted about them', () => {
    let ws = allFiles(set('FISHER - Losing It\nBicep - Glue\nEric Prydz - Opus\nBurial - Archangel\nRobyn - Dancing On My Own'));
    const [a, b, c, d, e] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', heard: true });
    ws = notePair(ws, b, c, { verdict: 'works', clips: true, note: ' wait for the vocal,\nthen go ' });
    ws = notePair(ws, c, d, { verdict: 'no', note: 'try it the other way round' });
    ws = notePair(ws, d, e, { verdict: 'maybe', heard: true });
    // A second choice, for a place that has a song already.
    ws = notePair(ws, a, c, { verdict: 'works', note: 'these two are not neighbours' });
    expect(setListText(ws)).toBe(
      [
        '01. FISHER - Losing It',
        '    ↓ works',
        '    ↓ also works: Eric Prydz - Opus',
        '02. Bicep - Glue',
        '    ↓ works, on clips: wait for the vocal, then go',
        '03. Eric Prydz - Opus',
        '    ↓ try it the other way round',
        '04. Burial - Archangel',
        '05. Robyn - Dancing On My Own',
      ].join('\n'),
    );
  });

  it('ends with the songs that are still to get, each with its page at Apple', () => {
    let ws = set('FISHER - Losing It\nBicep - Glue\nEric Prydz - Opus (Extended Mix)\nBurial - Archangel\nRobyn - Honey https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof\nMoby - Go\nPaper Suns');
    ws = knowing(ws, 0, clip('1440857781', 'gb'));
    ws = knowing(ws, 1, file('f1'));
    ws = knowing(ws, 2, { ...clip('77'), title: 'Opus', standsInFor: 'Extended Mix' });
    ws = knowing(ws, 3, { problem: 'not-found' });
    ws = knowing(ws, 6, { audio: { kind: 'demo', id: 'paper-suns' } });
    const text = setListText(ws);
    expect(text.split('\n\n')[1]).toBe(stillToGet(ws));
    expect(stillToGet(ws).split('\n')).toEqual([
      'Still to get:',
      '- FISHER - Losing It: https://music.apple.com/gb/album/some-album/1?i=1440857781&uo=4',
      '- Eric Prydz - Opus: https://music.apple.com/us/album/some-album/1?i=77&uo=4 (you asked for “Extended Mix”, this is another version)',
      '- Burial - Archangel (not found on Apple Music)',
      '- Robyn - Honey: https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof',
      '- Moby - Go',
    ]);
  });

  it('leaves that out when every song is the person’s own file', () => {
    const ws = allFiles(set('FISHER - Losing It\nBicep - Glue'));
    expect(stillToGet(ws)).toBe('');
    expect(setListText(ws)).toBe('01. FISHER - Losing It\n02. Bicep - Glue');
    expect(setListText(emptyWorkspace())).toBe('');
  });

  it('gives times to mix at for two files, and never when one of them is a clip', () => {
    let ws = allFiles(set('FISHER - Losing It\nBicep - Glue\nEric Prydz - Opus\nBurial - Archangel'));
    ws = knowing(ws, 3, clip('5'));
    const [a, b] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', note: 'loud' });
    const asked: string[] = [];
    const times = (from: string, to: string) => {
      asked.push(pairKey(from, to));
      return from === a ? { out: 252.4, in: 30 } : { out: 61, in: 0 };
    };
    const lines = setListText(ws, { times }).split('\n');
    expect(lines[1]).toBe('    ↓ works, full mix at 4:12 into the next at 0:30: loud');
    expect(lines[3]).toBe('    ↓ full mix at 1:01 into the next at 0:00');
    expect(lines[5]).toBe('04. Burial - Archangel');
    expect(asked).toEqual([pairKey(a, b), pairKey(b, currentSet(ws).order[2])]);
    expect(setListText(ws, { times: () => null }).split('\n')[1]).toBe('    ↓ works: loud');
  });

  it('gives a song its link for a name while nothing else is known about it', () => {
    const ws = set('https://tidal.com/browse/track/123\nA - One');
    expect(setListText(ws, { numbers: false })).toBe('01. https://tidal.com/browse/track/123\n02. A - One');
    expect(stillToGet(ws)).toBe('Still to get:\n- https://tidal.com/browse/track/123\n- A - One');
  });

  it('puts no dash before a title when there is no artist, or none that anybody could see', () => {
    const ws = knowing(knowing(set('A - One\nB - Two'), 0, { artist: '' }), 1, { artist: '\u202E' });
    expect(setListText(ws, { numbers: false })).toBe('01. One\n02. Two');
  });

  it('reads back as the same songs in the same order when it is names alone', () => {
    let ws = set(AWKWARD);
    const [a, b] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', note: 'now' });
    const text = setListText(ws, { numbers: false });
    expect(text.split('\n')[0]).toBe('01. FISHER - Losing It');
    const back = readIntake(text);
    expect(back.ordered).toBe(true);
    expect(back.songs.map((s) => [s.artist, s.title])).toEqual(names(ws).map(([artist, title]) => [artist, title]));
  });

  it('keeps everything that is not a song apart, so that the songs can be told from it', () => {
    let ws = set(AWKWARD);
    const { order } = currentSet(ws);
    for (let i = 1; i < order.length; i++) ws = notePair(ws, order[i - 1], order[i], { verdict: 'works', note: `Note - number ${i}` });
    const songs = setListText(ws).split('\nStill to get:')[0].split('\n').filter((line) => !/^\s*↓/.test(line)).join('\n');
    expect(readIntake(songs).ordered).toBe(true);
    expect(names(set(songs))).toEqual(names(ws));
  });
});

describe('a set as a spreadsheet', () => {
  const table = (ws: Workspace) => {
    const [head, ...rows] = parseDelimited(setCsv(ws).replace(/^\uFEFF/, ''), ',');
    return rows.map((row) => Object.fromEntries(head.map((name, i) => [name, row[i]])));
  };

  it('reads back as the same songs in the same order', () => {
    const ws = set(AWKWARD);
    const csv = setCsv(ws);
    const back = readIntake(csv);
    expect(back.ordered).toBe(true);
    expect(back.songs.map((s) => [s.artist, s.title, s.bpm, s.key])).toEqual(names(ws));
  });

  it('says whether each song is a file or a clip, and where Apple has it', () => {
    let ws = set('A - One\nB - Two\nC - Three https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof\nD - Four\nE - Five');
    ws = knowing(ws, 0, clip('11', 'gb'));
    // The file took the place of a clip, whose page is still known.
    ws = knowing(ws, 1, { ...clip('22'), ...file('f') });
    ws = knowing(ws, 3, { audio: { kind: 'demo', id: 'paper-suns' } });
    ws = knowing(ws, 4, { audio: { kind: 'apple', id: '55', country: 'de' } });
    const spotify = 'https://open.spotify.com/track/2Foc5Q5nqNiosCNqttzHof';
    expect(table(ws).map((row) => [row['Own file or clip'], row['Apple page'], row.URL])).toEqual([
      ['clip', 'https://music.apple.com/gb/album/some-album/1?i=11&uo=4', 'https://music.apple.com/gb/album/some-album/1?i=11&uo=4'],
      ['own file', 'https://music.apple.com/us/album/some-album/1?i=22&uo=4', 'https://music.apple.com/us/album/some-album/1?i=22&uo=4'],
      ['', '', spotify],
      ['example', '', ''],
      ['clip', 'https://music.apple.com/de/song/55', 'https://music.apple.com/de/song/55'],
    ]);
    // The link in the row is what finds the same recording again.
    expect(readIntake(setCsv(ws)).songs.map((s) => s.link?.id)).toEqual(['11', '22', '2Foc5Q5nqNiosCNqttzHof', undefined, '55']);
  });

  it('says of each song whether it works with the next one', () => {
    let ws = set('A - One\nB - Two\nC - Three\nD - Four\nE - Five');
    const [a, b, c, d, e] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', note: 'wait for the vocal, then go' });
    ws = notePair(ws, b, c, { verdict: 'no' });
    ws = notePair(ws, c, d, { heard: true });
    ws = notePair(ws, d, e, { verdict: 'maybe' });
    expect(table(ws).map((row) => [row['Works with the next song'], row.Note])).toEqual([
      ['yes', 'wait for the vocal, then go'],
      ['no', ''],
      ['', ''],
      ['', ''],
      ['', ''],
    ]);
  });

  it('keeps commas, quotes and line breaks inside their cell', () => {
    let ws = knowing(set('A - One\nB - Two'), 0, { title: 'One, "two"\r\n\tthree', artist: 'Tyler, The Creator' });
    const [a, b] = currentSet(ws).order;
    ws = notePair(ws, a, b, { note: 'first line\nsecond line' });
    expect(setCsv(ws).split('\r\n')).toHaveLength(4);
    expect(table(ws)[0]).toMatchObject({ Title: 'One, "two" three', Artist: 'Tyler, The Creator', Note: 'first line second line' });
  });

  it('cannot run anything when it is opened, wherever the program splits it', () => {
    const nasty = ['=HYPERLINK("http://x.example","click")', '@SUM(1)', '+1+1', '-2+3', '\t=1+1', ' \r\n=1+1', '＝1+1', '＋1', '－1', '＠x', 'fine;=1+1;fine', 'fine\n=1+1', 'fine; \t-1+1', 'fine;"=1+1";fine', '"=1+1', "=cmd|' /C calc'!A0"];
    for (const text of nasty) {
      let ws = knowing(set('A - B\nC - D'), 0, { title: text, artist: text });
      const [a, b] = currentSet(ws).order;
      ws = notePair(ws, a, b, { note: text });
      for (const separator of [',', ';', '\t']) {
        for (const cell of parseDelimited(setCsv(ws).replace(/^\uFEFF/, ''), separator).flat()) expect(cell.trim()).not.toMatch(/^[=+\-@＝＋－＠]/);
      }
    }
  });
});

describe('a set in a link', () => {
  const open = (shared: SharedSet, ws = emptyWorkspace()): Workspace => openShared(ws, shared).ws;
  const sent = (ws: Workspace) => readShareHash(shareHash(ws))!;
  /** Each song as it arrives: its number and country at Apple, or its artist and title. */
  const arrives = ({ order }: Pick<SharedSet, 'order'>) => order.map((s) => (s.asked.link ? [s.asked.link.id, s.asked.link.country] : [s.artist, s.title]));

  it('takes the place of the example songs, or a place beside the sets that are here, and is opened once only', () => {
    const shared = sent(set('Bicep - Glue\nFISHER - Losing It'));
    const names = (ws: Workspace) => ws.sets.map((s) => [s.name, s.order.length, s.auto]);
    const first = openShared(withExamples(emptyWorkspace()), shared);
    expect([names(first.ws), sharedWords(first.ws, first.known)]).toEqual([[['My set', 2, false]], 'This is “My set”, a set somebody sent you as a link.']);

    const mine = set('Forss - Flickermood');
    const second = openShared(mine, shared);
    expect(names(second.ws)).toEqual([['My set', 1, true], ['My set 2', 2, false]]);
    expect(sharedWords(second.ws, second.known)).toBe('This is “My set 2”, a set somebody sent you as a link. It is kept beside your own sets.');

    const again = openShared(openSet(second.ws, second.ws.sets[0].id), shared);
    expect([again.known, names(again.ws), currentSet(again.ws).name]).toEqual([true, names(second.ws), 'My set 2']);
    expect(sharedWords(again.ws, again.known)).toBe('The set in that link is here already. This is “My set 2”.');
  });

  it('carries songs, order, what was set aside and which pairs work', () => {
    let ws = set(AWKWARD);
    ws = knowing(ws, 0, clip('1440857781', 'gb'));
    ws = knowing(ws, 1, clip('1612345678901', 'gb'));
    ws = knowing(ws, 6, clip('7', 'gb'));
    const [a, b, c, d] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works' });
    ws = notePair(ws, b, c, { verdict: 'no', note: 'private' });
    ws = notePair(ws, c, d, { verdict: 'works' });
    ws = setAside(ws, currentSet(ws).order[5]);
    const hash = shareHash(ws);
    expect(hash).toMatch(/^#set=1\.gb\.My\+set\.[A-Za-z0-9%+~_-]+\.[A-Za-z0-9%+~-]+$/);
    expect(hash).not.toContain('private');

    const shared = readShareHash(hash)!;
    expect(shared.name).toBe('My set');
    const back = open(shared);
    const songs = currentSet(back).order.map((id) => back.songs[id]);
    expect(songs.map((s) => s.asked.link?.id ?? s.asked.text)).toEqual([
      '1440857781',
      '1612345678901',
      'Eric Prydz - Opus - Four Tet Remix',
      'Ed Sheeran - = (Deluxe)',
      'RÜFÜS DU SOL - Innerbloom, "live"',
      '7',
    ]);
    expect(songs[0].asked.link).toMatchObject({ service: 'apple', country: 'gb' });
    expect(songs[2]).toMatchObject({ artist: 'Eric Prydz', title: 'Opus - Four Tet Remix' });
    expect(currentSet(back).crate.map((id) => back.songs[id].title)).toEqual(['In Da Club']);
    const order = currentSet(back).order;
    expect(keptPairs(back)).toEqual([
      [order[0], order[1]],
      [order[2], order[3]],
    ]);
  });

  it('still opens links that were made before songs had a country of their own', () => {
    const old = readShareHash(
      '#set=1.gb.Friday%20warm%2Dup.ntukz9_kkp8zk1h-NEric%20Prydz%20%2D%20Opus%20%2D%20Four%20Tet%20Remix_NEd%20Sheeran%20%2D%20%3D%20%28Deluxe%29-NR%C3%9CF%C3%9CS%20DU%20SOL%20%2D%20Innerbloom%2C%20%22live%22-Nblink%2D182%20%2D%20What%E2%80%99s%20My%20Age%20Again%3F-NYOASOBI%20%2D%20%E5%A4%9C%E3%81%AB%E9%A7%86%E3%81%91%E3%82%8B-NJust%20A%20Title.N50%20Cent%20%2D%20In%20Da%20Club',
    )!;
    expect(old.name).toBe('Friday warm-up');
    expect(arrives(old)).toEqual([
      ['1440857781', 'gb'],
      ['1612345678901', 'gb'],
      ['Eric Prydz', 'Opus - Four Tet Remix'],
      ['Ed Sheeran', '= (Deluxe)'],
      ['RÜFÜS DU SOL', 'Innerbloom, "live"'],
      ['blink-182', 'What’s My Age Again?'],
      ['YOASOBI', '夜に駆ける'],
      ['', 'Just A Title'],
    ]);
    expect(arrives({ order: old.crate })).toEqual([['50 Cent', 'In Da Club']]);
    expect(old.works).toEqual([0, 2]);
  });

  it('gives a song its own country only where that differs from most of the others', () => {
    let ws = set('A - One\nB - Two\nC - Three\nD - Four');
    ws = knowing(ws, 0, clip('1440857781', 'us'));
    ws = knowing(ws, 1, clip('1440857782', 'gb'));
    ws = knowing(ws, 2, clip('1440857783', 'gb'));
    ws = setAside(knowing(ws, 3, clip('1440857784', 'jp')), currentSet(ws).order[3]);
    expect(shareHash(ws)).toBe('#set=1.gb.My+set.ntukz9US-ntukza-ntukzb.ntukzcJP');
    expect(arrives(sent(ws))).toEqual([['1440857781', 'us'], ['1440857782', 'gb'], ['1440857783', 'gb']]);
    expect(sent(ws).crate[0]).toMatchObject({ page: 'https://music.apple.com/jp/song/1440857784', asked: { link: { country: 'jp' } } });
  });

  it('sends a file that took the place of a clip by the number of that clip', () => {
    let ws = set('A - One\nB - Two (Extended Mix)\nC - Three\nD - Four');
    ws = knowing(ws, 0, { ...clip('1440857781', 'gb'), ...file('mine') });
    // The clip was of another version than the one that was asked for, and the file need not be.
    ws = knowing(ws, 1, { ...clip('1440857782', 'gb'), ...file('mine too'), title: 'Two' });
    ws = knowing(ws, 2, file('never had a clip'));
    // Apple has it, but without a clip.
    ws = knowing(ws, 3, { audio: null, page: clip('1440857784', 'gb').page, problem: 'no-clip' });
    expect(arrives(sent(ws))).toEqual([['1440857781', 'gb'], ['B', 'Two (Extended Mix)'], ['C', 'Three'], ['1440857784', 'gb']]);
    // The way it is remembered when the file is dropped on the song.
    const found = knowing(set('A - One'), 0, clip('1440857785', 'jp'));
    const dropped = attachFile(found, currentSet(found).order[0], { id: 'mine', title: 'One', artist: 'A', bpm: 124, key: { pc: 9, mode: 'minor' }, energy: 6, duration: 300 });
    expect(arrives(sent(dropped))).toEqual([['1440857785', 'jp']]);
  });

  it('sends songs that have no number by name, so that they can be looked for', () => {
    const ws = set('Burial - Archangel\nJust A Title\nhttps://tidal.com/browse/track/123\nhttps://music.apple.com/gb/album/x/1?i=99');
    const shared = sent(ws);
    expect(shared.order[0]).toMatchObject({ artist: 'Burial', title: 'Archangel', audio: null, asked: { text: 'Burial - Archangel', artist: 'Burial', title: 'Archangel' } });
    expect(shared.order[1]).toMatchObject({ artist: '', title: 'Just A Title' });
    // Known by their links alone, which is all there is to send.
    expect(shared.order[2].asked.link).toEqual(parseLink('https://tidal.com/browse/track/123'));
    expect(shared.order[3].asked.link).toMatchObject({ service: 'apple', id: '99', country: 'gb' });
    // And from there on to a third person.
    expect(arrives(sent(open(shared)))).toEqual(arrives(shared));
  });

  it('knows which part of a name is the artist, even with dashes in both', () => {
    let ws = set('A - One\nB - Two');
    ws = knowing(ws, 0, { artist: '', title: 'Song - Extended Mix', asked: { text: 'Song - Extended Mix', title: 'Song - Extended Mix', artist: '' } });
    ws = knowing(ws, 1, { artist: 'Nadia - Live', title: 'N~1 + 1 = 2_%41' });
    expect(arrives(sent(ws))).toEqual([['', 'Song - Extended Mix'], ['Nadia - Live', 'N~1 + 1 = 2_%41']]);
  });

  it('says which pairs were heard as whole songs and which only as clips', () => {
    let ws = set('A - One\nB - Two\nC - Three\nD - Four');
    for (const i of [0, 1, 2]) ws = knowing(ws, i, file(`f${i}`));
    const [a, b, c, d] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works' });
    ws = notePair(ws, b, c, { verdict: 'works', clips: true });
    ws = notePair(ws, c, d, { verdict: 'works' });
    const back = open(sent(ws));
    const { order } = currentSet(back);
    expect(order.slice(1).map((id, i) => back.pairs[pairKey(order[i], id)])).toEqual([{ verdict: 'works' }, { verdict: 'works', clips: true }, { verdict: 'works', clips: true }]);
  });

  it('leaves out the example songs of the page', () => {
    let ws = set('A - One\nB - Two\nC - Three');
    ws = knowing(ws, 1, { audio: { kind: 'demo', id: 'paper-suns' } });
    expect(arrives(sent(ws))).toEqual([['A', 'One'], ['C', 'Three']]);
  });

  it('stays short enough to send', () => {
    let ws = set(Array.from({ length: 60 }, (_, i) => `Artist ${i} - Song number ${i}`).join('\n'));
    for (let i = 0; i < 60; i++) ws = knowing(ws, i, clip(String(1440000000 + i * 977)));
    expect(shareHash(ws).length).toBeLessThan(500);
    for (let i = 0; i < 60; i += 2) ws = knowing(ws, i, clip(String(1440000000 + i * 977), ['gb', 'jp', 'de'][i % 3]));
    expect(shareHash(ws).length).toBeLessThan(600);
  });

  /** Sixty files that Apple knows nothing of, so that only their names can be sent. */
  function byName(names: string[]): Workspace {
    let ws = set(Array.from({ length: 60 }, (_, i) => `Artist ${i} - Song ${i}`).join('\n'));
    names.forEach((name, i) => {
      const [artist, title] = name.split(' - ');
      ws = knowing(ws, i, { ...file(`f${i}`), artist, title });
    });
    return ws;
  }
  /** Sixty different names out of fewer, so that repeating them does not make it easier than it is. */
  const sixty = (artists: string, titles: string) => Array.from({ length: 60 }, (_, i) => `${artists.split('|')[i % 15]} ${String.fromCharCode(65 + (i % 26))} - ${titles.split('|')[i % 20]} ${i * 37}`);

  it('stays short enough even when all it has are names, in whatever letters', () => {
    const lists = [
      sixty('Purple Disco Machine|Fred again..|The Blaze|Solomun|Bicep|Chris Lake|Peggy Gou|FISHER|Four Tet|Jamie xx|Honey Dijon|Moderat|KiNK|DJ Koze|Overmono', 'Hypnotized (Extended Mix)|Marea|Territory|Your Love Gives Me Gravity|Glue (Original Mix)|Turn Off the Lights|Starry Night|Losing It (Extended Mix)|Baby Again|Gosh|Works for Me|A New Error|Perth|Pick Up (12’’ Mix)|So U Kno|I Feel Love|Music Sounds Better|Cola (Club Mix)|Opus|Lose Control'),
      sixty('Кино|Земфира|Мумий Тролль|Сплин|Каста|Баста|Чайф|Ария|Алиса|Пикник|Браво|Мираж|Звери|Дельфин|Секрет', 'Группа крови|Искала|Утекай|Выхода нет|Вокруг шум|Сансара|Аргентина|Беспечный ангел|Трасса|Королевство кривых|Дорога в облака|Белые розы|Районы-кварталы|Весна|Моя любовь|Последний герой|Крылья|Варвара|Кукушка|Поворот'),
      sixty('米津玄師|宇多田ヒカル|椎名林檎|東京事変|星野源|サカナクション|藤井風|電気グルーヴ|あいみょん|ヨルシカ|スピッツ|久石譲|山下達郎|大貫妙子|尾崎豊', '夜に駆ける|馬と鹿|丸ノ内サディスティック|歌舞伎町の女王|閃光少女|不思議|新宝島|忘れられないの|死ぬのがいいわ|虹|マリーゴールド|裸の心|花に亡霊|空も飛べるはず|人生のメリーゴーランド|真夜中のドア|都会|地上の星|少年時代|春よ、来い'),
    ];
    for (const names of lists) {
      const hash = shareHash(byName(names));
      expect(hash).toMatch(/^#set=2\.[0-9A-Za-z]+$/);
      expect(hash.length).toBeLessThan(1700);
      expect(readShareHash(hash)!.order.map((s) => `${s.artist} - ${s.title}`)).toEqual(names);
    }
  });

  it('brings a long set across unchanged, with everything that a short one has', () => {
    let ws = byName(Array.from({ length: 58 }, (_, i) => `Ärtist, ${i} & “Co” - 50% ${'\\/|<>'[i % 5]} (Mix ${i}) ~ + . _`));
    ws = renameSet(knowing(knowing(ws, 58, clip('1440857781', 'gb')), 59, clip('1440857782', 'jp')), 'Eine lange Nacht: Теil 1');
    const { order } = currentSet(ws);
    for (const i of [0, 7, 57]) ws = notePair(ws, order[i], order[i + 1], { verdict: 'works' });
    ws = setAside(ws, order[30]);
    const hash = shareHash(ws);
    expect(hash).toMatch(/^#set=2\./);
    const shared = readShareHash(hash)!;
    expect(shared).toMatchObject({ name: 'Eine lange Nacht: Теil 1', works: [0, 7, 56], whole: [0, 7] });
    expect(arrives({ order: shared.crate })).toEqual([['Ärtist, 30 & “Co”', '50% \\ (Mix 30) ~ + . _']]);
    expect(arrives(shared)).toEqual(currentSet(ws).order.map((id, i) => (i < 57 ? [ws.songs[id].artist, ws.songs[id].title] : [['1440857781', 'gb'], ['1440857782', 'jp']][i - 57])));
  });

  it('still opens a long link that was made before', () => {
    // Not to be made anew when this fails: links like it have been sent to people.
    const shared = readShareHash(
      '#set=2.645i87RkVqIhK55W1HvFUG0GjAoPzIa0ubt9uKel4g2nqUQTRNT3gGNSqAUc3ikoOI9LZXPO9oi5QNU24ie1A4JtILpxmCxqkuONoq54hjhQMWLhtf1T2huUIlgYkURqZqOr54jwrvWv25uW2aodXc80A9jNpjidxo8AXigXU2wLVQY2wH3zBZBeY7ObKiGraU6cXdPgmQwLkPudkRE67iqXB9lXmgve1kefiwAEyd63wwZtYFh4bL8vX31HkEIa3TDffP1VfEsN7J4QjZeCtu0tc2RnZl3O0y4Ee3TbXSqzDwQ3xeSRJFRhY7B9WMobzST7JQ2exqYPSUrkA6ggenheyywvum99u',
    )!;
    expect(shared).toMatchObject({ name: 'Русский вечер', works: [0, 8], whole: [] });
    expect(arrives(shared)).toEqual([
      ['Кино', 'Группа крови'],
      ['Кино', 'Звезда по имени Солнце'],
      ['Земфира', 'Искала'],
      ['Земфира', 'Хочешь?'],
      ['1440857781', 'gb'],
      ['Мумий Тролль', 'Утекай'],
      ['Моральный кодекс', 'До свидания, мама'],
      ['Наутилус Помпилиус', 'Прогулки по воде'],
      ['Наутилус Помпилиус', 'Крылья'],
      ['Би-2', 'Полковнику никто не пишет'],
      ['Би-2', 'Варвара'],
    ]);
    expect(arrives({ order: shared.crate })).toEqual([['Сплин', 'Выхода нет']]);
  });

  it('gives nothing, and soon, when a long link has been damaged', () => {
    const { upTo, one } = dice(23);
    const whole = shareHash(byName(sixty('Bicep|Moderat|KiNK|FISHER|Solomun|Overmono|Gorgon City|Four Tet|DJ Koze|Robyn|Burial|Moby|Gala|Tiga|Boys Noize', 'Glue|Rusty Nails|Perth|Losing It|Vultora|So U Kno|Imagination|Baby|Pick Up|Honey|Archangel|Go|Freed|Sunglasses|Mayday|Opus|Cola|Gosh|Marea|Territory')));
    const start = performance.now();
    for (let round = 0; round < 40; round++) {
      const at = 7 + upTo(whole.length - 7);
      const letter = one('0123456789ABCXYZabcxyz');
      const damaged = [whole.slice(0, at), whole.slice(0, at) + whole.slice(at + 1), whole.slice(0, at) + letter + whole.slice(at), whole.slice(0, at) + letter + whole.slice(at + 1)][round % 4];
      if (damaged !== whole) expect(readShareHash(damaged)).toBeNull();
    }
    // Made by hand, to say as much as possible in as little as possible.
    for (const link of ['0'.repeat(20), 'z'.repeat(20), '0'.repeat(290_000), 'z'.repeat(290_000), '']) expect(readShareHash(`#set=2.${link}`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(3000);
    // What a chat puts behind a link does no harm.
    expect(readShareHash(`${whole}).`)!.order).toHaveLength(60);
  });

  it('marks the right pairs when a song in it was in the set under another name', () => {
    // The receiver has found "Two" before, so its number and its name are one song to them.
    const mine = knowing(set('B - Two'), 0, clip('200'));
    const shared = readShareHash('#set=1.us.x.2s-5k-NB~Two-8c_b4_NC~Three')!;
    const ws = open(shared, mine);
    const { order } = currentSet(ws);
    expect(order).toHaveLength(5);
    expect(keptPairs(ws)).toEqual([
      [order[2], order[3]],
      [order[3], order[4]],
    ]);
  });

  it('does so quickly, even for the longest set', () => {
    const shared = readShareHash(`#set=1.us.x.${Array.from({ length: 200 }, (_, i) => (i ? `NArtist+${i}~Song+${i}` : '2s')).join('_')}`)!;
    // One of them is in the set already under its number, so that no place can be relied on.
    const mine = knowing(set('Artist 150 - Song 150'), 0, clip('100'));
    const start = performance.now();
    const ws = open(shared, mine);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(currentSet(ws).order).toHaveLength(199);
    expect(keptPairs(ws).length).toBeGreaterThan(190);
  });

  it('leaves the answers of the person who opens it as they are', () => {
    let mine = set('A - One\nB - Two\nC - Three');
    const [a, b, c] = currentSet(mine).order;
    mine = notePair(mine, a, b, { verdict: 'no', note: 'never again' });
    mine = notePair(mine, b, c, { heard: true });
    const ws = open(readShareHash('#set=1.us.x.NA~One_NB~Two_NC~Three')!, mine);
    expect(ws.pairs[pairKey(a, b)]).toEqual({ verdict: 'no', note: 'never again' });
    expect(ws.pairs[pairKey(b, c)]).toEqual({ verdict: 'works', clips: true, heard: true });
  });

  it('is not fooled by other addresses or broken ones', () => {
    for (const hash of ['', '#library', '#set=', '#set=2.us.x.abc', '#set=1.us.x.', '#set=1.USA.x.abc', '#set=1.us.x.%%%-_-_', '#set=1.us', '#set=1...', '#set=1.us.x.N-N~-N+~+', `#set=1.us.x.N${'a'.repeat(400_000)}`]) expect(readShareHash(hash)).toBeNull();
    const odd = readShareHash('#set=1.us.%E0%A4%A.abc_ABC-N%20-Ngood_def')!;
    expect(odd.name).toBe('Shared set');
    expect(odd.order.map((s) => s.asked.link?.id ?? s.title)).toEqual(['13368', 'good', '17367']);
    // The song between "abc" and "good" could not be read, so nothing is claimed about its neighbours.
    expect(odd.works).toEqual([1]);
    expect(readShareHash('#set=1.us.x.abc-ABC_def')!.works).toEqual([]);
    // A bracket or full stop behind the link was taken along.
    expect(readShareHash('#set=1.us.x.abc_def).')!.works).toEqual([0]);
  });

  it('is not kept busy by an address that was made for that', () => {
    const start = performance.now();
    for (const sent of [`Nburial${'!'.repeat(60_000)}a`, `Nhttps%3A%2F%2Fexample%2Ecom+x${'+'.repeat(3000)}a`, `Nhttps%3A%2F%2Fexample%2Ecom${'%29'.repeat(30_000)}a`]) readShareHash(`#set=1.us.x.${sent}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('takes a song only once, and claims nothing about the songs beside the second one', () => {
    const shared = readShareHash('#set=1.us.x.abc_abc_def-NA~One_NB~Two_0abc_NC~Three.def-NC~Three-ghi')!;
    expect(arrives(shared).map(([first]) => first)).toEqual(['13368', '17367', 'A', 'B', 'C']);
    expect(shared.works).toEqual([2]);
    expect(arrives({ order: shared.crate })).toEqual([['21366', 'us']]);
    // One number in two shops is two songs, and a name can be a number as well.
    const twoShops = readShareHash('#set=1.us.x.ntukz9-Nhttps%3A%2F%2Fwww%2Edeezer%2Ecom%2Ftrack%2F1440857781-N~1440857781')!;
    expect(arrives(twoShops)).toEqual([['1440857781', 'us'], ['1440857781', undefined], ['', '1440857781']]);
  });

  it('asks only in countries where Apple has a store, and in few of them', () => {
    // Apple refuses any other, and the page would go on asking for as long as it is open.
    expect(arrives(readShareHash('#set=1.zz.x.abc-defGB-ghiQQ')!)).toEqual([['13368', 'us'], ['17367', 'gb'], ['21366', 'us']]);
    const everywhere = ['GB', 'DE', 'FR', 'IT', 'ES', 'JP', 'BR', 'MX', 'CA', 'AU', 'NZ', 'SE', 'NO', 'DK'].map((c, i) => `a${i}${c}`).join('-');
    const countries = new Set(readShareHash(`#set=1.us.x.${everywhere}`)!.order.map((s) => s.asked.link!.country));
    expect(countries.size).toBeLessThanOrEqual(9);
  });

  it('puts nothing on the page that hides, turns round or leads astray', () => {
    const shared = readShareHash('#set=1.us.a%00%E2%80%AEb%0Ac.Nx%0A%07%E2%80%AEy~%E2%81%A6z-Nhttps%3A%2F%2Fevil%2Eexample%2Fa-Njavascript%3Aalert%281%29-Nhttps%3A%2F%2Fopen%2Espotify%2Ecom%2Fplaylist%2F37i9dQZF1DX4dyzvuaRJ0n')!;
    expect(shared.name).toBe('a b c');
    expect(arrives(shared)).toEqual([['x y', 'z'], ['', 'javascript:alert(1)']]);
    expect(shared.order.every((s) => !s.page && !s.asked.link)).toBe(true);
    const long = readShareHash(`#set=1.us.${'n'.repeat(5000)}.N${'a'.repeat(5000)}~${'%F0%9F%98%80'.repeat(5000)}`)!;
    expect(long.name).toHaveLength(80);
    expect(long.order[0].artist.length).toBeLessThanOrEqual(120);
    expect(long.order[0].title).toMatch(/^(😀)+$/u);
    expect(long.order[0].title.length).toBeLessThanOrEqual(120);
  });

  it('sends names with half a character in them, or a number that is none, without giving up', () => {
    let ws = renameSet(set(`A - ${'x'.repeat(119)}😀 yes\nB - Two\nC - Three`), `${'x'.repeat(79)}😀`);
    ws = knowing(ws, 1, { title: 'Two \uD83D halves' });
    ws = knowing(ws, 2, { audio: { kind: 'apple', id: 'not a number', country: 'us' } });
    const shared = sent(ws);
    expect(shared.name).toBe('x'.repeat(79));
    expect(arrives(shared)).toEqual([['A', 'x'.repeat(119)], ['B', 'Two halves'], ['C', 'Three']]);
  });

  it('brings any name across unchanged', () => {
    const { upTo, one } = dice(7);
    const letters = [...'aZ09 -_.~+%&=#?/\\\'"“”’()[]{}<>|,;:!*@', 'é', 'ß', 'Ж', '夜', 'に', 'ع', '😀', '👨‍👩‍👧', 'ا', '٣'];
    const word = () => Array.from({ length: 1 + upTo(20) }, () => one(letters)).join('').replace(/\s+/g, ' ').trim() || 'x';
    for (let round = 0; round < 200; round++) {
      let ws = renameSet(set('A - One\nB - Two\nC - Three'), word());
      const given = [0, 1, 2].map((i) => [upTo(4) ? word() : '', `${round} ${i} ${word()}`]);
      given.forEach(([artist, title], i) => (ws = knowing(ws, i, { artist, title, asked: { text: title, title, artist } })));
      expect(sent(ws).name).toBe(currentSet(ws).name);
      expect(arrives(sent(ws))).toEqual(given);
    }
  });

  it('makes something sound out of whatever is left of a damaged link, or nothing at all', () => {
    const { upTo, one } = dice(11);
    const whole = '#set=1.gb.Friday+night.ntukz9_kkp8zk1hUS__NEric+Prydz~Opus+%2D+Four+Tet+Remix-NYOASOBI~%E5%A4%9C%E3%81%AB-NJust%20A%20%2D%20Title_ntukza.N50+Cent~In+Da+Club-abc';
    const bits = ['%', '_', '-', '.', '~', '+', 'N', 'GB', 'zz', '%E5', '%00', '%2D', '😀', '\n', ' ', '\u202E', '=', '#set=', '0', 'NN', '&', '"', '<'];
    let read = 0;
    for (let round = 0; round < 2000; round++) {
      let link = whole;
      for (let hits = 1 + upTo(6); hits > 0; hits--) {
        const at = upTo(link.length);
        link = link.slice(0, at) + (upTo(2) ? one(bits) : '') + link.slice(at + upTo(8));
      }
      const shared = readShareHash(link);
      if (!shared) continue;
      read++;
      const songs = [...shared.order, ...shared.crate];
      expect(songs.length).toBeGreaterThan(0);
      for (const text of [shared.name, ...songs.flatMap((s) => [s.title, s.artist, s.asked.text])]) {
        expect(text).not.toMatch(/[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u);
        expect(text.length).toBeLessThanOrEqual(243);
      }
      for (const s of songs) {
        expect(s.title || s.asked.link).toBeTruthy();
        if (s.asked.link) expect(parseLink(s.asked.link.url)).toMatchObject({ kind: 'song', id: s.asked.link.id });
      }
      for (const i of [...shared.works, ...shared.whole]) expect(shared.order[i + 1]).toBeDefined();
      if (round % 10 === 0) expect(readShareHash(shareHash(open(shared)))).not.toBeNull();
    }
    expect(read).toBeGreaterThan(1000);
  });

  it('reads no more than two hundred songs, however many there are', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `${(5000 + i).toString(36)}`).join('_');
    const shared = readShareHash(`#set=1.us.x.${many(3000)}.${many(9000).replaceAll('_', '-')}`)!;
    expect(shared.order).toHaveLength(200);
    expect(shared.works.at(-1)).toBe(198);
    // Those set aside are the same songs up to there, and none of them is taken twice.
    expect(shared.crate).toHaveLength(0);
  });
});
