import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analysisClient } from './audio/analysisClient';
import { bufferFromMono, decodeFile, monoMix } from './audio/engine';
import { MAX_TRACK_MINUTES, MIN_TRACK_SECONDS, isTooLong } from './lib/device';
import { analyzeFeatures } from './lib/dsp/analyze';
import { FEATURE_VERSION, type LibraryTrack } from './lib/library';
import { DEMO_TRACKS } from './lib/synth';
import { NoDecoder } from './lib/tags';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis, WaveformData } from './lib/types';
import type { LibraryState } from './useLibrary';

const DEMO_SAMPLE_RATE = 44100;

/** Prefix of a deck source that names a saved library track instead of a demo. */
export const LIBRARY_PREFIX = 'lib:';

export interface LoadedTrack {
  title: string;
  subtitle: string;
  demoId: string | null;
  /** Set when the track is in the saved library. */
  libraryId: string | null;
  buffer: AudioBuffer;
  features: FrameFeatures;
  waveform: WaveformData;
}

export interface DeckState {
  track: LoadedTrack | null;
  analysis: TrackAnalysis | null;
  /** What the deck is busy with, or null when idle. */
  busy: { label: string; fraction: number } | null;
  error: string | null;
  /** What the picker shows: a demo id, "lib:<id>" for a saved track, or '' for a file that is not saved. */
  source: string;
  options: AnalysisOptions;
  setOptions: (next: AnalysisOptions) => void;
  loadDemo: (id: string) => void;
  loadFile: (file: File) => void;
  loadSaved: (id: string) => void;
}

export function displayName(track: Pick<LibraryTrack, 'title' | 'artist'>): string {
  return track.artist ? `${track.artist} – ${track.title}` : track.title;
}

