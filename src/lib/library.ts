import type { MusicalKey } from './camelot';
import { analyzeFeatures } from './dsp/analyze';
import { sharesArtist } from './match';
import { takeNumbers, type FileTags } from './tags';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis, WaveformData } from './types';
import { barCount } from './types';

/**
 * The saved library: tracks analysed once and kept in this browser.
 *
 * Three IndexedDB stores, so listing the library never touches the heavy parts:
 *   tracks    one small summary per track (what the list shows)
 *   payloads  the analysis features and waveform picture (about 1 MB per track)
 *   audio     the original file, so a saved track can be loaded and played again
 *
 * Nothing is sent anywhere. If the browser offers no storage (private windows,
 * sandboxed frames) the same interface is backed by memory for the session.
 */

/**
 * Bump when a saved analysis can no longer be trusted as it is. The file is then
 * measured again from its sound, and corrections made on a deck are forgotten.
 * 2, 3: beats and bar lines are found differently, so corrections made to the
 * old ones would push the new ones out of place. 3 also hears keys better.
 */
export const FEATURE_VERSION = 3;

const DB_NAME = 'transition-dj-library';
const DB_VERSION = 1;
const STORES = ['tracks', 'payloads', 'audio'];

export interface LibraryTrack {
  id: string;
  /** 'audio' was analysed from a file; 'link' has only a known tempo and key. */
  kind: 'audio' | 'link';
  title: string;
  /** Empty when unknown. */
  artist: string;
  addedAt: number;
  bpm: number;
  key: MusicalKey;
  /** 1–10. */
  energy: number;
  /** Seconds; 0 for links. */
  duration: number;
  /** 0 for links. */
  bars: number;
  /** Grid corrections made on a deck, and the tempo to look for, applied again when the track is reloaded. */
  options: AnalysisOptions;
  /** The tempo and key the file itself gives. Missing for tracks saved before this was read. */
  tags?: Pick<FileTags, 'bpm' | 'key'>;
  /** False for links, and for files saved without their sound by an earlier version of this page. */
  hasAudio: boolean;
  /** The file is there until the page is closed: the browser has no room for it, or does not keep files, as in some private windows. */
  onlyNow?: 'no-room' | 'refused';
  fileName?: string;
  size?: number;
  url?: string;
  v: number;
}

export interface TrackPayload {
  features: FrameFeatures;
  waveform: WaveformData;
}

