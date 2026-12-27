import type { FrameFeatures, TrackAnalysis } from '../types';
import { buildStructure, findDownbeat } from './structure';

/**
 * Bar lines, once a song has been measured: counting the song at another speed
 * leaves them where they are in the music, and so does moving them by hand.
 */

const BEATS_PER_BAR = 4;

const inBar = (beats: number): number => ((beats % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;

/** Which of its beats a song's first bar line is on. */
function firstBarLine({ beats, barTimes }: TrackAnalysis): number {
  let nearest = 0;
  for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i] - barTimes[0]) < Math.abs(beats[nearest] - barTimes[0])) nearest = i;
  return nearest;
}

/** Every beat later by a part of one. `added`: there was room for one more in front. */
function laterBeats(beats: Float32Array, part: number, duration: number): { beats: Float32Array; added: boolean } {
  const n = beats.length;
  const out: number[] = [];
  const before = beats[0] - (1 - part) * (beats[1] - beats[0]);
  if (before >= 0) out.push(before);
  for (let i = 0; i < n; i++) {
    const length = i + 1 < n ? beats[i + 1] - beats[i] : beats[n - 1] - beats[n - 2];
    const at = beats[i] + part * length;
    if (at <= duration) out.push(at);
  }
  return { beats: Float32Array.from(out), added: before >= 0 };
}

/**
 * The bar lines moved later by so many beats. A part of a beat moves the beats
 * too, for a song whose beat was found on the off-beat.
 */
export function moveBars(f: FrameFeatures, a: TrackAnalysis, by: number): TrackAnalysis {
  const move = inBar(by);
  if (!move || a.beats.length < 2) return a;
  const whole = Math.floor(move);
  let { beats } = a;
  let line = firstBarLine(a) + whole;
  if (move > whole) {
    const later = laterBeats(beats, move - whole, a.duration);
    beats = later.beats;
    if (later.added) line++;
  }
  return { ...a, beats, ...buildStructure(f, beats, inBar(line)) };
}

/** The same song counted at half or double speed. Every bar line that is left was one before, or lies halfway between two. */
export function countedAt(f: FrameFeatures, a: TrackAnalysis, multiplier: 0.5 | 2): TrackAnalysis {
  const { beats } = a;
  const n = beats.length;
  if (n < 4) return a;
  const line = firstBarLine(a);
  let counted: Float32Array;
  let phase: number;
  if (multiplier === 2) {
    counted = Float32Array.from({ length: 2 * n - 1 }, (_, i) => (i % 2 ? (beats[(i - 1) / 2] + beats[(i + 1) / 2]) / 2 : beats[i / 2]));
    phase = inBar(2 * line);
  } else {
    counted = beats.filter((_, i) => i % 2 === line % 2);
    phase = inBar(line >> 1);
    // Two bars make one now. Which of them it begins with is for the music to say.
    const heard = findDownbeat(f, counted).phase;
    if (inBar(heard - phase) === 2) phase = heard;
  }
  return { ...a, bpm: a.bpm * multiplier, beats: counted, ...buildStructure(f, counted, phase) };
}
