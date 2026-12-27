import { analysisClient } from '../audio/analysisClient';
import { MixEngine } from '../audio/engine';
import { Shelf } from '../audio/shelf';
import { loadArtists, type ArtistNumbers } from '../lib/artists';
import type { MusicalKey } from '../lib/camelot';
import { decodeText, type Intake } from '../lib/intake';
import { FEATURE_VERSION, fileId, measureTrack, nameFromFile, otherNames, trackName, type LibraryTrack, type TrackPayload } from '../lib/library';
import { likelyArtist, loadSongIndex, type SongIndex } from '../lib/links';
import { POSSIBLE, SURE, nameKey, rankMatches } from '../lib/match';
import { Resolver } from '../lib/resolve';
import { AppleSource, likelyCountry } from '../lib/sources/apple';
import { readTags, type FileTags } from '../lib/tags';
import type { ImportedFile, LibraryState } from '../useLibrary';
import { mergeCopy, readCopy } from './backup';
import { bring, combine, putIn, readListFile, readPaste, sortFiles, type Report } from './bring';
import { Finder } from './finder';
import { attachFile, currentSet, patchSong, removeSong, type NewSong, type SetSong, type Workspace } from './model';
import { Player } from './player';
import { SetStore, type Storage } from './store';
import { filesOnlyNow } from './words';

/**
 * Everything the set page works with, put together once per visit: the saved
 * set, the search for clips, the sounds, and the person's own files.
 */

export interface FileReport extends Report {
  /** Songs that will play from a dropped file once it has been read. */
  replacing: string[];
  /** How many sets and songs a copy has brought that were not here before, and how many songs of the open set play from clips for want of their files. Null when none was opened. */
  opened: { sets: number; songs: number; missing: number } | null;
  /** Names of files that are none of these. */
  other: string[];
}

/** A dropped file that may or may not be a song of the set. It has come in as a song of its own until someone says. */
export interface Doubt {
  fileName: string;
  /** The song that was made for the file. */
  row: string;
  /** The song it may belong to. */
  song: string;
}

/** The parts of the saved library used here. */
export type LibraryPort = Pick<LibraryState, 'tracks' | 'open' | 'addFiles' | 'saveReanalysed' | 'persistent'>;

export interface SessionOptions {
  storage?: Storage | null;
  apple?: AppleSource;
  engine?: MixEngine;
  country?: string;
  table?: () => Promise<SongIndex>;
  artists?: () => Promise<ArtistNumbers>;
}

/** A hundred files are not opened all at once. */
const TAGS_AT_ONCE = 8;
/** A slow drive can take seconds to hand over a single file, and a drop should show at once. */
const TAGS_WITHIN_MS = 2000;

const spelled = ({ title, artist }: { title: string; artist: string }): string => `${artist}|${title}`.toLowerCase();

/** What files say about themselves. Those that could not be asked in time go by the names of the files. */
async function tagsOf(files: File[]): Promise<FileTags[]> {
  const tags: FileTags[] = files.map(() => ({}));
  let late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enough = new Promise<void>((stop) => {
    timer = setTimeout(() => {
      late = true;
      stop();
    }, TAGS_WITHIN_MS);
  });
  for (let i = 0; i < files.length && !late; i += TAGS_AT_ONCE) {
    const group = files.slice(i, i + TAGS_AT_ONCE).map(async (file, k) => {
      tags[i + k] = await readTags(file);
    });
    await Promise.race([Promise.all(group), enough]);
  }
  clearTimeout(timer);
  // Versions of one song can all say the same about themselves. Then only the names of the files tell them apart, unless those are the same too.
  const names = files.map((file, i) => spelled(trackName(file.name, tags[i])));
  const called = files.map((file) => spelled(nameFromFile(file.name)));
  return tags.map((t, i) => (names.some((name, k) => name === names[i] && called[k] !== called[i]) ? { ...t, title: undefined } : t));
}

/** The songs of a list, or null when the file cannot be read, or is no text whatever it is called: no kind of writing has zeros in it. */
async function songsIn(list: File): Promise<Intake | null> {
  try {
    const start = decodeText(await list.slice(0, 4096).arrayBuffer());
    return start.includes('\0') ? null : await readListFile(list);
  } catch {
    return null; // it is kept in the cloud, say, and there is no connection
  }
}

