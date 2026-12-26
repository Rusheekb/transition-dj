import type { Candidate } from '../match';
import { sandboxedJsonp } from './jsonp';
import { Pace } from './pace';

/**
 * Song details and thirty-second previews from Apple's public search.
 *
 * It needs no key and answers web pages directly, so a static page can use it
 * from the visitor's own browser. Three things shape this file:
 *  - about 20 requests a minute are allowed, so requests are paced and anything
 *    with an id is looked up in one batch;
 *  - `media=music` makes iPhones open the Music app instead of answering, so
 *    only `entity=song` is ever sent;
 *  - previews may be streamed but not kept, so callers hold clips in memory
 *    only and show where each song came from.
 */

export interface FoundSong extends Candidate {
  /** Apple's id for the song. */
  id: string;
  album: string;
  /** Cover picture, about 100 px. */
  artwork: string | null;
  /** Address of the preview clip. */
  preview: string | null;
  /** The song's page on Apple Music. */
  page: string;
  explicit: boolean;
  /** True for a version with words taken out. */
  clean?: boolean;
  /** Apple's id for the artist. */
  artistId?: string;
  /** Two-letter storefront it was found in. */
  country: string;
}

/** Why a lookup failed: 'busy' will pass by itself, 'offline' means Apple could not be reached. */
export class SourceError extends Error {
  /** `cause`: what the browser said about it. */
  constructor(
    readonly reason: 'busy' | 'offline',
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = 'SourceError';
  }
}

/**
 * The one switch for playing Apple's clips. Turned off, songs are still found
 * and linked, and everything can be played from the person's own files.
 */
const PLAY_CLIPS: boolean = true;

const HOST = 'https://itunes.apple.com';
/** A song that is certainly there, to tell "no such song" from "no answers for you just now". */
const KNOWN = '1613600188';
/** An answer with something in it this recently means that Apple is answering. */
const FRESH_MS = 15_000;
/** The allowance is counted by the minute, so whoever is turned away stays away for longer than this: between two full answers closer together, the empty ones were meant. */
const UNBROKEN_MS = 45_000;
/** Ids sent in one lookup. The service accepts about 200. */
const BATCH = 150;
/** Waits after being told to slow down, in milliseconds. */
const BACKOFF = [8000, 20000, 45000];

interface RawSong {
  wrapperType?: unknown;
  kind?: unknown;
  trackId?: unknown;
  trackName?: unknown;
  artistName?: unknown;
  collectionName?: unknown;
  trackTimeMillis?: unknown;
  previewUrl?: unknown;
  artworkUrl100?: unknown;
  trackViewUrl?: unknown;
  trackExplicitness?: unknown;
  trackCount?: unknown;
  artistId?: unknown;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Only addresses on Apple's own hosts are used, whatever the answer says. */
const appleUrl = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.protocol === 'https:' && /(^|\.)(apple\.com|mzstatic\.com)$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
};

export function readSong(raw: RawSong, country: string): FoundSong | null {
  if (raw.kind !== 'song' || (typeof raw.trackId !== 'number' && typeof raw.trackId !== 'string') || !text(raw.trackName)) return null;
  const preview = PLAY_CLIPS ? appleUrl(raw.previewUrl) : null;
  const page = appleUrl(raw.trackViewUrl);
  return {
    id: String(raw.trackId),
    title: text(raw.trackName),
    artist: text(raw.artistName),
    album: text(raw.collectionName),
    seconds: typeof raw.trackTimeMillis === 'number' ? raw.trackTimeMillis / 1000 : undefined,
    artwork: appleUrl(raw.artworkUrl100),
    preview,
    playable: preview !== null,
    page: page ?? `https://music.apple.com/${country}/song/${String(raw.trackId)}`,
    explicit: raw.trackExplicitness === 'explicit',
    clean: raw.trackExplicitness === 'cleaned' || undefined,
    artistId: typeof raw.artistId === 'number' || typeof raw.artistId === 'string' ? String(raw.artistId) : undefined,
    country,
  };
}

