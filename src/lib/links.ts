import type { MusicalKey } from './camelot';
import { MAX_NAME, parseLink } from './intake';
import { plainLetters } from './plain';

/**
 * Song links.
 *
 * Streaming services do not let a web page read a song's audio. What a link can
 * give is the song's name, through each service's public oEmbed endpoint. With
 * the name, a set finds a clip that can be played (see `resolve.ts`), and the
 * table of known tempos and keys in here says what the song goes with.
 */

export type LinkProvider = 'spotify' | 'youtube' | 'soundcloud';

export interface SongLink {
  provider: LinkProvider;
  /** The link, tidied up, as sent to the service. */
  url: string;
}

export const PROVIDER_NAME: Record<LinkProvider, string> = { spotify: 'Spotify', youtube: 'YouTube', soundcloud: 'SoundCloud' };

/** Services that will say what a link is called. */
const NAMES_LINKS = new Set<string>(['spotify', 'youtube', 'soundcloud']);

/** Recognise a pasted link to one song on a service that can be asked for its name. */
export function parseSongLink(text: string): SongLink | null {
  const link = parseLink(text);
  return link?.kind === 'song' && NAMES_LINKS.has(link.service) ? { provider: link.service as LinkProvider, url: link.url } : null;
}

export function oembedUrl(link: SongLink): string {
  const target = encodeURIComponent(link.url);
  if (link.provider === 'spotify') return `https://open.spotify.com/oembed?url=${target}`;
  if (link.provider === 'youtube') return `https://www.youtube.com/oembed?format=json&url=${target}`;
  return `https://soundcloud.com/oembed?format=json&url=${target}`;
}

export interface LinkInfo {
  title: string;
  /** Empty when the service does not say who the artist is. */
  artist: string;
  /** The title and uploader exactly as the service gives them. */
  raw?: string;
  by?: string;
}

// Words in brackets that describe the upload rather than the song.
const NOISE = /\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|mv|m\/v|out now|free (download|dl)|premiere|full (song|track)|music video|explicit|clean)\b/i;

/** Remove "(Official Video)" and similar, but keep "(Remix)" and "(feat. …)". */
export function stripUploadNoise(title: string): string {
  return title
    .replace(/[([{]([^)\]}]*)[)\]}]/g, (whole, inner: string) => (NOISE.test(inner) ? ' ' : whole))
    .replace(/\s+\|\s+.*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function tidyChannel(name: string): string {
  return name
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/VEVO$/i, '')
    .replace(/\s*\b(official|music|records|recordings|tv)\b\s*$/i, '')
    .trim();
}

/** Turn what a service says about a link into a song title and, where possible, an artist. */
export function readLinkInfo(provider: LinkProvider, rawTitle: string, author: string): LinkInfo {
  let title = rawTitle.trim();
  const channel = author.trim();

  if (provider === 'spotify') return { title, artist: channel };

  if (provider === 'soundcloud') {
    // SoundCloud titles its embeds "<track> by <uploader>".
    const suffix = ` by ${channel}`;
    if (channel && title.toLowerCase().endsWith(suffix.toLowerCase())) title = title.slice(0, -suffix.length);
  }
  title = stripUploadNoise(title);

  // Uploads are commonly titled "Artist - Song".
  const split = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(title);
  if (split) return { artist: split[1].trim(), title: split[2].trim() };
  return { title, artist: tidyChannel(channel) };
}

/** Why a link could not be read: the service did not answer, it is asked too often, or it answered that it has no such song. */
export class LinkError extends Error {
  constructor(
    readonly reason: 'unreachable' | 'busy' | 'rejected',
    message: string,
  ) {
    super(message);
    this.name = 'LinkError';
  }
}

/**
 * Ask the service what a link points to. Rejects with a LinkError: 'rejected'
 * when the service says the link is private, removed or wrong, 'busy' when it
 * wants to be asked less, 'unreachable' when it could not be asked at all
 * (offline, blocked, timed out).
 */
