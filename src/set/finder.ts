import { correct, type AudioRef, type Correction, type ReadySong, type Shelf } from '../audio/shelf';
import type { MusicalKey } from '../lib/camelot';
import type { LibraryTrack } from '../lib/library';
import { matchSongs, type SongIndex } from '../lib/links';
import { SURE, nameKey, rankMatches } from '../lib/match';
import { BEAT_SURE } from '../lib/pair';
import { PASSING, type Resolution, type Resolver } from '../lib/resolve';
import { NoSound, Unreadable, type AppleSource, type FoundSong } from '../lib/sources/apple';
import { attachFile, backToClip, changeRecording, currentSet, missFile, patchSong, settleSong, type SetSong, type SongAudio, type Workspace } from './model';
import type { SetStore } from './store';

/**
 * Turns pasted songs into songs that can be played, in the background.
 *
 * Each goes through the same steps: find it, fetch its clip, measure tempo, key
 * and bars. Most are found all at once, the quick way; the rest are searched
 * for a few at a time. Songs are worked on in the order of the set, except that
 * whatever the person is about to listen to jumps the queue, so the first
 * change-over is ready within seconds however long the list is.
 */

export type Phase =
  /** In line to be looked up. */
  | 'waiting'
  | 'finding'
  /** The first search has found nothing. A longer one follows when nothing else is waiting. */
  | 'again'
  /** Found; its sound is being fetched and measured. */
  | 'loading'
  /** Measured on an earlier visit. Its sound is fetched when it is about to be heard. */
  | 'resting'
  | 'ready'
  /** Cannot be played for now; the song says why. */
  | 'stuck';

/** How far the songs in the running order are. Those set aside are only counted. */
export interface Progress {
  total: number;
  /** Can be played, including those worth a second look. */
  ready: number;
  check: number;
  stuck: number;
  /** Still being worked on. */
  busy: number;
  /** Rough seconds until every song has been looked up. */
  secondsLeft: number;
  /** Apple has been turning searches away for a while, so songs that have to be searched for take longer. */
  held?: boolean;
  aside?: number;
}

export interface FinderDeps {
  store: SetStore;
  shelf: Pick<Shelf, 'measure' | 'drop'>;
  resolver: Pick<Resolver, 'resolve' | 'search'> & Partial<Pick<Resolver, 'quick' | 'asked'>>;
  apple: Pick<AppleSource, 'byIds' | 'waiting'> & Partial<Pick<AppleSource, 'answering' | 'free' | 'heldFor' | 'held' | 'onWait'>>;
  /** Tracks saved in this browser. A song the person owns is played from their own file. */
  library?: () => LibraryTrack[];
  /** Whether a file is still on its way into the library, so its song has to wait for it. */
  importing?: (fileId: string) => boolean;
  /** Known tempos and keys, to show and sort by before the sound has been measured. */
  table?: () => Promise<SongIndex>;
  /** Whether another tab is seeing to these songs, so that this one can leave it to that. */
  asleep?: () => boolean;
}

/** Songs being searched for at once. More would only wait for the service's limit, where they cannot be reordered. */
const SEARCHES = 4;
/** Songs being fetched and measured at once. */
const MEASURES = 4;
/** Seconds that each further search takes on average, those that are turned away and tried again included. For the estimate. */
const PACE_SECONDS = 6;
/** The quick way takes about this long however many songs there are. */
const QUICK_SECONDS = 5;
/** What failed for a passing reason is tried again after this long, and after twice as long each time that this brings nothing. */
const RETRY_AFTER_MS = 45_000;
const LONGEST_WAIT_MS = 6 * 60_000;

/** Days since 1970. What was not found is asked for once more on another day, since songs come and go. */
const today = (): number => Math.floor(Date.now() / 86_400_000);
/** Answers that another day may change. */
const MAY_CHANGE = new Set<SetSong['problem']>(['not-found', 'no-clip', 'cannot-play']);
/** One clip that cannot be read may be damaged. When none of the first few can, it is the browser that cannot read any. */
const ENOUGH_UNREADABLE = 3;

