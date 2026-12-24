import type { FrameFeatures, Section, SectionKind } from '../types';

export interface BarStructure {
  barTimes: Float32Array;
  barEnergy: Float32Array;
  barBass: Float32Array;
  barMid: Float32Array;
  barDrums: Float32Array;
  sections: Section[];
  phraseStarts: number[];
}

const BEATS_PER_BAR = 4;
const PHRASE_BARS = 8;

/** Mean of `values` between two times, sampled at `hop` seconds per frame. */
function meanBetween(values: Float32Array, hop: number, t0: number, t1: number): number {
  const a = Math.max(0, Math.min(values.length - 1, Math.floor(t0 / hop)));
  const b = Math.max(a + 1, Math.min(values.length, Math.ceil(t1 / hop)));
  let s = 0;
  for (let i = a; i < b; i++) s += values[i];
  return s / (b - a);
}

function percentile(values: ArrayLike<number>, q: number): number {
  const sorted = Float32Array.from(values).sort();
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

/**
 * Which of the four beats is the "one".
 *
 * Kick patterns alone cannot say (four-on-the-floor hits every beat), so this
 * looks at where the music *changes*: chords, basslines and arrangement layers
 * turn over at bar lines far more often than mid-bar.
 */
export function findDownbeatPhase(f: FrameFeatures, beats: Float32Array): number {
  const n = beats.length - 1;
  if (n < 16) return 0;
  const DIM = 16;
  const feat = new Float32Array(n * DIM);
  const chromaFrames = f.chroma.length / 12;
  for (let i = 0; i < n; i++) {
    const t0 = beats[i];
    const t1 = beats[i + 1];
    const base = i * DIM;
    feat[base] = Math.log1p(40 * meanBetween(f.low, f.hop, t0, t1));
    feat[base + 1] = Math.log1p(40 * meanBetween(f.mid, f.hop, t0, t1));
    feat[base + 2] = Math.log1p(40 * meanBetween(f.high, f.hop, t0, t1));
    feat[base + 3] = Math.log1p(40 * meanBetween(f.tonal, f.hop, t0, t1));
    const c0 = Math.max(0, Math.min(chromaFrames - 1, Math.floor(t0 / f.chromaHop)));
    const c1 = Math.max(c0 + 1, Math.min(chromaFrames, Math.ceil(t1 / f.chromaHop)));
    let norm = 1e-9;
    for (let pc = 0; pc < 12; pc++) {
      let s = 0;
      for (let c = c0; c < c1; c++) s += f.chroma[c * 12 + pc];
      feat[base + 4 + pc] = s;
      norm += s * s;
    }
    norm = Math.sqrt(norm);
    for (let pc = 0; pc < 12; pc++) feat[base + 4 + pc] /= norm;
  }

  const score = [0, 0, 0, 0];
  const before = new Float32Array(DIM);
  const after = new Float32Array(DIM);
  for (const span of [4, 16]) {
    for (let b = span; b + span <= n; b++) {
      before.fill(0);
      after.fill(0);
      for (let j = 0; j < span; j++) {
        for (let d = 0; d < DIM; d++) {
          before[d] += feat[(b - 1 - j) * DIM + d];
          after[d] += feat[(b + j) * DIM + d];
        }
      }
      let dist = 0;
      for (let d = 0; d < DIM; d++) dist += Math.abs(after[d] - before[d]) / span;
      score[b % 4] += dist * (span === 16 ? 1.5 : 1);
    }
  }
  // Tie-breaker: kicks and bass notes favour beats one and three.
  const kick = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    kick[i % 4] += f.lowFlux[Math.min(f.lowFlux.length - 1, Math.round(beats[i] / f.hop))];
  }
  const kickTotal = kick[0] + kick[1] + kick[2] + kick[3] || 1;
  const scoreTotal = score[0] + score[1] + score[2] + score[3] || 1;
  let best = 0;
  let bestValue = -Infinity;
  for (let p = 0; p < 4; p++) {
    const v = score[p] / scoreTotal + (0.25 * (kick[p] + kick[(p + 2) % 4])) / kickTotal;
    if (v > bestValue) {
      bestValue = v;
      best = p;
    }
  }
  return best;
}

