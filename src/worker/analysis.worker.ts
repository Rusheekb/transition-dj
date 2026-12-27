/// <reference lib="webworker" />
import { analyzeFeatures } from '../lib/dsp/analyze';
import { buildWaveform, extractFeatures } from '../lib/dsp/features';
import { stretchChannels, varispeed } from '../lib/dsp/stretch';
import { phraseOffset } from '../lib/pair';
import { suggestTempoMultiplier } from '../lib/planner';
import { DEMO_TRACKS, demoClip, renderDemoTrack } from '../lib/synth';
import type { FrameFeatures, TrackAnalysis, WaveformData } from '../lib/types';

export type WorkerRequest =
  | { type: 'demo'; job: number; id: string; sampleRate: number }
  | { type: 'file'; job: number; mono: Float32Array; sampleRate: number }
  | { type: 'clip'; job: number; mono: Float32Array; sampleRate: number; bpmHint?: number }
  | { type: 'demo-clip'; job: number; id: string; sampleRate: number }
  | { type: 'stretch'; job: number; channels: Float32Array[]; sampleRate: number; rate: number; beats: number[] | null };

export type WorkerResponse =
  /** Said once, as soon as it can be given work. */
  | { type: 'ready' }
  | { type: 'progress'; job: number; stage: string; fraction: number }
  | { type: 'analysed'; job: number; features: FrameFeatures; waveform: WaveformData; audio?: Float32Array; sampleRate: number }
  | { type: 'clip-analysed'; job: number; features: FrameFeatures; waveform: WaveformData; analysis: TrackAnalysis; phrase: number; audio?: Float32Array }
  | { type: 'stretched'; job: number; channels: Float32Array[] }
  | { type: 'error'; job: number; message: string };

const WAVE_COLUMNS = 4000;
/** A clip is drawn small, so its picture can be too. */
const CLIP_COLUMNS = 480;
const scope = self as unknown as DedicatedWorkerGlobalScope;

function featureBuffers(f: FrameFeatures, w: WaveformData): Transferable[] {
  return [f.flux, f.lowFlux, f.low, f.mid, f.high, f.tonal, f.chroma, f.fine, w.low, w.mid, w.high].map((a) => a.buffer);
}

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  const post = (r: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  try {
    if (msg.type === 'stretch') {
      const channels = msg.beats ? stretchChannels(msg.channels, msg.sampleRate, msg.rate, msg.beats) : varispeed(msg.channels, msg.rate);
      post({ type: 'stretched', job: msg.job, channels }, channels.map((c) => c.buffer));
      return;
    }
    if (msg.type === 'demo-clip') {
      const spec = DEMO_TRACKS.find((d) => d.id === msg.id);
      if (!spec) throw new Error(`Unknown demo track "${msg.id}"`);
      const audio = renderDemoTrack(demoClip(spec), msg.sampleRate);
      const features = extractFeatures(audio, msg.sampleRate);
      const analysis = analyzeFeatures(features);
      const waveform = buildWaveform(features, CLIP_COLUMNS);
      post({ type: 'clip-analysed', job: msg.job, features, waveform, analysis, phrase: phraseOffset(features, analysis), audio }, [...featureBuffers(features, waveform), audio.buffer]);
      return;
    }
    if (msg.type === 'clip') {
      const features = extractFeatures(msg.mono, msg.sampleRate);
      let analysis = analyzeFeatures(features, { bpmHint: msg.bpmHint });
      // A published tempo also settles whether to count at 85 or 170.
      const multiplier = msg.bpmHint ? suggestTempoMultiplier(msg.bpmHint, analysis.bpm) : 1;
      if (multiplier !== 1) analysis = analyzeFeatures(features, { bpmHint: msg.bpmHint, tempoMultiplier: multiplier });
      const waveform = buildWaveform(features, CLIP_COLUMNS);
      post({ type: 'clip-analysed', job: msg.job, features, waveform, analysis, phrase: phraseOffset(features, analysis) }, featureBuffers(features, waveform));
      return;
    }
    let mono: Float32Array;
    let audio: Float32Array | undefined;
    if (msg.type === 'demo') {
      const spec = DEMO_TRACKS.find((d) => d.id === msg.id);
      if (!spec) throw new Error(`Unknown demo track "${msg.id}"`);
      post({ type: 'progress', job: msg.job, stage: 'Synthesising', fraction: 0 });
      mono = renderDemoTrack(spec, msg.sampleRate);
      audio = mono;
    } else {
      mono = msg.mono;
    }
    let last = 0;
    const features = extractFeatures(mono, msg.sampleRate, (fraction) => {
      if (fraction - last >= 0.04) {
        last = fraction;
        post({ type: 'progress', job: msg.job, stage: 'Analysing', fraction });
      }
    });
    const waveform = buildWaveform(features, WAVE_COLUMNS);
    const transfer = featureBuffers(features, waveform);
    if (audio) transfer.push(audio.buffer);
    post({ type: 'analysed', job: msg.job, features, waveform, audio, sampleRate: msg.sampleRate }, transfer);
  } catch (err) {
    post({ type: 'error', job: msg.job, message: err instanceof Error ? err.message : String(err) });
  }
};

scope.postMessage({ type: 'ready' } satisfies WorkerResponse);