export interface LibraryStore {
  /** False when the library lives in memory and will not survive a reload. */
  readonly persistent: boolean;
  list(): Promise<LibraryTrack[]>;
  get(id: string): Promise<LibraryTrack | null>;
  /** Saves a track. The returned record has `onlyNow` if the file could not be kept. */
  put(track: LibraryTrack, payload?: TrackPayload, audio?: Blob): Promise<LibraryTrack>;
  patch(id: string, changes: Partial<LibraryTrack>): Promise<LibraryTrack | null>;
  payload(id: string): Promise<TrackPayload | null>;
  audio(id: string): Promise<Blob | null>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

function hash(text: string): string {
  // FNV-1a, enough to make short stable ids.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** The same file gets the same id, so adding it twice does not analyse it twice. */
export function fileId(file: { name: string; size: number; lastModified: number }): string {
  return `a-${hash(file.name)}-${file.size.toString(36)}-${Math.round(file.lastModified).toString(36)}`;
}

export function linkId(song: { title: string; artist: string; url?: string }): string {
  return `l-${hash(song.url ?? `${song.title.toLowerCase()}|${song.artist.toLowerCase()}`)}`;
}

const AUDIO_EXTENSIONS = /\.(mp3|wav|wave|flac|m4a|aac|ogg|oga|opus|aiff?|webm|mp4)$/i;

export function looksLikeAudio(file: { name: string; type: string }): boolean {
  return file.type.startsWith('audio/') || AUDIO_EXTENSIONS.test(file.name);
}

/**
 * "03 - Artist - Song Name.mp3" → { artist: 'Artist', title: 'Song Name' }.
 *
 * Shops and DJ programs put more than that into a file name: a catalogue
 * number, the tempo and key, the side of a record, the album.
 */
export function nameFromFile(fileName: string): { title: string; artist: string } {
  let base = fileName
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    // "Artist - Song | Album" from a video site: that line may not be in a file name, so another sign stands for it.
    .replace(/^(.+\s[-–—]\s.+?)\s+[_|｜]\s.+$/, '$1')
    .replace(/_/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    // "1234567 Glue Original Mix", the way Beatport names a download, and "1-04 Glue", the way iTunes does.
    .replace(/^\d{5,}[\s-]+(?=\D)|^\d{1,2}-\d{2}\s+/, '')
    .replace(/^\d{1,3}\s*[-.)]\s+(?=.*\s[-–—]\s)|^\d{1,3}\s*[.)]\s+|^0\d\s+(?:[-–—]\s+)?/, '')
    // The second copy of a download.
    .replace(/\s*\(\d\)$/, '');
  base = takeNumbers(base).rest || base;
  // "125 - Artist - Song", and the same at the end. "112 - Cupid" is a group called 112.
  const numbers = /^(?:(?:\d{1,2}[AB]|\d{2,3}(?:\.\d+)?)\s*[-–—]\s*)+(?=.+\s[-–—]\s.+)/i;
  // Nothing is danced to at 17: "MK - 17" is a song.
  base = base.replace(numbers, '').replace(/(?:\s[-–—]\s(?:\d{1,2}[AB]|(?:[6-9]\d|[12]\d\d)(?:\.\d+)?))+$/i, '');
  // "A1 Artist - Song" from a record, and "Artist - Album - 01 Song" from a shop.
  base = base.replace(/^[A-F]\d\s+(?=.+\s[-–—]\s.+)/, '').replace(/^(.{1,80}?)\s[-–—]\s.+?\s[-–—]\s\d{1,3}\s+(.+)$/, '$1 - $2');
  const name = splitArtist(base.trim());
  return name.title ? name : { title: fileName, artist: '' };
}

/** "Artist - Song", or a song alone. */
function splitArtist(text: string): { title: string; artist: string } {
  // The version without its brackets. Behind a dash it would pass for a song: "Losing It - Extended Mix".
  const whole = text.replace(/(?:\s+[-–—])?\s+((?:original|extended|radio|club)\s+(?:mix|edit|version))$/i, ' ($1)');
  const split = /^(.{1,80}?)\s+[-–—]\s+(.+)$/.exec(whole);
  return split ? { artist: split[1].trim(), title: split[2].trim() } : { title: whole, artist: '' };
}

// "final", "final2", "v3", "master 320kbps": what people write behind the name of a file they save.
const SAVED = /(?:\s+(?:final\s?\d*|v\d{1,2}|master(?:ed)?|copy|(?:128|192|256|320)(?:\s?k(?:bps)?)?))+$/i;

/** What else a name may be that was read from a file, where nothing goes by the name itself: "10 Baby" may be the tenth song of an album. */
export function otherNames({ title, artist }: { title: string; artist: string }): { title: string; artist: string }[] {
  const unnumbered = (text: string) => text.replace(/^\d{1,3}\s+(?=\S)/, '');
  const saved = title.replace(SAVED, '');
  return [
    { title: saved, artist },
    { title: artist ? saved : unnumbered(saved), artist: unnumbered(artist) },
  ].filter((other, i, all) => (other.title !== title || other.artist !== artist) && (i === 0 || other.title !== all[0].title || other.artist !== all[0].artist));
}

/**
 * What to call a track: what its file says about itself, and what the file is
 * called where it says nothing. Beatport puts the artist into the file only, and
 * many uploads have the artist in the title as well.
 */
export function trackName(fileName: string, tags: FileTags): { title: string; artist: string } {
  const named = nameFromFile(fileName);
  if (!tags.title) return { title: named.title, artist: tags.artist ?? named.artist };
  // Some programs take the name of a file for a title.
  const title = tags.title.replace(AUDIO_EXTENSIONS, '');
  const split = splitArtist(title);
  const artist = tags.artist ?? (named.artist || split.artist);
  return { title: split.artist && sharesArtist(split.artist, artist) ? split.title : title, artist };
}

/** Measure a track and count it at the speed its file gives, unless a person has settled that already. */
export function measureTrack(features: FrameFeatures, { bpm }: FileTags, corrected: AnalysisOptions = {}): TrackAnalysis {
  const options: AnalysisOptions = { ...corrected, bpmHint: bpm };
  const analysis = analyzeFeatures(features, options);
  if (!bpm || corrected.tempoMultiplier) return analysis;
  // Whether to count at 85 or at 170 cannot be heard. A tempo that is neither is somebody's mistake.
  const tempoMultiplier = ([0.5, 2] as const).find((m) => Math.abs((analysis.bpm * m) / bpm - 1) < 0.08);
  return tempoMultiplier ? analyzeFeatures(features, { ...options, tempoMultiplier }) : analysis;
}

/**
 * The numbers the library list shows for an analysed track. A key that the file
 * gives comes from a program or a shop that has judged the whole song, so it goes
 * before the one heard here.
 */
export function summarise(analysis: TrackAnalysis, tags: FileTags = {}): Pick<LibraryTrack, 'bpm' | 'key' | 'energy' | 'duration' | 'bars' | 'options'> {
  const options: AnalysisOptions = {};
  const { tempoMultiplier, downbeatShift, bpmHint } = analysis.options;
  if (bpmHint) options.bpmHint = bpmHint;
  // Next to a tempo from the file, counting as it was heard is a decision too, and must not be made again.
  if (tempoMultiplier !== 1 || bpmHint) options.tempoMultiplier = tempoMultiplier;
  if (downbeatShift) options.downbeatShift = downbeatShift;
  return {
    bpm: Math.round(analysis.bpm * 10) / 10,
    key: tags.key ?? { pc: analysis.key.pc, mode: analysis.key.mode },
    energy: analysis.energy,
    duration: analysis.duration,
    bars: barCount(analysis),
    options,
  };
}

function isValidTrack(t: unknown): t is LibraryTrack {
  if (!t || typeof t !== 'object') return false;
  const r = t as Partial<LibraryTrack>;
  return (
    typeof r.id === 'string' &&
    (r.kind === 'audio' || r.kind === 'link') &&
    typeof r.title === 'string' &&
    typeof r.bpm === 'number' &&
    r.bpm > 0 &&
    !!r.key &&
    typeof r.key.pc === 'number' &&
    (r.key.mode === 'major' || r.key.mode === 'minor')
  );
}

function byNewest(a: LibraryTrack, b: LibraryTrack): number {
  return b.addedAt - a.addedAt || a.title.localeCompare(b.title);
}

/** Session-only library, used when the browser gives the page no storage. */
export class MemoryLibrary implements LibraryStore {
  readonly persistent = false;
  private tracks = new Map<string, LibraryTrack>();
  private payloads = new Map<string, TrackPayload>();
  private files = new Map<string, Blob>();

