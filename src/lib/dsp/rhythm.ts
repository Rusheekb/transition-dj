import type { FrameFeatures } from '../types';
import { FFT } from './fft';

export interface BeatGrid {
  bpm: number;
  beats: Float32Array;
  /** One tempo fits all of it. */
  steady: boolean;
  /** How sure the tempo is, 0–1. Below about 0.3 it may well be another one. */
  confidence: number;
}

const MIN_BPM = 60;
const MAX_BPM = 200;

/**
 * Tempo and beat positions.
 *
 * Most music DJs mix is sequenced at one fixed tempo. So a rough tempo is found from how the music repeats,
 * and then every stretch of eight beats is laid over the average beat of the whole: how early or late each
 * of them is tells exactly how long a beat lasts, and whether one length fits them all. Where it does not
 * (live drummers, tempo ramps), the beats follow the music instead.
 *
 * A beat is where its drum hit begins. That is the click of the hit and not its low end, which comes 4 to 28 ms
 * later, depending on the drum: claps and hats keep time with the click, so songs laid click on click hit together.
 */
export function trackBeats(f: FrameFeatures, tempoMultiplier: 0.5 | 1 | 2 = 1, bpmHint = 0): BeatGrid {
  // A published tempo that no music has is a slip of the pen, and where nothing is heard it would be taken at its word.
  if (!(bpmHint >= MIN_BPM / 2 && bpmHint <= 2 * MAX_BPM)) bpmHint = 0;
  const env = onsetEnvelope(f);
  if (env.length * f.hop < 2) return nothingToHear(f.duration, bpmHint * tempoMultiplier || 120);
  const tempo = estimateTempo(f, env, bpmHint);
  let { confidence } = tempo;

  let clock = settle(env, f.hop, new Float64Array(env.length).map((_, i) => (i * f.hop) / tempo.period));
  // A published tempo that says the same to a few thousandths was hardly found by chance.
  const confirmed = confidence > 0 && agrees(60 / clock.period, bpmHint, 0.003);
  let steady = clock.share >= 0.75 && clock.wander < 0.012;
  if (steady && clock.usual > 0.0025 && clock.sharpness > 0.4) {
    // Played by hand, if steadily.
    clock = settle(env, f.hop, clock.at, true);
  } else if (steady) {
    clock = refine(f, clock);
  } else {
    const free = settle(env, f.hop, countAlong(env, f.hop, tempo.period), true);
    // Beats that may go where they like always fit a little better. Only when they fit much better does the tempo really move.
    if (free.sharpness > clock.sharpness + 0.2) clock = free;
    else steady = confirmed;
    confidence *= 0.5;
  }
  if (confirmed) confidence = 1 - (1 - confidence) * 0.2;

  let beats = beatTimes(clock, startOfBeat(f, clock), f.hop, f.duration);
  let bpm = steady ? 60 / clock.period : usualBpm(beats, clock.period);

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
    const kicks = highest(f.lowFlux, Array.from(beats, (t) => t / f.hop - LATE), 1, 2.7);
    for (let i = 0; i < beats.length; i++) strength[i & 1] += kicks[i];
    const start = strength[1] > strength[0] * 1.15 ? 1 : 0;
    beats = beats.filter((_, i) => i >= start && (i - start) % 2 === 0);
    bpm /= 2;
  }
  return { bpm, beats, steady, confidence };
}

/** An even count for a piece too short to have a beat of its own. */
function nothingToHear(duration: number, bpm: number): BeatGrid {
  const beats = Float32Array.from({ length: Math.floor((duration * bpm) / 60) + 1 }, (_, i) => (i * 60) / bpm);
  return { bpm, beats, steady: false, confidence: 0 };
}

/** Kick-weighted onset strength with the slow-moving level removed. */
export function onsetEnvelope(f: FrameFeatures): Float32Array {
  const n = f.flux.length;
  const meanFlux = mean(f.flux) || 1;
  const meanLow = mean(f.lowFlux) || 1;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = f.flux[i] / meanFlux + f.lowFlux[i] / meanLow;
  // Less the local average, so sustained loud passages do not read as onsets.
  const out = aboveAverage(raw, f.hop);
  for (let i = 0; i < n; i++) if (out[i] < 0) out[i] = 0;
  return out;
}

