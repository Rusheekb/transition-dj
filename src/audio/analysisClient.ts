import type { FrameFeatures, WaveformData } from '../lib/types';
import type { WorkerRequest, WorkerResponse } from '../worker/analysis.worker';

export interface AnalysedAudio {
  features: FrameFeatures;
  waveform: WaveformData;
  /** Present for synthesised demo tracks. */
  audio?: Float32Array;
  sampleRate: number;
}

type Pending = {
  resolve: (value: WorkerResponse) => void;
  reject: (reason: Error) => void;
  onProgress?: (stage: string, fraction: number) => void;
};

/** Promise wrapper around the analysis worker. Two workers, so both decks can analyse at once. */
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
      this.pending.set(job, { resolve, reject, onProgress });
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

  async stretch(channels: Float32Array[], sampleRate: number, rate: number): Promise<Float32Array[]> {
    const r = await this.send(1, (job) => ({ type: 'stretch', job, channels, sampleRate, rate }), channels.map((c) => c.buffer));
    if (r.type !== 'stretched') throw new Error('Unexpected worker reply');
    return r.channels;
  }
}

export const analysisClient = new AnalysisClient();