/** Group beats into bars, describe each bar, and find sections and phrase lines. */
export function buildStructure(f: FrameFeatures, beats: Float32Array, downbeatPhase: number): BarStructure {
  // Bar lines.
  const starts: number[] = [];
  for (let i = downbeatPhase; i + BEATS_PER_BAR < beats.length; i += BEATS_PER_BAR) starts.push(i);
  if (starts.length < 2) {
    return {
      barTimes: Float32Array.from([0, f.duration]),
      barEnergy: Float32Array.from([1]),
      barBass: Float32Array.from([1]),
      barMid: Float32Array.from([1]),
      barDrums: Float32Array.from([1]),
      sections: [{ startBar: 0, endBar: 1, kind: 'peak', energy: 1 }],
      phraseStarts: [0],
    };
  }
  let times = starts.map((i) => beats[i]);
  times.push(beats[starts[starts.length - 1] + BEATS_PER_BAR]);

  // Raw descriptors per bar.
  let count = times.length - 1;
  const level = new Float32Array(count);
  const bass = new Float32Array(count);
  const mid = new Float32Array(count);
  const drums = new Float32Array(count);
  const bright = new Float32Array(count);
  const total = new Float32Array(f.low.length);
  for (let i = 0; i < total.length; i++) {
    total[i] = Math.sqrt(f.low[i] * f.low[i] + f.mid[i] * f.mid[i] + f.high[i] * f.high[i]);
  }
  for (let b = 0; b < count; b++) {
    level[b] = meanBetween(total, f.hop, times[b], times[b + 1]);
    bass[b] = meanBetween(f.low, f.hop, times[b], times[b + 1]);
    mid[b] = meanBetween(f.tonal, f.hop, times[b], times[b + 1]);
    drums[b] = meanBetween(f.flux, f.hop, times[b], times[b + 1]);
    bright[b] = meanBetween(f.high, f.hop, times[b], times[b + 1]);
  }

  // Drop silent bars at either end, keeping the bar phase.
  const ref = percentile(level, 0.95) || 1e-9;
  const audible = (b: number) => level[b] > ref * 0.02;
  let first = 0;
  while (first < count - 2 && !audible(first)) first++;
  let last = count - 1;
  while (last > first + 1 && !audible(last)) last--;
  if (first > 0 || last < count - 1) {
    times = times.slice(first, last + 2);
    count = times.length - 1;
  }
  const cut = (src: Float32Array) => src.slice(first, first + count);
  const lvl = cut(level);
  const bs = cut(bass);
  const md = cut(mid);
  const dr = cut(drums);
  const br = cut(bright);

  const normalise = (src: Float32Array, q = 0.95) => {
    const top = percentile(src, q) || 1e-9;
    return src.map((v) => Math.min(1, v / top));
  };
  // Energy on a decibel scale: 0 at 24 dB below the loud parts, 1 at their level.
  const barLevel = lvl.map((v) => Math.min(1, Math.max(0, 1 + (20 * Math.log10(v / ref + 1e-9)) / 24)));
  const barBass = normalise(bs);
  const barMid = normalise(md);
  const barDrums = normalise(dr);
  const barBright = normalise(br);
  // Perceived intensity is more than level: a lone kick drum is loud but the room does not
  // feel full until the bassline and the melodic layers are in.
  const barEnergy = barLevel.map((v, b) => 0.45 * v + 0.3 * barMid[b] + 0.25 * barBass[b]);

  const boundaries = findBoundaries([barLevel, barBass, barMid, barDrums, barBright], count);
  const sections = labelSections(boundaries, count, barEnergy, barBass, barMid, barDrums);

  // Phrases restart at every section change and run in eight-bar blocks from there.
  const phraseStarts: number[] = [];
  for (const s of sections) {
    for (let b = s.startBar; b < s.endBar; b += PHRASE_BARS) {
      if (b === s.startBar || s.endBar - b >= PHRASE_BARS / 2) phraseStarts.push(b);
    }
  }

  return { barTimes: Float32Array.from(times), barEnergy, barBass, barMid, barDrums, sections, phraseStarts };
}

