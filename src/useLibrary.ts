import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LIBRARY_WORKER, analysisClient } from './audio/analysisClient';
import { decodeFile, monoMix } from './audio/engine';
import type { MusicalKey } from './lib/camelot';
import { MAX_TRACK_MINUTES, MIN_TRACK_SECONDS, isTooLong, smallDevice } from './lib/device';
import {
  FEATURE_VERSION,
  MemoryLibrary,
  fileId,
  linkId,
  looksLikeAudio,
  measureTrack,
  openLibrary,
  summarise,
  trackName,
  type LibraryStore,
  type LibraryTrack,
  type TrackPayload,
} from './lib/library';
import { NoDecoder, readTags, type FileTags } from './lib/tags';
import type { FrameFeatures, TrackAnalysis, WaveformData } from './lib/types';

export interface ImportProgress {
  /** Files finished so far. */
  done: number;
  total: number;
  /** File being worked on. */
  name: string;
  /** 0–1 through the current file. */
  fraction: number;
}

export interface LinkSong {
  title: string;
  artist: string;
  bpm: number;
  key: MusicalKey;
  energy: number;
  url?: string;
}

/** What became of one file of an import. */
export interface ImportedFile {
  file: File;
  track: LibraryTrack | null;
  /** Why there is no track, to follow the file's name: "could not be read as audio". */
  problem: string | null;
}

export interface OpenedTrack {
  track: LibraryTrack;
  payload: TrackPayload;
  audio: Blob;
}

export interface LibraryState {
  /** False until the saved list has been read. */
  ready: boolean;
  /** False when the browser offers no storage and the library lasts only for this visit. */
  persistent: boolean;
  tracks: LibraryTrack[];
  importing: ImportProgress | null;
  /** What went wrong with files in the last import, one line each. */
  problems: string[];
  /** Summary of the last finished import. */
  lastImport: string | null;
  /** Bytes of browser storage this site uses, when the browser reports it. */
  usage: number | null;
  /** Analyse files and save them, one after another. `onFile` hears about each as it finishes. */
  addFiles: (files: File[], onFile?: (done: ImportedFile) => void) => void;
  cancelImport: () => void;
  dismissProblems: () => void;
  /** A saved analysis for this exact file, if there is one. */
  cached: (file: File) => Promise<{ track: LibraryTrack; payload: TrackPayload } | null>;
  /** Save a file a deck has just analysed. */
  saveAnalysed: (file: File, features: FrameFeatures, waveform: WaveformData) => Promise<LibraryTrack | null>;
  saveLink: (song: LinkSong) => Promise<LibraryTrack | null>;
  /** Record a grid correction made on a deck. */
  saveGrid: (id: string, analysis: TrackAnalysis) => void;
  /** Replace a saved track's analysis after it has been worked out again. */
  saveReanalysed: (id: string, features: FrameFeatures, waveform: WaveformData) => Promise<void>;
  open: (id: string) => Promise<OpenedTrack | null>;
  remove: (id: string) => void;
  clear: () => void;
}

function describe(file: File, tags: FileTags, analysis: TrackAnalysis): LibraryTrack {
  return {
    id: fileId(file),
    kind: 'audio',
    ...trackName(file.name, tags),
    addedAt: Date.now(),
    ...summarise(analysis, tags),
    tags: { bpm: tags.bpm, key: tags.key },
    hasAudio: false,
    fileName: file.name,
    size: file.size,
    v: FEATURE_VERSION,
  };
}

/** A track saved before tags were read, whose file has turned up again: call it what the file does. */
async function retell(s: LibraryStore, track: LibraryTrack, file: File): Promise<LibraryTrack> {
  const { bpm, key, ...name } = await readTags(file);
  return (await s.patch(track.id, { ...trackName(file.name, name), key: key ?? track.key, tags: { bpm, key } })) ?? track;
}