const refKeyOf = (audio: SongAudio): string => `${audio.kind}:${audio.id}`;
const sameKey = (a: MusicalKey | undefined, b: MusicalKey): boolean => a?.pc === b.pc && a?.mode === b.mode;

/**
 * Which key to believe. What a person says or brought along in their own list
 * wins. Half a minute of sound and a published table are each right about two
 * times in three, so they only count for much when they agree. Where they do
 * not, the sound is right more often, if it was sure of itself.
 */
export function decideKey(song: SetSong, heard: MusicalKey & { confidence: number }): { key: MusicalKey; trust: number } {
  const own = song.fix?.key ?? song.asked.key;
  if (own) return { key: own, trust: 1 };
  const key: MusicalKey = { pc: heard.pc, mode: heard.mode };
  const published = song.numbers === 'published' ? song.key : undefined;
  if (sameKey(published, key)) return { key, trust: 1 };
  if (published) return heard.confidence < 0.5 ? { key: published, trust: 0.45 } : { key, trust: heard.confidence < 0.65 ? 0.5 : 0.6 };
  // Decided on an earlier visit, perhaps with the table to compare with.
  if (song.numbers === 'measured' && song.key && song.keyTrust !== undefined && (sameKey(song.key, key) || song.keyTrust <= 0.45)) return { key: song.key, trust: song.keyTrust };
  return { key, trust: Math.min(1, 0.25 + 0.7 * heard.confidence) };
}

/** The speed to go by, before somebody counts it at half or double. Where the beat is hard to hear, a published speed is the better guess. */
export function decideSpeed(song: SetSong, heard: { bpm: number; tempoConfidence: number }): number {
  if (heard.tempoConfidence >= BEAT_SURE || song.bpm === undefined) return heard.bpm;
  // Once it has been decided it stays, so that it is the same on the next visit.
  return song.numbers === 'published' ? song.bpm : song.bpm / (song.fix?.count ?? 1);
}

export class Finder {
  private phases = new Map<string, Phase>();
  /** Clip addresses for this visit, by Apple id. They are not saved, because they can change. */
  private previews = new Map<string, string>();
  /** Other recordings a search turned up, by song. */
  private found = new Map<string, FoundSong[]>();
  /** Finished measurements, for planning without waiting. */
  private measured = new Map<string, ReadySong>();
  /** The same with what people know better put right, made when first asked for. */
  private corrected = new Map<string, { from: ReadySong; by: string; song: ReadySong }>();
  private wanted: string[] = [];
  private finding = new Set<string>();
  /** Those of them that are being searched for, and whose songs they are. */
  private searching = new Map<string, string>();
  /** Songs that the quick way did not find. */
  private hard = new Set<string>();
  private measuring = new Set<string>();
  /** Files that the library has and that could not be opened, so that nothing tries for ever. */
  private unopened = new Set<string>();
  private listeners = new Set<() => void>();
  private index: SongIndex | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshing: Promise<void> | null = null;
  /** Songs that were searched for and have had an answer, for the estimate of how long the rest will take. */
  private answered = 0;
  /** Not found at first: looked for more thoroughly once every other song has had its turn. */
  private later = new Set<string>();
  /** Rounds of trying again in a row that have brought nothing. */
  private vain = 0;
  /** Whether clips come at all on this visit. Then one that has no sound in it is itself to blame. */
  private clipsCome = false;
  /** How often there was no sound in a clip. */
  private soundless = new Map<string, number>();
  /** Clips that have come and could not be read. */
  private unreadable = new Set<string>();