function readAnswer(data: unknown, country: string): FoundSong[] {
  const results = (data as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw new SourceError('offline', 'Apple sent an answer that could not be read');
  return results.map((r: RawSong) => readSong(r, country)).filter((s): s is FoundSong => s !== null);
}

/** The visitor's likely storefront, from their browser's language setting. */
export function likelyCountry(languages: readonly string[] = globalThis.navigator?.languages ?? []): string {
  for (const l of languages) {
    const region = /-([A-Za-z]{2})\b/.exec(l)?.[1];
    if (region) return region.toLowerCase();
  }
  return 'us';
}

export interface AppleOptions {
  fetch?: typeof fetch;
  jsonp?: typeof sandboxedJsonp;
  pace?: Pace;
  sleep?: (ms: number) => Promise<void>;
}

export class AppleSource {
  private fetch: typeof fetch;
  private jsonp: typeof sandboxedJsonp;
  private pace: Pace;
  private sleep: (ms: number) => Promise<void>;
  /** Direct requests that failed in a row without any answer. */
  private refused = 0;
  /** When an answer last had something in it, and since when such answers have been coming without a long gap. */
  private lastFull = -Infinity;
  private unbrokenSince = Infinity;
  /** Called when requests are being held back, with the time until they resume. */
  onWait: ((ms: number) => void) | null = null;

  constructor(options: AppleOptions = {}) {
    this.fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.jsonp = options.jsonp ?? sandboxedJsonp;
    this.pace = options.pace ?? new Pace({ burst: 8, interval: 4000 });
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Requests waiting their turn. */
  get waiting(): number {
    return this.pace.waiting;
  }

  /** Requests that could go right now. */
  get free(): number {
    return this.pace.free;
  }

  /** Milliseconds until requests go out again, after being told to slow down. */
  get heldFor(): number {
    return this.pace.pausedFor;
  }

  /** Songs matching some words, in Apple's order. */
  async search(words: string, country: string, { urgent = false, limit = 12, signal }: { urgent?: boolean; limit?: number; signal?: AbortSignal } = {}): Promise<FoundSong[]> {
    if (!words.trim()) return [];
    const q = new URLSearchParams({ term: words, entity: 'song', limit: String(limit), country: country.toUpperCase() });
    return readAnswer(await this.get(`/search?${q}`, urgent, signal), country);
  }

  /** Songs by id, many at a time. Ids Apple does not know are missing from the answer. */
  async byIds(ids: string[], country: string, signal?: AbortSignal): Promise<Map<string, FoundSong>> {
    const found = new Map<string, FoundSong>();
    const wanted = [...new Set(ids)].filter((id) => /^\d+$/.test(id));
    for (let i = 0; i < wanted.length; i += BATCH) {
      const q = new URLSearchParams({ id: wanted.slice(i, i + BATCH).join(','), entity: 'song', country: country.toUpperCase() });
      for (const s of readAnswer(await this.get(`/lookup?${q}`, true, signal), country)) found.set(s.id, s);
    }
    return found;
  }

  /**
   * Songs by an artist, up to 200. The search is reported to leave out songs
   * marked explicit; this list has them.
   */
  async songsBy(artistId: string, country: string, signal?: AbortSignal): Promise<FoundSong[]> {
    if (!/^\d+$/.test(artistId)) return [];
    const q = new URLSearchParams({ id: artistId, entity: 'song', limit: '200', country: country.toUpperCase() });
    return readAnswer(await this.get(`/lookup?${q}`, false, signal), country);
  }

  /** Artists of a name, best known first. */
  async artists(name: string, country: string, signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
    if (!name.trim()) return [];
    const q = new URLSearchParams({ term: name, entity: 'musicArtist', limit: '5', country: country.toUpperCase() });
    const results = (await this.get(`/search?${q}`, false, signal)) as { results?: RawSong[] } | null;
    if (!Array.isArray(results?.results)) return [];
    return results.results.filter((r) => r.artistId !== undefined && text(r.artistName)).map((r) => ({ id: String(r.artistId), name: text(r.artistName) }));
  }

  /**
   * Whether Apple is answering this visitor at all. Someone who has asked too
   * much may get an empty answer instead of a refusal, and that looks just like
   * a song that does not exist.
   */
  async answering(signal?: AbortSignal): Promise<boolean> {
    const since = Date.now() - FRESH_MS;
    if (this.lastFull < since) await this.byIds([KNOWN], 'us', signal);
    return this.lastFull >= since;
  }

  /** Whether empty answers that came between these two moments can be believed: it was answering all that time, and still is. */
  async wasAnswering(from: number, to: number, signal?: AbortSignal): Promise<boolean> {
    if (this.lastFull < to) await this.byIds([KNOWN], 'us', signal);
    return this.lastFull >= to && this.unbrokenSince <= from;
  }

  private noteFull(): void {
    const now = Date.now();
    if (now - this.lastFull > UNBROKEN_MS) this.unbrokenSince = now;
    this.lastFull = now;
  }

  /** Every song on an album. */
  async album(id: string, country: string, signal?: AbortSignal): Promise<{ songs: FoundSong[]; total: number }> {
    if (!/^\d+$/.test(id)) return { songs: [], total: 0 };
    const q = new URLSearchParams({ id, entity: 'song', limit: '200', country: country.toUpperCase() });
    const data = await this.get(`/lookup?${q}`, true, signal);
    const songs = readAnswer(data, country);
    const count = ((data as { results: RawSong[] }).results ?? []).find((r) => r.wrapperType === 'collection')?.trackCount;
    return { songs, total: typeof count === 'number' ? count : songs.length };
  }

  private async get(path: string, urgent: boolean, signal?: AbortSignal): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      await this.pace.turn(urgent, signal);
      const answer = await this.once(`${HOST}${path}`, signal);
      if (answer !== 'busy') {
        if ((answer as { results?: unknown[] } | null)?.results?.length) this.noteFull();
        return answer;
      }
      if (attempt >= BACKOFF.length) throw new SourceError('busy', 'Apple is limiting searches from this connection right now');
      const wait = BACKOFF[attempt];
      this.pace.pause(wait);
      this.onWait?.(wait);
    }
  }

  /** One request. Returns 'busy' when the service says to slow down. */
  private async once(url: string, signal?: AbortSignal): Promise<unknown> {
    let refusal: unknown;
    // Pages without an origin of their own (sandboxed frames, files) get no cross-origin answer.
    const direct = this.refused < 2 && globalThis.location?.origin !== 'null';
    if (direct) {
      for (let tries = 0; ; tries++) {
        let response: Response;
        try {
          response = await this.fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        } catch (err) {
          if (signal?.aborted) throw err;
          refusal = err;
          if (++this.refused < 2 && tries === 0) {
            await this.sleep(400);
            continue;
          }
          break;
        }
        this.refused = 0;
        if (response.status === 403 || response.status === 429) return 'busy';
        if (response.status >= 500 && tries === 0) {
          await this.sleep(1500);
          continue;
        }
        if (!response.ok) throw new SourceError('offline', `Apple answered ${response.status}`);
        try {
          return await response.json();
        } catch {
          throw new SourceError('offline', 'Apple sent an answer that could not be read');
        }
      }
    }
    try {
      return await this.jsonp(url, 10000, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new SourceError('offline', 'Apple’s song search could not be reached', refusal ?? err);
    }
  }
}

/** Fetch a preview clip. It is held in memory by the caller and never stored. */
export async function fetchPreview(url: string, signal?: AbortSignal, fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args)): Promise<ArrayBuffer> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new SourceError('offline', 'The preview could not be downloaded', err);
  }
  if (!response.ok) throw new SourceError('offline', `The preview answered ${response.status}`);
  return response.arrayBuffer();
}