  async list(): Promise<LibraryTrack[]> {
    return [...this.tracks.values()].sort(byNewest);
  }
  async get(id: string): Promise<LibraryTrack | null> {
    return this.tracks.get(id) ?? null;
  }
  async put(track: LibraryTrack, payload?: TrackPayload, audio?: Blob): Promise<LibraryTrack> {
    const here = audio !== undefined || (track.hasAudio && this.files.has(track.id));
    const saved: LibraryTrack = { ...track, hasAudio: here, onlyNow: here ? (track.onlyNow ?? 'refused') : undefined };
    this.tracks.set(track.id, saved);
    if (payload) this.payloads.set(track.id, payload);
    if (audio) this.files.set(track.id, audio);
    return saved;
  }
  async patch(id: string, changes: Partial<LibraryTrack>): Promise<LibraryTrack | null> {
    const current = this.tracks.get(id);
    if (!current) return null;
    const next = { ...current, ...changes, id };
    this.tracks.set(id, next);
    return next;
  }
  async payload(id: string): Promise<TrackPayload | null> {
    return this.payloads.get(id) ?? null;
  }
  async audio(id: string): Promise<Blob | null> {
    return this.files.get(id) ?? null;
  }
  async remove(id: string): Promise<void> {
    this.tracks.delete(id);
    this.payloads.delete(id);
    this.files.delete(id);
  }
  async clear(): Promise<void> {
    this.tracks.clear();
    this.payloads.clear();
    this.files.clear();
  }
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage request failed'));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    // What a request could not do is known to the transaction only once that has ended. When all was given up, the request knows only that.
    tx.onerror = (e) => reject(tx.error ?? (e.target as IDBRequest | null)?.error ?? new Error('Storage transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction was aborted'));
  });
}

/**
 * A browser may close the library while the page is open, as Safari does with
 * pages in the background, so it is opened again when it is needed. What it has
 * no room for is there for as long as the page is open.
 */
class IndexedLibrary implements LibraryStore {
  readonly persistent = true;
  private opened: Promise<IDBDatabase> | null = null;
  private visit = new MemoryLibrary();

  constructor(private connect: () => Promise<IDBDatabase>) {}

  private open(): Promise<IDBDatabase> {
    if (this.opened) return this.opened;
    const opened = this.connect();
    const gone = () => {
      if (this.opened === opened) this.opened = null;
    };
    this.opened = opened;
    opened.then((db) => {
      db.onclose = gone;
      // Another tab has a later version of this page, which needs another library.
      db.onversionchange = () => {
        db.close();
        gone();
      };
    }, gone);
    return opened;
  }

