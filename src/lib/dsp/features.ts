import type { FrameFeatures, WaveformData } from '../types';
import { FFT, decimate, hann } from './fft';

const TARGET_RATE = 22050;
const FRAME = 1024;
const HOP = 256;
const CHROMA_FRAME = 2048;
const CHROMA_HOP = 2048;
/** How much the notes below 200 Hz, up to 1200 Hz and above that have to say. */
const CHROMA_SHARES = [0.5, 1, 0.5];
const FINE_HOP = 32;

/**
 * The expensive pass: one sweep of short FFTs for rhythm and band energies,
 * one sweep of long FFTs for pitch content.
 */
export function extractFeatures(
  mono: Float32Array,
  sampleRate: number,
  onProgress?: (fraction: number) => void,
): FrameFeatures {
  const duration = mono.length / sampleRate;
  const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const x = decimate(mono, factor);
  const sr = sampleRate / factor;

  // Level reference, so the log compression below behaves the same for quiet and loud masters.
  let peak = 1e-9;
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i]);
    if (v > peak) peak = v;
  }
  const gain = 1 / peak;

  const nFrames = Math.max(1, Math.floor((x.length - FRAME) / HOP) + 1);
  const flux = new Float32Array(nFrames);
  const lowFlux = new Float32Array(nFrames);
  const low = new Float32Array(nFrames);
  const mid = new Float32Array(nFrames);
  const high = new Float32Array(nFrames);
  const tonal = new Float32Array(nFrames);

  const fft = new FFT(FRAME);
  const win = hann(FRAME);
  const bins = FRAME / 2 + 1;
  const mag = new Float32Array(bins);
  const logMag = new Float32Array(bins);
  const prev = new Float32Array(bins);
  const binHz = sr / FRAME;
  const kLowFluxTop = Math.max(2, Math.round(150 / binHz));
  const kLowStart = Math.max(1, Math.round(30 / binHz));
  const kLowEnd = Math.round(200 / binHz);
  const kMidEnd = Math.round(2500 / binHz);
  const kTonalStart = Math.round(300 / binHz);
  const kTonalEnd = Math.min(bins - 1, Math.round(3000 / binHz));
  const scale = (gain * 2) / FRAME;
  const frameEnergy = new Float32Array(nFrames);

  for (let t = 0; t < nFrames; t++) {
    fft.magnitudes(x, t * HOP, win, mag);
    let f = 0;
    let lf = 0;
    let eLow = 0;
    let eMid = 0;
    let eHigh = 0;
    for (let k = 1; k < bins; k++) {
      const m = mag[k] * scale;
      const l = Math.log1p(200 * m);
      const d = l - prev[k];
      if (d > 0) {
        f += d;
        if (k <= kLowFluxTop) lf += d;
      }
      prev[k] = l;
      logMag[k] = l;
      const p = m * m;
      if (k >= kLowStart && k < kLowEnd) eLow += p;
      else if (k >= kLowEnd && k < kMidEnd) eMid += p;
      else if (k >= kMidEnd) eHigh += p;
    }
    // Spectral flatness of the vocal band: near 0 for pitched sound, ~0.5 for noise and drums.
    let sumLog = 0;
    let sumPow = 0;
    for (let k = kTonalStart; k < kTonalEnd; k++) {
      const p = mag[k] * mag[k] * scale * scale + 1e-12;
      sumLog += Math.log(p);
      sumPow += p;
    }
    const count = kTonalEnd - kTonalStart;
    const flatness = Math.exp(sumLog / count) / (sumPow / count);
    const tonalness = Math.min(1, Math.max(0, 1 - 2.2 * flatness));

    flux[t] = t === 0 ? 0 : f;
    lowFlux[t] = t === 0 ? 0 : lf;
    low[t] = Math.sqrt(eLow);
    mid[t] = Math.sqrt(eMid);
    high[t] = Math.sqrt(eHigh);
    tonal[t] = Math.sqrt(sumPow) * tonalness;
    frameEnergy[t] = (eLow + eMid + eHigh) / (gain * gain);
    if (onProgress && (t & 1023) === 0) onProgress(0.7 * (t / nFrames));
  }

  // Loudness of the loud half of the track, in dBFS.
  const sorted = Float32Array.from(frameEnergy).sort();
  let acc = 0;
  let cnt = 0;
  for (let i = sorted.length >> 1; i < sorted.length; i++) {
    acc += sorted[i];
    cnt++;
  }
  // Hann-windowed spectral energy → approximate RMS (window power gain 0.375, one-sided spectrum).
  const loudnessDb = 10 * Math.log10((acc / Math.max(1, cnt)) / (2 * 0.375) + 1e-12);

  const { chroma, chromaHop } = extractChroma(x, sr, (p) => onProgress?.(0.7 + 0.25 * p));

  // Attack envelope at ~1.5 ms resolution, for pinning beats to transients.
  const nFine = Math.floor(x.length / FINE_HOP);
  const level = new Float32Array(nFine);
  for (let i = 0; i < nFine; i++) {
    let s = 0;
    const base = i * FINE_HOP;
    for (let j = 0; j < FINE_HOP; j++) {
      const v = x[base + j];
      s += v * v;
    }
    level[i] = Math.sqrt(s / FINE_HOP) * gain;
  }
  const fine = new Float32Array(nFine);
  for (let i = 3; i < nFine; i++) {
    const d = (level[i] + level[i - 1]) * 0.5 - (level[i - 2] + level[i - 3]) * 0.5;
    fine[i] = d > 0 ? d : 0;
  }
  onProgress?.(1);

  return {
    duration,
    hop: HOP / sr,
    flux,
    lowFlux,
    low,
    mid,
    high,
    tonal,
    chromaHop,
    chroma,
    fineHop: FINE_HOP / sr,
    fine,
    loudnessDb,
  };
}

