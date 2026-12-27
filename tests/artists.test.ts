import { describe, expect, it } from 'vitest';
import { loadArtists, readArtists } from '../src/lib/artists';
import raw from '../src/data/artists.json';
import { nameKey } from '../src/lib/match';

const written = (n: number): string => n.toString(36);

describe('the table of artists', () => {
  const artists = readArtists({
    names: ['daft punk', 'jungle', 'the chemical brothers', 'weeknd'].join('\n'),
    numbers: [written(5468295), `${written(12)}.${written(345678901234)}`, written(8), written(479756766)].join(' '),
  });

  it('knows an artist’s number by name', () => {
    expect(artists('daft punk')).toEqual(['5468295']);
    expect(artists('daft')).toEqual([]);
    expect(artists('')).toEqual([]);
  });

  it('gives all numbers of a name that several artists share', () => {
    expect(artists('jungle')).toEqual(['12', '345678901234']);
  });

  it('does not mind a “the” too many or too few', () => {
    expect(artists('chemical brothers')).toEqual(['8']);
    expect(artists('the weeknd')).toEqual(['479756766']);
  });
});

describe('the table that comes with the app', () => {
  it('has a number for every name, each name once, written the way names are looked up', () => {
    const names = raw.names.split('\n');
    expect(raw.numbers.split(' ')).toHaveLength(names.length);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => nameKey(n) !== n)).toEqual([]);
    expect(raw.numbers).toMatch(/^[0-9a-z]+(\.[0-9a-z]+)?( [0-9a-z]+(\.[0-9a-z]+)?)*$/);
  });

  it('knows the artists people play', async () => {
    const artists = await loadArtists();
    expect(artists(nameKey('Daft Punk'))).toContain('5468295');
    expect(artists(nameKey('The Weeknd'))).toContain('479756766');
    expect(artists(nameKey('Beyoncé'))).toContain('1419227');
    const missing = ['Bicep', 'Fisher', 'Disclosure', 'Chase & Status', 'Four Tet', 'Fred again..', 'Peggy Gou', 'deadmau5', 'Rüfüs Du Sol', 'Moderat'].filter((a) => !artists(nameKey(a)).length);
    expect(missing).toEqual([]);
  });
});
