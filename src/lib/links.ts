import type { MusicalKey } from './camelot';

/**
 * Song links.
 *
 * Streaming services do not let a web page read a song's audio, so a link can
 * never produce a bar-by-bar transition plan. What a link can give is the
 * song's name, through each service's public oEmbed endpoint; the name is then
 * looked up in a table of known tempos and keys.
 */

export type LinkProvider = 'spotify' | 'youtube' | 'soundcloud';

export interface SongLink {
  provider: LinkProvider;
  /** The link, tidied up, as sent to the service. */
  url: string;
}

export const PROVIDER_NAME: Record<LinkProvider, string> = { spotify: 'Spotify', youtube: 'YouTube', soundcloud: 'SoundCloud' };

/** Recognise a pasted song link. Returns null for anything else, including plain search text. */
export function parseSongLink(text: string): SongLink | null {
  const trimmed = text.trim();
  if (!/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');

  if (host === 'open.spotify.com') {
    // /track/<id>, optionally behind a locale prefix such as /intl-de/.
    const m = /\/track\/([A-Za-z0-9]+)/.exec(u.pathname);
    return m ? { provider: 'spotify', url: `https://open.spotify.com/track/${m[1]}` } : null;
  }
  if (host === 'youtube.com') {
    const id = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null);
    return id && /^[\w-]{6,}$/.test(id) ? { provider: 'youtube', url: `https://www.youtube.com/watch?v=${id}` } : null;
  }
  if (host === 'youtu.be') {
    const id = u.pathname.slice(1).split('/')[0];
    return /^[\w-]{6,}$/.test(id) ? { provider: 'youtube', url: `https://www.youtube.com/watch?v=${id}` } : null;
  }
  if (host === 'soundcloud.com') {
    const parts = u.pathname.split('/').filter(Boolean);
    // A track is /artist/track; /artist/sets/... is a playlist.
    if (parts.length >= 2 && parts[1] !== 'sets') return { provider: 'soundcloud', url: `https://soundcloud.com/${parts[0]}/${parts[1]}` };
    return null;
  }
  if (host === 'on.soundcloud.com') return { provider: 'soundcloud', url: `https://on.soundcloud.com${u.pathname}` };
  return null;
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

/** Why a link could not be read: the service did not answer, or it answered that it has no such song. */
export class LinkError extends Error {
  constructor(
    readonly reason: 'unreachable' | 'rejected',
    message: string,
  ) {
    super(message);
    this.name = 'LinkError';
  }
}

/**
 * Ask the service what a link points to. Rejects with a LinkError: 'rejected'
 * when the service says the link is private, removed or wrong, 'unreachable'
 * when it could not be asked at all (offline, blocked, timed out).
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
    if (response.status >= 500 || response.status === 429) throw new LinkError('unreachable', `${service} answered ${response.status}`);
    if (!response.ok) throw new LinkError('rejected', `${service} answered ${response.status}`);
    let data: { title?: unknown; author_name?: unknown };
    try {
      data = (await response.json()) as typeof data;
    } catch {
      throw new LinkError('rejected', `${service} sent a reply that could not be read`);
    }
    if (typeof data.title !== 'string' || !data.title.trim()) throw new LinkError('rejected', `${service} sent no title`);
    return readLinkInfo(link.provider, data.title, typeof data.author_name === 'string' ? data.author_name : '');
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
  /** Title and artist in full, lower-case and unaccented, for word search. */
  haystack: string[];
}

interface RawIndex {
  source: string;
  songs: [string, string, number, number, number, number, number][];
}

/** Lower-case and unaccented, punctuation turned into spaces. Keeps every word. */
export function plainWords(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Lower-case, unaccented, without "feat." credits, version tags or punctuation. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\b(feat|ft|featuring)\b\.?.*$/, ' ')
    .replace(/\s-\s.*$/, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function parseSongIndex(raw: RawIndex): SongIndex {
  const songs: KnownSong[] = raw.songs.map((s) => ({
    title: s[0],
    artist: s[1],
    bpm: s[2],
    key: { pc: s[3], mode: s[4] === 1 ? 'major' : 'minor' },
    energy: Math.min(10, Math.max(1, Math.round(s[5] / 10))),
    popularity: s[6],
  }));
  return {
    source: raw.source,
    songs,
    titles: songs.map((s) => normalise(s.title)),
    artists: songs.map((s) => normalise(s.artist)),
    haystack: songs.map((s) => plainWords(`${s.title} ${s.artist}`)),
  };
}

export async function loadSongIndex(): Promise<SongIndex> {
  const raw = (await import('../data/lookup.json')).default as unknown as RawIndex;
  return parseSongIndex(raw);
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

function titleScore(want: string, have: string): number {
  if (want === have) return 1;
  if (!want || !have) return 0;
  // "song name remastered 2011" against "song name".
  if (want.startsWith(`${have} `) || have.startsWith(`${want} `)) return 0.85;
  return 0.8 * wordOverlap(want, have);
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
  const out: SongMatch[] = [];
  for (let i = 0; i < index.songs.length; i++) {
    const t = titleScore(wantTitle, index.titles[i]);
    if (t < 0.6) continue;
    const a = artistScore(wantArtist, index.artists[i]);
    // A matching title by a clearly different artist is a different song.
    if (wantArtist && a < 0.3) continue;
    out.push({ song: index.songs[i], confidence: wantArtist ? 0.6 * t + 0.4 * a : 0.75 * t });
  }
  out.sort((x, y) => y.confidence - x.confidence || y.song.popularity - x.song.popularity);
  return out.slice(0, limit);
}

/** Free-text search of the index by words in the title or artist, most popular first. */
export function searchSongs(index: SongIndex, query: string, limit = 8): KnownSong[] {
  const words = plainWords(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const hits: KnownSong[] = [];
  for (let i = 0; i < index.songs.length && hits.length < limit; i++) {
    const hay = index.haystack[i];
    if (words.every((w) => hay.includes(w))) hits.push(index.songs[i]);
  }
  return hits;
}