/**
 * How strongly each pitch class sounds over time, tuned to whatever the track's
 * reference pitch turns out to be.
 *
 * The windows are short on purpose: between two drum hits the notes are heard by
 * themselves, where a longer window would mix every one of them with a kick. Bass,
 * middle and treble each get a fixed share, however loud the mix has them, because a
 * key is decided by which notes there are and not by the loudest of them.
 */
function extractChroma(
  x: Float32Array,
  sr: number,
  onProgress?: (fraction: number) => void,
): { chroma: Float32Array; chromaHop: number } {
  const nFrames = Math.max(1, Math.floor((x.length - CHROMA_FRAME) / CHROMA_HOP) + 1);
  const fft = new FFT(CHROMA_FRAME);
  const win = hann(CHROMA_FRAME);
  const bins = CHROMA_FRAME / 2 + 1;
  const mag = new Float32Array(bins);
  const binHz = sr / CHROMA_FRAME;
  // Below 48 Hz a window this short cannot tell one note from the next, and most of what is there is kick.
  const kStart = Math.max(2, Math.ceil(48 / binHz));
  const kEnd = Math.min(bins - 2, Math.floor(5000 / binHz));
  const registers = CHROMA_SHARES.length;

  // Five slots per semitone, so a track tuned a little sharp or flat still folds cleanly.
  const slots = 60;
  const fine = new Float32Array(nFrames * registers * slots);
  // Where the notes lie between two semitones, added up as directions on a circle.
  let tuneX = 0;
  let tuneY = 0;
  for (let t = 0; t < nFrames; t++) {
    fft.magnitudes(x, t * CHROMA_HOP, win, mag);
    let frameMax = 0;
    for (let k = kStart; k <= kEnd; k++) if (mag[k] > frameMax) frameMax = mag[k];
    const floor = frameMax * 0.005;
    for (let k = kStart; k <= kEnd; k++) {
      const m = mag[k];
      if (m <= floor || m <= mag[k - 1] || m < mag[k + 1]) continue;
      // Parabolic interpolation around the spectral peak.
      const a = mag[k - 1];
      const c = mag[k + 1];
      const denom = a - 2 * m + c;
      const shift = denom === 0 ? 0 : (0.5 * (a - c)) / denom;
      const freq = (k + shift) * binHz;
      const pitch = 69 + 12 * Math.log2(freq / 440);
      const register = freq < 200 ? 0 : freq < 1200 ? 1 : 2;
      const slot = ((Math.round(pitch * 5) % slots) + slots) % slots;
      const weight = Math.sqrt(m);
      fine[(t * registers + register) * slots + slot] += weight;
      tuneX += weight * Math.cos(2 * Math.PI * pitch);
      tuneY += weight * Math.sin(2 * Math.PI * pitch);
    }
    if (onProgress && (t & 255) === 0) onProgress(t / nFrames);
  }

  // Each slot counts for the nearest semitone of the tuning found, the more the closer it is.
  const tuning = Math.atan2(tuneY, tuneX) / (2 * Math.PI);
  const pitchClass = new Uint8Array(slots);
  const nearness = new Float32Array(slots);
  for (let s = 0; s < slots; s++) {
    const semitones = s / 5 - tuning;
    pitchClass[s] = (Math.round(semitones) + 12) % 12;
    nearness[s] = Math.cos(Math.PI * (semitones - Math.round(semitones)));
  }

  // A note lasts and a drum does not: a tone counts as far as the frame before or after has it too.
  const width = registers * slots;
  const around = (t: number, row: number, s: number) => {
    if (t < 0 || t >= nFrames) return 0;
    const base = t * width + row;
    return Math.max(fine[base + ((s + slots - 1) % slots)], fine[base + s], fine[base + ((s + 1) % slots)]);
  };
  const folded = new Float32Array(nFrames * registers * 12);
  const level = new Float32Array(nFrames * registers);
  const usual = CHROMA_SHARES.map(() => 0);
  for (let t = 0; t < nFrames; t++) {
    for (let r = 0; r < registers; r++) {
      const row = t * registers + r;
      for (let s = 0; s < slots; s++) {
        const v = fine[row * slots + s];
        if (v <= 0) continue;
        const held = Math.min(1, Math.max(around(t - 1, r * slots, s), around(t + 1, r * slots, s)) / v);
        const lasting = v * held * held;
        folded[row * 12 + pitchClass[s]] += lasting * nearness[s];
        level[row] += lasting;
      }
      usual[r] += level[row] / nFrames;
    }
  }

  const chroma = new Float32Array(nFrames * 12);
  for (let row = 0; row < level.length; row++) {
    if (level[row] <= 0) continue;
    const t = Math.floor(row / registers);
    const r = row % registers;
    // Half against this moment and half against the whole track, so near-silence stays small.
    const gain = CHROMA_SHARES[r] / (level[row] + usual[r]);
    for (let pc = 0; pc < 12; pc++) chroma[t * 12 + pc] += folded[row * 12 + pc] * gain;
  }
  return { chroma, chromaHop: CHROMA_HOP / sr };
}