function mean(x: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i];
  return s / Math.max(1, x.length);
}

/** Each value less the average of the 0.7 seconds around it. */
function aboveAverage(x: Float32Array, hop: number): Float32Array {
  const n = x.length;
  const half = Math.max(1, Math.round(0.35 / hop));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + x[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    out[i] = x[i] - (prefix[hi] - prefix[lo]) / (hi - lo);
  }
  return out;
}

/** How loud a band is, on a scale on which passages without drums still show how they swell with the beat. */
function swell(band: Float32Array, hop: number): Float32Array {
  let top = 1e-9;
  for (let i = 0; i < band.length; i++) if (band[i] > top) top = band[i];
  const out = new Float32Array(band.length);
  for (let i = 0; i < band.length; i++) out[i] = Math.log(band[i] + 0.02 * top);
  return aboveAverage(out, hop);
}

/** How much more a tempo counts for that has been published for the song: enough to settle a doubt, not to outvote the music. */
const HINT_WEIGHT = 1.75;

/** Whether two tempos are the same, or one is double the other. */
function agrees(bpm: number, other: number, within: number): boolean {
  return other > 0 && [0.5, 1, 2].some((m) => Math.abs(bpm / (other * m) - 1) < within);
}

const SPECTRUM = 4096;
/** Seconds: eight beats of the slowest tempo. */
const LONGEST_LAG = 8.3;

/**
 * The tempo. At the true one the music repeats after one, two, four and eight beats, and it pulses with the
 * beat itself. Counted four thirds or two thirds as fast it can repeat just as well, but it falls into threes then,
 * with nothing on the beat. Both are looked for in the attacks and, for passages without drums, in how the bands swell.
 */
