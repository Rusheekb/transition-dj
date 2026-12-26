import { analysisClient } from '../audio/analysisClient';
import { MixEngine } from '../audio/engine';
import { Shelf } from '../audio/shelf';
import type { MusicalKey } from '../lib/camelot';
import { decodeText, type Intake } from '../lib/intake';
import { FEATURE_VERSION, fileId, measureTrack, nameFromFile, trackName, type LibraryTrack } from '../lib/library';
import { loadSongIndex, matchSongs, type SongIndex } from '../lib/links';
import { POSSIBLE, SURE, rankMatches } from '../lib/match';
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

/**
 * Everything the set page works with, put together once per visit: the saved
 * set, the search for clips, the sounds, and the person's own files.
 */

export interface FileReport extends Report {
  /** Songs that will play from a dropped file once it has been read. */
  replacing: string[];
  /** How many sets and songs a copy has brought that were not here before. Null when none was opened. */
  opened: { sets: number; songs: number } | null;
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
export type LibraryPort = Pick<LibraryState, 'tracks' | 'open' | 'addFiles' | 'saveReanalysed'>;

export interface SessionOptions {
  storage?: Storage | null;
  apple?: AppleSource;
  engine?: MixEngine;
  country?: string;
  table?: () => Promise<SongIndex>;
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
  private drops = 0;
  /** The step that gave songs the files of a drop: how many so far, and what it is called. */
  private given = new Map<string, { songs: number; label: string }>();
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
  private index: SongIndex | null = null;
  private table: Promise<SongIndex> | null = null;