/** Three-band overview for drawing. */
export function buildWaveform(f: FrameFeatures, columns: number): WaveformData {
  const n = Math.max(1, Math.min(columns, f.low.length));
  const lowCol = new Float32Array(n);
  const midCol = new Float32Array(n);
  const highCol = new Float32Array(n);
  const frames = f.low.length;
  let max = 1e-9;
  for (let c = 0; c < n; c++) {
    const a = Math.floor((c * frames) / n);
    const b = Math.max(a + 1, Math.floor(((c + 1) * frames) / n));
    let l = 0;
    let m = 0;
    let h = 0;
    for (let t = a; t < b && t < frames; t++) {
      if (f.low[t] > l) l = f.low[t];
      if (f.mid[t] > m) m = f.mid[t];
      if (f.high[t] > h) h = f.high[t];
    }
    lowCol[c] = l;
    midCol[c] = m;
    highCol[c] = h;
    max = Math.max(max, l, m, h);
  }
  const pack = (src: Float32Array, boost: number) => {
    const out = new Uint8Array(n);
    for (let c = 0; c < n; c++) out[c] = Math.min(255, Math.round(255 * Math.pow((src[c] / max) * boost, 0.6)));
    return out;
  };
  // Highs carry far less energy than lows; lift them so the picture shows hats and cymbals.
  return { n, low: pack(lowCol, 1), mid: pack(midCol, 1.6), high: pack(highCol, 3.2) };
}