function estimateTempo(f: FrameFeatures, env: Float32Array, bpmHint: number): { period: number; confidence: number } {
  const { hop } = f;
  const n = env.length;
  const maxLag = Math.max(1, Math.min(n - 2, Math.ceil(LONGEST_LAG / hop)));
  // Songs are taken half a minute at a time, so that a drifting tempo does not blur them.
  const stretch = Math.min(n, SPECTRUM - maxLag - 1, Math.ceil(35 / hop));
  const parts = Math.max(1, Math.round(n / stretch));
  const fft = new FFT(SPECTRUM);
  const flat = new Float32Array(SPECTRUM).fill(1);
  const piece = new Float32Array(stretch);
  const mag = new Float32Array(SPECTRUM / 2 + 1);
  const pulse = new Float32Array(SPECTRUM / 2 + 1);
  const power = new Float32Array(SPECTRUM);
  for (const [signal, share] of [
    [env, 1],
    [swell(f.low, hop), 0.2],
    [swell(f.mid, hop), 0.2],
    [swell(f.high, hop), 0.2],
  ] as const) {
    for (let p = 0; p < parts; p++) {
      const from = parts > 1 ? Math.round(((n - stretch) * p) / (parts - 1)) : 0;
      let avg = 0;
      for (let i = 0; i < stretch; i++) avg += signal[from + i];
      avg /= stretch;
      let size = 0;
      for (let i = 0; i < stretch; i++) {
        piece[i] = signal[from + i] - avg;
        size += piece[i] * piece[i];
      }
      if (!(size > 1e-12)) continue;
      fft.magnitudes(piece, 0, flat, mag);
      const weight = share / parts;
      const even = weight / Math.sqrt(size * stretch);
      for (let k = 0; k < mag.length; k++) {
        pulse[k] += mag[k] * even;
        power[k] += (mag[k] * mag[k] * weight) / size;
      }
    }
  }
  // The spectrum of a power spectrum is how well the signal matches itself some time later.
  for (let k = 1; k < SPECTRUM / 2; k++) power[SPECTRUM - k] = power[k];
  fft.magnitudes(power, 0, flat, mag);
  const repeat = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) repeat[lag] = ((fft.re[lag] / SPECTRUM) * stretch) / Math.max(1, stretch - lag);

  const between = (values: Float32Array, x: number): number => {
    const i = Math.floor(x);
    return i + 1 < values.length ? values[i] + (values[i + 1] - values[i]) * (x - i) : 0;
  };
  const steps = (MAX_BPM - MIN_BPM) * 2 + 1;
  const bpmAt = (i: number) => MIN_BPM + i / 2;
  /** How strong the pulse is with one, two, three and four strokes to the beat. */
  const strokes = [1, 2, 3, 4].map((k) => {
    const out = new Float32Array(steps);
    for (let i = 0; i < steps; i++) {
      const x = ((k * bpmAt(i)) / 60) * hop * SPECTRUM;
      out[i] = Math.max(between(pulse, x * 0.9975), between(pulse, x), between(pulse, x * 1.0025));
    }
    return out;
  });
  const floor = mean(strokes.map((s) => s.slice().sort()[steps >> 1]));

  const score = new Float32Array(steps);
  let best = 0;
  for (let i = 0; i < steps; i++) {
    const bpm = bpmAt(i);
    let repeats = 0;
    let counted = 0;
    for (const beats of [1, 2, 4, 8]) {
      const lag = (beats * 60) / (bpm * hop);
      if (lag * 1.02 > maxLag) continue;
      const slack = beats < 8 ? 0.0075 : 0.004;
      let v = -1;
      for (let s = -2; s <= 2; s++) v = Math.max(v, between(repeat, lag * (1 + s * slack)));
      repeats += v;
      counted++;
    }
    if (!counted) continue;
    const [one, two, three, four] = strokes.map((s) => Math.max(0, s[i] - floor));
    const threes = three / (one + two + four + 0.02) / 2.2;
    // Which octave to count in cannot be settled from the music alone; lean towards dance tempos.
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 125) / 0.55) ** 2);
    const hint = agrees(bpm, bpmHint, 0.025) ? HINT_WEIGHT : 1;
    score[i] = (Math.max(0, (4 * repeats) / counted + strokes[0][i] + strokes[1][i] + strokes[3][i] / 2) * prior * hint) / (1 + threes * threes);
    if (score[i] > score[best]) best = i;
  }
  if (!score[best]) return { period: 60 / (bpmHint || 120), confidence: 0 };
  // Then finer, by everything from one beat to sixteen that it repeats after.
  const rough = 60 / (bpmAt(best) * hop);
  let exact = rough;
  let most = -Infinity;
  for (let d = -0.012; d < 0.0122; d += 0.0004) {
    const lag = rough * (1 + d);
    let v = 0;
    for (let beats = 1; beats <= 16 && beats * rough * 1.013 < maxLag; beats++) v += between(repeat, beats * lag);
    if (v > most) {
      most = v;
      exact = lag;
    }
  }
  // How far ahead of every other tempo it is says how sure it is.
  let second = 1e-6;
  for (let i = 0; i < steps; i++) if (score[i] > second && !agrees(bpmAt(i), bpmAt(best), 0.04)) second = score[i];
  return { period: exact * hop, confidence: Math.min(1, Math.max(0, score[best] / second - 1)) * Math.min(1, score[best]) };
}

/** Where in the music each frame is, counted in beats, and how well that fits. */
interface Clock {
  at: Float64Array;
  /** Seconds per beat, on average. */
  period: number;
  /** Share of the music within 12 ms of it, 0–1. */
  share: number;
  /** How far stretches of eight beats stray from it, in seconds: on average, and the one in the middle of the list. */
  wander: number;
  usual: number;
  /** How far the attacks of the average beat stand out. */
  sharpness: number;
}

/** Steps in which the average beat is kept. */
const BINS = 96;

