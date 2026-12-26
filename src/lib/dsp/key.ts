import type { MusicalKey } from '../camelot';
import type { FrameFeatures, KeyEstimate } from '../types';

// Tone profiles: how much each scale degree tends to sound in a piece in that key.
// These were measured on electronic dance music by Ángel Faraldo ("bgate"), who left
// out the degrees that only noise puts there. On short clips they name the exact key
// more often than the KeyFinder profiles used here before.
const MAJOR = [1, 0, 0.42, 0, 0.53, 0.37, 0, 0.77, 0, 0.38, 0.21, 0.3];
const MINOR = [1, 0, 0.36, 0.39, 0, 0.38, 0, 0.74, 0.27, 0, 0.42, 0.23];

function correlation(a: number[], b: number[]): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Sum the track's pitch-class energy and find the key whose profile it matches best. */
export function estimateKey(f: FrameFeatures): KeyEstimate {
  const frames = f.chroma.length / 12;
  const total = new Array<number>(12).fill(0);
  for (let t = 0; t < frames; t++) {
    let norm = 0;
    for (let pc = 0; pc < 12; pc++) norm += f.chroma[t * 12 + pc];
    if (norm <= 0) continue;
    // Each frame votes with its shape; louder frames vote a little harder.
    const w = Math.sqrt(norm) / norm;
    for (let pc = 0; pc < 12; pc++) total[pc] += f.chroma[t * 12 + pc] * w;
  }
  return keyFromChroma(total);
}

export function keyFromChroma(chroma: number[]): KeyEstimate {
  const scored: { key: MusicalKey; score: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = chroma.map((_, i) => chroma[(i + tonic) % 12]);
    scored.push({ key: { pc: tonic, mode: 'major' }, score: correlation(rotated, MAJOR) });
    scored.push({ key: { pc: tonic, mode: 'minor' }, score: correlation(rotated, MINOR) });
  }
  scored.sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  return {
    ...best.key,
    confidence: Math.min(1, Math.max(0, (best.score - second.score) * 4)),
    alternative: second.key,
  };
}