export async function resolveSongLink(link: SongLink, fetchImpl: typeof fetch = fetch, timeoutMs = 8000): Promise<LinkInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const service = PROVIDER_NAME[link.provider];
  try {
    let response: Response;
    try {
      response = await fetchImpl(oembedUrl(link), { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch {
      throw new LinkError('unreachable', `${service} could not be reached`);
    }
    if (response.status === 429) throw new LinkError('busy', `${service} is asked too often`);
    if (response.status >= 500) throw new LinkError('unreachable', `${service} answered ${response.status}`);
    if (!response.ok) throw new LinkError('rejected', `${service} answered ${response.status}`);
    let data: { title?: unknown; author_name?: unknown } | null;
    try {
      data = (await response.json()) as typeof data;
    } catch {
      throw new LinkError('rejected', `${service} sent a reply that could not be read`);
    }
    const [title, author] = [data?.title, data?.author_name].map((name) => (typeof name === 'string' ? name.trim().slice(0, MAX_NAME) : ''));
    if (!title) throw new LinkError('rejected', `${service} sent no title`);
    return { ...readLinkInfo(link.provider, title, author), raw: title, by: tidyChannel(author) };
  } finally {
    clearTimeout(timer);
  }
}

/** One row of the lookup table: a known song with its tempo, key and energy. */
export interface KnownSong {
  title: string;
  artist: string;
  bpm: number;
  key: MusicalKey;
  /** 1–10. */
  energy: number;
  /** 0–100. */
  popularity: number;
}

export interface SongIndex {
  source: string;
  songs: KnownSong[];
  /** Normalised title and artist of each song, for matching. */
  titles: string[];
  artists: string[];
  /** Which titles a word is in, so that a name is only compared with titles it has something in common with. */
  byWord: Map<string, number[]>;
  /** How many different words each title has. */
  titleWords: number[];
  /** Title and artist in full, lower-case and unaccented, for word search. Made when it is first needed. */
  haystack: string[] | null;
}

interface RawIndex {
  source: string;
  songs: [string, string, number, number, number, number, number][];
}

/** Lower-case and unaccented, punctuation turned into spaces. Keeps every word, in any alphabet. */
export function plainWords(text: string): string {
  return plainLetters(text)
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** Lower-case, unaccented, without "feat." credits, version tags or punctuation. */
export function normalise(text: string): string {
  return plainLetters(text)
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\b(feat|ft|featuring)\b\.?.*$/, ' ')
    .replace(/\s-\s.*$/, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const emptyIndex = (raw: RawIndex): SongIndex => ({ source: raw.source, songs: [], titles: [], artists: [], byWord: new Map(), titleWords: [], haystack: null });

/** Read the next rows of the table into the index. */
function readRows(raw: RawIndex, index: SongIndex, count: number): void {
  const from = index.songs.length;
  for (let i = from; i < Math.min(raw.songs.length, from + count); i++) {
    const s = raw.songs[i];
    index.songs.push({
      title: s[0],
      artist: s[1],
      bpm: s[2],
      key: { pc: s[3], mode: s[4] === 1 ? 'major' : 'minor' },
      energy: Math.min(10, Math.max(1, Math.round(s[5] / 10))),
      popularity: s[6],
    });
    const title = normalise(s[0]);
    const words = new Set(title.split(' '));
    index.titles.push(title);
    index.artists.push(normalise(s[1]));
    index.titleWords.push(words.size);
    for (const word of words) {
      const titles = index.byWord.get(word);
      if (titles) titles.push(i);
      else index.byWord.set(word, [i]);
    }
  }
}

export function parseSongIndex(raw: RawIndex): SongIndex {
  const index = emptyIndex(raw);
  readRows(raw, index, raw.songs.length);
  return index;
}

/** Read in slices, with room between them for taps and drawing: all at once would hold a phone up for half a second. */
const ROWS_AT_ONCE = 2500;

export async function loadSongIndex(): Promise<SongIndex> {
  const raw = (await import('../data/lookup.json')).default as unknown as RawIndex;
  const index = emptyIndex(raw);
  while (index.songs.length < raw.songs.length) {
    readRows(raw, index, ROWS_AT_ONCE);
    await new Promise((resume) => setTimeout(resume));
  }
  return index;
}

export interface SongMatch {
  song: KnownSong;
  /** 0–1. At 0.9 and above the title and artist both agree. */
  confidence: number;
}

function wordOverlap(a: string, b: string): number {
  if (!a || !b) return 0;
  const wa = new Set(a.split(' '));
  const wb = new Set(b.split(' '));
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.max(wa.size, wb.size);
}

/** `overlap` is the share of words the two titles have in common, 0–1. */
function titleScore(want: string, have: string, overlap: number): number {
  if (want === have) return 1;
  // "song name remastered 2011" against "song name".
  if (want.startsWith(`${have} `) || have.startsWith(`${want} `)) return 0.85;
  return 0.8 * overlap;
}

function artistScore(want: string, have: string): number {
  if (!want) return 0.5; // unknown: neither helps nor hurts
  if (want === have) return 1;
  if (have.includes(want) || want.includes(have)) return 0.85;
  return wordOverlap(want, have);
}

/**
 * Find the songs in the index that a name most likely refers to, best first.
 * With no artist to go on (Spotify links give only a title) every song with
 * that title is a candidate, so the caller should let the person choose.
 */
export function matchSongs(index: SongIndex, title: string, artist: string, limit = 5): SongMatch[] {
  const wantTitle = normalise(title);
  const wantArtist = normalise(artist);
  if (!wantTitle) return [];
  // Titles without a word in common cannot be the same, and those are nearly all of them.
  const words = new Set(wantTitle.split(' '));
  const shared = new Map<number, number>();
  for (const word of words) for (const i of index.byWord.get(word) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
  const out: (SongMatch & { row: number })[] = [];
  for (const [i, n] of shared) {
    const t = titleScore(wantTitle, index.titles[i], n / Math.max(words.size, index.titleWords[i]));
    if (t < 0.6) continue;
    const a = artistScore(wantArtist, index.artists[i]);
    // A matching title by a clearly different artist is a different song.
    if (wantArtist && a < 0.3) continue;
    out.push({ song: index.songs[i], confidence: wantArtist ? 0.6 * t + 0.4 * a : 0.75 * t, row: i });
  }
  out.sort((x, y) => y.confidence - x.confidence || y.song.popularity - x.song.popularity || x.row - y.row);
  return out.slice(0, limit).map(({ song, confidence }) => ({ song, confidence }));
}

/** This much more popular, a song is the one that is meant by a title nearly every time. */
const FAR_BETTER_KNOWN = 25;

/** Who a title most likely belongs to when nobody has said, and whether nobody else has a song of that name that is about as well known. */
export function likelyArtist(index: SongIndex, title: string): { artist: string; alone: boolean } | null {
  const [first, ...rest] = matchSongs(index, title, '', 20).filter((m) => m.confidence >= 0.75);
  if (!first) return null;
  const rival = rest.find((m) => artistScore(normalise(m.song.artist), normalise(first.song.artist)) < 0.5);
  return { artist: first.song.artist, alone: !rival || rival.song.popularity < first.song.popularity - FAR_BETTER_KNOWN };
}

/** Free-text search of the index by words in the title or artist, most popular first. */
export function searchSongs(index: SongIndex, query: string, limit = 8): KnownSong[] {
  const words = plainWords(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const hits: KnownSong[] = [];
  index.haystack ??= index.songs.map((s) => plainWords(`${s.title} ${s.artist}`));
  for (let i = 0; i < index.songs.length && hits.length < limit; i++) {
    const hay = index.haystack[i];
    if (words.every((w) => hay.includes(w))) hits.push(index.songs[i]);
  }
  return hits;
}
