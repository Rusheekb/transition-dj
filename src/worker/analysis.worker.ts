/// <reference lib="webworker" />
import { buildWaveform, extractFeatures } from '../lib/dsp/features';
import { stretchChannels } from '../lib/dsp/stretch';
import { DEMO_TRACKS, renderDemoTrack } from '../lib/synth';
import type { FrameFeatures, WaveformData } from '../lib/types';

export type WorkerRequest =
  | { type: 'demo'; job: number; id: string; sampleRate: number }
  | { type: 'file'; job: number; mono: Float32Array; sampleRate: number }
  | { type: 'stretch'; job: number; channels: Float32Array[]; sampleRate: number; rate: number };

export type WorkerResponse =
  | { type: 'progress'; job: number; stage: string; fraction: number }
  | { type: 'analysed'; job: number; features: FrameFeatures; waveform: WaveformData; audio?: Float32Array; sampleRate: number }
  | { type: 'stretched'; job: number; channels: Float32Array[] }
  | { type: 'error'; job: number; message: string };

const WAVE_COLUMNS = 4000;
const scope = self as unknown as DedicatedWorkerGlobalScope;

function featureBuffers(f: FrameFeatures, w: WaveformData): Transferable[] {
  return [f.flux, f.lowFlux, f.low, f.mid, f.high, f.tonal, f.chroma, f.fine, w.low, w.mid, w.high].map((a) => a.buffer);
}

scope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  const post = (r: WorkerResponse, transfer: Transferable[] = []) => scope.postMessage(r, transfer);
  try {
    if (msg.type === 'stretch') {
      const channels = stretchChannels(msg.channels, msg.sampleRate, msg.rate);
      post({ type: 'stretched', job: msg.job, channels }, channels.map((c) => c.buffer));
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