/** Lay `x` between two frames over itself, beat by beat: the sum at every step of the beat, and how many frames went into it. */
function fold(x: ArrayLike<number>, at: Float64Array, from: number, to: number, sum: Float64Array, count: Float64Array): void {
  const bins = sum.length;
  sum.fill(0);
  count.fill(0);
  for (let i = from; i < to; i++) {
    const p = (at[i] - Math.floor(at[i])) * bins;
    const b = Math.min(bins - 1, Math.floor(p));
    const c = b + 1 === bins ? 0 : b + 1;
    const w = p - b;
    sum[b] += x[i] * (1 - w);
    sum[c] += x[i] * w;
    count[b] += 1 - w;
    count[c] += w;
  }
}

/**
 * The average beat between two frames, evened out over about the length of a frame. A beat can be a whole number of
 * frames long, and then they always fall in the same few places; nothing may depend on which places those are.
 */
function averageBeat(x: ArrayLike<number>, at: Float64Array, from: number, to: number, bins = BINS): Float64Array {
  const sum = new Float64Array(bins);
  const count = new Float64Array(bins);
  fold(x, at, from, to, sum, count);
  const width = (0.7 * bins * (at[to - 1] - at[from])) / Math.max(1, to - 1 - from);
  const reach = Math.min(bins >> 1, Math.ceil(3 * width));
  const share = Array.from({ length: reach + 1 }, (_, j) => Math.exp(-0.5 * (j / width) ** 2));
  return sum.map((_, b) => {
    let s = 0;
    let c = 1e-9;
    for (let j = -reach; j <= reach; j++) {
      const k = (b + j + bins) % bins;
      s += share[Math.abs(j)] * sum[k];
      c += share[Math.abs(j)] * count[k];
    }
    return s / c;
  });
}

/** A stretch of the music: its middle frame, how many beats it is late, and how much there was to tell that by. */
interface Stretch {
  x: number;
  late: number;
  weight: number;
}

/**
 * Settle a count of beats on the music: each stretch of eight beats is laid over the average beat, and the count
 * moved by what they are early or late. That sharpens the average, so it is done a few times over.
 * One straight line through all the stretches keeps the beats even; bent, the count follows each of them.
 */
function settle(env: Float32Array, hop: number, start: Float64Array, bend = false, reach = 0.045, bins = BINS, rounds = 4): Clock {
  const n = env.length;
  const at = start.slice();
  const part = new Float64Array(bins);
  const count = new Float64Array(bins);
  let stretches: Stretch[] = [];
  let period = 0;
  const round = (from: number, to: number, reach: number) => {
    const whole = averageBeat(env, at, from, to, bins);
    const m = mean(whole);
    for (let b = 0; b < bins; b++) whole[b] -= m;
    period = ((to - 1 - from) * hop) / (at[to - 1] - at[from] || 1);
    const far = Math.min((bins >> 1) - 2, Math.max(2, Math.round((reach / period) * bins)));
    const length = Math.round(Math.min((to - from) / 3, (8 * period) / hop));
    const parts = Math.max(1, Math.round((2 * (to - from - length)) / length) + 1);
    stretches = [];
    for (let p = 0; p < parts; p++) {
      const first = from + (parts > 1 ? Math.round(((to - from - length) * p) / (parts - 1)) : 0);
      fold(env, at, first, first + length, part, count);
      const match = (s: number): number => {
        let v = 0;
        for (let b = 0; b < bins; b++) v += whole[b] * part[(b + s + bins) % bins];
        return v;
      };
      let late = -far;
      let most = -Infinity;
      for (let s = -far; s <= far; s++) {
        const v = match(s);
        if (v > most) {
          most = v;
          late = s;
        }
      }
      stretches.push({ x: first + length / 2, late: (late + peakBetween(match(late - 1), most, match(late + 1))) / bins, weight: Math.max(0, most) });
    }
    const line = straightLine(stretches, period);
    for (let i = 0; i < n; i++) at[i] -= line.offset + line.slope * i;
    for (const s of stretches) s.late -= line.offset + line.slope * s.x;
    if (bend) bendTo(at, stretches);
  };
  // The middle of a long song first, so that its ends are not beats away from the start.
  const span = Math.round(40 / hop);
  if (n > 1.5 * span) for (let i = 0; i < 3; i++) round((n - span) >> 1, (n + span) >> 1, 1.5 * reach);
  for (let i = 0; i < rounds; i++) round(0, n, i ? reach : 1.5 * reach);

  period = ((n - 1) * hop) / (at[n - 1] - at[0] || 1);
  const whole = averageBeat(env, at, 0, n, bins);
  const m = mean(whole);
  let spread = 0;
  for (let b = 0; b < bins; b++) spread += (whole[b] - m) ** 2;
  let total = 1e-9;
  let near = 0;
  let squares = 0;
  const off = stretches.map((s) => Math.abs(s.late) * period);
  stretches.forEach((s, i) => {
    total += s.weight;
    if (off[i] < 0.012) near += s.weight;
    squares += s.weight * Math.min(0.03, off[i]) ** 2;
  });
  return { at, period, share: near / total, wander: Math.sqrt(squares / total), usual: off.sort((a, b) => a - b)[off.length >> 1], sharpness: Math.sqrt(spread / bins) };
}

