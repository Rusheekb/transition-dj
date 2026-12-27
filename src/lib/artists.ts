/**
 * Apple's numbers for artists, by name.
 *
 * With them the page can ask for the best-known songs of many artists in one
 * request, which finds most of a pasted list in seconds. The table is made by
 * scripts/build_artists.py and is only fetched when there is a song to find.
 */
export type ArtistNumbers = (name: string) => string[];

interface RawArtists {
  /** One name a line, as `nameKey` writes them. */
  names: string;
  /** For each name its numbers in base 36, two joined by a dot where two artists share the name. */
  numbers: string;
}

export function readArtists(raw: RawArtists): ArtistNumbers {
  const names = raw.names.split('\n');
  const numbers = raw.numbers.split(' ');
  const rows = new Map(names.map((name, i) => [name, i]));
  return (name) => {
    // "Chemical Brothers" and "The Weeknd" are written with and without it.
    const row = rows.get(name) ?? rows.get(name.startsWith('the ') ? name.slice(4) : `the ${name}`);
    return row === undefined ? [] : numbers[row].split('.').map((n) => String(parseInt(n, 36)));
  };
}

export async function loadArtists(): Promise<ArtistNumbers> {
  return readArtists((await import('../data/artists.json')).default as RawArtists);
}
