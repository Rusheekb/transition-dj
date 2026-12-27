import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { DEMO_LEAD_IN, DEMO_TRACKS, renderDemoTrack, type DemoSpec } from '../src/lib/synth';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis } from '../src/lib/types';

export const TEST_RATE = 22050;
const featureCache = new Map<string, FrameFeatures>();
const audioCache = new Map<string, Float32Array>();

export function demoSpec(id: string): DemoSpec {
  const spec = DEMO_TRACKS.find((d) => d.id === id);
  if (!spec) throw new Error(`no demo ${id}`);
  return spec;
}

export function demoAudio(id: string): Float32Array {
  let audio = audioCache.get(id);
  if (!audio) {
    audio = renderDemoTrack(demoSpec(id), TEST_RATE);
    audioCache.set(id, audio);
  }
  return audio;
}

export function demoFeatures(id: string): FrameFeatures {
  let f = featureCache.get(id);
  if (!f) {
    f = extractFeatures(demoAudio(id), TEST_RATE);
    featureCache.set(id, f);
  }
  return f;
}

export function demoAnalysis(id: string, options?: AnalysisOptions): TrackAnalysis {
  return analyzeFeatures(demoFeatures(id), options);
}

/** Thirty seconds cut from the middle of a demo, the way a preview clip is. */
export interface Excerpt {
  spec: DemoSpec;
  /** Where it was cut, in seconds of the full track. */
  start: number;
  features: FrameFeatures;
  /** Where a moment in the clip falls in the full arrangement, in beats from its first downbeat. */
  beatAt: (time: number) => number;
}

export function demoExcerpts(id: string, step = 13.1, length = 30): Excerpt[] {
  const spec = demoSpec(id);
  const audio = demoAudio(id);
  const out: Excerpt[] = [];
  for (let start = 5.37; start + length < audio.length / TEST_RATE; start += step) {
    const clip = audio.slice(Math.round(start * TEST_RATE), Math.round((start + length) * TEST_RATE));
    const from = start;
    out.push({ spec, start, features: extractFeatures(clip, TEST_RATE), beatAt: (t) => ((t + from - DEMO_LEAD_IN) * spec.bpm) / 60 });
  }
  return out;
}