export function useLibrary(): LibraryState {
  const storeRef = useRef<Promise<LibraryStore> | null>(null);
  const store = useCallback(() => {
    if (!storeRef.current) storeRef.current = openLibrary().catch(() => new MemoryLibrary());
    return storeRef.current;
  }, []);

  const [ready, setReady] = useState(false);
  const [persistent, setPersistent] = useState(true);
  const [tracks, setTracks] = useState<LibraryTrack[]>([]);
  const [importing, setImporting] = useState<ImportProgress | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [lastImport, setLastImport] = useState<string | null>(null);
  const [usage, setUsage] = useState<number | null>(null);
  const queue = useRef<{ file: File; onFile?: (done: ImportedFile) => void }[]>([]);
  const running = useRef(false);
  const cancelled = useRef(false);
  const asked = useRef(false);

  const refresh = useCallback(async () => {
    const s = await store();
    try {
      setTracks(await s.list());
    } catch {
      setTracks([]);
    }
    try {
      const estimate = await navigator.storage?.estimate?.();
      setUsage(s.persistent && estimate?.usage ? estimate.usage : null);
    } catch {
      setUsage(null);
    }
  }, [store]);

  useEffect(() => {
    let alive = true;
    store().then(async (s) => {
      if (!alive) return;
      setPersistent(s.persistent);
      await refresh();
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [store, refresh]);

  const save = useCallback(
    async (file: File, features: FrameFeatures, waveform: WaveformData): Promise<LibraryTrack | null> => {
      try {
        const s = await store();
        const existing = await s.get(fileId(file));
        const tags = await readTags(file);
        const analysis = measureTrack(features, tags, existing?.v === FEATURE_VERSION ? existing.options : {});
        const record = describe(file, tags, analysis);
        if (existing) record.addedAt = existing.addedAt;
        // Ask the browser not to evict the library under storage pressure. Best effort, and once: Firefox puts the question to the person.
        if (!asked.current) navigator.storage?.persist?.().catch(() => undefined);
        asked.current = true;
        return await s.put(record, { features, waveform }, file);
      } catch {
        return null;
      }
    },
    [store],
  );

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    cancelled.current = false;
    const s = await store();
    const failed: string[] = [];
    let added = 0;
    let already = 0;
    let done = 0;
    while (queue.current.length && !cancelled.current) {
      const { file, onFile } = queue.current.shift()!;
      let track: LibraryTrack | null = null;
      let problem: string | null = null;
      const total = done + 1 + queue.current.length;
      setImporting({ done, total, name: file.name, fraction: 0 });
      try {
        const existing = await s.get(fileId(file));
        if (existing && existing.v === FEATURE_VERSION && existing.hasAudio) {
          already++;
          track = existing.tags ? existing : await retell(s, existing, file);
        } else {
          const tooLong = `is longer than ${MAX_TRACK_MINUTES} minutes${smallDevice ? ', which is more than a phone or tablet has memory for' : ' (a full mix, not a single track)'}`;
          if (await isTooLong(file)) throw new Error(tooLong);
          let buffer: AudioBuffer;
          try {
            buffer = await decodeFile(file);
          } catch (error) {
            throw new Error(error instanceof NoDecoder ? error.problem : 'could not be read as audio');
          }
          if (buffer.duration > MAX_TRACK_MINUTES * 60) throw new Error(tooLong);
          if (buffer.duration < MIN_TRACK_SECONDS) throw new Error('is too short to find phrases in');
          const result = await analysisClient.file(LIBRARY_WORKER, monoMix(buffer), buffer.sampleRate, (_stage, fraction) =>
            setImporting({ done, total, name: file.name, fraction }),
          );
          const saved = await save(file, result.features, result.waveform);
          if (!saved) throw new Error('could not be saved');
          track = saved;
          added++;
          if (saved.onlyNow && s.persistent)
            failed.push(`“${file.name}” is here only until you close this page. ${saved.onlyNow === 'no-room' ? 'This browser has no room left to keep it.' : 'This browser does not let this page keep files.'}`);
        }
      } catch (err) {
        problem = err instanceof Error ? err.message : 'failed';
        failed.push(`“${file.name}” ${problem}.`);
      }
      done++;
      await refresh();
      onFile?.({ file, track, problem });
    }
    const left = queue.current;
    const skipped = left.length;
    queue.current = [];
    for (const { file, onFile } of left) onFile?.({ file, track: null, problem: 'was not read, because the import was stopped' });
    running.current = false;
    setImporting(null);
    setProblems(failed);
    const parts = [`${added} ${added === 1 ? 'track' : 'tracks'} added`];
    if (already) parts.push(`${already} already in the library`);
    if (skipped) parts.push(`${skipped} not started`);
    setLastImport(`${parts.join(', ')}.`);
  }, [store, save, refresh]);

  const addFiles = useCallback<LibraryState['addFiles']>(
    (files, onFile) => {
      const audio = files.filter(looksLikeAudio);
      if (!audio.length) {
        setProblems([files.length ? 'None of those files are audio. Add MP3, WAV, AIFF, FLAC, M4A or OGG files.' : 'No files were found there.']);
        return;
      }
      setProblems([]);
      setLastImport(null);
      queue.current.push(...audio.map((file) => ({ file, onFile })));
      void run();
    },
    [run],
  );

  const cancelImport = useCallback(() => {
    cancelled.current = true;
  }, []);

  const cached = useCallback<LibraryState['cached']>(
    async (file) => {
      try {
        const s = await store();
        const track = await s.get(fileId(file));
        if (!track || track.v !== FEATURE_VERSION) return null;
        const payload = await s.payload(track.id);
        return payload ? { track, payload } : null;
      } catch {
        return null;
      }
    },
    [store],
  );

  const saveAnalysed = useCallback<LibraryState['saveAnalysed']>(
    async (file, features, waveform) => {
      const saved = await save(file, features, waveform);
      await refresh();
      return saved;
    },
    [save, refresh],
  );

  const saveLink = useCallback<LibraryState['saveLink']>(
    async (song) => {
      try {
        const s = await store();
        const saved = await s.put({
          id: linkId(song),
          kind: 'link',
          title: song.title,
          artist: song.artist,
          addedAt: Date.now(),
          bpm: song.bpm,
          key: { pc: song.key.pc, mode: song.key.mode },
          energy: song.energy,
          duration: 0,
          bars: 0,
          options: {},
          hasAudio: false,
          url: song.url,
          v: FEATURE_VERSION,
        });
        await refresh();
        return saved;
      } catch {
        return null;
      }
    },
    [store, refresh],
  );

  const saveGrid = useCallback<LibraryState['saveGrid']>(
    (id, analysis) => {
      store()
        .then(async (s) => s.patch(id, summarise(analysis, (await s.get(id))?.tags)))
        .then(refresh)
        .catch(() => undefined);
    },
    [store, refresh],
  );

  const saveReanalysed = useCallback<LibraryState['saveReanalysed']>(
    async (id, features, waveform) => {
      try {
        const s = await store();
        const current = await s.get(id);
        if (!current) return;
        // A grid correction made under the old analysis may not fit the new one, so it is dropped.
        await s.put({ ...current, ...summarise(measureTrack(features, current.tags ?? {}), current.tags), v: FEATURE_VERSION }, { features, waveform });
        await refresh();
      } catch {
        // The track still plays from what was just analysed; it will be retried next time.
      }
    },
    [store, refresh],
  );

  const open = useCallback<LibraryState['open']>(
    async (id) => {
      const s = await store();
      const [track, payload, audio] = await Promise.all([s.get(id), s.payload(id), s.audio(id)]);
      return track && payload && audio ? { track, payload, audio } : null;
    },
    [store],
  );

  const remove = useCallback(
    (id: string) => {
      store()
        .then((s) => s.remove(id))
        .then(refresh)
        .catch(() => undefined);
    },
    [store, refresh],
  );

  const clear = useCallback(() => {
    cancelled.current = true;
    store()
      .then((s) => s.clear())
      .then(refresh)
      .catch(() => undefined);
  }, [store, refresh]);

  const dismissProblems = useCallback(() => {
    setProblems([]);
    setLastImport(null);
  }, []);

  return useMemo(
    () => ({ ready, persistent, tracks, importing, problems, lastImport, usage, addFiles, cancelImport, dismissProblems, cached, saveAnalysed, saveLink, saveGrid, saveReanalysed, open, remove, clear }),
    [ready, persistent, tracks, importing, problems, lastImport, usage, addFiles, cancelImport, dismissProblems, cached, saveAnalysed, saveLink, saveGrid, saveReanalysed, open, remove, clear],
  );
}
