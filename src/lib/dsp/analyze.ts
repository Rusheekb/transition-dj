import type { AnalysisOptions, FrameFeatures, TrackAnalysis } from '../types';
import { estimateKey } from './key';
import { trackBeats } from './rhythm';
import { buildStructure, findDownbeat } from './structure';

/**
 * The cheap second stage: tempo, beat grid, bars, sections, key and energy from
 * precomputed frame features. Runs in a few tens of milliseconds, so it can be
 * repeated whenever the listener corrects the tempo octave or the downbeat.
 */
export function analyzeFeatures(f: FrameFeatures, options: AnalysisOptions = {}): TrackAnalysis {
  const opts: Required<AnalysisOptions> = {
    tempoMultiplier: options.tempoMultiplier ?? 1,
    downbeatShift: (((options.downbeatShift ?? 0) % 4) + 4) % 4,
    bpmHint: options.bpmHint ?? 0,
  };
  const grid = trackBeats(f, opts.tempoMultiplier, opts.bpmHint);
  const downbeat = findDownbeat(f, grid.beats);
  const structure = buildStructure(f, grid.beats, (downbeat.phase + opts.downbeatShift) % 4);

  return {
    duration: f.duration,
    barConfidence: downbeat.confidence,
    bpm: grid.bpm,
    steadyTempo: grid.steady,
    tempoConfidence: grid.confidence,
    key: estimateKey(f),
    energy: rateEnergy(f, grid.bpm),
    beats: grid.beats,
    ...structure,
    options: opts,
  };
}

/**
 * A 1–10 energy rating from loudness, how busy the drums are, brightness and tempo.
 * It is a heuristic in the spirit of DJ-library energy tags, good for ordering
 * tracks relative to each other rather than as an absolute measurement.
 */
export function rateEnergy(f: FrameFeatures, bpm: number): number {
  const n = f.flux.length;
  let meanFlux = 0;
  for (let i = 0; i < n; i++) meanFlux += f.flux[i];
  meanFlux = meanFlux / n || 1e-9;
  // Onsets per second: flux peaks that stand well clear of the average.
  let onsets = 0;
  for (let i = 2; i < n - 2; i++) {
    const v = f.flux[i];
    if (v > 1.6 * meanFlux && v >= f.flux[i - 1] && v > f.flux[i + 1] && v >= f.flux[i - 2] && v > f.flux[i + 2]) onsets++;
  }
  const onsetRate = onsets / Math.max(1, f.duration);

  let lowSum = 0;
  let midSum = 0;
  let highSum = 0;
  for (let i = 0; i < n; i++) {
    lowSum += f.low[i];
    midSum += f.mid[i];
    highSum += f.high[i];
  }
  const brightness = highSum / (lowSum + midSum + highSum + 1e-9);

  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const loud = clamp((f.loudnessDb + 28) / 18);
  const busy = clamp((onsetRate - 1.5) / 6);
  const bright = clamp(brightness / 0.3);
  const fast = clamp((bpm - 75) / 85);
  const score = 0.34 * loud + 0.3 * busy + 0.12 * bright + 0.24 * fast;
  return Math.min(10, Math.max(1, Math.round(1 + 9 * score)));
}
