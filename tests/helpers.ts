import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { DEMO_TRACKS, renderDemoTrack } from '../src/lib/synth';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis } from '../src/lib/types';

export const TEST_RATE = 22050;
const featureCache = new Map<string, FrameFeatures>();

export function demoFeatures(id: string): FrameFeatures {
  let f = featureCache.get(id);
  if (!f) {
    const spec = DEMO_TRACKS.find((d) => d.id === id);
    if (!spec) throw new Error(`no demo ${id}`);
    f = extractFeatures(renderDemoTrack(spec, TEST_RATE), TEST_RATE);
    featureCache.set(id, f);
  }
  return f;
}

export function demoAnalysis(id: string, options?: AnalysisOptions): TrackAnalysis {
  return analyzeFeatures(demoFeatures(id), options);
}
