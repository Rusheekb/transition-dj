import { analysisClient } from '../audio/analysisClient';
import { MixEngine } from '../audio/engine';
import { Shelf } from '../audio/shelf';
import { FEATURE_VERSION, fileId, nameFromFile, type LibraryTrack } from '../lib/library';
import { loadSongIndex, matchSongs, type SongIndex } from '../lib/links';
import { SURE, rankMatches } from '../lib/match';
import { Resolver } from '../lib/resolve';
import { AppleSource, likelyCountry } from '../lib/sources/apple';
import type { ImportedFile, LibraryState } from '../useLibrary';
import { bring, combine, putIn, readListFile, readPaste, sortFiles, type Report } from './bring';
import { Finder } from './finder';
import { currentSet, removeSong, type NewSong } from './model';
import { Player } from './player';
import { SetStore, type Storage } from './store';

/**
 * Everything the set page works with, put together once per visit: the saved
 * set, the search for clips, the sounds, and the person's own files.
 */

export interface FileReport extends Report {
  /** Songs whose clip gives way to a dropped file, once it has been read. */
  replacing: string[];
  /** Names of files that are neither music nor a list. */
  other: string[];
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

export class Session {
  readonly store: SetStore;
  readonly engine: MixEngine;
  readonly apple: AppleSource;
  readonly resolver: Resolver;
  readonly shelf: Shelf;
  readonly finder: Finder;
  readonly player: Player;

  private library: LibraryPort | null = null;
  private tracks: LibraryTrack[] | null = null;
  /** Dropped files on their way into the library, and the song each is for. */
  private importing = new Map<string, string | null>();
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
      library: () => this.library?.tracks ?? [],
      importing: (id) => this.importing.has(id),
      table: () => this.loadTable(),
    });
    this.player = new Player({
      engine: this.engine,
      shelf: this.shelf,
      finder: this.finder,
      store: this.store,
      stretch: (channels, sampleRate, rate) => analysisClient.stretch(channels, sampleRate, rate),
    });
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

  private tell(): void {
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
   * Music files and lists, dropped or chosen. A music file named like a song of
   * the set becomes that song's sound; with `onto`, a single file does so
   * whatever it is called.
   */
  async bringFiles(files: File[], onto?: string): Promise<FileReport> {
    const { audio, lists, other } = sortFiles(files);
    const reports: Report[] = [];
    for (const list of lists) reports.push(bring(this, await readListFile(list)));
    const replacing: string[] = [];
    if (audio.length && this.library) {
      const fresh: NewSong[] = [];
      for (const file of audio) {
        const id = fileId(file);
        const name = nameFromFile(file.name);
        const song = onto !== undefined && audio.length === 1 ? onto : this.songNamed(name);
        this.importing.set(id, song);
        if (song) replacing.push(song);
        else fresh.push({ ...name, audio: { kind: 'file', id }, asked: { text: [name.artist, name.title].filter(Boolean).join(' '), ...name } });
      }
      if (fresh.length) reports.push({ ...bring(this, { songs: [], collections: [], skipped: [] }), ...putIn(this, fresh) });
      this.library.addFiles(audio, (done) => this.fileDone(done));
      this.finder.start();
      this.tell();
    }
    return { ...combine(reports), replacing, other };
  }

  /** The song of the current set that a file name belongs to. */
  private songNamed(name: { title: string; artist: string }): string | null {
    const ws = this.store.get();
    const set = currentSet(ws);
    const songs = [...set.order, ...set.crate]
      .map((id) => ws.songs[id])
      .filter((s) => s.audio?.kind !== 'demo' && (s.title || s.asked.title))
      .map((s) => ({ title: s.title || s.asked.title, artist: s.artist || s.asked.artist, playable: true, id: s.id }));
    const best = rankMatches({ ...name, text: `${name.artist} ${name.title}`.trim() }, songs)[0];
    return best && best.confidence >= SURE ? best.candidate.id : null;
  }

  private fileDone({ file, track, problem }: ImportedFile): void {
    const id = fileId(file);
    const song = this.importing.get(id);
    this.importing.delete(id);
    const { songs } = this.store.get();
    const its = Object.values(songs).filter((s) => s.id === song || (s.audio?.kind === 'file' && s.audio.id === id));
    if (track) for (const s of its) this.finder.attach(s.id, track);
    else {
      // A song that had a clip keeps it. A row that was only there for this file has nothing left to show.
      for (const s of its) if (s.audio?.kind === 'file' && s.audio.id === id) this.store.learn((ws) => removeSong(ws, s.id));
      this.troubles = [...this.troubles, `“${file.name}” ${problem ?? 'could not be read'}.`].slice(-20);
    }
    this.tell();
  }

  /** Files still being read. */
  reading = (): number => this.importing.size;
  /** Whether a file is being read for this song. */
  isReading = (songId: string): boolean => {
    if ([...this.importing.values()].includes(songId)) return true;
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
    if (!ready || library.tracks === this.tracks) return;
    this.tracks = library.tracks;
    this.finder.checkLibrary();
  }

  private async openFile(id: string) {
    const opened = await this.library?.open(id);
    if (!opened) return null;
    const { track, payload, audio } = opened;
    if (track.v === FEATURE_VERSION) return { audio, payload, options: track.options ?? {} };
    // Measured by an older version: the measurements still hold, corrections made to the old bar lines do not.
    void this.library?.saveReanalysed(id, payload.features, payload.waveform);
    return { audio, payload, options: {} };
  }

  private loadTable(): Promise<SongIndex> {
    this.table ??= (this.options.table ?? loadSongIndex)().then((index) => (this.index = index));
    return this.table;
  }
}
