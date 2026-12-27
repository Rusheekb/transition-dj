import { describe, expect, it } from 'vitest';
import { SURE, nameKey, namesIn, rankMatches, sameName, searchText, standsInFor, type Candidate, type Wanted } from '../src/lib/match';

const want = (artist: string, title: string, more: Partial<Wanted> = {}): Wanted => ({ artist, title, text: `${artist} ${title}`.trim(), ...more });
const have = (artist: string, title: string, more: Partial<Candidate> = {}): Candidate => ({ artist, title, playable: true, ...more });
const best = (w: Wanted, results: Candidate[]) => {
  const top = rankMatches(w, results)[0];
  return top ? { name: `${top.candidate.artist} – ${top.candidate.title}`, sure: top.confidence >= SURE } : null;
};

describe('choosing the song that was meant', () => {
  it('takes the original over covers, karaoke, live and altered copies', () => {
    const results = [
      have('Karaoke Universe', 'Losing It (Karaoke Version) [Originally Performed By Fisher]'),
      have('FISHER', 'Losing It (Live)'),
      have('Nightcore Lab', 'Losing It (Sped Up)'),
      have('Some Band', 'Losing It'),
      have('FISHER', 'Losing It'),
      have('FISHER', 'Losing It (Extended Mix)'),
    ];
    expect(best(want('Fisher', 'Losing It'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    // Upload notes, edit names and a swapped order do not matter.
    expect(best(want('Fisher', 'Losing It [Official Audio]'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    expect(best(want('Losing It', 'Fisher'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    expect(rankMatches(want('Fisher', 'Losing It'), results).map((m) => m.candidate.artist)).not.toContain('Some Band');
  });

  it('takes the remix that was asked for, and only then', () => {
    const results = [
      have('Rüfüs Du Sol', 'Innerbloom'),
      have('Rüfüs Du Sol', 'Innerbloom (What So Not Remix)'),
      have('Rüfüs Du Sol', 'Innerbloom (Lane 8 Remix)'),
      have('Rüfüs Du Sol', 'Innerbloom (Sasha Remix)'),
    ];
    expect(best(want('RUFUS DU SOL', 'Innerbloom'), results)?.name).toBe('Rüfüs Du Sol – Innerbloom');
    expect(best(want('RUFUS DU SOL', 'Innerbloom (Lane 8 Remix)'), results)).toEqual({ name: 'Rüfüs Du Sol – Innerbloom (Lane 8 Remix)', sure: true });
    // Only a different remix exists: offered, but not as a sure thing.
    expect(best(want('RUFUS DU SOL', 'Innerbloom (Solomun Remix)'), results)?.sure ?? false).toBe(false);
  });

  it('knows a named mix or edit from the plain song, though nobody calls it a remix', () => {
    const plain = [have('Robin S', 'Show Me Love'), have('Robin S', 'Show Me Love (Radio Edit)')];
    expect(best(want('Robin S', 'Show Me Love (Stonebridge Mix)'), plain)?.sure).toBe(false);
    expect(best(want('Robin S', 'Show Me Love (Stonebridge Mix)'), [...plain, have('Robin S', 'Show Me Love (Stonebridge Mix)')])).toEqual({
      name: 'Robin S – Show Me Love (Stonebridge Mix)',
      sure: true,
    });
    expect(best(want('FISHER', 'Losing It (Chris Lake Edit)'), [have('FISHER', 'Losing It')])?.sure).toBe(false);
    // Two remixers who share a first name.
    expect(best(want('FISHER', 'Losing It (Chris Lake Remix)'), [have('FISHER', 'Losing It (Chris Lorenzo Remix)')])?.sure ?? false).toBe(false);
    // These say how long it is, not whose it is.
    for (const same of ['Original Mix', 'Extended Mix', 'Radio Edit', 'Club Version', 'Full Length Version', '12" Mix']) {
      expect(best(want('Robin S', `Show Me Love (${same})`), plain.slice(0, 1)), same).toEqual({ name: 'Robin S – Show Me Love', sure: true });
    }
  });

  it('is not put off by brackets that belong to the name', () => {
    for (const [title, found] of [
      ['(It Goes Like) Nanana - Edit', '(It Goes Like) Nanana - Edit'],
      ['(It Goes Like) Nanana', '(It Goes Like) Nanana - Edit'],
      ['B.O.T.A. (Baddest Of Them All) - Edit', 'B.O.T.A. (Baddest Of Them All)'],
      ['BOTA (Chris Lake Remix)', 'B.O.T.A. (Baddest Of Them All) [Chris Lake Remix]'],
    ])
      expect(best(want('Eliza Rose', title), [have('Eliza Rose', found)]), title).toEqual({ name: `Eliza Rose – ${found}`, sure: true });
  });

  it('takes the length that was asked for when there are several', () => {
    const both = [have('FISHER', 'Losing It'), have('FISHER', 'Losing It (Radio Edit)'), have('FISHER', 'Losing It (Extended Mix)')];
    expect(best(want('FISHER', 'Losing It (Extended Mix)'), both)?.name).toBe('FISHER – Losing It (Extended Mix)');
    expect(best(want('FISHER', 'Losing It (Radio Edit)'), both)?.name).toBe('FISHER – Losing It (Radio Edit)');
    // Nothing said: the usual one, and not the long one, whose clip is often only its intro.
    expect(best(want('FISHER', 'Losing It'), both)?.name).toBe('FISHER – Losing It');
    expect(best(want('FISHER', 'Losing It'), [both[2], both[0]])?.name).toBe('FISHER – Losing It');
  });

  it('says which version was asked for when another one stands in', () => {
    expect(standsInFor('Losing It (Extended Mix)', 'Losing It')).toBe('Extended Mix');
    expect(standsInFor('Losing It - Extended Mix', 'Losing It (Extended Mix)')).toBeNull();
    expect(standsInFor('Losing It (Original Mix)', 'Losing It')).toBeNull();
    expect(standsInFor('Losing It', 'Losing It (Radio Edit)')).toBeNull();
    expect(standsInFor('Glue (Hammer Remix)', 'Glue')).toBe('Hammer Remix');
    expect(standsInFor('Glue (Hammer Remix)', 'Glue [Hammer Remix]')).toBeNull();
    expect(standsInFor('Glue (Hammer Remix)', 'Glue (Sasha Remix)')).toBe('Hammer Remix');
    expect(standsInFor('Starry Night (Live)', 'Starry Night')).toBe('Live');
    expect(standsInFor('B.O.T.A. (Baddest Of Them All)', 'B.O.T.A.')).toBeNull();
  });

  it('asks when a live take or a cut from a DJ mix stands in for the song', () => {
    expect(best(want('Peggy Gou', 'Starry Night (Live)'), [have('Peggy Gou', 'Starry Night')])?.sure).toBe(false);
    expect(best(want('Peggy Gou', 'Starry Night'), [have('Peggy Gou', 'Starry Night (Mixed)')])?.sure ?? false).toBe(false);
    expect(best(want('Peggy Gou', 'Starry Night'), [have('Peggy Gou', 'Starry Night (Mix Cut)'), have('Peggy Gou', 'Starry Night')])?.name).toBe('Peggy Gou – Starry Night');
  });

  it('takes a file without an artist for a possible match, and a sure one only when the length agrees', () => {
    const file = (seconds: number) => [have('', 'Losing It', { seconds })];
    expect(best(want('FISHER', 'Losing It', { seconds: 248 }), file(370))).toEqual({ name: ' – Losing It', sure: false });
    expect(best(want('FISHER', 'Losing It', { seconds: 248 }), file(248))).toEqual({ name: ' – Losing It', sure: true });
    expect(best(want('FISHER', 'Losing It', { seconds: 248 }), [have('', 'Stop It', { seconds: 248 })])?.sure ?? false).toBe(false);
  });

  it('reads artist credits written in different ways', () => {
    const cases: [Wanted, Candidate][] = [
      [want('Disclosure', 'Latch'), have('Disclosure & Sam Smith', 'Latch (feat. Sam Smith)')],
      [want('Daft Punk', 'Get Lucky (feat. Pharrell Williams) [Radio Edit]'), have('Daft Punk', 'Get Lucky (Radio Edit - feat. Pharrell Williams and Nile Rodgers)')],
      [want('A$AP Rocky', 'Praise the Lord'), have('ASAP Rocky', 'Praise The Lord (Da Shine) [feat. Skepta]')],
      [want('Beyonce', 'CUFF IT'), have('Beyoncé', 'CUFF IT')],
      [want('Peggy Gou', '(It Goes Like) Nanana'), have('Peggy Gou', '(It Goes Like) Nanana (Edit)')],
      [want('Bon Iver', '715 - CREEKS'), have('Bon Iver', '715 - CR∑∑KS')],
      [want('Fred again..', 'Delilah (pull me out of this)'), have('Fred again..', 'Delilah (pull me out of this)')],
      [want('Bicep', 'Glue'), have('BICEP', 'Glue')],
      [want('YOASOBI', '夜に駆ける'), have('YOASOBI', '夜に駆ける')],
    ];
    for (const [w, h] of cases) expect(best(w, [h]), `${w.artist} – ${w.title}`).toEqual({ name: `${h.artist} – ${h.title}`, sure: true });
  });

  it('works from words in any order, but is not sure from a title alone', () => {
    const results = [have('FISHER', 'Losing It'), have('Anna Clendening', 'Losing It')];
    const line = (text: string): Wanted => ({ title: text, artist: '', text });
    expect(best(line('losing it fisher'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    expect(best(line('fisher losing it'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    expect(best(line('losing it anna clendening'), results)).toEqual({ name: 'Anna Clendening – Losing It', sure: true });
    // Many songs share a name; the best known comes first, and the match is flagged.
    const alone = rankMatches(line('Losing It'), results);
    expect(alone.map((m) => m.candidate.artist)).toEqual(['FISHER', 'Anna Clendening']);
  });

  it('tells songs in other alphabets apart, down to the small signs', () => {
    const results = [have('ヨルシカ', 'カラス'), have('ヨルシカ', 'ガラス'), have('ヨルシカ', '花')];
    expect(best(want('ヨルシカ', 'ガラス'), results)?.name).toBe('ヨルシカ – ガラス');
    expect(rankMatches(want('ヨルシカ', 'ガラス'), results).map((m) => m.confidence > 0.95)).toEqual([true]);
    expect(best(want('Кино', 'Группа крови'), [have('Кино', 'Пачка сигарет'), have('КИНО', 'Группа Крови')])).toEqual({ name: 'КИНО – Группа Крови', sure: true });
  });

  it('forgives small typos and nothing larger', () => {
    expect(best(want('Fischer', 'Loosing It'), [have('FISHER', 'Losing It')])?.name).toBe('FISHER – Losing It');
    expect(best(want('Bicep', 'Glue'), [have('Bicep', 'Apricots'), have('Glue', 'Sticky')])).toBeNull();
    expect(best(want('Bicep', 'Glue'), [have('Bicep', 'Blue')])?.sure ?? false).toBe(false);
    expect(best(want('Four Tet', 'Baby'), [have('Justin Bieber', 'Baby (feat. Ludacris)')])).toBeNull();
  });

  it('trusts a recording code over any spelling, and prefers results it can play', () => {
    expect(rankMatches(want('X', 'Y', { isrc: 'USUG11904206' }), [have('The Weeknd', 'Blinding Lights', { isrc: 'US-UG1-19-04206' })])[0].confidence).toBeGreaterThan(0.99);
    const results = [have('Bicep', 'Glue', { playable: false }), have('Bicep', 'Glue (Original Mix)')];
    expect(rankMatches(want('Bicep', 'Glue'), results)[0].candidate.title).toBe('Glue (Original Mix)');
  });

  it('uses the length to tell edits apart', () => {
    const results = [have('Bicep', 'Glue', { seconds: 180 }), have('Bicep', 'Glue', { seconds: 269 })];
    expect(rankMatches(want('Bicep', 'Glue', { seconds: 268 }), results)[0].candidate.seconds).toBe(269);
  });
});

describe('songs that are easily taken for another', () => {
  /** What is asked for, what a shop has, and which of it is right: its number, or none. */
  const cases: [why: string, artist: string, title: string, shop: string[], right: number | null][] = [
    ['another act that shares a word of its name', 'The Weeknd', 'The Hills', ['The Kiffness – The Hills', 'Our Last Night – The Hills'], null],
    ['another act with the same first name', 'Adam Port', 'Move', ['Adam Lambert – Move', 'Little Mix – Move'], null],
    ['another DJ', 'DJ Koze', 'Pick Up', ['DJ Pierre – Pick Up', 'Average White Band – Pick Up the Pieces'], null],
    ['another singer whose name begins the same', 'Robin Schulz', 'Show Me Love', ['Robin S. – Show Me Love'], null],
    ['a short form of the name', 'Chemical Bros', 'Galvanize', ['The Chemical Brothers – Galvanize'], 0],
    ['part of the name', 'Rufus', 'Innerbloom', ['RÜFÜS DU SOL – Innerbloom'], 0],
    ['the name without its article', 'Prodigy', 'Breathe', ['The Corrs – Breathe', 'The Prodigy – Breathe'], 1],
    ['a new recording of an old hit', 'Corona', 'The Rhythm Of The Night', ['Corona – The Rhythm of the Night (Rerecorded)', 'Corona – The Rhythm of the Night'], 1],
    ['the same in other words', 'Vengaboys', 'Boom Boom Boom Boom', ['Vengaboys – Boom, Boom, Boom, Boom!! (New Recording)'], null],
    ['a concert named after its year', 'Daft Punk', 'Harder Better Faster Stronger', ['Daft Punk – Harder, Better, Faster, Stronger (Alive 2007)', 'Daft Punk – Harder, Better, Faster, Stronger'], 1],
    ['played without its drums', 'Moloko', 'Sing It Back', ['Moloko – Sing It Back (Unplugged)'], null],
    ['made faster', 'ATB', '9 PM (Till I Come)', ['ATB – 9 PM (Till I Come) [Fast]', 'ATB – 9 PM (Till I Come)'], 1],
    ['its second part', 'Kerri Chandler', 'Bar A Thym', ['Kerri Chandler – Bar a Thym (Part 2)'], null],
    ['a similar title by the same artist', 'Calvin Harris', 'Feel So Close', ['Calvin Harris – Feel So Good', 'Calvin Harris – Feels'], null],
    ['one word less', 'deadmau5', 'I Remember', ['deadmau5 – Remember'], null],
    ['brackets left out', 'Peggy Gou', 'It Goes Like Nanana', ['Peggy Gou – (It Goes Like) Nanana', 'Peggy Gou – (It Goes Like) Nanana [Edit]'], 0],
    ['a length in one word', 'Purple Disco Machine', 'Hypnotized (Extended)', ['Purple Disco Machine – Hypnotized', 'Purple Disco Machine – Hypnotized (Extended Mix)'], 1],
    ['a length without brackets', 'FISHER', 'Losing It Extended Mix', ['FISHER – Losing It', 'FISHER – Losing It (Extended)'], 1],
    ['the remixer named as the artist', 'Four Tet', 'Opus (Four Tet Remix)', ['Eric Prydz – Opus', 'Eric Prydz – Opus (Four Tet Remix)'], 1],
    ['no separator at all', '', 'fisher losing it extended mix', ['FISHER – Losing It', 'FISHER – Losing It (Extended)'], 1],
  ];
  it.each(cases)('%s: %s – %s', (_why, artist, title, shop, right) => {
    const results = shop.map((s) => have(s.split(' – ')[0], s.split(' – ')[1]));
    const found = best(artist ? want(artist, title) : { artist: '', title, text: title }, results);
    if (right === null) expect(found?.sure ?? false).toBe(false);
    else expect(found).toEqual({ name: shop[right], sure: true });
  });

  it('knows an exact name from one that is only close', () => {
    expect(sameName(want('Zedd', 'Stay'), have('Zedd', 'Stay'))).toBe(true);
    expect(sameName(want('Zedd', 'Stay (Extended Mix)'), have('Zedd', 'STAY [feat. Alessia Cara]'))).toBe(true);
    expect(sameName(want('Zedd', 'Stay'), have('Zedd', 'Stay High'))).toBe(false);
    expect(sameName(want('Losing It', 'FISHER'), have('FISHER', 'Losing It'))).toBe(true);
    expect(sameName({ artist: '', title: 'daft punk one more time', text: 'daft punk one more time' }, have('Daft Punk', 'One More Time'))).toBe(true);
  });
});

describe('whose songs to look through', () => {
  it('writes a name one way, however it is spelled', () => {
    for (const name of ['RÜFÜS DU SOL', 'Rufus du Sol', 'rüfüs  du sol']) expect(nameKey(name)).toBe('rufus du sol');
    expect(nameKey('Above & Beyond')).toBe(nameKey('Above and Beyond'));
  });

  it('tries a credit as one act first, and then everybody in it', () => {
    expect(namesIn('Chase & Status')).toEqual(['chase and status', 'chase', 'status']);
    expect(namesIn('CamelPhat feat. Elderbrook')).toContain('elderbrook');
    expect(namesIn('FISHER (OZ)')).toEqual(['fisher']);
    expect(namesIn('Bicep')).toEqual(['bicep']);
    expect(namesIn('')).toEqual([]);
  });
});

describe('what is sent to a music search', () => {
  it('leaves out what makes searches miss', () => {
    expect(searchText(want('Daft Punk', 'Get Lucky (feat. Pharrell Williams) [Official Video]'))).toBe('Daft Punk Get Lucky');
    expect(searchText(want('Rüfüs Du Sol', 'Innerbloom (Lane 8 Remix)'))).toBe('Rüfüs Du Sol Innerbloom Lane 8 Remix');
    expect(searchText({ title: 'losing it fisher', artist: '', text: 'losing it fisher' })).toBe('losing it fisher');
    expect(searchText(want('', 'x'.repeat(400))).length).toBeLessThanOrEqual(120);
  });
});

describe('lines copied from tracklists', () => {
  it('ignores the record label, and keeps anything in brackets that names a version', () => {
    const results = [have('FISHER', 'Losing It'), have('FISHER', 'Losing It (Chris Lake Remix)'), have('FISHER', 'Losing It (Sasha Remix)')];
    expect(best(want('FISHER (OZ)', 'Losing It [CATCH & RELEASE]'), results)).toEqual({ name: 'FISHER – Losing It', sure: true });
    expect(best(want('FISHER (OZ)', 'Losing It (Chris Lake Remix) [CATCH & RELEASE]'), results)).toEqual({ name: 'FISHER – Losing It (Chris Lake Remix)', sure: true });
    expect(best(want('FISHER', 'Losing It [Sasha Remix]'), results)).toEqual({ name: 'FISHER – Losing It (Sasha Remix)', sure: true });
    expect(searchText(want('FISHER (OZ)', 'Losing It [CATCH & RELEASE]'))).toBe('FISHER Losing It');
    expect(searchText(want('Bicep', 'Glue [Hammer Remix]'))).toBe('Bicep Glue Hammer Remix');
  });
});