  constructor(private options: SessionOptions = {}) {
    this.store = options.storage === undefined ? new SetStore() : new SetStore(options.storage);
    this.engine = options.engine ?? new MixEngine();
    this.apple = options.apple ?? new AppleSource();
    this.resolver = new Resolver({
      apple: this.apple,
      country: options.country ?? likelyCountry(),
      likelyArtist: (title) => (this.index ? (matchSongs(this.index, title, '', 1)[0]?.song.artist ?? null) : null),
    });
    this.shelf = new Shelf({ openFile: (id) => this.openFile(id) });
    this.finder = new Finder({
      store: this.store,
      shelf: this.shelf,
      resolver: this.resolver,
      apple: this.apple,
      library: () => this.spareTracks(),
      importing: (id) => this.importing.has(id),
      table: () => this.loadTable(),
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
    if (currentSet(this.store.get()).order.length) this.finder.start();
    return () => {
      disconnect();
      target.removeEventListener('online', online);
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
    let opened: FileReport['opened'] = null;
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
      let here = 0;
      for (const [i, file] of audio.entries()) {
        const id = fileId(file);
        const { bpm, key } = tags[i];
        const given = onto !== undefined && audio.length === 1 ? { id: onto, sure: true } : null;
        // The same folder once more, with a few new songs in it. What was put right about the others stays.
        if (!given && this.isHere(id)) {
          here++;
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
      const { added, repeats } = putIn(this, fresh);
      for (const { title, artist, audio } of fresh) {
        const file = audio && this.importing.get(audio.id);
        if (!file || Object.values(this.store.get().songs).some((s) => hasFile(s, audio.id))) continue;
        // One that is known from another set came in as it is there, with its clip. It is to have the file all the same, unless it has got one of this drop.
        const its = this.songNamed({ title, artist }, replacing);
        if (its?.sure && added.includes(its.id) && !this.isReading(its.id)) this.importing.set(audio.id, { ...file, song: its.id });
      }
      if (fresh.length || here) reports.push({ ...bring(this, { songs: [], collections: [], skipped: [] }), added, repeats: repeats + here });
      for (const song of Object.values(this.store.get().songs)) {
        const doubt = song.audio?.kind === 'file' ? maybe.get(song.audio.id) : undefined;
        if (doubt && doubt.song !== song.id) this.doubts = [...this.doubts.filter((d) => d.row !== song.id), { ...doubt, row: song.id }];
      }
      this.library.addFiles(audio, (done) => this.fileDone(done));
      this.finder.start();
      this.tell();
    }
    return { ...combine(reports), replacing, opened, other };
  }

  /** Put the sets of a copy beside those that are here. Null when the text is something else. */
  private openCopy(text: string): FileReport['opened'] {
    const copy = readCopy(text);
    if (!copy) return null;
    const were = this.store.get();
    const { ws, sets, songs } = mergeCopy(were, copy);
    // Another set is on the page from now on, and what plays is not in it.
    if (ws.current !== were.current) this.player.stop();
    this.store.act('Opened a copy', () => ws);
    // The copy may know songs that were looked for here in vain, and the library may have files for those it brought.
    this.finder.recheck();
    this.finder.checkLibrary();
    this.finder.start();
    return { sets, songs };
  }

  /** The songs of the current set. */
  private songs(): SetSong[] {
    const ws = this.store.get();
    const { order, crate } = currentSet(ws);
    return [...order, ...crate].map((id) => ws.songs[id]).filter(Boolean);
  }

  /** Whether a song of the set plays from this file, or will as soon as it has been read. */
  private isHere(file: string): boolean {
    const coming = this.importing.get(file);
    const saved = this.library?.tracks.some((t) => t.id === file);
    return this.songs().some((s) => (saved && playsFrom(s, file)) || (coming && (s.id === coming.song || hasFile(s, file))));
  }

  /** The song of the set that a file belongs to: by what the file says about itself, or else by what it is called. */
  private songOf(file: File, tags: FileTags, taken: string[]): { id: string; sure: boolean } | null {
    // A set that was made on another computer names files that are not here yet.
    const own = this.songs().find((s) => hasFile(s, fileId(file)));
    if (own) return { id: own.id, sure: true };
    const said = trackName(file.name, tags);
    const called = nameFromFile(file.name);
    const song = this.songNamed(said, taken);
    // Where the file says who it is by, a bare title is no reason to doubt that.
    if (song || spelled(said) === spelled(called) || (tags.artist && !called.artist)) return song;
    return this.songNamed(called, taken);
  }

  /** The song of the current set that goes by a name, leaving out those that have got a file already. */
  private songNamed(name: { title: string; artist: string }, taken: string[]): { id: string; sure: boolean } | null {
    const songs = this.songs()
      .filter((s) => s.audio?.kind !== 'demo' && !taken.includes(s.id) && (s.title || s.asked.title))
      // What was asked for says which version is meant, even where the clip is of another.
      .map((s) => ({ title: s.standsInFor || s.check ? s.asked.title || s.title : s.title || s.asked.title, artist: s.artist || s.asked.artist, playable: true, id: s.id }));
    const best = rankMatches({ ...name, text: `${name.artist} ${name.title}`.trim() }, songs)[0];
    return best && best.confidence >= POSSIBLE ? { id: best.candidate.id, sure: best.confidence >= SURE } : null;
  }

  private fileDone({ file, track, problem }: ImportedFile): void {
    const id = fileId(file);
    const { song, drop = '', set = '' } = this.importing.get(id) ?? {};
    this.importing.delete(id);
    const ws = this.store.get();
    const its = Object.values(ws.songs).filter((s) => s.id === song || hasFile(s, id));
    // A file that this browser had no room for has been measured all the same, but there is nothing to play.
    if (track?.hasAudio) {
      for (const s of its) {
        const before = this.tagsOn(s);
        if (!hasFile(s, id) && inUse(ws, s.id)) this.give(s, track, drop);
        // It was to play from this file all along, or was taken out meanwhile. Neither is something to undo.
        else if (!playsFrom(s, id)) this.finder.attach(s.id, track);
        this.heed(s.id, track, before);
      }
    } else {
      // A song that was here before stays as it was. A row that was only made for this file has nothing left to show, unless there is a clip of it.
      if (track) for (const s of its) if (s.id !== song) this.withoutFile(s, track);
      if (!track && song !== undefined) this.unreadable.set(id, { song, set });
      this.keepOut();
      const trouble = `“${file.name}” ${problem ?? (track ? 'was read, but this browser has no room left to keep it' : 'could not be read')}.`;
      this.troubles = [...this.troubles.filter((t) => t !== trouble), trouble];
      this.doubts = this.doubts.filter((d) => this.store.get().songs[d.row] && !its.some((s) => s.id === d.row));
    }
    this.finder.start();
    // It may be a song of the set that was opened meanwhile as well.
    if (!this.importing.size) this.finder.checkLibrary();
    this.tell();
  }

  /** A song that had a clip gets the person's own file. One Undo takes back all that came with the same drop, as long as nothing else was done in between. */
  private give(song: SetSong, track: LibraryTrack, drop: string): void {
    const last = this.given.get(drop);
    const songs = last && last.label === this.store.undoLabel ? last.songs + 1 : 1;
    const label = songs === 1 ? `Used your own file for “${song.title || track.title}”` : `Used your own files for ${songs} songs`;
    this.given.set(drop, { songs, label });
    this.gave.set(song.id, track.id);
    this.finder.attach(song.id, track, { label, group: drop });
  }

  /** Take out the rows of files that cannot be read, also when Undo has gone back to a time when that was not known. */
  private keepOut(): void {
    for (const [file, { song, set }] of this.unreadable) {
      for (const s of Object.values(this.store.get().songs)) if (hasFile(s, file) && s.id !== song) this.store.learn((ws) => removeFrom(ws, set, s.id));
    }
  }

  /** What was to play from a file that could not be kept is looked for like any other song. */
  private withoutFile({ id, clip }: SetSong, { bpm, key, energy }: LibraryTrack): void {
    this.store.learn((ws) => patchSong(ws, id, { audio: clip ?? null, bpm, key, energy, numbers: 'published' }));
    if (inUse(this.store.get(), id)) this.finder.retry(id);
  }

  /** Files that may be a song of the set, for a person to say. There is nothing to ask once one of the two has been taken out, or while another set is open. */
  doubtful = (): Doubt[] => {
    const here = new Set(this.songs().map((s) => s.id));
    return this.doubts.filter((d) => here.has(d.row) && here.has(d.song));
  };

  /** Whether the file is that song after all. If it is, the song takes it over and the row made for the file goes. */
  settleDoubt(doubt: Doubt, same: boolean): void {
    this.doubts = this.doubts.filter((d) => d !== doubt);
    const { songs } = this.store.get();
    const audio = songs[doubt.row]?.audio;
    if (same && audio?.kind === 'file' && songs[doubt.song]) {
      const label = `Used your own file for “${songs[doubt.song].title}”`;
      const track = this.library?.tracks.find((t) => t.id === audio.id);
      const pending = this.importing.get(audio.id);
      if (pending) {
        this.importing.set(audio.id, { ...pending, song: doubt.song });
        // The song gets the file when that has been read, and one Undo takes back both.
        this.store.act(label, (ws) => removeSong(ws, doubt.row), undefined, pending.drop);
      } else if (track) {
        const before = this.tagsOn(songs[doubt.song]);
        this.store.act(label, (ws) => removeSong(attachFile(ws, doubt.song, track), doubt.row));
        this.heed(doubt.song, track, before);
        this.finder.recheck();
      }
    }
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
    this.findAgain(library.tracks);
    this.finder.checkLibrary();
  }

  /** Files that had been missed may be there again. */
  private findAgain(tracks: LibraryTrack[]): void {
    const there = new Set(tracks.map((t) => (t.hasAudio ? t.id : null)));
    const back = Object.values(this.store.get().songs).filter((s) => s.problem === 'file-gone' && s.audio?.kind === 'file' && there.has(s.audio.id));
    if (!back.length) return;
    this.store.learn((ws) => back.reduce((next, s) => patchSong(next, s.id, { problem: undefined }), ws));
    this.finder.recheck();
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
    if (track.v === FEATURE_VERSION) return { audio, payload, options: track.options ?? {} };
    // Measured by an older version: the measurements still hold, corrections made to the old bar lines do not.
    void this.library?.saveReanalysed(id, payload.features, payload.waveform);
    return { audio, payload, options: measureTrack(payload.features, track.tags ?? {}).options };
  }

  private loadTable(): Promise<SongIndex> {
    this.table ??= (this.options.table ?? loadSongIndex)().then((index) => (this.index = index));
    return this.table;
  }
}
