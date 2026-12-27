import { camelotLabel, effectiveKey, keyRelation, type KeyRelation, type MusicalKey } from './camelot';
import { clamp, formatPercent } from './format';
import { tempoScoreFor } from './planner';

/** One song in the catalog, with Spotify's published audio features. */
export interface CatalogSong {
  id: number;
  title: string;
  artist: string;
  bpm: number;
  key: MusicalKey;
  /** 1–10. */
  energy: number;
  /** 0–100. */
  danceability: number;
  genre: string;
  subgenre: string;
  year: number;
  /** 0–100 Spotify popularity at collection time. */
  popularity: number;
}

export interface Catalog {
  source: string;
  genres: string[];
  songs: CatalogSong[];
}

interface RawCatalog {
  source: string;
  genres: string[];
  subgenres: string[];
  songs: [string, string, number, number, number, number, number, number, number, number, number][];
}

export function parseCatalog(raw: RawCatalog): Catalog {
  return {
    source: raw.source,
    genres: raw.genres,
    songs: raw.songs.map((s, id) => ({
      id,
      title: s[0],
      artist: s[1],
      bpm: s[2],
      key: { pc: s[3], mode: s[4] === 1 ? 'major' : 'minor' },
      energy: Math.min(10, Math.max(1, Math.round(s[5] / 10))),
      danceability: s[6],
      genre: raw.genres[s[7]],
      subgenre: raw.subgenres[s[8]],
      year: s[9],
      popularity: s[10],
    })),
  };
}

/** Genre name given to songs that come from the person's own library. */
export const LIBRARY_GENRE = 'library';

/**
 * Present saved library tracks as a catalog, so the same ranking applies to
 * them. A song's id is its position in the list passed in.
 */
export function catalogFromLibrary(tracks: { title: string; artist: string; bpm: number; key: MusicalKey; energy: number; kind: 'audio' | 'link' }[]): Catalog {
  return {
    source: 'Your library',
    genres: [],
    songs: tracks.map((t, id) => ({
      id,
      title: t.title,
      artist: t.artist,
      bpm: t.bpm,
      key: t.key,
      energy: t.energy,
      danceability: 0,
      genre: LIBRARY_GENRE,
      subgenre: t.kind === 'link' ? 'tempo and key only' : 'your file',
      year: 0,
      // Neutral, so ranking within a library is decided by fit alone.
      popularity: 50,
    })),
  };
}

export async function loadCatalog(): Promise<Catalog> {
  const raw = (await import('../data/catalog.json')).default as unknown as RawCatalog;
  return parseCatalog(raw);
}

/** What the DJ wants the next track to do to the room. */
export type Direction = 'hold' | 'lift' | 'cool';

export interface Seed {
  bpm: number;
  key: MusicalKey;
  energy: number;
}

export interface RecommendOptions {
  direction: Direction;
  /** Empty = all genres. */
  genres: string[];
  keyLock: boolean;
  limit: number;
  /** Title and artist of the seed, so it is not recommended to itself. */
  exclude?: { title: string; artist: string };
  /** Any other reason to leave a song out. */
  skip?: (song: CatalogSong) => boolean;
}

export interface Recommendation {
  song: CatalogSong;
  /** 0–100. */
  score: number;
  /** Rate the song must be played at to match the seed tempo. */
  rate: number;
  tempoPercent: number;
  /** 'half' and 'double' mean the song is counted against the seed at half or double time. */
  metric: 'same' | 'half' | 'double';
  relation: KeyRelation;
  /** The song's key as it sounds after the tempo change. */
  soundingKey: MusicalKey;
  energyDelta: number;
  technique: string;
  reasons: string[];
}

function energyFit(delta: number, direction: Direction): number {
  // Ideal step and tolerance for each direction, in energy levels.
  const target = direction === 'lift' ? 1.5 : direction === 'cool' ? -1.5 : 0;
  const miss = Math.abs(delta - target);
  return clamp(1 - Math.max(0, miss - 0.5) / 3);
}

/**
 * Rank catalog songs as the next track after the seed.
 *
 * Mirrors how DJs dig for the next record: stay within a few percent of the
 * tempo (or exactly half/double), stay on or next to the current key on the
 * Camelot wheel, and move the energy one step in the direction the set needs.
 */