const sameKey = (a: MusicalKey | undefined, b: MusicalKey | undefined): boolean => a?.pc === b?.pc && a?.mode === b?.mode;
const hasFile = (song: SetSong, file: string): boolean => song.audio?.kind === 'file' && song.audio.id === file;
/** Whether it belongs to a song, be the file here or not. */
const isItsFile = (song: SetSong, file: string): boolean => hasFile(song, file) || song.file === file;
/** Whether a song plays from this file already, without trouble. */
const playsFrom = (song: SetSong, file: string): boolean => hasFile(song, file) && song.numbers === 'measured' && !song.problem;
/** Whether any set has the song. One that was taken out is only remembered. */
const inUse = (ws: Workspace, id: string): boolean => ws.sets.some((s) => s.order.includes(id) || s.crate.includes(id));
/** Take a song out of one set, whichever is open. */
function removeFrom(ws: Workspace, set: string, id: string): Workspace {
  const there = { ...ws, current: set };
  const next = removeSong(there, id);
  return next === there ? ws : { ...next, current: ws.current };
}

export class Session {
  readonly store: SetStore;
  readonly engine: MixEngine;
  readonly apple: AppleSource;
  readonly resolver: Resolver;
  readonly shelf: Shelf;
  readonly finder: Finder;
  readonly player: Player;

  private library: LibraryPort | null = null;
  private handOver: () => void = () => undefined;
  /** The page asks for the first songs of a set a moment before it hands the library over. */
  private handedOver = new Promise<void>((resolve) => (this.handOver = resolve));
  private tracks: LibraryTrack[] | null = null;
  /** Dropped files on their way into the library, the song each is for (or null when it has got a row of its own), which drop it came with, and onto which set. */
  private importing = new Map<string, { song: string | null; drop: string; set: string }>();
  /** Files read a moment ago, which the list of the library may not have yet. */
  private arrived = new Set<string>();
  private drops = 0;
  /** The step that gives songs the files of a drop: after which others it comes, which songs so far, and what it is called. */
  private given = new Map<string, { since?: readonly unknown[]; songs: string[]; label: string }>();
  /** Songs that have got a file in this visit, and which. */
  private gave = new Map<string, string>();
  /** What was asked for before the file of a song had its say, and after. */
  private said = new Map<string, { before: SetSong['asked']; after: SetSong['asked'] }>();
  /** Files that could not be read, the song each was for, and onto which set they were dropped. */
  private unreadable = new Map<string, { song: string | null; set: string }>();
  private doubts: Doubt[] = [];
  /** What was wrong with dropped files, one line each. */
  private troubles: string[] = [];
  private listeners = new Set<() => void>();
  private table: Promise<SongIndex> | null = null;

  constructor(private options: SessionOptions = {}) {
    this.store = options.storage === undefined ? new SetStore() : new SetStore(options.storage);
    this.engine = options.engine ?? new MixEngine();
    this.apple = options.apple ?? new AppleSource();
    this.resolver = new Resolver({
      apple: this.apple,
      country: options.country ?? likelyCountry(),
      artists: options.artists ?? loadArtists,
      likelyArtist: async (title) => {
        const index = await this.loadTable().catch(() => null);
        return index && likelyArtist(index, title);
      },
    });
    this.shelf = new Shelf({ openFile: (id) => this.openFile(id), remeasured: (id, payload) => this.remeasured(id, payload) });
    this.finder = new Finder({
      store: this.store,
      shelf: this.shelf,
      resolver: this.resolver,
      apple: this.apple,
      library: () => this.spareTracks(),
      importing: (id) => this.importing.has(id),
      table: () => this.loadTable(),
      // Two tabs share what Apple allows, so a tab in the background leaves the songs of another one to that.
      // Unless it plays: then it has to have the next songs in time.
      asleep: () => this.store.borrowed && globalThis.document?.visibilityState === 'hidden' && this.player.get().phase === 'idle',
    });
    this.player = new Player({
      engine: this.engine,
      shelf: this.shelf,
      finder: this.finder,
      store: this.store,
      stretch: (channels, sampleRate, rate, beats) => analysisClient.stretch(channels, sampleRate, rate, beats),
    });
    this.store.subscribe(() => this.unsay());
    this.store.onSwitched = () => {
      this.keepTakenBack();
      this.keepOut();
      this.finder.recheck();
    };
  }

