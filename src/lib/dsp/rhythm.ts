import type { FrameFeatures } from '../types';

export interface BeatGrid {
  bpm: number;
  beats: Float32Array;
  steady: boolean;
  confidence: number;
}

const MIN_BPM = 60;
const MAX_BPM = 200;

/**
 * Tempo and beat positions.
 *
 * Most music DJs mix is sequenced at one fixed tempo, so the first attempt is a
 * rigid grid: find the period by autocorrelation, then regress the grid onto
 * the actual transients, which pins the BPM to a few thousandths. If the
 * transients refuse to sit on a rigid grid (live drummers, tempo ramps), fall
 * back to dynamic-programming beat tracking that follows the drift.
 */
export function trackBeats(f: FrameFeatures, tempoMultiplier: 0.5 | 1 | 2 = 1, bpmHint = 0): BeatGrid {
  const env = onsetEnvelope(f);
  const { period, confidence } = estimatePeriod(env, f.hop, bpmHint);
  const rigid = fitRigidGrid(f, env, period);

  let beats: Float32Array;
  let bpm: number;
  let steady = false;
  if (rigid && rigid.matched >= 0.45 && rigid.residual < 0.014) {
    steady = true;
    bpm = 60 / rigid.period;
    const first = rigid.phase - Math.floor(rigid.phase / rigid.period) * rigid.period;
    const count = Math.max(0, Math.floor((f.duration - first) / rigid.period) + 1);
    beats = new Float32Array(count);
    for (let i = 0; i < count; i++) beats[i] = first + i * rigid.period;
  } else {
    beats = onTheKick(f, dynamicBeats(env, f.hop, period));
    const gaps: number[] = [];
    for (let i = 1; i < beats.length; i++) gaps.push(beats[i] - beats[i - 1]);
    gaps.sort((a, b) => a - b);
    bpm = gaps.length ? 60 / gaps[gaps.length >> 1] : 60 / period;
  }

  if (tempoMultiplier === 2 && beats.length > 1) {
    const out = new Float32Array(beats.length * 2 - 1);
    for (let i = 0; i < beats.length - 1; i++) {
      out[2 * i] = beats[i];
      out[2 * i + 1] = (beats[i] + beats[i + 1]) / 2;
    }
    out[out.length - 1] = beats[beats.length - 1];
    beats = out;
    bpm *= 2;
  } else if (tempoMultiplier === 0.5 && beats.length > 3) {
    // Keep whichever half of the beats carries the kicks.
    const strength = [0, 0];
    for (let i = 0; i < beats.length; i++) {
      const t = Math.min(f.lowFlux.length - 1, Math.round(beats[i] / f.hop));
      strength[i & 1] += f.lowFlux[t];
    }
    const start = strength[1] > strength[0] * 1.15 ? 1 : 0;
    beats = beats.filter((_, i) => (i - start) % 2 === 0 && i >= start);
    bpm /= 2;
  }
  return { bpm, beats, steady, confidence };
}

/** Kick-weighted onset strength with the slow-moving level removed. */
export function onsetEnvelope(f: FrameFeatures): Float32Array {
  const n = f.flux.length;
  let meanFlux = 0;
  let meanLow = 0;
  for (let i = 0; i < n; i++) {
    meanFlux += f.flux[i];
    meanLow += f.lowFlux[i];
  }
  meanFlux = meanFlux / n || 1;
  meanLow = meanLow / n || 1;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = f.flux[i] / meanFlux + f.lowFlux[i] / meanLow;

  // Subtract the local average so sustained loud passages do not read as onsets.
  const half = Math.max(1, Math.round(0.35 / f.hop));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + raw[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    const v = raw[i] - (prefix[hi] - prefix[lo]) / (hi - lo);
    out[i] = v > 0 ? v : 0;
  }
  return out;
}

/** How much a published tempo counts for. Enough to settle a close call between two readings. */
const HINT_WEIGHT = 1.5;
const agrees = (bpm: number, hint: number): boolean => hint > 0 && [0.5, 1, 2].some((m) => Math.abs(bpm / (hint * m) - 1) < 0.025);

