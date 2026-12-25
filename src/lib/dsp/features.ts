import type { FrameFeatures, WaveformData } from '../types';
import { FFT, decimate, hann } from './fft';

const TARGET_RATE = 22050;
const FRAME = 1024;
const HOP = 256;
const CHROMA_FRAME = 4096;
const CHROMA_HOP = 1024;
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

/** Pitch-class energy over time, tuned to whatever the track's reference pitch turns out to be. */
function extractChroma(
  x: Float32Array,
  sr: number,
  onProgress?: (fraction: number) => void,
): { chroma: Float32Array; chromaHop: number } {
  const y = decimate(x, 2);
  const sr2 = sr / 2;
  const nFrames = Math.max(1, Math.floor((y.length - CHROMA_FRAME) / CHROMA_HOP) + 1);
  const fft = new FFT(CHROMA_FRAME);
  const win = hann(CHROMA_FRAME);
  const bins = CHROMA_FRAME / 2 + 1;
  const mag = new Float32Array(bins);
  const binHz = sr2 / CHROMA_FRAME;
  const kStart = Math.max(2, Math.ceil(62 / binHz));
  const kEnd = Math.min(bins - 2, Math.floor(2100 / binHz));

  // Three sub-bins per semitone, so a track tuned a little sharp or flat still folds cleanly.
  const fine = new Float32Array(nFrames * 36);
  for (let t = 0; t < nFrames; t++) {
    fft.magnitudes(y, t * CHROMA_HOP, win, mag);
    let frameMax = 0;
    for (let k = kStart; k <= kEnd; k++) if (mag[k] > frameMax) frameMax = mag[k];
    const floor = frameMax * 0.02;
    const base = t * 36;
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
      const slot = ((Math.round(pitch * 3) % 36) + 36) % 36;
      // Compress, and lean on the lower partials: upper harmonics land on other pitch classes.
      const weight = Math.sqrt(m) * (freq > 1000 ? 1000 / freq : 1);
      fine[base + slot] += weight;
    }
    if (onProgress && (t & 255) === 0) onProgress(t / nFrames);
  }

  // Pick the sub-bin alignment that holds the most energy: that is the tuning.
  const totals = [0, 0, 0];
  for (let i = 0; i < fine.length; i++) totals[i % 3] += fine[i];
  let centre = 0;
  if (totals[1] > totals[centre]) centre = 1;
  if (totals[2] > totals[centre]) centre = 2;

  const chroma = new Float32Array(nFrames * 12);
  for (let t = 0; t < nFrames; t++) {
    const base = t * 36;
    for (let pc = 0; pc < 12; pc++) {
      const c = pc * 3 + centre;
      const here = fine[base + (c % 36)];
      const below = fine[base + ((c + 35) % 36)];
      const above = fine[base + ((c + 1) % 36)];
      chroma[t * 12 + (centre === 2 ? (pc + 1) % 12 : pc)] = here + 0.5 * (below + above);
    }
  }
  return { chroma, chromaHop: CHROMA_HOP / sr2 };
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
