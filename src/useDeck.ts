import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analysisClient } from './audio/analysisClient';
import { bufferFromMono, decodeFile, monoMix } from './audio/engine';
import { analyzeFeatures } from './lib/dsp/analyze';
import { DEMO_TRACKS } from './lib/synth';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis, WaveformData } from './lib/types';

const DEMO_SAMPLE_RATE = 44100;
const MAX_MINUTES = 20;

export interface LoadedTrack {
  title: string;
  subtitle: string;
  demoId: string | null;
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
  /** Demo shown in the picker ('' once a file is loaded). */
  demoId: string;
  options: AnalysisOptions;
  setOptions: (next: AnalysisOptions) => void;
  loadDemo: (id: string) => void;
  loadFile: (file: File) => void;
}

/** One deck: loads a demo or a file, analyses it off the main thread, and keeps the result. */
export function useDeck(slot: 0 | 1, initialDemo: string): DeckState {
  const [track, setTrack] = useState<LoadedTrack | null>(null);
  const [busy, setBusy] = useState<DeckState['busy']>({ label: 'Synthesising', fraction: 0 });
  const [error, setError] = useState<string | null>(null);
  const [demoId, setDemoId] = useState(initialDemo);
  const [options, setOptions] = useState<AnalysisOptions>({});
  const request = useRef(0);

  const loadDemo = useCallback(
    (id: string) => {
      const spec = DEMO_TRACKS.find((d) => d.id === id);
      if (!spec) return;
      const mine = ++request.current;
      setDemoId(id);
      setError(null);
      setBusy({ label: 'Synthesising', fraction: 0 });
      analysisClient
        .demo(slot, id, DEMO_SAMPLE_RATE, (label, fraction) => {
          if (request.current === mine) setBusy({ label, fraction });
        })
        .then((result) => {
          if (request.current !== mine || !result.audio) return;
          setOptions({});
          setTrack({
            title: spec.title,
            subtitle: `Demo · ${spec.blurb}`,
            demoId: id,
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
        let buffer: AudioBuffer;
        try {
          buffer = await decodeFile(file);
        } catch {
          throw new Error(`Could not read “${file.name}” as audio. Try an MP3, WAV, FLAC, M4A or OGG file.`);
        }
        if (buffer.duration > MAX_MINUTES * 60) {
          throw new Error(`“${file.name}” is longer than ${MAX_MINUTES} minutes. Load a single track rather than a full mix.`);
        }
        if (buffer.duration < 20) throw new Error(`“${file.name}” is too short to find phrases in. Load a full track.`);
        if (request.current !== mine) return;
        const result = await analysisClient.file(slot, monoMix(buffer), buffer.sampleRate, (label, fraction) => {
          if (request.current === mine) setBusy({ label, fraction });
        });
        if (request.current !== mine) return;
        setOptions({});
        setDemoId('');
        setTrack({
          title: file.name.replace(/\.[a-z0-9]{2,5}$/i, ''),
          subtitle: 'Your file · analysed in this browser, never uploaded',
          demoId: null,
          buffer,
          features: result.features,
          waveform: result.waveform,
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
    loadDemo(initialDemo);
    // Only on mount: later changes come from the picker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const analysis = useMemo(() => (track ? analyzeFeatures(track.features, options) : null), [track, options]);

  return { track, analysis, busy, error, demoId, options, setOptions, loadDemo, loadFile };
}
