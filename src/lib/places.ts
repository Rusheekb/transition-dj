import type { FrameFeatures, TrackAnalysis } from './types';

/**
 * When the beats of two songs clash, one of them has its beat, or the first beat
 * of its bar, in the wrong place. There are only so many other places, and this
 * says in which order to try them.
 */

/** Half beats in a bar. */
export const PLACES = 8;
const STEPS = 2 * PLACES;

interface Heard {
  features: FrameFeatures;
  analysis: TrackAnalysis;
}

/** Where in its bars a song has its hits, the low ones and all of them, against its average. */
function hits({ features: f, analysis: { barTimes } }: Heard): Float32Array[] {
  return [f.lowFlux, f.flux].map((onsets) => {
    const strength = new Float32Array(STEPS);
    for (let b = 0; b + 1 < barTimes.length; b++) {
      for (let s = 0; s < STEPS; s++) {
        const frame = Math.round((barTimes[b] + ((barTimes[b + 1] - barTimes[b]) * s) / STEPS) / f.hop);
        let top = 0;
        for (let i = Math.max(0, frame - 1); i <= frame + 2 && i < onsets.length; i++) if (onsets[i] > top) top = onsets[i];
        strength[s] += top;
      }
    }
    const mean = strength.reduce((sum, v) => sum + v, 0) / STEPS;
    const size = Math.sqrt(strength.reduce((sum, v) => sum + (v - mean) ** 2, 0)) || 1;
    return strength.map((v) => (v - mean) / size);
  });
}

/**
 * Where else the bar lines of the first song could be, in half beats later than
 * now: first where its hits fall together with those of the other song most.
 */
export function otherPlaces(moved: Heard, other: Heard): number[] {
  const mine = hits(moved);
  const theirs = hits(other);
  const score = Array.from({ length: PLACES }, (_, by) => {
    // Where they are about equal, whole beats come first, and the nearest of them.
    let sum = (by % 2 ? 0 : 0.1) - 0.01 * Math.min(by, PLACES - by);
    mine.forEach((band, i) => {
      for (let s = 0; s < STEPS; s++) sum += band[(s + 2 * by) % STEPS] * theirs[i][s];
    });
    return sum;
  });
  return Array.from({ length: PLACES - 1 }, (_, i) => i + 1).sort((x, y) => score[y] - score[x]);
}