/**
 * The same count to a fraction of a millisecond, from the finer steps in which the loudness is known. They would lead a
 * first search astray, since the waves of a bass drum rise and fall as steeply as its click, but once the beat
 * is known they are the same in every beat.
 */
function refine(f: FrameFeatures, clock: Clock): Clock {
  const { at } = clock;
  const perFrame = (at[at.length - 1] - at[0]) / (at.length - 1);
  const ratio = f.fineHop / f.hop;
  const start = new Float64Array(f.fine.length).map((_, i) => at[0] + i * ratio * perFrame);
  const close = settle(f.fine, f.fineHop, start, false, 0.01, 256, 3);
  if (close.wander > 0.003) return clock;
  const slope = (close.at[start.length - 1] - close.at[0]) / (start.length - 1) / ratio;
  return { ...clock, at: at.map((_, i) => close.at[0] + i * slope), period: close.period };
}

/** Where between three neighbouring values the peak lies, −1 to 1. */
function peakBetween(before: number, top: number, after: number): number {
  const bow = before - 2 * top + after;
  return bow < 0 ? Math.max(-1, Math.min(1, (before - after) / (2 * bow))) : 0;
}

/** The line through the stretches on which most of them agree; the others count for little. */
function straightLine(stretches: Stretch[], period: number): { offset: number; slope: number } {
  let offset = 0;
  let slope = 0;
  for (let pass = 0; pass < 6; pass++) {
    let w = 0;
    let wx = 0;
    let wy = 0;
    let wxx = 0;
    let wxy = 0;
    for (const s of stretches) {
      const off = pass ? ((s.late - offset - slope * s.x) * period) / 0.008 : 0;
      const k = s.weight / (1 + off * off);
      w += k;
      wx += k * s.x;
      wy += k * s.late;
      wxx += k * s.x * s.x;
      wxy += k * s.x * s.late;
    }
    const det = w * wxx - wx * wx;
    slope = stretches.length > 2 && det > 1e-9 ? (w * wxy - wx * wy) / det : 0;
    offset = w > 0 ? (wy - slope * wx) / w : 0;
  }
  return { offset, slope };
}

/** Move a count by how late its stretches are, each evened out with its neighbours. */
function bendTo(at: Float64Array, stretches: Stretch[]): void {
  const last = stretches.length - 1;
  if (last < 2) return;
  const even = stretches.map((_, j) => {
    let sum = 0;
    let w = 1e-9;
    for (let k = Math.max(0, j - 1); k <= Math.min(last, j + 1); k++) {
      const share = stretches[k].weight * (k === j ? 2 : 1);
      sum += share * stretches[k].late;
      w += share;
    }
    return sum / w;
  });
  stretches.forEach((s, j) => (s.late -= even[j]));
  for (let i = 0, j = 0; i < at.length; i++) {
    while (j < last - 1 && i > stretches[j + 1].x) j++;
    const t = Math.min(1, Math.max(0, (i - stretches[j].x) / (stretches[j + 1].x - stretches[j].x || 1)));
    at[i] -= even[j] + (even[j + 1] - even[j]) * t;
  }
}

