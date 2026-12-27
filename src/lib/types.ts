import type { MusicalKey } from './camelot';

/**
 * Frame-level features from the expensive pass over the audio (the FFTs).
 * Everything rhythmic and structural is derived from these, so the cheap second
 * stage can be re-run instantly when someone halves the BPM or nudges the downbeat.
 */
export interface FrameFeatures {
  /** Length of the audio in seconds. */
  duration: number;
  /** Seconds between feature frames. */
  hop: number;
  /** Onset strength (log-spectral flux), one value per frame. */
  flux: Float32Array;
  /** Onset strength below ~150 Hz: mostly kick drums and bass notes. */
  lowFlux: Float32Array;
  /** Band magnitudes per frame. */
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  /** Tonal (non-noisy) energy in the 300 Hz–3 kHz band: a rough stand-in for vocals and leads. */
  tonal: Float32Array;
  /** Seconds between chroma frames. */
  chromaHop: number;
  /** 12 pitch-class energies per chroma frame, flattened. */
  chroma: Float32Array;
  /** Fine-grained attack envelope used to pin the beat grid to the transients. */
  fineHop: number;
  fine: Float32Array;
  /** RMS level of the loud parts, in dBFS. */
  loudnessDb: number;
}

export type SectionKind = 'intro' | 'build' | 'peak' | 'break' | 'outro';

export interface Section {
  /** First bar of the section. */
  startBar: number;
  /** One past the last bar. */
  endBar: number;
  kind: SectionKind;
  /** Mean energy of the section, 0–1 relative to the loudest parts of the track. */
  energy: number;
}

export interface KeyEstimate extends MusicalKey {
  /** The chance that this is the key, 0–1. */
  confidence: number;
  alternative: MusicalKey;
}

export interface AnalysisOptions {
  /** Count the track at half or double the detected tempo. */
  tempoMultiplier?: 0.5 | 1 | 2;
  /** Move the downbeat later by this many beats (0–3). */
  downbeatShift?: number;
  /** A tempo published for this song, or 0. It tips a close call and never overrules the audio. */
  bpmHint?: number;
}

export interface TrackAnalysis {
  duration: number;
  /** The chance that bars begin where they are drawn, 0–1. One in four would be a guess, and half the time is not certain. */
  barConfidence: number;
  bpm: number;
  /** True when one fixed tempo fits the whole track (most electronic music). */
  steadyTempo: boolean;
  /** How plainly the beat can be heard, 0–1. About half of the tempos below 0.3 are wrong. */
  tempoConfidence: number;
  key: KeyEstimate;
  /** 1–10, in the spirit of DJ-software energy ratings. */
  energy: number;
  /** Beat times in seconds. */
  beats: Float32Array;
  /** Start time of every bar, plus the end of the last one (length = bars + 1). */
  barTimes: Float32Array;
  /** Per-bar descriptors, each 0–1 relative to this track. */
  barEnergy: Float32Array;
  barBass: Float32Array;
  /** Density of tonal mid-range content: vocals, leads, chords. */
  barMid: Float32Array;
  /** Strength of the drums. */
  barDrums: Float32Array;
  sections: Section[];
  /** Bars where a phrase begins. Transitions start and end on these. */
  phraseStarts: number[];
  options: Required<AnalysisOptions>;
}

/** Downsampled picture of the audio for drawing. */
export interface WaveformData {
  /** Number of columns. */
  n: number;
  /** 0–255 per column. */
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export function barCount(a: TrackAnalysis): number {
  return a.barTimes.length - 1;
}

export function sectionAt(a: TrackAnalysis, bar: number): Section | undefined {
  return a.sections.find((s) => bar >= s.startBar && bar < s.endBar);
}

export const SECTION_LABEL: Record<SectionKind, string> = {
  intro: 'Intro',
  build: 'Groove',
  peak: 'Peak',
  break: 'Breakdown',
  outro: 'Outro',
};