function estimatePeriod(env: Float32Array, hop: number, bpmHint = 0): { period: number; confidence: number } {
  const n = env.length;
  const maxLag = Math.min(n - 1, Math.ceil((4 * 60) / (MIN_BPM * hop)) + 2);
  const acf = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    acf[lag] = s / (n - lag);
  }
  const zero = acf[0] || 1;
  const at = (lag: number): number => {
    if (lag >= maxLag) return 0;
    const i = Math.floor(lag);
    const fr = lag - i;
    return (acf[i] * (1 - fr) + acf[i + 1] * fr) / zero;
  };
  const near = (lag: number): number => Math.max(at(lag * 0.985), at(lag * 0.9925), at(lag), at(lag * 1.0075), at(lag * 1.015));

  let best = 0;
  let bestBpm = 120;
  let total = 0;
  let countCandidates = 0;
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
    const lag = 60 / (bpm * hop);
    // A true beat period also shows up at two and four beats.
    let evidence = at(lag) + 0.5 * at(2 * lag) + 0.25 * at(4 * lag);
    // One and a half beats of a fast track repeats about as well as one beat does. What gives it away is
    // that two thirds and four thirds of it, the real beats, repeat just as well: from a true beat they hardly do.
    const rival = Math.max(near((lag * 2) / 3), near((lag * 4) / 3)) / Math.max(1e-6, near(lag));
    evidence *= 1 - 0.6 * Math.min(1, Math.max(0, (rival - 0.9) / 0.1));
    // Which octave to count in cannot be settled from periodicity alone; lean towards dance tempos.
    const octaves = Math.log2(bpm / 125);
    const prior = Math.exp(-0.5 * (octaves / 0.55) ** 2);
    const score = evidence * prior * (agrees(bpm, bpmHint) ? HINT_WEIGHT : 1);
    total += score;
    countCandidates++;
    if (score > best) {
      best = score;
      bestBpm = bpm;
    }
  }
  const mean = total / countCandidates || 1e-9;
  return { period: 60 / bestBpm, confidence: Math.min(1, Math.max(0, (best / mean - 1) / 6)) };
}

/**
 * How hard the music hits at a set of times: the attack there times the low end just after it.
 *
 * Flux is measured on a log scale, where a hi-hat counts for as much as a kick. These two are
 * linear, so they say where the weight of the beat is.
 */
function impact(f: FrameFeatures, times: ArrayLike<number>): number {
  let attack = 0;
  let thump = 0;
  let count = 0;
  const span = Math.round(0.02 / f.fineHop);
  const lowFrames = Math.max(1, Math.round(0.07 / f.hop));
  for (let k = 0; k < times.length; k++) {
    const t = times[k];
    if (t < 0 || t > f.duration - 0.1) continue;
    const centre = Math.round(t / f.fineHop);
    let peak = 0;
    for (let j = Math.max(0, centre - span); j <= Math.min(f.fine.length - 1, centre + span); j++) if (f.fine[j] > peak) peak = f.fine[j];
    const from = Math.max(0, Math.round((t - 0.01) / f.hop));
    let level = 0;
    for (let j = 0; j < lowFrames; j++) level += f.low[Math.min(f.low.length - 1, from + j)];
    attack += peak;
    thump += level / lowFrames;
    count++;
  }
  return count ? (attack / count) * (thump / count) : 0;
}

/**
 * Off-beat hats and basslines can outnumber the kicks and pull the count half a beat late.
 * Returns how far to move the grid, as a fraction of a beat: 0 unless another position clearly hits harder.
 */
function kickOffset(f: FrameFeatures, beatAt: (k: number) => number, count: number): number {
  const at = (fraction: number) => {
    const times = new Float64Array(Math.max(0, count - 1));
    for (let k = 0; k < times.length; k++) times[k] = beatAt(k) + fraction * (beatAt(k + 1) - beatAt(k));
    return impact(f, times);
  };
  const here = at(0);
  let best = 0;
  let bestImpact = here * 1.15;
  for (const fraction of [0.5, 0.25, 0.75]) {
    const v = at(fraction);
    if (v > bestImpact) {
      bestImpact = v;
      best = fraction;
    }
  }
  return best;
}

/** Move tracked beats onto the kicks if they were following the off-beats. */
function onTheKick(f: FrameFeatures, beats: Float32Array): Float32Array {
  if (beats.length < 8) return beats;
  const shift = kickOffset(f, (k) => beats[k], beats.length);
  if (!shift) return beats;
  const out = new Float32Array(beats.length - 1);
  for (let i = 0; i < out.length; i++) out[i] = beats[i] + shift * (beats[i + 1] - beats[i]);
  return out;
}

interface RigidFit {
  period: number;
  phase: number;
  /** Share of grid beats that found a transient. */
  matched: number;
  /** RMS distance between transients and the grid, in seconds. */
  residual: number;
}

