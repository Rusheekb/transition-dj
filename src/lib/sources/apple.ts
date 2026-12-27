import { MAX_NAME } from '../intake';
import type { Candidate } from '../match';
import { sandboxedJsonp } from './jsonp';
import { Pace, type Urgent } from './pace';
import { Silence, fetchWhole, type Whole } from './whole';

/**
 * Song details and thirty-second previews from Apple's public search.
 *
 * It needs no key and answers web pages directly, so a static page can use it
 * from the visitor's own browser. Four things shape this file:
 *  - searches are few: "about 20 a minute", says Apple, and in practice every
 *    other one may be turned away, so they are paced and tried again;
 *  - looking something up by its number has never been turned away so far, and
 *    one request does it for many songs, or for the best-known songs of many
 *    artists, so whatever can be found that way is;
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

/** There was an answer, but no sound in it: the clip has been taken down, or is damaged. */
export class NoSound extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'NoSound';
  }
}

/** The clip has come, and this browser can make nothing of it. */
export class Unreadable extends NoSound {}

/**
 * The one switch for playing Apple's clips. Turned off, songs are still found
 * and linked, and everything can be played from the person's own files.
 */
const PLAY_CLIPS: boolean = true;

const HOST = 'https://itunes.apple.com';
/**
 * Songs that every shop has, to tell "no such song" from "no answers for you
 * just now": One More Time, Dancing Queen, Skyfall, Blinding Lights and How Deep
 * Is Your Love. Songs do get withdrawn, but not all of five labels at once.
 */
export const KNOWN_SONGS = ['697195462', '1422648513', '566322365', '1499378607', '1001677305'];
/** An answer with something in it this recently means that Apple is answering. */
const FRESH_MS = 15_000;
/** The allowance is counted by the minute, so whoever is turned away stays away for longer than this: between two full answers closer together, the empty ones were meant. */
const UNBROKEN_MS = 45_000;
/** Ids sent in one lookup. The service accepts about 200. */
const BATCH = 150;
/** A request that was turned away this often is given up. The pauses in between add up to about half a minute. */
const GIVE_UP = 5;
/** Refusals in a row before it is worth telling anybody. One or two are over in a few seconds. */
const WORTH_SAYING = 3;

/** Looked up while somebody waits. */
const NOW: Urgent = () => true;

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

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, MAX_NAME) : '');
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

