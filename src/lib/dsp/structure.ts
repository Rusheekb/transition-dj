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
 * How clearly every `step`-th value from `first` on is higher than those half a step
 * later: the gap between the two averages, measured by how much the values vary anyway.
 */
function contrast(values: Float32Array, first: number, step: number): number {
  const sum = [0, 0];
  const squares = [0, 0];
  const count = [0, 0];
  for (let i = first; i < values.length; i += step / 2) {
    if (Number.isNaN(values[i])) continue;
    const side = (i - first) % step ? 1 : 0;
    sum[side] += values[i];
    squares[side] += values[i] * values[i];
    count[side]++;
  }
  if (count[0] < 2 || count[1] < 2) return 0;
  const [a, b] = sum.map((s, i) => s / count[i]);
  const spread = squares.reduce((all, s, i) => all + (s / count[i] - (i ? b : a) ** 2) / count[i], 0);
  // A gap of a hundredth means nothing, however regular the music is.
  const gap = (a - b) / Math.sqrt(Math.max(0, spread) + (0.01 * (a + b)) ** 2 + 1e-9);
  return Math.max(-4, Math.min(4, gap));
}

/**
 * Which of the four beats is the "one".
 *
 * Kick patterns alone cannot say (four-on-the-floor hits every beat), so this
 * weighs the evidence a listener uses:
 *  - chords change on the one far more often than anywhere else;
 *  - the clap or snare falls on two and four, never on the one;
 *  - the kick is at least as strong on one and three.
 *
 * Each of them counts for as much as it is clear in this piece of music. Where only
 * drums play the harmony has nothing to say, and must not vote at random.
 *
 * The confidence is the chance that the answer is right.
 */
export function findDownbeat(f: FrameFeatures, beats: Float32Array): { phase: number; confidence: number } {
  const n = beats.length - 1;
  if (n < 16) return { phase: 0, confidence: 0 };

  const score = [0, 0, 0, 0];
  /** Let a cue say whether the one is an even or an odd beat, and which of those. */
  const weigh = (cue: Float32Array, pair: number, half: number) => {
    const even = pair * contrast(cue, 0, 2);
    for (let p = 0; p < 4; p++) score[p] += (p % 2 ? -even : even) + half * (p < 2 ? 1 : -1) * contrast(cue, p % 2, 4);
  };

  // Per beat: the notes that sound in it, as a vector of length one. Where there is less
  // to hear than usual, as when only drums play, it is shorter and so says less.
  const chroma = new Float32Array(n * 12);
  const chromaFrames = f.chroma.length / 12;
  const lengths = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c0 = Math.max(0, Math.min(chromaFrames - 1, Math.round(beats[i] / f.chromaHop)));
    const c1 = Math.max(c0 + 1, Math.min(chromaFrames, Math.round(beats[i + 1] / f.chromaHop)));
    for (let pc = 0; pc < 12; pc++) for (let c = c0; c < c1; c++) chroma[i * 12 + pc] += f.chroma[c * 12 + pc];
    lengths[i] = Math.hypot(...chroma.subarray(i * 12, i * 12 + 12));
  }
  const usual = percentile(lengths, 0.5) + 1e-9;
  for (let i = 0; i < n * 12; i++) chroma[i] /= Math.max(usual, lengths[Math.floor(i / 12)]);

  // How different the harmony is across each beat line, over one, two and four beats.
  for (const [span, weight] of [
    [1, 1],
    [2, 1],
    [4, 0.5],
  ]) {
    const change = new Float32Array(n).fill(NaN);
    for (let b = span; b + span <= n; b++) {
      change[b] = 0;
      for (let pc = 0; pc < 12; pc++) {
        let gap = 0;
        for (let j = 0; j < span; j++) gap += chroma[(b + j) * 12 + pc] - chroma[(b - 1 - j) * 12 + pc];
        change[b] += (gap / span) ** 2;
      }
    }
    weigh(change, weight, weight);
  }

  // Drums: claps and snares mark two and four, kicks favour one and three.
  const bright = new Float32Array(n);
  const attack = new Float32Array(n);
  const kick = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = beats[i];
    bright[i] = meanBetween(f.high, f.hop, t, t + 0.09);
    kick[i] = meanBetween(f.low, f.hop, t, t + 0.07);
    const last = Math.min(f.flux.length - 1, Math.round((t + 0.06) / f.hop));
    for (let k = Math.max(0, Math.round((t - 0.03) / f.hop)); k <= last; k++) attack[i] = Math.max(attack[i], f.flux[k] - f.lowFlux[k]);
  }
  weigh(bright, -1, 0);
  weigh(attack, -1, 0);
  weigh(kick, 0.5, 0.5);

  let best = 0;
  for (let p = 1; p < 4; p++) if (score[p] > score[best]) best = p;
  return { phase: best, confidence: 1 / score.reduce((all, s) => all + Math.exp(0.35 * (s - score[best])), 0) };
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