/** One deck: loads a demo, a file or a saved track, analyses it off the main thread, and keeps the result. */
export function useDeck(slot: 0 | 1, initial: string, fallbackDemo: string, library: LibraryState): DeckState {
  const [track, setTrack] = useState<LoadedTrack | null>(null);
  const [busy, setBusy] = useState<DeckState['busy']>({ label: 'Loading', fraction: 0 });
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState(initial);
  const [options, setOptionsState] = useState<AnalysisOptions>({});
  const request = useRef(0);
  // True after the person corrects the grid, until that correction has been saved.
  const gridEdited = useRef(false);
  const lib = useRef(library);
  lib.current = library;

  const loadDemo = useCallback(
    (id: string) => {
      const spec = DEMO_TRACKS.find((d) => d.id === id);
      if (!spec) return;
      const mine = ++request.current;
      setSource(id);
      setError(null);
      setBusy({ label: 'Synthesising', fraction: 0 });
      analysisClient
        .demo(slot, id, DEMO_SAMPLE_RATE, (label, fraction) => {
          if (request.current === mine) setBusy({ label, fraction });
        })
        .then((result) => {
          if (request.current !== mine || !result.audio) return;
          gridEdited.current = false;
          setOptionsState({});
          setTrack({
            title: spec.title,
            subtitle: `Demo · ${spec.blurb}`,
            demoId: id,
            libraryId: null,
            buffer: bufferFromMono(result.audio, result.sampleRate),
            features: result.features,
            waveform: result.waveform,
          });
          setBusy(null);
        })
        .catch((err: Error) => {
          if (request.current !== mine) return;
          setError(`Could not build the demo track. ${err.message}`);
          setBusy(null);
        });
    },
    [slot],
  );

  const loadFile = useCallback(
    (file: File) => {
      const mine = ++request.current;
      setError(null);
      setBusy({ label: 'Decoding', fraction: 0 });
      (async () => {
        const tooLong = `“${file.name}” is longer than ${MAX_TRACK_MINUTES} minutes. Load a single track rather than a full mix.`;
        if (await isTooLong(file)) throw new Error(tooLong);
        let buffer: AudioBuffer;
        try {
          buffer = await decodeFile(file);
        } catch (error) {
          throw new Error(error instanceof NoDecoder ? `“${file.name}” ${error.problem}.` : `Could not read “${file.name}” as audio. Try an MP3, WAV, FLAC, AIFF, M4A or OGG file.`);
        }
        if (buffer.duration > MAX_TRACK_MINUTES * 60) throw new Error(tooLong);
        if (buffer.duration < MIN_TRACK_SECONDS) throw new Error(`“${file.name}” is too short to find phrases in. Load a full track.`);
        if (request.current !== mine) return;

        // A file analysed before comes straight from the library.
        const known = await lib.current.cached(file);
        if (request.current !== mine) return;
        let features: FrameFeatures;
        let waveform: WaveformData;
        let saved: LibraryTrack | null;
        if (known) {
          ({ features, waveform } = known.payload);
          saved = known.track;
          // The file may have been dropped from storage earlier; put it back.
          if (!saved.hasAudio) void lib.current.saveAnalysed(file, features, waveform);
        } else {
          const result = await analysisClient.file(slot, monoMix(buffer), buffer.sampleRate, (label, fraction) => {
            if (request.current === mine) setBusy({ label, fraction });
          });
          if (request.current !== mine) return;
          ({ features, waveform } = result);
          saved = await lib.current.saveAnalysed(file, features, waveform);
          if (request.current !== mine) return;
        }
        gridEdited.current = false;
        setOptionsState(saved?.options ?? {});
        setSource(saved ? `${LIBRARY_PREFIX}${saved.id}` : '');
        setTrack({
          title: file.name.replace(/\.[a-z0-9]{2,5}$/i, ''),
          subtitle: saved
            ? `Your file · analysed in this browser, never uploaded · ${saved.onlyNow ? 'kept for this visit' : 'saved to your library'}`
            : 'Your file · analysed in this browser, never uploaded',
          demoId: null,
          libraryId: saved?.id ?? null,
          buffer,
          features,
          waveform,
        });
        setBusy(null);
      })().catch((err: Error) => {
        if (request.current !== mine) return;
        setError(err.message);
        setBusy(null);
      });
    },
    [slot],
  );

  const loadSaved = useCallback(
    (id: string, onMissing?: () => void) => {
      const mine = ++request.current;
      setError(null);
      setBusy({ label: 'Opening', fraction: 0 });
      (async () => {
        const opened = await lib.current.open(id);
        if (request.current !== mine) return;
        if (!opened) {
          if (onMissing) return onMissing();
          throw new Error('That track’s audio is no longer in the library. Add the file again to load it.');
        }
        let buffer: AudioBuffer;
        try {
          buffer = await decodeFile(opened.audio);
        } catch {
          if (onMissing) return onMissing();
          throw new Error(`Could not read “${opened.track.fileName ?? opened.track.title}” from the library. Add the file again.`);
        }
        if (request.current !== mine) return;
        let { features, waveform } = opened.payload;
        let savedOptions = opened.track.options ?? {};
        if (opened.track.v !== FEATURE_VERSION) {
          // Saved by an older version of the analysis: work it out again from the saved audio.
          const result = await analysisClient.file(slot, monoMix(buffer), buffer.sampleRate, (label, fraction) => {
            if (request.current === mine) setBusy({ label, fraction });
          });
          ({ features, waveform } = result);
          savedOptions = {};
          void lib.current.saveReanalysed(id, features, waveform);
          if (request.current !== mine) return;
        }
        gridEdited.current = false;
        setOptionsState(savedOptions);
        setSource(`${LIBRARY_PREFIX}${id}`);
        setTrack({
          title: opened.track.fileName?.replace(/\.[a-z0-9]{2,5}$/i, '') ?? displayName(opened.track),
          subtitle: 'From your library · analysed in this browser, never uploaded',
          demoId: null,
          libraryId: id,
          buffer,
          features,
          waveform,
        });
        setBusy(null);
      })().catch((err: Error) => {
        if (request.current !== mine) return;
        setError(err.message);
        setBusy(null);
      });
    },
    [slot],
  );

  useEffect(() => {
    // Only on mount: later changes come from the picker.
    if (initial.startsWith(LIBRARY_PREFIX)) loadSaved(initial.slice(LIBRARY_PREFIX.length), () => loadDemo(fallbackDemo));
    else loadDemo(DEMO_TRACKS.some((d) => d.id === initial) ? initial : fallbackDemo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const analysis = useMemo(() => (track ? analyzeFeatures(track.features, options) : null), [track, options]);

  const setOptions = useCallback((next: AnalysisOptions) => {
    gridEdited.current = true;
    setOptionsState(next);
  }, []);

  // Remember a grid correction with the saved track, so it is not needed twice.
  useEffect(() => {
    if (!gridEdited.current || !analysis || !track?.libraryId) return;
    gridEdited.current = false;
    lib.current.saveGrid(track.libraryId, analysis);
  }, [analysis, track]);

  const loadSavedById = useCallback((id: string) => loadSaved(id), [loadSaved]);

  return { track, analysis, busy, error, source, options, setOptions, loadDemo, loadFile, loadSaved: loadSavedById };
}