export function readSong(raw: RawSong | null, country: string): FoundSong | null {
  if (raw?.kind !== 'song' || !/^\d+$/.test(String(raw.trackId)) || !text(raw.trackName)) return null;
  const preview = PLAY_CLIPS ? appleUrl(raw.previewUrl) : null;
  const page = appleUrl(raw.trackViewUrl);
  return {
    id: String(raw.trackId),
    title: text(raw.trackName),
    artist: text(raw.artistName),
    album: text(raw.collectionName),
    seconds: typeof raw.trackTimeMillis === 'number' && raw.trackTimeMillis > 0 && raw.trackTimeMillis < 36e6 ? raw.trackTimeMillis / 1000 : undefined,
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
  return results.map((r: RawSong | null) => readSong(r, country)).filter((s): s is FoundSong => s !== null);
}

/**
 * Countries where Apple's shop has music in it, asked one by one in December
 * 2026. It turns down every request that names one of the others, or answers it
 * with nothing.
 */
export const SHOPS = new Set(
  (
    'ae ag ai al am ao ar at au az ba bb be bf bg bh bj bn bo br bs bt bw by ca cd cg ch ci cl cm cn co cr cv cy cz de dk dm do dz ec ee eg es fi fj fm fr ' +
    'ga gb gd ge gh gm gr gt gw gy hk hn hr hu id ie il in iq is it jm jo jp ke kh kn kr kw kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms ' +
    'mt mu mv mw mx my mz na ne ng ni nl no np nz om pa pe pg ph pk pl pt py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc td th tj tm tn to tr ' +
    'tt tw tz ua ug us uy uz vc ve vg vn vu xk ye za zm zw'
  ).split(' '),
);
/** Where people look who have no such shop of their own; everybody else in the United States. */
const NEXT_DOOR: Record<string, string> = { gb: 'im gg je gi fk uk', fr: 'mc gp mq re gf yt nc pf', it: 'sm va', es: 'ad', ch: 'li', dk: 'gl fo', nl: 'aw cw sx bq' };

/** The visitor's likely storefront, from their browser's language setting. */
export function likelyCountry(languages: readonly string[] = globalThis.navigator?.languages ?? []): string {
  for (const l of languages) {
    const region = /-([A-Za-z]{2})\b/.exec(l)?.[1].toLowerCase();
    if (!region) continue;
    return SHOPS.has(region) ? region : (Object.keys(NEXT_DOOR).find((shop) => NEXT_DOOR[shop].split(' ').includes(region)) ?? 'us');
  }
  return 'us';
}

export interface AppleOptions {
  fetch?: typeof fetch;
  jsonp?: typeof sandboxedJsonp;
  /** For searches, and for looking things up as well unless that has its own. */
  pace?: Pace;
  lookups?: Pace;
  sleep?: (ms: number) => Promise<void>;
}

export class AppleSource {
  private fetch: typeof fetch;
  private jsonp: typeof sandboxedJsonp;
  private searches: Pace;
  private lookups: Pace;
  private sleep: (ms: number) => Promise<void>;
  /** Direct requests that failed in a row without any answer. */
  private refused = 0;
  /** One has been answered, so nothing but the connection can be in the way of the others. */
  private direct = false;
  /** When an answer last had something in it, and since when such answers have been coming without a long gap. */
  private lastFull = -Infinity;
  private unbrokenSince = Infinity;
  /** The question whether it answers at all, while it is on its way. */
  private asking: Promise<unknown> | null = null;
  /** Called when requests are being held back, with the time until they resume. */
  onWait: ((ms: number) => void) | null = null;

  constructor(options: AppleOptions = {}) {
    this.fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
    this.jsonp = options.jsonp ?? sandboxedJsonp;
    this.searches = options.pace ?? new Pace({ burst: 4, interval: 3000, careful: 5000 });
    this.lookups = options.lookups ?? options.pace ?? new Pace({ burst: 10, interval: 2000, careful: 4000 });
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Searches waiting their turn. */
  get waiting(): number {
    return this.searches.waiting;
  }

  /** Searches that could go right now. */
  get free(): number {
    return this.searches.free;
  }

  /** Milliseconds until searches go out again, after being told to slow down. */
  get heldFor(): number {
    return this.searches.pausedFor;
  }

  /** Apple has been turning searches away for so long that somebody waiting should know. */
  get held(): boolean {
    return this.searches.pausedFor > 0 && this.searches.refusals >= WORTH_SAYING;
  }

  /** Songs matching some words, in Apple's order. */
  async search(words: string, country: string, { urgent, limit = 12, signal }: { urgent?: Urgent; limit?: number; signal?: AbortSignal } = {}): Promise<FoundSong[]> {
    if (!words.trim()) return [];
    const q = new URLSearchParams({ term: words, entity: 'song', limit: String(limit), country: country.toUpperCase() });
    return readAnswer(await this.get('search', q, urgent, signal), country);
  }

  /** Songs by id, many at a time. Ids Apple does not know are missing from the answer. */
  async byIds(ids: string[], country: string, signal?: AbortSignal): Promise<Map<string, FoundSong>> {
    const found = new Map<string, FoundSong>();
    const wanted = [...new Set(ids)].filter((id) => /^\d+$/.test(id));
    for (let i = 0; i < wanted.length; i += BATCH) {
      const q = new URLSearchParams({ id: wanted.slice(i, i + BATCH).join(','), entity: 'song', country: country.toUpperCase() });
      for (const s of readAnswer(await this.get('lookup', q, NOW, signal), country)) found.set(s.id, s);
    }
    return found;
  }

  /**
   * The best-known songs of some artists, up to 200 of each, by the artist's
   * number. Those marked explicit are among them, which the search leaves out.
   */
  async songsBy(artistIds: string[], country: string, { each = 200, urgent, signal }: { each?: number; urgent?: Urgent; signal?: AbortSignal } = {}): Promise<Map<string, FoundSong[]>> {
    const wanted = [...new Set(artistIds)].filter((id) => /^\d+$/.test(id));
    const lists = new Map<string, FoundSong[]>();
    if (!wanted.length) return lists;
    const q = new URLSearchParams({ id: wanted.join(','), entity: 'song', limit: String(each), country: country.toUpperCase() });
    const data = await this.get('lookup', q, urgent, signal);
    const songs = readAnswer(data, country);
    if (wanted.length === 1) return lists.set(wanted[0], songs);
    // Every artist is followed by their songs. A song made with others may carry somebody else's number, so only its place says whose list it is in.
    let list: FoundSong[] | null = null;
    for (const row of (data as { results: (RawSong | null)[] }).results) {
      if (row?.wrapperType === 'artist') lists.set(String(row.artistId), (list = []));
      else {
        const song = readSong(row, country);
        if (song) list?.push(song);
      }
    }
    return lists;
  }

  /** Artists of a name, best known first. */
  async artists(name: string, country: string, signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
    if (!name.trim()) return [];
    const q = new URLSearchParams({ term: name, entity: 'musicArtist', limit: '5', country: country.toUpperCase() });
    const results = (await this.get('search', q, undefined, signal)) as { results?: (RawSong | null)[] } | null;
    if (!Array.isArray(results?.results)) return [];
    return results.results.filter((r): r is RawSong => r?.artistId !== undefined && text(r.artistName) !== '').map((r) => ({ id: String(r.artistId), name: text(r.artistName) }));
  }

  /**
   * Whether Apple is answering this visitor at all. Someone who has asked too
   * much may get an empty answer instead of a refusal, and that looks just like
   * a song that does not exist.
   */
  async answering(signal?: AbortSignal): Promise<boolean> {
    const since = Date.now() - FRESH_MS;
    if (this.lastFull < since) await this.askKnown(signal);
    return this.lastFull >= since;
  }

  /** Whether empty answers that came between these two moments can be believed: it was answering all that time, and still is. */
  async wasAnswering(from: number, to: number, signal?: AbortSignal): Promise<boolean> {
    if (this.lastFull < to) await this.askKnown(signal);
    return this.lastFull >= to && this.unbrokenSince <= from;
  }

  /** Asks for songs that are certainly there, once for everybody who wants to know. */
  private async askKnown(signal?: AbortSignal): Promise<void> {
    await (this.asking ??= this.byIds(KNOWN_SONGS, 'us').finally(() => (this.asking = null)));
    signal?.throwIfAborted();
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
    const data = await this.get('lookup', q, NOW, signal);
    const songs = readAnswer(data, country);
    const count = ((data as { results: (RawSong | null)[] }).results ?? []).find((r) => r?.wrapperType === 'collection')?.trackCount;
    return { songs, total: typeof count === 'number' ? count : songs.length };
  }

  private async get(what: 'search' | 'lookup', query: URLSearchParams, urgent?: Urgent, signal?: AbortSignal): Promise<unknown> {
    const pace = what === 'search' ? this.searches : this.lookups;
    for (let refusals = 0; ; ) {
      const sentAfter = await pace.turn(urgent, signal, refusals > 0);
      const answer = await this.once(`${HOST}/${what}?${query}`, signal);
      if (answer !== 'busy') {
        pace.answered(sentAfter);
        if ((answer as { results?: unknown[] } | null)?.results?.length) this.noteFull();
        return answer;
      }
      const wait = pace.refused(sentAfter);
      this.onWait?.(wait);
      if (++refusals >= GIVE_UP) throw new SourceError('busy', 'Apple is limiting searches from this connection right now');
    }
  }

  /** One request. Returns 'busy' when the service says to slow down. */
  private async once(url: string, signal?: AbortSignal): Promise<unknown> {
    let refusal: unknown;
    // Pages without an origin of their own (sandboxed frames, files) get no cross-origin answer.
    if ((this.direct || this.refused < 2) && globalThis.location?.origin !== 'null') {
      for (let tries = 0; ; tries++) {
        let answer: Whole;
        try {
          answer = await fetchWhole(this.fetch, url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
        } catch (err) {
          if (signal?.aborted) throw err;
          // There is somebody, who does not answer. Asking again in the same breath, or another way, only takes longer.
          if (err instanceof Silence) throw new SourceError('offline', 'Apple did not answer in time', err);
          refusal = err;
          if (++this.refused < 2 && tries === 0) {
            await this.sleep(400);
            continue;
          }
          break;
        }
        this.refused = 0;
        this.direct = true;
        if (answer.status === 403 || answer.status === 429) return 'busy';
        if (answer.status >= 500 && tries === 0) {
          await this.sleep(1500);
          continue;
        }
        if (!answer.ok) throw new SourceError('offline', `Apple answered ${answer.status}`);
        try {
          return JSON.parse(new TextDecoder().decode(answer.bytes));
        } catch {
          throw new SourceError('offline', 'Apple sent an answer that could not be read');
        }
      }
    }
    try {
      return await this.jsonp(url, 10000, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // It was the connection, not something that blocks the direct way, so that gets its next chance.
      this.refused = 0;
      throw new SourceError('offline', 'Apple’s song search could not be reached', refusal ?? err);
    }
  }
}

/**
 * Fetch a preview clip. It is held in memory by the caller and never stored,
 * and the browser is told not to keep it on the disk either. A connection that
 * breaks off is mostly there again at once, so it is tried twice before anybody
 * hears of it. Rejects with NoSound when there is no such clip any more.
 */
export async function fetchPreview(url: string, signal?: AbortSignal, fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args), pause = 500): Promise<Uint8Array<ArrayBuffer>> {
  for (let tries = 0; ; tries++) {
    try {
      const clip = await fetchWhole(fetchImpl, url, { signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (clip.status === 404 || clip.status === 410) throw new NoSound(`The preview answered ${clip.status}`);
      if (clip.ok) return clip.bytes;
      if (tries || clip.status < 500) throw new SourceError('offline', `The preview answered ${clip.status}`);
    } catch (err) {
      if (signal?.aborted || err instanceof NoSound || err instanceof SourceError) throw err;
      // One that says nothing for so long has been waited for long enough.
      if (tries || err instanceof Silence) throw new SourceError('offline', 'The preview could not be downloaded', err);
    }
    await new Promise((r) => setTimeout(r, pause));
  }
}
