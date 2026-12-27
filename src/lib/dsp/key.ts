import type { MusicalKey } from '../camelot';
import type { FrameFeatures, KeyEstimate } from '../types';

// Tone profiles: how much each scale degree belongs to a key. These are the ones Ibrahim
// Sha'ath measured for KeyFinder on the music DJs play. Once overtones and loudness are
// dealt with as below, they name the key of real clips more often than the others tried.
const MAJOR = [6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4];
const MINOR = [6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2];

/** A profile is about notes, but every note also sounds a fifth and a major third higher, by its overtones. */
const OVERTONE = 0.15;
const withOvertones = (notes: number[]) =>
  standardize(notes.map((v, i) => v + OVERTONE * (notes[(i + 5) % 12] + notes[(i + 8) % 12])));

/** The keys in the order they are scored: twelve major ones from C up, then twelve minor ones. */
const PROFILES = [
  { mode: 'major', tones: withOvertones(MAJOR) },
  { mode: 'minor', tones: withOvertones(MINOR) },
] as const;

/** Turns differences between scores into odds, so that the confidence comes out close to how often the key is right. */
const SHARPNESS = 15;
/** How uneven the twelve notes are in music, at least. In noise they are nearly even, and the likeliest key is one by chance. */
const UNEVEN = 0.7;

/** Mean 0 and length 1, so that the product of two of these is their correlation. */
function standardize(v: number[]): number[] {
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const length = Math.hypot(...v.map((x) => x - mean));
  return v.map((x) => (length > 0 ? (x - mean) / length : 0));
}

/** Sum up which pitch classes the track has, and find the key whose profile they match best. */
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
  const sum = chroma.reduce((a, b) => a + b, 0) || 1;
  // On a logarithmic scale it matters whether a note is there at all, more than how loud it is.
  const levels = chroma.map((v) => Math.log(v / sum + 0.01));
  const middle = levels.reduce((a, b) => a + b, 0) / 12;
  const sharpness = SHARPNESS * Math.min(1, Math.hypot(...levels.map((v) => v - middle)) / UNEVEN) ** 2;
  const notes = standardize(levels);
  const scored: { key: MusicalKey; score: number }[] = PROFILES.flatMap(({ mode, tones }) =>
    notes.map((_, tonic) => ({
      key: { pc: tonic, mode },
      score: tones.reduce((s, tone, i) => s + tone * notes[(i + tonic) % 12], 0),
    })),
  );
  scored.sort((a, b) => b.score - a.score);
  const odds = scored.reduce((s, { score }) => s + Math.exp(sharpness * (score - scored[0].score)), 0);
  return { ...scored[0].key, confidence: 1 / odds, alternative: scored[1].key };
}