export function recommend(catalog: Catalog, seed: Seed, options: RecommendOptions): Recommendation[] {
  const out: Recommendation[] = [];
  const skipTitle = options.exclude?.title.toLowerCase();
  const skipArtist = options.exclude?.artist.toLowerCase();

  for (const song of catalog.songs) {
    if (options.genres.length && !options.genres.includes(song.genre)) continue;
    if (skipTitle && song.title.toLowerCase() === skipTitle && song.artist.toLowerCase() === skipArtist) continue;
    if (options.skip?.(song)) continue;

    // Best of normal, half-time and double-time matching.
    let rate = seed.bpm / song.bpm;
    let metric: Recommendation['metric'] = 'same';
    if (Math.abs(Math.log2(rate * 2)) < Math.abs(Math.log2(rate)) - 0.05) {
      rate *= 2;
      metric = 'half';
    } else if (Math.abs(Math.log2(rate / 2)) < Math.abs(Math.log2(rate)) - 0.05) {
      rate /= 2;
      metric = 'double';
    }
    const tempoPercent = (rate - 1) * 100;
    if (Math.abs(tempoPercent) > 8) continue;
    const tempo = tempoScoreFor(tempoPercent) * (metric === 'same' ? 1 : 0.85);

    const eff = effectiveKey(song.key, rate, options.keyLock);
    const relation = keyRelation(seed.key, eff.key);
    const key = relation.score * (1 - 0.6 * Math.min(1, Math.abs(eff.detune) / 0.5));

    const energyDelta = song.energy - seed.energy;
    const energy = energyFit(energyDelta, options.direction);

    // In "lift" mode the wheel moves that raise energy earn a little extra; in "cool", the ones that relax.
    let nudge = 0;
    if (options.direction === 'lift' && (relation.id === 'up-fifth' || relation.id === 'energy-boost' || relation.id === 'semitone-up')) nudge = 0.04;
    if (options.direction === 'cool' && (relation.id === 'down-fifth' || relation.id === 'relative')) nudge = 0.04;

    const score = 100 * clamp(0.4 * key + 0.3 * tempo + 0.22 * energy + 0.08 * (song.popularity / 100) + nudge);

    const reasons = [
      `${camelotLabel(eff.key)} · ${relation.label.toLowerCase()}`,
      metric === 'same'
        ? Math.abs(tempoPercent) < 0.5
          ? 'same tempo'
          : `${formatPercent(tempoPercent)} tempo`
        : `${metric === 'half' ? 'half-time' : 'double-time'} match, ${formatPercent(tempoPercent)}`,
      energyDelta === 0 ? 'same energy' : `energy ${energyDelta > 0 ? '+' : '−'}${Math.abs(energyDelta)}`,
    ];

    out.push({
      song,
      score,
      rate,
      tempoPercent,
      metric,
      relation,
      soundingKey: eff.key,
      energyDelta,
      technique: suggestTechnique(key, Math.abs(tempoPercent), metric),
      reasons,
    });
  }
  out.sort((x, y) => y.score - x.score || y.song.popularity - x.song.popularity);

  // Avoid a wall of one artist, and one song under two names: "Dream On" and "Dream On - Live".
  // In a library of one's own those are two files, and both are there for a reason.
  const perArtist = new Map<string, number>();
  const names = new Set<string>();
  const picked: Recommendation[] = [];
  for (const r of out) {
    const name = `${r.song.artist}|${r.song.title.split(/ - | \(/)[0]}`.toLowerCase();
    if (r.song.genre !== LIBRARY_GENRE && names.has(name)) continue;
    names.add(name);
    // Songs with no known artist (files named only by title) are not one artist.
    const n = r.song.artist ? (perArtist.get(r.song.artist) ?? 0) : 0;
    if (n >= 2) continue;
    if (r.song.artist) perArtist.set(r.song.artist, n + 1);
    picked.push(r);
    if (picked.length >= options.limit) break;
  }
  return picked;
}

function suggestTechnique(keyScore: number, tempoGap: number, metric: Recommendation['metric']): string {
  if (metric !== 'same') return 'Switch feel at a breakdown';
  if (keyScore >= 0.8 && tempoGap <= 3) return 'Long blend, 16–32 bars';
  if (keyScore >= 0.55 && tempoGap <= 6) return 'Bass swap, 8 bars';
  if (keyScore >= 0.45) return 'Quick swap, 4 bars';
  return 'Drums-only blend or cut';
}