function fitRigidGrid(f: FrameFeatures, env: Float32Array, roughPeriod: number): RigidFit | null {
  const hop = f.hop;
  const n = env.length;

  // Fold the envelope at each candidate period: the right period piles the beats into one phase bin.
  const BINS = 64;
  const hist = new Float32Array(BINS);
  let bestScore = -1;
  let bestPeriod = roughPeriod;
  let bestPhase = 0;
  const roughBpm = 60 / roughPeriod;
  for (let bpm = roughBpm * 0.975; bpm <= roughBpm * 1.025; bpm += 0.01) {
    const period = 60 / bpm;
    hist.fill(0);
    const k = (hop / period) * BINS;
    for (let i = 0; i < n; i++) {
      const v = env[i];
      if (v <= 0) continue;
      const pos = i * k;
      hist[Math.floor(pos) % BINS] += v;
    }
    for (let b = 0; b < BINS; b++) {
      const s = 0.25 * hist[(b + BINS - 1) % BINS] + 0.5 * hist[b] + 0.25 * hist[(b + 1) % BINS];
      if (s > bestScore) {
        bestScore = s;
        bestPeriod = period;
        bestPhase = ((b + 0.5) / BINS) * period;
      }
    }
  }
  if (bestScore <= 0) return null;

  // Regress beat index → transient time, tightening the search window each round.
  const fine = f.fine;
  const fineHop = f.fineHop;
  // The spectral-flux frame is centred half a window after its start; the fine envelope is not.
  let period = bestPeriod;
  let phase = bestPhase + 512 * (hop / 256) - 2 * fineHop;
  const roughTotal = Math.floor((f.duration - phase) / period);
  if (roughTotal < 8) return null;
  phase += period * kickOffset(f, (k) => phase + k * period, roughTotal + 1);
  phase -= Math.floor(phase / period) * period;
  const total = Math.floor((f.duration - phase) / period);

  let strongest = 0;
  for (let i = 0; i < fine.length; i += 4) if (fine[i] > strongest) strongest = fine[i];
  const floor = strongest * 0.08;

  let matched = 0;
  let residual = 1;
  for (const window of [0.045, 0.028, 0.016, 0.012]) {
    let sw = 0;
    let sk = 0;
    let st = 0;
    let skk = 0;
    let skt = 0;
    let hits = 0;
    const times: number[] = [];
    const idx: number[] = [];
    const span = Math.round(window / fineHop);
    for (let k = 0; k <= total; k++) {
      const centre = Math.round((phase + k * period) / fineHop);
      let peak = floor;
      let at = -1;
      for (let j = Math.max(1, centre - span); j <= Math.min(fine.length - 2, centre + span); j++) {
        if (fine[j] > peak) {
          peak = fine[j];
          at = j;
        }
      }
      if (at < 0) continue;
      // Sub-sample peak position.
      const a = fine[at - 1];
      const c = fine[at + 1];
      const denom = a - 2 * peak + c;
      const t = (at + (denom === 0 ? 0 : (0.5 * (a - c)) / denom)) * fineHop;
      const w = Math.sqrt(peak);
      sw += w;
      sk += w * k;
      st += w * t;
      skk += w * k * k;
      skt += w * k * t;
      hits++;
      times.push(t);
      idx.push(k);
    }
    if (hits < 8) return null;
    const det = sw * skk - sk * sk;
    if (Math.abs(det) < 1e-12) return null;
    period = (sw * skt - sk * st) / det;
    phase = (st - period * sk) / sw;
    let err = 0;
    for (let i = 0; i < times.length; i++) {
      const d = times[i] - (phase + idx[i] * period);
      err += d * d;
    }
    residual = Math.sqrt(err / times.length);
    matched = hits / (total + 1);
  }
  if (!(period > 0.2 && period < 1.2)) return null;
  return { period, phase, matched, residual };
}

/** Ellis-style dynamic programming: beats that land on onsets while keeping an even spacing. */
function dynamicBeats(env: Float32Array, hop: number, period: number): Float32Array {
  const n = env.length;
  const lag = period / hop;
  const tightness = 100;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const from = Math.round(2 * lag);
  const to = Math.round(lag / 2);
  let scale = 0;
  for (let i = 0; i < n; i++) scale += env[i];
  scale = scale / n || 1;

  for (let i = 0; i < n; i++) {
    let best = -Infinity;
    let arg = -1;
    for (let j = i - from; j <= i - to; j++) {
      if (j < 0) continue;
      const ratio = Math.log((i - j) / lag);
      const s = score[j] - tightness * ratio * ratio * scale;
      if (s > best) {
        best = s;
        arg = j;
      }
    }
    score[i] = env[i] + (arg >= 0 ? best : 0);
    back[i] = arg;
  }
  // Start from the best-scoring frame in the final beat period.
  let end = n - 1;
  for (let i = Math.max(0, n - Math.round(lag)); i < n; i++) if (score[i] > score[end]) end = i;
  const frames: number[] = [];
  for (let i = end; i >= 0; i = back[i]) {
    frames.push(i);
    if (back[i] < 0) break;
  }
  frames.reverse();
  const centre = 512 * (hop / 256);
  return Float32Array.from(frames, (fr) => fr * hop + centre);
}