/** A count that goes along with the music where its tempo moves. */
function countAlong(env: Float32Array, hop: number, period: number): Float64Array {
  const at = new Float64Array(env.length);
  const found = dynamicBeats(env, hop, period);
  // The frames are coarse, so every beat is evened out over the two before and after it.
  const beats = found.map((_, j) => {
    const r = Math.min(2, j, found.length - 1 - j);
    let s = 0;
    for (let k = j - r; k <= j + r; k++) s += found[k];
    return s / (2 * r + 1);
  });
  if (beats.length < 2) beats.splice(0, beats.length, 0, period / hop);
  for (let i = 0, j = 0; i < at.length; i++) {
    while (j < beats.length - 2 && i >= beats[j + 1]) j++;
    at[i] = j + (i - beats[j]) / Math.max(1, beats[j + 1] - beats[j]);
  }
  return at;
}

/** Ellis-style dynamic programming: beats that land on onsets while keeping an even spacing. In frames. */
function dynamicBeats(env: Float32Array, hop: number, period: number): number[] {
  const n = env.length;
  const lag = period / hop;
  const tightness = 100;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const from = Math.round(2 * lag);
  const to = Math.round(lag / 2);
  const scale = mean(env) || 1;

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
  return frames.reverse();
}

/** A spectral frame hears what is about the middle of its window, two frames after its start. */
const LATE = 2;
/** Seconds by which the click of a drum follows the moment the frames point at. */
const CLICK = 0.0015;

/** Where every beat of a count reaches position `c`, in frames. */
function framesAt(at: Float64Array, c: number): number[] {
  const out: number[] = [];
  let next = Math.ceil(at[0] - c) + c;
  for (let i = 1; i < at.length; i++) {
    for (; next <= at[i]; next++) out.push(i - 1 + (next - at[i - 1]) / (at[i] - at[i - 1] || 1));
  }
  return out;
}

/** The highest value of `x` around each of a list of frames. */
function highest(x: Float32Array, frames: number[], before: number, after: number): Float32Array {
  const out = new Float32Array(frames.length);
  for (let k = 0; k < frames.length; k++) {
    const lo = Math.max(0, Math.round(frames[k] - before));
    const hi = Math.min(x.length - 1, Math.round(frames[k] + after));
    for (let i = lo; i <= hi; i++) if (x[i] > out[k]) out[k] = x[i];
  }
  return out;
}

/** How strong the hits are over all beats, one that comes on every beat counting for more than one that comes now and then. */
function strengthOf(hits: Float32Array): number {
  let s = 0;
  for (let k = 0; k < hits.length; k++) s += Math.sqrt(hits[k]);
  return (s / Math.max(1, hits.length)) ** 2;
}

/** How much every other hit differs, 0–1. */
function turns(hits: Float32Array): number {
  let sum = 0;
  let total = 1e-9;
  // Sixteen bars at a time, in case the song leaves out a beat somewhere.
  for (let from = 0; from < hits.length; from += 64) {
    let odd = 0;
    let all = 0;
    const to = Math.min(hits.length, from + 64);
    for (let k = from; k < to; k++) {
      all += hits[k];
      odd += k & 1 ? hits[k] : -hits[k];
    }
    sum += Math.abs(odd);
    total += all;
  }
  return Math.min(1, (2 * sum) / total);
}

/** The low end after each of a list of frames: how loud it is 50 ms on, and how much of that is left another 100 ms on. */
function lowEndAfter(low: Float32Array, frames: number[]): { loud: number; left: number } {
  let soon = 0;
  let later = 0;
  for (const frame of frames) {
    const i = Math.round(frame);
    for (let k = i + 13; k < Math.min(low.length, i + 17); k++) {
      soon += low[k - 10];
      later += low[k];
    }
  }
  return { loud: soon / (4 * frames.length || 1), left: later / (soon + 1e-9) };
}