/** Bars where the arrangement changes, from the jump in bar descriptors across each bar line. */
function findBoundaries(features: Float32Array[], count: number): number[] {
  const SPAN = 4;
  const novelty = new Float32Array(count);
  for (let b = 2; b <= count - 2; b++) {
    const back = Math.min(SPAN, b);
    const ahead = Math.min(SPAN, count - b);
    let dist = 0;
    for (const feat of features) {
      let before = 0;
      let after = 0;
      for (let j = 1; j <= back; j++) before += feat[b - j];
      for (let j = 0; j < ahead; j++) after += feat[b + j];
      dist += Math.abs(after / ahead - before / back);
    }
    novelty[b] = dist;
  }
  const threshold = Math.max(0.2 * percentile(novelty, 0.97), 0.05 * features.length);
  const raw: { bar: number; strength: number }[] = [];
  for (let b = 2; b <= count - 2; b++) {
    const v = novelty[b];
    if (v < threshold) continue;
    let isPeak = true;
    for (let j = -3; j <= 3; j++) {
      if (j !== 0 && b + j >= 0 && b + j < count && novelty[b + j] > v) isPeak = false;
    }
    if (isPeak) raw.push({ bar: b, strength: v });
  }

  // Arrangements move in four-bar steps. Find the grid the changes agree on and snap near-misses to it.
  const votes = [0, 0, 0, 0];
  for (const r of raw) votes[r.bar % 4] += r.strength;
  // The first bar is itself a boundary, so the grid through bar 0 gets a head start.
  votes[0] += 0.25 * (votes[0] + votes[1] + votes[2] + votes[3]);
  let grid = 0;
  for (let p = 1; p < 4; p++) if (votes[p] > votes[grid]) grid = p;

  const snapped = new Map<number, number>();
  for (const r of raw) {
    const offset = (((r.bar - grid) % 4) + 4) % 4;
    let bar = r.bar;
    if (offset === 1) bar -= 1;
    else if (offset === 3) bar += 1;
    if (bar <= 1 || bar >= count - 1) continue;
    snapped.set(bar, Math.max(snapped.get(bar) ?? 0, r.strength));
  }
  // Keep the stronger of any two boundaries closer than four bars.
  const ordered = [...snapped.entries()].sort((a, b) => a[0] - b[0]);
  const kept: [number, number][] = [];
  for (const entry of ordered) {
    const prev = kept[kept.length - 1];
    if (prev && entry[0] - prev[0] < 4) {
      if (entry[1] > prev[1]) kept[kept.length - 1] = entry;
    } else {
      kept.push(entry);
    }
  }
  return kept.map(([bar]) => bar).filter((bar) => bar >= 4 && bar <= count - 4);
}

function labelSections(
  boundaries: number[],
  count: number,
  energy: Float32Array,
  bass: Float32Array,
  mid: Float32Array,
  drums: Float32Array,
): Section[] {
  const edges = [0, ...boundaries, count];
  const mean = (src: Float32Array, a: number, b: number) => {
    let s = 0;
    for (let i = a; i < b; i++) s += src[i];
    return s / Math.max(1, b - a);
  };
  const raw: { startBar: number; endBar: number; energy: number; bass: number; mid: number; drums: number }[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const a = edges[i];
    const b = edges[i + 1];
    raw.push({ startBar: a, endBar: b, energy: mean(energy, a, b), bass: mean(bass, a, b), mid: mean(mid, a, b), drums: mean(drums, a, b) });
  }
  const top = Math.max(...raw.map((s) => s.energy));
  const level = raw.map((s): 'high' | 'mid' | 'low' => {
    if (s.energy >= Math.max(0.75, top - 0.12) && s.bass >= 0.5) return 'high';
    if (s.energy < 0.5 || (s.bass < 0.3 && s.drums < 0.45)) return 'low';
    return 'mid';
  });
  if (!level.includes('high')) {
    raw.forEach((s, i) => {
      if (s.energy >= top - 0.05) level[i] = 'high';
    });
  }
  const firstPeak = level.indexOf('high');
  const lastPeak = level.lastIndexOf('high');
  return raw.map((s, i) => {
    let kind: SectionKind;
    if (level[i] === 'high') kind = 'peak';
    else if (i > lastPeak) kind = 'outro';
    else if (i < firstPeak && (i === 0 || raw.slice(0, i + 1).every((r) => r.mid < 0.3))) kind = 'intro';
    else kind = level[i] === 'low' ? 'break' : 'build';
    return { startBar: s.startBar, endBar: s.endBar, kind, energy: s.energy };
  });
}