  /** `go` makes its requests at once: a transaction ends as soon as it has nothing to do. */
  private async within<T>(stores: string[], mode: IDBTransactionMode, go: (tx: IDBTransaction) => Promise<T>): Promise<T> {
    for (let again = false; ; again = true) {
      const opened = this.open();
      try {
        return await go((await opened).transaction(stores, mode));
      } catch (error) {
        if (this.opened === opened && (error as Error | null)?.name === 'InvalidStateError') this.opened = null;
        // The library itself says no. If it was closed meanwhile, it is asked once more.
        if (again || this.opened === opened) throw error;
      }
    }
  }

  private read(store: string, ask: (s: IDBObjectStore) => IDBRequest): Promise<unknown> {
    return this.within([store], 'readonly', (tx) => done(ask(tx.objectStore(store))));
  }

  private write(stores: string[], change: (tx: IDBTransaction) => void): Promise<void> {
    return this.within(stores, 'readwrite', (tx) => {
      change(tx);
      return finished(tx);
    });
  }

  /** Make sure that it can be opened at all. */
  async ready(): Promise<this> {
    await this.open();
    return this;
  }

  async list(): Promise<LibraryTrack[]> {
    const now = await this.visit.list();
    const all = ((await this.read('tracks', (s) => s.getAll())) as unknown[]).filter(isValidTrack);
    return [...now, ...all.filter((t) => !now.some((n) => n.id === t.id))].sort(byNewest);
  }

  async get(id: string): Promise<LibraryTrack | null> {
    const now = await this.visit.get(id);
    if (now) return now;
    const t = await this.read('tracks', (s) => s.get(id));
    return isValidTrack(t) ? t : null;
  }

  async put(track: LibraryTrack, payload?: TrackPayload, audio?: Blob): Promise<LibraryTrack> {
    const plain: LibraryTrack = { ...track, onlyNow: undefined };
    try {
      let saved: LibraryTrack = { ...plain, hasAudio: false };
      // Keep the flag only if the file is really there.
      if (!audio && track.hasAudio) saved.hasAudio = (await this.read('audio', (s) => s.getKey(track.id))) !== undefined;
      await this.write(['tracks', 'payloads'], (tx) => {
        tx.objectStore('tracks').put(saved);
        if (payload) tx.objectStore('payloads').put(payload, track.id);
      });
      if (audio) {
        // Separate transaction: a full disk should cost the audio, not the analysis.
        saved = { ...saved, hasAudio: true };
        await this.write(['audio', 'tracks'], (tx) => {
          tx.objectStore('audio').put(audio, track.id);
          tx.objectStore('tracks').put(saved);
        });
      }
      await this.visit.remove(track.id);
      return saved;
    } catch (error) {
      if (!audio) throw error;
      return this.visit.put({ ...plain, onlyNow: (error as Error | null)?.name === 'QuotaExceededError' ? 'no-room' : 'refused' }, payload, audio);
    }
  }

  async patch(id: string, changes: Partial<LibraryTrack>): Promise<LibraryTrack | null> {
    const now = await this.visit.patch(id, changes);
    const saved = await this.within(['tracks'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tracks');
      const current: unknown = await done(store.get(id));
      if (!isValidTrack(current)) return null;
      const next = { ...current, ...changes, id };
      store.put(next);
      await finished(tx);
      return next;
    });
    return now ?? saved;
  }

  async payload(id: string): Promise<TrackPayload | null> {
    const p = (await this.visit.payload(id)) ?? ((await this.read('payloads', (s) => s.get(id))) as TrackPayload | undefined);
    return p && p.features && p.waveform ? p : null;
  }

  async audio(id: string): Promise<Blob | null> {
    const blob = (await this.visit.audio(id)) ?? (await this.read('audio', (s) => s.get(id)));
    return blob instanceof Blob ? blob : null;
  }

  async remove(id: string): Promise<void> {
    await this.visit.remove(id);
    await this.write(STORES, (tx) => STORES.forEach((name) => tx.objectStore(name).delete(id)));
  }

  async clear(): Promise<void> {
    await this.visit.clear();
    await this.write(STORES, (tx) => STORES.forEach((name) => tx.objectStore(name).clear()));
  }
}

/** Open the saved library, falling back to a session-only one if the browser refuses storage. */
export async function openLibrary(factory: IDBFactory | undefined = globalThis.indexedDB): Promise<LibraryStore> {
  if (!factory) return new MemoryLibrary();
  const connect = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const d = request.result;
        if (!d.objectStoreNames.contains('tracks')) d.createObjectStore('tracks', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('payloads')) d.createObjectStore('payloads');
        if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Could not open storage'));
      request.onblocked = () => reject(new Error('Storage is in use by another tab'));
    });
  try {
    return await new IndexedLibrary(connect).ready();
  } catch {
    return new MemoryLibrary();
  }
}