/**
 * Where in the count the beat begins, 0–1 of a beat.
 *
 * A bass drum gets loud suddenly, on every beat, and dies away at once, where a bass note between the beats stays.
 * The attack above it weighs less, because hats can be far sharper than the drums. And beats take turns, with a
 * snare or clap on every other one, while what falls between them is mostly the same each time.
 */
function startOfBeat(f: FrameFeatures, clock: Clock): number {
  const n = f.flux.length;
  const { at, period } = clock;
  const meanLevel = mean(f.low) || 1;
  const meanLow = mean(f.lowFlux) || 1;
  const meanAbove = mean(f.flux) - mean(f.lowFlux) || 1;
  const above = new Float32Array(n);
  const low = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    above[i] = (f.flux[i] - f.lowFlux[i]) / meanAbove;
    low[i] = f.lowFlux[i] / meanLow;
  }
  const wrap = (b: number) => (b + 2 * BINS) % BINS;
  const attack = averageBeat(above, at, 0, n);
  const rise = averageBeat(low, at, 0, n);

  const steps = (seconds: number) => Math.round((seconds / period) * BINS);
  const apart = Math.max(1, steps(0.03));
  const both = attack.map((v, b) => v + rise[b]);
  let best = 0;
  let bestScore = -Infinity;
  for (let b = 0; b < BINS; b++) {
    let peak = true;
    for (let j = 1; j <= apart && peak; j++) peak = both[wrap(b + j)] <= both[b] && both[wrap(b - j)] < both[b];
    if (!peak) continue;
    const frames = framesAt(at, b / BINS);
    const hits = highest(above, frames, 1, 1);
    // The low end of a drum follows its click by up to thirty milliseconds.
    const lows = highest(low, frames, 1, 2.7);
    const after = lowEndAfter(f.low, frames);
    const score =
      Math.log(0.05 + strengthOf(lows)) +
      0.4 * Math.log(0.05 + strengthOf(hits)) +
      0.4 * turns(hits) +
      0.3 * turns(lows) +
      0.1 * Math.log(0.1 + after.loud / meanLevel) -
      Math.log(0.4 + after.left);
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }

  // Then the click itself, to a fraction of a step: the strongest attack just before the low end is at its steepest.
  // That can be 36 ms before, in a deep drum. What comes earlier still is a hat of its own.
  const strongest = (x: Float64Array, from: number, to: number): number => {
    let top = NaN;
    for (let b = from; b <= to; b++) {
      const v = x[wrap(b)];
      if (v >= x[wrap(b - 1)] && v > x[wrap(b + 1)] && !(v <= x[wrap(top)])) top = b;
    }
    return top;
  };
  const drum = strongest(rise, best - steps(0.03), best + steps(0.032));
  const clear = rise[wrap(drum)] > 1.5;
  const click = clear ? strongest(attack, drum - steps(0.036), drum + steps(0.006)) : strongest(attack, best - steps(0.015), best + steps(0.015));
  // A drum without a click begins where its low end does.
  if (Number.isNaN(click)) return (clear ? drum - (0.005 / period) * BINS : best) / BINS;
  return (click + peakBetween(attack[wrap(click - 1)], attack[wrap(click)], attack[wrap(click + 1)])) / BINS;
}

/** The beats of a count in seconds, from the start of the music to its end. */
function beatTimes(clock: Clock, start: number, hop: number, duration: number): Float32Array {
  const times = framesAt(clock.at, start).map((x) => (x + LATE) * hop + CLICK);
  if (!times.length) times.push(start * clock.period);
  const first = times.length > 1 ? times[1] - times[0] : clock.period;
  const last = times.length > 1 ? times[times.length - 1] - times[times.length - 2] : clock.period;
  while (times[0] >= first) times.unshift(times[0] - first);
  while (times[times.length - 1] + last <= duration) times.push(times[times.length - 1] + last);
  return Float32Array.from(times);
}

function usualBpm(beats: Float32Array, period: number): number {
  const gaps = Array.from(beats.subarray(1), (t, i) => t - beats[i]).sort((a, b) => a - b);
  return 60 / (gaps[gaps.length >> 1] || period);
}
