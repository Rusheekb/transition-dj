import type { FrameFeatures, TrackAnalysis, WaveformData } from '../lib/types';
import type { WorkerRequest, WorkerResponse } from '../worker/analysis.worker';

export interface AnalysedAudio {
  features: FrameFeatures;
  waveform: WaveformData;
  /** Present for synthesised demo tracks. */
  audio?: Float32Array;
  sampleRate: number;
}

/** A short clip, analysed in one go. */
export interface AnalysedClip {
  features: FrameFeatures;
  waveform: WaveformData;
  analysis: TrackAnalysis;
  /** First bar of a four-bar phrase, 0–3. */
  phrase: number;
  /** Present for a clip of a demo track. */
  audio?: Float32Array;
}

/**
 * Who uses which worker. Stretching has its own, so playing a transition never
 * waits behind an analysis; clips share the rest of the machine.
 */
const STRETCH_WORKER = 3;
const FIRST_CLIP_WORKER = 4;
const CLIP_WORKERS = Math.max(1, Math.min(3, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1));

type Pending = {
  slot: number;
  resolve: (value: WorkerResponse) => void;
  reject: (reason: Error) => void;
  onProgress?: (stage: string, fraction: number) => void;
};

/** Promise wrapper around the analysis workers. Each is started the first time it is needed. */
class AnalysisClient {
  private workers: Worker[] = [];
  private pending = new Map<number, Pending>();
  private nextJob = 1;

  private worker(slot: number): Worker {
    if (!this.workers[slot]) {
      const w = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        const p = this.pending.get(msg.job);
        if (!p) return;
        if (msg.type === 'progress') {
          p.onProgress?.(msg.stage, msg.fraction);
          return;
        }
        this.pending.delete(msg.job);
        if (msg.type === 'error') p.reject(new Error(msg.message));
        else p.resolve(msg);
      };
      w.onerror = (event) => {
        for (const [job, p] of this.pending) {
          if (p.slot !== slot) continue;
          p.reject(new Error(event.message || 'The analysis worker stopped unexpectedly.'));
          this.pending.delete(job);
        }
      };
      this.workers[slot] = w;
    }
    return this.workers[slot];
  }

  private send(slot: number, build: (job: number) => WorkerRequest, transfer: Transferable[], onProgress?: Pending['onProgress']): Promise<WorkerResponse> {
    const job = this.nextJob++;
    return new Promise((resolve, reject) => {
      this.pending.set(job, { slot, resolve, reject, onProgress });
      this.worker(slot).postMessage(build(job), transfer);
    });
  }

  async demo(slot: number, id: string, sampleRate: number, onProgress?: Pending['onProgress']): Promise<AnalysedAudio> {
    const r = await this.send(slot, (job) => ({ type: 'demo', job, id, sampleRate }), [], onProgress);
    if (r.type !== 'analysed') throw new Error('Unexpected worker reply');
    return r;
  }

  async file(slot: number, mono: Float32Array, sampleRate: number, onProgress?: Pending['onProgress']): Promise<AnalysedAudio> {
    const r = await this.send(slot, (job) => ({ type: 'file', job, mono, sampleRate }), [mono.buffer], onProgress);
    if (r.type !== 'analysed') throw new Error('Unexpected worker reply');
    return r;
  }

  /** The clip worker with least to do. */
  private quietest(): number {
    const load = Array.from({ length: CLIP_WORKERS }, () => 0);
    for (const p of this.pending.values()) if (p.slot >= FIRST_CLIP_WORKER) load[p.slot - FIRST_CLIP_WORKER]++;
    return FIRST_CLIP_WORKER + load.indexOf(Math.min(...load));
  }

  async clip(mono: Float32Array, sampleRate: number, bpmHint?: number): Promise<AnalysedClip> {
    const r = await this.send(this.quietest(), (job) => ({ type: 'clip', job, mono, sampleRate, bpmHint }), [mono.buffer]);
    if (r.type !== 'clip-analysed') throw new Error('Unexpected worker reply');
    return r;
  }

  /** Half a minute of a demo track, built and analysed. */
  async demoClip(id: string, sampleRate: number): Promise<AnalysedClip> {
    const r = await this.send(this.quietest(), (job) => ({ type: 'demo-clip', job, id, sampleRate }), []);
    if (r.type !== 'clip-analysed') throw new Error('Unexpected worker reply');
    return r;
  }

  /** Faster or slower: with the pitch kept and the hits near these beats in time, or without beats like a record. */
  async stretch(channels: Float32Array[], sampleRate: number, rate: number, beats: number[] | null): Promise<Float32Array[]> {
    const r = await this.send(STRETCH_WORKER, (job) => ({ type: 'stretch', job, channels, sampleRate, rate, beats }), channels.map((c) => c.buffer));
    if (r.type !== 'stretched') throw new Error('Unexpected worker reply');
    return r.channels;
  }
}

export const analysisClient = new AnalysisClient();
