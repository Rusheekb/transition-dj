import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadySong } from '../src/audio/shelf';
import { readIntake } from '../src/lib/intake';
import { Resolver } from '../src/lib/resolve';
import { AppleSource } from '../src/lib/sources/apple';
import { Finder } from '../src/set/finder';
import { addSongs, currentSet, fromIntake } from '../src/set/model';
import { SetStore } from '../src/set/store';

/*
 * Somebody who has asked Apple too much is reported to get empty answers
 * instead of a refusal, for about a minute. A song that exists must never be
 * written down as missing because of that, whenever that minute begins.
 */

interface Sold {
  id: number;
  artistId: number;
  artist: string;
  title: string;
  /** Left out of every search, though it is in the list of its artist. */
  explicit?: boolean;
  /** The one country it is sold in. */
  only?: string;
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(' ')
    .filter(Boolean);
const measured = { side: { analysis: { bpm: 124, barConfidence: 1, tempoConfidence: 1, key: { pc: 9, mode: 'minor', confidence: 1 }, energy: 6 }, phrase: 0, clip: true }, gain: 0 } as unknown as ReadySong;
const NAMES = ['Amber', 'Birch', 'Cedar', 'Dune', 'Ember', 'Fjord', 'Grove', 'Heath', 'Island', 'Jetty', 'Karst', 'Lagoon', 'Mesa', 'Nadir', 'Ocean', 'Prairie', 'Quarry', 'Reef', 'Savanna', 'Tundra'];
const by = (i: number, more: Partial<Sold> = {}): Sold => ({ id: 100 + i, artistId: 500 + i, artist: `${NAMES[i]} Players`, title: `${NAMES[i]} Morning`, ...more });

/** Apple's service, silent for `quietFor` milliseconds from its `quietFrom`th request on. */
function service(sold: Sold[], quietFrom: number, quietFor = 60_000) {
  let asked = 0;
  let quietUntil = 0;
  const row = (s: Sold) => ({
    wrapperType: 'track',
    kind: 'song',
    trackId: s.id,
    trackName: s.title,
    artistName: s.artist,
    artistId: s.artistId,
    previewUrl: `https://audio-ssl.itunes.apple.com/${s.id}.m4a`,
    trackExplicitness: s.explicit ? 'explicit' : 'notExplicit',
  });
  const answer = (path: string, q: URLSearchParams): unknown[] => {
    const here = sold.filter((s) => !s.only || s.only === q.get('country')!.toLowerCase());
    if (path === '/lookup') {
      const id = Number(q.get('id')!.split(',')[0]);
      const known = here.filter((s) => s.artistId === id || s.id === id);
      // The song the app asks for when it wants to know whether Apple is answering at all.
      return (known.length ? known : [{ id, artistId: 1, artist: 'Someone', title: 'Known' }]).map(row);
    }
    const want = plain(q.get('term')!);
    const share = (t: string) => want.filter((w) => plain(t).includes(w)).length / want.length;
    if (q.get('entity') === 'musicArtist') return here.filter((s) => share(s.artist) > 0).map((s) => ({ wrapperType: 'artist', artistId: s.artistId, artistName: s.artist }));
    return here.filter((s) => !s.explicit && share(`${s.artist} ${s.title}`) >= 0.5).map(row);
  };
  return async (address: RequestInfo | URL) => {
    const url = new URL(String(address));
    if (++asked === quietFrom) quietUntil = Date.now() + quietFor;
    const results = Date.now() < quietUntil ? [] : answer(url.pathname, url.searchParams);
    return new Response(JSON.stringify({ resultCount: results.length, results }), { headers: { 'content-type': 'application/json' } });
  };
}

/** What is wrong with the songs of a pasted list after ten minutes, with the real search, pace and queue. */
async function troubles(text: string, sold: Sold[], quietFrom: number): Promise<string[]> {
  const store = new SetStore(null);
  store.act('Added', (ws) => addSongs(ws, readIntake(text).songs.map(fromIntake)).ws);
  const apple = new AppleSource({ fetch: service(sold, quietFrom) as typeof fetch });
  const finder = new Finder({ store, apple, resolver: new Resolver({ apple, country: 'us' }), shelf: { measure: async () => measured, drop: () => undefined } });
  finder.start();
  await vi.advanceTimersByTimeAsync(600_000);
  const { songs } = store.get();
  return currentSet(store.get())
    .order.filter((id) => songs[id].problem)
    .map((id) => `${songs[id].asked.title}: ${songs[id].problem}`);
}

const list = (songs: Sold[]) => songs.map((s) => `${s.artist} - ${s.title}`).join('\n');

describe('while Apple sends empty answers for a minute', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('writes no song down as missing, whenever that minute begins', async () => {
    const sold = NAMES.map((_, i) => by(i));
    for (let from = 1; from <= 22; from++) expect(await troubles(list(sold), sold, from), `from request ${from}`).toEqual([]);
  });

  it('nor one that is only in the list of its artist, or in another country', async () => {
    const wanted = NAMES.slice(0, 9).map((_, i) => by(i, i % 3 === 2 ? { only: 'gb' } : { explicit: true }));
    // Some of these artists have a song that the search does show.
    const sold = [...wanted, ...wanted.filter((_, i) => i % 3 === 1).map((s) => ({ ...s, id: s.id + 100, title: 'Zephyr', explicit: false }))];
    for (let from = 1; from <= 40; from++) expect(await troubles(list(wanted), sold, from), `from request ${from}`).toEqual([]);
  });

  it('but does write down a song that nobody has', async () => {
    const sold = NAMES.slice(0, 6).map((_, i) => by(i));
    const nowhere = [by(9, { artist: 'Nobody', title: 'Zzyzx' }), by(10, { artist: 'Someone Else', title: 'Qwfpg' })];
    for (const from of [1, 5, 9, 999]) expect(await troubles(list([...sold, ...nowhere]), sold, from), `from request ${from}`).toEqual(['Zzyzx: not-found', 'Qwfpg: not-found']);
  });
});