  /** Begin working on what was saved. Returns a function that lets go of the page again. */
  start(target: Window = window): () => void {
    const disconnect = this.store.connect(target);
    const online = () => this.finder.retryPassing();
    target.addEventListener('online', online);
    const begin = () => {
      if (currentSet(this.store.get()).order.length) this.finder.start();
    };
    const visible = () => {
      if (target.document.visibilityState === 'visible') begin();
    };
    target.document.addEventListener('visibilitychange', visible);
    begin();
    return () => {
      disconnect();
      target.removeEventListener('online', online);
      target.document.removeEventListener('visibilitychange', visible);
      this.player.stop();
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

  // ── Songs coming in ───────────────────────────────────────────────────────

  /** Whatever was pasted or typed. */
  bringText(text: string, html = '', where: 'order' | 'crate' = 'order'): Report {
    return bring(this, readPaste(text, html), where);
  }

  /** One playlist out of a whole collection. */
  bringPlaylist(songs: Report['playlists'][number]['songs']): Report {
    return bring(this, { songs, collections: [], skipped: [], ordered: true });
  }

  /**
   * Music files, lists and copies of all sets, dropped or chosen. A music file
   * that says it is a song of the set, or is named like one, becomes that song's
   * sound; with `onto`, a single file does so whatever it is called.
   */
  async bringFiles(files: File[], onto?: string): Promise<FileReport> {
    const { audio, lists, copies, other } = sortFiles(files);
    let opened: { sets: number; songs: number } | null = null;
    // These go first, because the music that comes along may be what their songs were played from.
    for (const file of copies) {
      const done = this.openCopy(await file.arrayBuffer().then(decodeText, () => ''));
      if (done) opened = opened ? { sets: opened.sets + done.sets, songs: opened.songs + done.songs } : done;
      else other.push(file.name);
    }
    const reports: Report[] = [];
    for (const list of lists) {
      const songs = await songsIn(list);
      if (songs) reports.push(bring(this, songs));
      else other.push(list.name);
    }
    const replacing: string[] = [];
    if (audio.length && this.library) {
      const tags = await tagsOf(audio);
      const drop = `files ${++this.drops}`;
      const { id: set } = currentSet(this.store.get());
      const fresh: NewSong[] = [];
      const maybe = new Map<string, { fileName: string; song: string }>();
      const here: string[] = [];
      for (const [i, file] of audio.entries()) {
        const id = fileId(file);
        const { bpm, key } = tags[i];
        const given = onto !== undefined && audio.length === 1 ? { id: onto, sure: true } : null;
        // The same folder once more, with a few new songs in it. What was put right about the others stays.
        const known = given ? undefined : this.whoHas(id);
        if (known) {
          here.push(known.id);
          continue;
        }
        const its = given ?? this.songOf(file, tags[i], replacing);
        this.importing.set(id, { song: its?.sure ? its.id : null, drop, set });
        this.unreadable.delete(id);
        if (its?.sure) replacing.push(its.id);
        else {
          if (its) maybe.set(id, { fileName: file.name, song: its.id });
          const name = trackName(file.name, tags[i]);
          fresh.push({
            ...name,
            audio: { kind: 'file', id },
            bpm,
            key,
            numbers: bpm || key ? 'published' : undefined,
            asked: { text: [name.artist, name.title].filter(Boolean).join(' '), ...name, bpm, key },
          });
        }
      }
      const { added, repeats, there } = putIn(this, fresh);
      for (const { title, artist, audio } of fresh) {
        const file = audio && this.importing.get(audio.id);
        if (!file || Object.values(this.store.get().songs).some((s) => hasFile(s, audio.id))) continue;
        // One that is known from another set came in as it is there, with its clip. It is to have the file all the same, unless it has got one of this drop.
        const its = this.songNamed({ title, artist }, replacing);
        if (its?.sure && added.includes(its.id) && !this.isReading(its.id)) this.importing.set(audio.id, { ...file, song: its.id });
      }
      if (fresh.length || here.length) reports.push({ ...bring(this, { songs: [], collections: [], skipped: [] }), added, repeats: repeats + here.length, there: [...there, ...here] });
      for (const song of Object.values(this.store.get().songs)) {
        const doubt = song.audio?.kind === 'file' ? maybe.get(song.audio.id) : undefined;
        if (doubt && doubt.song !== song.id) this.doubts = [...this.doubts.filter((d) => d.row !== song.id), { ...doubt, row: song.id }];
      }
      this.given.set(drop, { since: [...this.store.steps(), ...this.given.keys()], songs: [], label: '' });
      this.library.addFiles(audio, (done) => this.fileDone(done));
      this.finder.start();
      this.tell();
    }
    const missing = this.songs().filter((s) => s.file !== undefined && !this.isReading(s.id)).length;
    return { ...combine(reports), replacing, opened: opened && { ...opened, missing }, other };
  }

  /** Put the sets of a copy beside those that are here. Null when the text is something else. */
  private openCopy(text: string): { sets: number; songs: number } | null {
    const copy = readCopy(text);
    if (!copy) return null;
    const were = this.store.get();
    const { ws, sets, songs } = mergeCopy(were, copy);
    // Another set is on the page from now on, and what plays is not in it.
    if (ws.current !== were.current) this.player.stop();
    this.store.act('Opened a copy', () => ws);
    this.missFiles();
    // The copy may know songs that were looked for here in vain, and the library may have files for those it brought.
    this.finder.recheck();
    this.finder.checkLibrary();
    this.finder.start();
    return { sets, songs };
  }

  /** The songs of the current set. */
  songs(): SetSong[] {
    const ws = this.store.get();
    const { order, crate } = currentSet(ws);
    return [...order, ...crate].map((id) => ws.songs[id]).filter(Boolean);
  }

  /** The song of the set that plays from this file, or will as soon as it has been read. */
  private whoHas(file: string): SetSong | undefined {
    const coming = this.importing.get(file);
    const saved = this.library?.tracks.some((t) => t.id === file);
    return this.songs().find((s) => (saved && playsFrom(s, file)) || (coming && (s.id === coming.song || hasFile(s, file))));
  }

  /** The song of the set that a file belongs to: by what the file says about itself, or else by what it is called. */
  private songOf(file: File, tags: FileTags, taken: string[]): { id: string; sure: boolean } | null {
    // A set that was made on another computer names files that are not here yet.
    const own = this.songs().find((s) => isItsFile(s, fileId(file)));
    if (own) return { id: own.id, sure: true };
    const said = trackName(file.name, tags);
    const called = nameFromFile(file.name);
    // Where the file says who it is by, a bare title is no reason to doubt that.
    const names = spelled(said) === spelled(called) || (tags.artist && !called.artist) ? [said] : [said, called];
    let maybe: { id: string; sure: boolean } | null = null;
    for (const name of [...names, ...names.flatMap(otherNames)]) {
      const song = this.songNamed(name, taken);
      if (song?.sure) return song;
      maybe ??= song;
    }
    return maybe;
  }

  /** The song of the current set that goes by a name, leaving out those that have got a file already. */
  private songNamed(name: { title: string; artist: string }, taken: string[]): { id: string; sure: boolean } | null {
    const songs = this.songs()
      .filter((s) => s.audio?.kind !== 'demo' && !taken.includes(s.id) && (s.title || s.asked.title))
      // What was asked for says which version is meant, even where the clip is of another.
      .map((s) => ({ title: s.standsInFor || s.check ? s.asked.title || s.title : s.title || s.asked.title, artist: s.artist || s.asked.artist, playable: true, id: s.id }));
    const want = { ...name, text: `${name.artist} ${name.title}`.trim() };
    // One at a time: the order of a set says nothing about which of its songs is meant.
    const [best, next] = songs.flatMap((song) => rankMatches(want, [song])).sort((a, b) => b.confidence - a.confidence);
    if (!best || best.confidence < POSSIBLE) return null;
    // A name without an artist is enough where only one song of the set is called that. Names of a single word belong to many songs.
    const vague = !name.artist && best.confidence < 0.9 && (nameKey(name.title).split(' ').length === 1 || next?.confidence === best.confidence);
    return { id: best.candidate.id, sure: best.confidence >= SURE && !vague };
  }

  private fileDone({ file, track, problem }: ImportedFile): void {
    const id = fileId(file);
    const { song, drop = '', set = '' } = this.importing.get(id) ?? {};
    this.importing.delete(id);
    const ws = this.store.get();
    const its = Object.values(ws.songs).filter((s) => s.id === song || isItsFile(s, id));
    if (track) {
      if (track.onlyNow) this.trouble(filesOnlyNow(track.onlyNow === 'no-room'));
      this.arrived.add(id);
      for (const s of its) {
        const before = this.tagsOn(s);
        if (!isItsFile(s, id) && inUse(ws, s.id)) this.give(s, track, drop);
        // It was to play from this file all along, or was taken out meanwhile. Neither is something to undo.
        else if (!playsFrom(s, id)) this.finder.attach(s.id, track);
        this.heed(s.id, track, before);
      }
    } else {
      // A song that was here before stays as it was. A row that was only made for this file has nothing left to show.
      if (song !== undefined) this.unreadable.set(id, { song, set });
      this.keepOut();
      this.trouble(`“${file.name}” ${problem ?? 'could not be read'}.`);
      this.doubts = this.doubts.filter((d) => this.store.get().songs[d.row] && !its.some((s) => s.id === d.row));
    }
    this.finder.start();
    // It may be a song of the set that was opened meanwhile as well.
    if (!this.importing.size) this.finder.checkLibrary();
    this.tell();
  }

  /** A song that had a clip gets the person's own file. */
  private give(song: SetSong, track: LibraryTrack, drop: string): void {
    this.gave.set(song.id, track.id);
    this.finder.attach(song.id, track, (change) => this.store.finish(change, { since: this.given.get(drop)?.since, group: drop, label: (own) => this.giving(song, drop, own) }));
  }

  /** What to call the step. One Undo takes back all that came with the same drop, unless this has to be a step of its `own`. */
  private giving(song: SetSong, drop: string, own = this.given.get(drop)?.label !== this.store.undoLabel): string {
    const before = this.given.get(drop);
    const songs = own ? [song.id] : [...new Set([...(before?.songs ?? []), song.id])];
    const label = songs.length === 1 ? `Used your own file for “${song.title || song.asked.title}”` : `Used your own files for ${songs.length} songs`;
    this.given.set(drop, { since: before?.since, songs, label });
    return label;
  }

  /** Whether what Undo takes back is that songs got files, and nothing that was done since. */
  gaveLast = (): boolean => [...this.given.values()].some((g) => g.label === this.store.undoLabel);

  /** Take out the rows of files that cannot be read, also when Undo has gone back to a time when that was not known. */
  private keepOut(): void {
    for (const [file, { song, set }] of this.unreadable) {
      for (const s of Object.values(this.store.get().songs)) if (hasFile(s, file) && s.id !== song) this.store.learn((ws) => removeFrom(ws, set, s.id));
    }
  }

  /** Songs that are to play from files this browser does not have, once it is known which it has. */
  private missFiles(): void {
    if (!this.tracks) return;
    const there = new Set([...this.tracks.filter((t) => t.hasAudio).map((t) => t.id), ...this.arrived, ...this.importing.keys()]);
    for (const { id, audio } of Object.values(this.store.get().songs)) if (audio?.kind === 'file' && !there.has(audio.id)) this.finder.miss(id);
  }

  /** Files that may be a song of the set, for a person to say. There is nothing to ask once one of the two has been taken out, or while another set is open. */
  doubtful = (): Doubt[] => {
    const here = new Set(this.songs().map((s) => s.id));
    return this.doubts.filter((d) => here.has(d.row) && here.has(d.song));
  };

  /** Whether these files are those songs after all. A song takes over the file that is its own, and the row made for the file goes. */
  settleDoubts(settled: Doubt[], same: boolean): void {
    this.doubts = this.doubts.filter((d) => !settled.includes(d));
    const together = `doubts ${++this.drops}`;
    const done = new Set<string>();
    for (const { row, song: id } of same ? settled : []) {
      const { songs } = this.store.get();
      const [song, audio] = [songs[id], songs[row]?.audio];
      // Of two files that are named like the same song, the first is it.
      if (!song || audio?.kind !== 'file' || done.has(id)) continue;
      const track = this.library?.tracks.find((t) => t.id === audio.id);
      const pending = this.importing.get(audio.id);
      if (pending) {
        this.importing.set(audio.id, { ...pending, song: id });
        // The song gets the file when that has been read, and one Undo takes back both.
        this.store.act(this.giving(song, pending.drop), (ws) => removeSong(ws, row), undefined, pending.drop);
      } else if (track) {
        const before = this.tagsOn(song);
        this.store.act(this.giving(song, together), (ws) => removeSong(attachFile(ws, id, track), row), undefined, together);
        this.heed(id, track, before);
      } else continue;
      done.add(id);
    }
    if (done.size) this.finder.recheck();
    this.tell();
  }

  /** Files still being read. */
  reading = (): number => this.importing.size;
  /** Whether a file is being read for this song. */
  isReading = (songId: string): boolean => {
    if ([...this.importing.values()].some((i) => i.song === songId)) return true;
    const audio = this.store.get().songs[songId]?.audio;
    return audio?.kind === 'file' && this.importing.has(audio.id);
  };
  fileTroubles = (): string[] => this.troubles;
  private trouble(line: string): void {
    this.troubles = [...this.troubles.filter((t) => t !== line), line];
  }
  forgetTroubles(): void {
    this.troubles = [];
    this.tell();
  }

  // ── The person's own library ──────────────────────────────────────────────

  /** Call whenever the library changes: a song that has only a clip may have its own file now. */
  useLibrary(library: LibraryPort, ready: boolean): void {
    this.library = library;
    this.handOver();
    if (!ready || library.tracks === this.tracks) return;
    this.tracks = library.tracks;
    for (const t of library.tracks) this.arrived.delete(t.id);
    this.missFiles();
    this.finder.checkLibrary();
    if (currentSet(this.store.get()).order.length) this.finder.start();
  }

  /**
   * Tracks that a song may be played from. One with a row of its own in the set is
   * that song and no other, and one still on its way in is given out when it is there.
   */
  private spareTracks(): LibraryTrack[] {
    const used = new Set(this.songs().map((s) => (s.audio?.kind === 'file' ? s.audio.id : null)));
    return (this.library?.tracks ?? []).filter((t) => !used.has(t.id) && !this.importing.has(t.id));
  }

  /** Taking a file back from a song is a decision, so the page does not give it the file again by itself. */
  private keepTakenBack(): void {
    const { songs } = this.store.get();
    for (const [id, file] of this.gave) {
      const song = songs[id];
      if (song && !song.byHand && !hasFile(song, file)) this.store.learn((ws) => patchSong(ws, id, { byHand: true }));
    }
  }

  /** What the file that a song plays from says about itself. */
  private tagsOn({ audio }: SetSong): LibraryTrack['tags'] {
    return audio?.kind === 'file' ? this.library?.tracks.find((t) => t.id === audio.id)?.tags : undefined;
  }

  /**
   * The key and tempo in a person's own file count as their word, except where
   * their list says something else. What an earlier file said goes with that file.
   */
  private heed(id: string, { tags }: LibraryTrack, earlier: LibraryTrack['tags'] = {}): void {
    const { asked } = this.store.get().songs[id];
    const before = { ...asked, bpm: asked.bpm === earlier.bpm ? undefined : asked.bpm, key: sameKey(asked.key, earlier.key) ? undefined : asked.key };
    const after = { ...before, bpm: before.bpm ?? tags?.bpm, key: before.key ?? tags?.key };
    if (after.bpm === asked.bpm && sameKey(after.key, asked.key)) return;
    this.said.set(id, { before, after });
    this.store.learn((ws) => patchSong(ws, id, { asked: after }));
  }

  /** A song that is played from something else again must not keep the key of a file that may have been the wrong one. */
  private unsay(): void {
    const { songs } = this.store.get();
    for (const [id, { before, after }] of this.said) {
      const song = songs[id];
      if (song?.asked === after && song.audio?.kind !== 'file') this.store.learn((ws) => patchSong(ws, id, { asked: before }));
    }
  }

  private async openFile(id: string) {
    await this.handedOver;
    const opened = await this.library?.open(id);
    if (!opened) return null;
    const { track, payload, audio } = opened;
    for (const s of Object.values(this.store.get().songs)) if (hasFile(s, id)) this.heed(s.id, track);
    return { audio, payload, options: track.options ?? {}, outdated: track.v !== FEATURE_VERSION };
  }

  /** What somebody put right about the old bar lines may not fit the new ones, so that is forgotten. */
  private remeasured(id: string, { features, waveform }: TrackPayload) {
    void this.library?.saveReanalysed(id, features, waveform);
    return measureTrack(features, this.library?.tracks.find((t) => t.id === id)?.tags ?? {}).options;
  }

  private loadTable(): Promise<SongIndex> {
    this.table ??= (this.options.table ?? loadSongIndex)();
    return this.table;
  }
}