  constructor(private deps: FinderDeps) {
    // The page says that it has to wait, and how far it is once that is over.
    deps.apple.onWait = (ms) => {
      this.tell();
      setTimeout(() => this.tell(), ms + 50);
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Goes up whenever something here has changed. */
  version = (): number => this.changes;
  private changes = 0;

  private tell(): void {
    this.changes++;
    for (const l of [...this.listeners]) l();
  }

  phase = (id: string): Phase => {
    const phase = this.phases.get(id) ?? 'waiting';
    return this.later.has(id) && (phase === 'waiting' || phase === 'finding') ? 'again' : phase;
  };

  /** A measured song, with corrections applied, or null while it is not ready. */
  ready = (id: string): ReadySong | null => {
    const song = this.deps.store.get().songs[id];
    const plain = song?.audio && this.measured.get(refKeyOf(song.audio));
    if (!song || !plain) return null;
    const by = JSON.stringify([song.fix, song.key]);
    const known = this.corrected.get(id);
    if (known?.from === plain && known.by === by) return known.song;
    const done = correct(plain, { ...song.fix, key: song.key });
    this.corrected.set(id, { from: plain, by, song: done });
    return done;
  };

  /** Resolves once a song can be played, or with null when it turns out that it cannot. */
  whenReady(id: string, signal?: AbortSignal): Promise<ReadySong | null> {
    const now = this.ready(id);
    if (now) return Promise.resolve(now);
    return new Promise((resolve) => {
      const look = () => {
        const ready = this.ready(id);
        if (!ready && !signal?.aborted && this.phase(id) !== 'stuck' && this.deps.store.get().songs[id]) return;
        stop();
        signal?.removeEventListener('abort', look);
        resolve(ready);
      };
      const stop = this.subscribe(look);
      signal?.addEventListener('abort', look);
      look();
    });
  }

  /** Other recordings to choose from. Empty after a reload, until someone searches. */
  others = (id: string): FoundSong[] => this.found.get(id) ?? [];

  /** Where to get a song's sound, or null when its address is not known yet. */
  ref(song: SetSong): AudioRef | null {
    if (!song.audio) return null;
    if (song.audio.kind !== 'apple') return { kind: song.audio.kind, id: song.audio.id };
    const url = this.previews.get(song.audio.id);
    return url ? { kind: 'preview', url } : null;
  }

  /** Songs in the running order that a person should look at: the page is not sure of them, or has found nothing to play. */
  toCheck(): string[] {
    const ws = this.deps.store.get();
    const { songs } = ws;
    const own = (id: string) => songs[id]?.problem !== 'cannot-play' && !PASSING.has(songs[id]?.problem);
    return currentSet(ws).order.filter((id) => songs[id]?.check || (this.phase(id) === 'stuck' && own(id)));
  }

  progress(): Progress {
    const { store } = this.deps;
    const ws = store.get();
    const { order: ids, crate } = currentSet(ws);
    const p: Progress = { total: ids.length, ready: 0, check: 0, stuck: 0, busy: 0, secondsLeft: 0, aside: crate.length };
    let quick = 0;
    let inLine = 0;
    let searching = 0;
    for (const id of ids) {
      const phase = this.phase(id);
      // One that was measured on an earlier visit only has to be fetched again.
      if (phase === 'ready' || phase === 'resting' || (phase === 'loading' && ws.songs[id]?.numbers === 'measured')) p.ready++;
      else if (phase === 'stuck') p.stuck++;
      else p.busy++;
      if (!ws.songs[id]?.audio && (phase === 'waiting' || phase === 'finding' || phase === 'again')) {
        if (this.searching.has(id)) searching++;
        else if (this.needsSearch(id)) inLine++;
        else quick++;
      }
      if (ws.songs[id]?.check && phase !== 'stuck') p.check++;
      if (phase === 'stuck' && ws.songs[id]?.problem === 'busy') p.held = true;
    }
    if (quick) p.secondsLeft = QUICK_SECONDS;
    if (!inLine && !searching) return p;
    const { waiting, free = 0, heldFor = 0, held } = this.deps.apple;
    if (held) p.held = true;
    // A few searches may go at once; after that there is one every few seconds. A song that is hard to find takes up to three.
    const asks = this.answered >= 3 ? Math.min(3, Math.max(1, (this.deps.resolver.asked ?? 0) / this.answered)) : 1.2;
    const requests = waiting + inLine * asks + searching * (asks - 1);
    p.secondsLeft = Math.round(heldFor / 1000 + Math.max(5, (requests - free) * PACE_SECONDS));
    return p;
  }

  /** The quick way has been tried for this song, or there is none. */
  private needsSearch(id: string): boolean {
    return !this.deps.resolver.quick || this.hard.has(id);
  }

  /** Work on every song of the current set that still needs something. Call after adding songs or opening a set. */
  start(): void {
    void this.loadTable();
    this.pump();
  }

  /** These are about to be played: do them first. */
  prefer(ids: string[]): void {
    const rest = this.wanted.filter((id) => !ids.includes(id));
    this.wanted = [...ids, ...rest].slice(0, 40);
    this.pump();
  }

  /** Try a song again that could not be played. What kept it back for a while kept others back as well, so they get another try with it. */
  retry(id: string): void {
    const song = this.deps.store.get().songs[id];
    if (!song) return;
    if (PASSING.has(song.problem)) this.retryPassing();
    if (song.audio) {
      this.forget(song);
      this.soundless.delete(refKeyOf(song.audio));
    }
    this.later.delete(id);
    this.deps.store.learn((ws) => patchSong(ws, id, { problem: undefined }));
    this.phases.delete(id);
    this.prefer([id]);
    this.tell();
  }

  /** Songs that came with their clips, such as an album: no need to ask where those are. */
  know(songs: FoundSong[]): void {
    for (const s of songs) if (s.preview) this.previews.set(s.id, s.preview);
  }

  /** Look for a recording by hand. */
  async search(text: string, signal?: AbortSignal): Promise<FoundSong[]> {
    return this.deps.resolver.search(text, signal);
  }

  /** Use this recording for the song. Undoable, so it goes through `act`. */
  choose(id: string, recording: FoundSong, label: string): void {
    const { store } = this.deps;
    const before = store.get().songs[id];
    if (!before) return;
    if (recording.preview) this.previews.set(recording.id, recording.preview);
    const rest = this.others(id).filter((s) => s.id !== recording.id);
    this.found.set(id, rest);
    store.act(label, (ws) => changeRecording(ws, id, recording));
    this.startAfresh(id);
    this.prefer([id]);
    this.tell();
  }

  /** Put right what was measured wrongly. Undoing it is choosing again, so it is not a step of its own. */
  fix(id: string, change: Correction): void {
    const { store } = this.deps;
    const song = store.get().songs[id];
    const plain = song?.audio && this.measured.get(refKeyOf(song.audio));
    if (!song || !plain) return;
    const fix: Correction = { ...song.fix, ...change };
    // Bars found at another speed are other bars.
    if ('count' in change && change.count !== song.fix?.count) delete fix.shift;
    fix.shift = (((Math.round((fix.shift ?? 0) * 4) / 4) % 8) + 8) % 8 || undefined;
    for (const k of Object.keys(fix) as (keyof Correction)[]) if (fix[k] === undefined) delete fix[k];
    const { analysis } = plain.side;
    const next: SetSong = { ...song, fix: Object.keys(fix).length ? fix : undefined, numbers: undefined };
    const heard = decideKey(next, analysis.key);
    store.learn((ws) => patchSong(ws, id, { fix: next.fix, bpm: Math.round(decideSpeed(song, analysis) * (fix.count ?? 1) * 10) / 10, key: heard.key, keyTrust: heard.trust }), true);
    this.tell();
  }

  /**
   * Play this song from a file in the library from now on. With `step`, it was
   * the person's doing and can be undone.
   */
  attach(id: string, track: LibraryTrack, step?: { label: string; group?: string }): void {
    const change = (ws: Workspace) => attachFile(ws, id, track);
    if (step) this.deps.store.act(step.label, change, undefined, step.group);
    else this.deps.store.learn(change);
    this.unopened.delete(track.id);
    this.startAfresh(id);
    this.prefer([id]);
    this.tell();
  }

  /** The library has changed: songs waiting for a sound may have one now. */
  checkLibrary(): void {
    const { store } = this.deps;
    const ws = store.get();
    const set = currentSet(ws);
    for (const id of [...set.order, ...set.crate]) {
      const song = ws.songs[id];
      if (!song || song.audio?.kind === 'file' || song.audio?.kind === 'demo') continue;
      const own = this.ownFile(song);
      if (own) this.attach(id, own);
    }
  }

  /** The file of this song is not here. It plays from a clip until that is. */
  miss(id: string): void {
    this.deps.store.learn((ws) => missFile(ws, id));
    this.startAfresh(id);
  }

  /** Play a song from its clip again instead of from the person's own file. */
  detach(id: string, label: string): void {
    this.deps.store.act(label, (ws) => backToClip(ws, id));
    this.startAfresh(id);
    this.prefer([id]);
    this.tell();
  }

  /** It plays from something else now, so how far it was no longer counts. */
  private startAfresh(id: string): void {
    this.phases.delete(id);
    this.later.delete(id);
  }

  /** Songs may have got another recording back by undoing: go by what they are now. */
  recheck(): void {
    const { songs } = this.deps.store.get();
    for (const [id, phase] of [...this.phases]) {
      const outdated = phase === 'ready' && (!this.ready(id) || songs[id]?.numbers !== 'measured');
      if (outdated || phase === 'resting' || (phase === 'stuck' && !songs[id]?.problem)) this.phases.delete(id);
    }
    this.tell();
    this.pump();
  }

  // ── The queue ─────────────────────────────────────────────────────────────

  /** Songs of the set in the order they should be worked on. */
  private queue(): string[] {
    const set = currentSet(this.deps.store.get());
    return [...new Set([...this.wanted, ...set.order, ...set.crate])];
  }

  private pump(): void {
    if (this.deps.asleep?.()) return;
    const { store } = this.deps;
    const songs = store.get().songs;
    const queue = this.queue().filter((id) => songs[id]);
    let changed = false;

    const quick: string[] = [];
    const stale: string[] = [];
    const again: string[] = [];
    const search = (id: string, deep = false) => {
      // Once one song of an artist has been found, the others by the same artist need no search.
      const by = nameKey(songs[id].asked.artist);
      const wait = this.searching.size >= SEARCHES || (by && [...this.searching.values()].includes(by));
      if (wait && !this.wanted.includes(id)) return;
      void this.find(id, deep ? 'deep' : 'search');
      changed = true;
    };
    for (const id of queue) {
      // A file of the person's own may have been given to it a moment ago.
      const song = store.get().songs[id];
      if (!song) continue;
      // One that got its sound by hand need not wait for the search that is still under way.
      if ((this.finding.has(id) && !song.audio) || this.measuring.has(id) || this.phases.get(id) === 'ready' || this.phases.get(id) === 'stuck') continue;
      if (song.audio?.kind === 'file' && this.deps.importing?.(song.audio.id)) {
        // It is told when the file is in. Waiting for it here would keep other songs from being measured.
        if (this.phases.get(id) !== 'loading') {
          this.phases.set(id, 'loading');
          changed = true;
        }
      } else if (song.audio && song.numbers === 'measured' && !song.problem && !this.wanted.includes(id)) {
        // What it needs for planning is saved. Thirty clips are 30 MB, too much to fetch in case one of them is played.
        if (this.phases.get(id) !== 'resting') {
          this.phases.set(id, 'resting');
          changed = true;
        }
      } else if (song.audio?.kind === 'apple' && this.cannotPlayClips()) {
        this.stick(id, 'cannot-play');
        changed = true;
      } else if (song.audio) {
        if (!this.ref(song)) stale.push(id);
        else if (this.measuring.size < MEASURES) {
          void this.measure(id);
          changed = true;
        }
      } else if (song.problem && !this.phases.has(id) && !this.hard.has(id) && !this.later.has(id)) {
        // Known from last time to have no answer; only what may be different by now is asked again.
        const passed = PASSING.has(song.problem) || (MAY_CHANGE.has(song.problem) && song.askedOn !== undefined && song.askedOn < today());
        if (!passed) {
          this.phases.set(id, 'stuck');
          changed = true;
        } else if (!this.needsSearch(id)) quick.push(id);
        else search(id);
      } else if (!this.needsSearch(id)) {
        quick.push(id);
      } else if (this.later.has(id) && !this.wanted.includes(id)) {
        again.push(id);
      } else search(id, this.later.has(id));
    }
    // Any number of songs can go the quick way together. While they are on it nothing else needs looking further for.
    for (const id of quick) void this.find(id, 'quick');
    if (!quick.length && ![...this.finding].some((id) => !this.searching.has(id))) for (const id of again) search(id, true);
    if (stale.length) void this.refresh(stale);
    if (changed || quick.length) this.tell();
  }

  private async find(id: string, how: 'quick' | 'search' | 'deep'): Promise<void> {
    const { store, resolver } = this.deps;
    const song = store.get().songs[id];
    if (!song || song.audio || this.finding.has(id)) return;
    const own = this.ownFile(song);
    if (own) {
      this.attach(id, own);
      return;
    }
    this.finding.add(id);
    if (how !== 'quick') this.searching.set(id, nameKey(song.asked.artist));
    this.phases.set(id, 'finding');
    if (this.finding.size === 1 || this.wanted.includes(id)) this.tell();
    const urgent = () => this.wanted.includes(id);
    const asked = { ...song.asked, raw: song.asked.text };
    try {
      let answer: Resolution;
      try {
        const quick = how === 'quick' ? await resolver.quick!(asked, { urgent }) : null;
        if (how === 'quick' && !quick) {
          this.hard.add(id);
          return;
        }
        answer = quick ?? (await resolver.resolve(asked, { urgent, deep: how === 'deep' }));
      } catch (error) {
        // Not foreseen, so it may well happen again at once: leave it for a while.
        console.error(error);
        answer = { title: '', artist: '', match: null, confidence: 0, check: false, others: [], problem: 'offline' };
      }
      if (!store.get().songs[id]) return;
      if (answer.problem === 'not-found' && how !== 'deep') {
        this.later.add(id);
        // Its name may have come with the link, so the row can show that meanwhile.
        store.learn((ws) => patchSong(ws, id, { title: ws.songs[id].title || answer.title, artist: ws.songs[id].artist || answer.artist }));
        return;
      }
      this.later.delete(id);
      if (how !== 'quick') this.answered++;
      if (answer.match) this.vain = 0;
      // Removed, or given a file, while the search was running.
      const now = store.get().songs[id];
      if (!now || now.audio) return;
      const settled = settleSong(store.get(), id, answer);
      store.learn(() => (answer.problem ? patchSong(settled.ws, settled.id, { askedOn: today() }) : settled.ws));
      store.renamed(id, settled.id);
      if (answer.match?.preview) this.previews.set(answer.match.id, answer.match.preview);
      this.found.set(settled.id, answer.others);
      if (settled.id !== id) {
        this.phases.delete(id);
        this.wanted = this.wanted.map((w) => (w === id ? settled.id : w));
      } else if (answer.problem) {
        this.phases.set(id, 'stuck');
        if (PASSING.has(answer.problem)) this.retryLater();
      } else {
        this.phases.delete(id);
      }
      this.fillFromTable(settled.id);
    } finally {
      this.finding.delete(id);
      this.searching.delete(id);
      if (this.phases.get(id) === 'finding') this.phases.delete(id);
      this.tell();
      this.pump();
    }
  }

  private async measure(id: string): Promise<void> {
    const { store, shelf } = this.deps;
    const song = store.get().songs[id];
    const ref = song && this.ref(song);
    if (!song?.audio || !ref) return;
    const key = refKeyOf(song.audio);
    this.measuring.add(id);
    this.phases.set(id, 'loading');
    try {
      const ready = await shelf.measure(ref, song.bpm);
      const now = store.get().songs[id];
      // Another recording was chosen meanwhile: this answer is about the old one.
      if (!now?.audio || refKeyOf(now.audio) !== key) return;
      this.measured.set(key, ready);
      this.vain = 0;
      if (now.audio.kind === 'apple') this.clipsCome = true;
      const { analysis } = ready.side;
      const heard = decideKey(now, analysis.key);
      const count = now.fix?.count ?? 1;
      this.phases.set(id, 'ready');
      store.learn((ws) =>
        patchSong(ws, id, {
          bpm: Math.round(decideSpeed(now, analysis) * count * 10) / 10,
          key: heard.key,
          keyTrust: heard.trust,
          barTrust: Math.round(analysis.barConfidence * 100) / 100,
          beatTrust: Math.round(analysis.tempoConfidence * 100) / 100,
          energy: analysis.energy,
          numbers: 'measured',
          problem: undefined,
        }),
      );
    } catch (error) {
      const now = store.get().songs[id];
      if (now?.audio?.kind === 'file' && refKeyOf(now.audio) === key) {
        const file = now.audio.id;
        this.miss(id);
        if (this.deps.library?.().some((t) => t.id === file)) this.unopened.add(file);
      } else if (now?.audio && refKeyOf(now.audio) === key) {
        const times = error instanceof NoSound ? (this.soundless.get(key) ?? 0) + 1 : 0;
        this.soundless.set(key, times);
        if (error instanceof Unreadable) this.unreadable.add(key);
        // The address may have gone stale, so ask for a new one next time.
        this.forget(song);
        if (times > 1 && this.clipsCome) this.stick(id, 'no-clip');
        else {
          this.stick(id, 'offline');
          // It was not the connection then, for the others neither.
          if (this.cannotPlayClips()) this.tryPassing();
          else this.retryLater();
        }
      }
    } finally {
      this.measuring.delete(id);
      if (this.phases.get(id) === 'loading') this.phases.delete(id);
      this.tell();
      this.pump();
    }
  }

  /** Ask again where clips are, for songs found on an earlier visit. One request answers for all of them, so all are asked for. */
  private refresh(ids: string[]): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const { store, apple } = this.deps;
    const byCountry = new Map<string, Map<string, string[]>>();
    for (const id of new Set([...ids, ...this.queue()])) {
      const audio = store.get().songs[id]?.audio;
      if (audio?.kind !== 'apple' || this.previews.has(audio.id)) continue;
      const group = byCountry.get(audio.country) ?? new Map<string, string[]>();
      group.set(audio.id, [...(group.get(audio.id) ?? []), id]);
      byCountry.set(audio.country, group);
      if (ids.includes(id)) this.phases.set(id, 'loading');
    }
    this.tell();
    this.refreshing = (async () => {
      for (const [country, group] of byCountry) {
        try {
          const answer = await apple.byIds([...group.keys()], country);
          // Asked too often, Apple sends an empty answer instead of a refusal. That says nothing about the songs.
          if (!answer.size && apple.answering && !(await apple.answering())) throw new Error('no answer');
          for (const [appleId, songIds] of group) {
            const song = answer.get(appleId);
            if (song?.preview) this.previews.set(appleId, song.preview);
            else for (const id of songIds) this.stick(id, 'no-clip');
          }
        } catch {
          for (const songIds of group.values()) for (const id of songIds) if (ids.includes(id)) this.stick(id, 'offline');
          this.retryLater();
        }
      }
    })().finally(() => {
      this.refreshing = null;
      for (const id of ids) if (this.phases.get(id) === 'loading') this.phases.delete(id);
      this.tell();
      this.pump();
    });
    return this.refreshing;
  }

  private cannotPlayClips(): boolean {
    return !this.clipsCome && this.unreadable.size >= ENOUGH_UNREADABLE;
  }

  private stick(id: string, problem: 'no-clip' | 'offline' | 'cannot-play'): void {
    this.phases.set(id, 'stuck');
    this.deps.store.learn((ws) => patchSong(ws, id, { problem, askedOn: today() }));
  }

  private forget(song: SetSong): void {
    const ref = this.ref(song);
    if (ref) this.deps.shelf.drop(ref);
    if (song.audio) {
      this.measured.delete(refKeyOf(song.audio));
      this.corrected.delete(song.id);
      if (song.audio.kind === 'apple') this.previews.delete(song.audio.id);
    }
  }

  /** Being offline or over the limit passes by itself, so try those songs again without being asked. */
  private retryLater(): void {
    this.retryTimer ??= setTimeout(
      () => {
        this.retryTimer = null;
        this.vain++;
        this.tryPassing();
      },
      Math.min(LONGEST_WAIT_MS, RETRY_AFTER_MS * 2 ** this.vain),
    );
  }

  /** Try again what failed for a passing reason, because the connection is back or somebody asks for it. */
  retryPassing(): void {
    this.vain = 0;
    // The long wait that was under way was meant for a connection that did not come back.
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    this.tryPassing();
  }

  private tryPassing(): void {
    const { store } = this.deps;
    // Those of the other sets as well: they are asked for when somebody goes back there.
    for (const id of [...this.phases.keys()]) {
      const song = store.get().songs[id];
      if (this.phases.get(id) !== 'stuck' || !PASSING.has(song?.problem)) continue;
      this.phases.delete(id);
      store.learn((ws) => patchSong(ws, id, { problem: undefined }));
    }
    this.tell();
    this.pump();
  }

  // ── What is known already ─────────────────────────────────────────────────

  /** The person's own file of this song, if the library has it. */
  private ownFile(song: SetSong): LibraryTrack | null {
    const tracks = this.deps.library?.().filter((t) => t.kind === 'audio' && t.hasAudio && !this.unopened.has(t.id)) ?? [];
    const own = song.file !== undefined && tracks.find((t) => t.id === song.file);
    if (own) return own;
    if (song.byHand) return null;
    const title = song.title || song.asked.title;
    if (!tracks.length || !title) return null;
    const artist = song.artist || song.asked.artist;
    const want = { title, artist, text: `${artist} ${title}`.trim(), seconds: song.seconds ?? song.asked.seconds };
    // One at a time, because their order in the library says nothing about them.
    const [best] = tracks
      .flatMap((track) => rankMatches(want, [{ title: track.title, artist: track.artist, seconds: track.duration || undefined, playable: true, track }]))
      .sort((a, b) => b.confidence - a.confidence);
    return best && best.confidence >= SURE ? best.candidate.track : null;
  }

  private async loadTable(): Promise<void> {
    if (this.index || !this.deps.table) return;
    try {
      this.index = await this.deps.table();
    } catch {
      return; // only a head start: everything is measured from the sound anyway
    }
    const set = currentSet(this.deps.store.get());
    this.fillFromTable(...set.order, ...set.crate);
  }

  /** Tempo, key and energy published for songs, until their own sound has been measured. */
  private fillFromTable(...ids: string[]): void {
    const { store } = this.deps;
    const { songs } = store.get();
    const told = new Map<string, Partial<SetSong>>();
    for (const id of ids) {
      const song = songs[id];
      if (!this.index || !song || song.bpm !== undefined) continue;
      const title = song.title || song.asked.title;
      const artist = song.artist || song.asked.artist;
      if (!title || !artist) continue;
      const best = matchSongs(this.index, title, artist, 1)[0];
      if (!best || best.confidence < 0.9) continue;
      const { bpm, key, energy } = best.song;
      told.set(id, { bpm, key, energy, numbers: 'published' });
    }
    if (told.size) store.learn((ws) => [...told].reduce((w, [id, numbers]) => patchSong(w, id, numbers), ws));
  }
}
