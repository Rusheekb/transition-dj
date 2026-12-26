import { describe, expect, it } from 'vitest';
import { SURE, rankMatches, searchText, type Candidate, type Wanted } from '../src/lib/match';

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
