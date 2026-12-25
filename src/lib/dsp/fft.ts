/** In-place radix-2 FFT with cached tables, tuned for many transforms of one size. */
export class FFT {
  readonly size: number;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private readonly rev: Uint32Array;
  readonly re: Float32Array;
  readonly im: Float32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.size = size;
    this.cos = new Float32Array(size / 2);
    this.sin = new Float32Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      const a = (-2 * Math.PI * i) / size;
      this.cos[i] = Math.cos(a);
      this.sin[i] = Math.sin(a);
    }
    const bits = Math.log2(size);
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
  }

  /**
   * Transform `size` real samples of `input` starting at `offset`, multiplied by `window`.
   * Writes magnitudes of bins 0…size/2 into `out`.
   */
  magnitudes(input: Float32Array, offset: number, window: Float32Array, out: Float32Array): void {
    const { size, re, im, rev, cos, sin } = this;
    const available = input.length - offset;
    for (let i = 0; i < size; i++) {
      re[rev[i]] = i < available ? input[offset + i] * window[i] : 0;
    }
    im.fill(0);
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1;
      const step = size / len;
      for (let start = 0; start < size; start += len) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = start + j;
          const b = a + half;
          const tr = re[b] * cos[k] - im[b] * sin[k];
          const ti = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    const bins = size / 2;
    for (let i = 0; i <= bins && i < out.length; i++) {
      const r = i === bins ? re[bins] : re[i];
      const m = i === bins ? im[bins] : im[i];
      out[i] = Math.sqrt(r * r + m * m);
    }
  }
}

export function hann(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  return w;
}

/** Low-pass and keep every `factor`-th sample. */
export function decimate(input: Float32Array, factor: number): Float32Array {
  if (factor <= 1) return input;
  const taps = 8 * factor + 1;
  const mid = (taps - 1) / 2;
  const cutoff = 0.45 / factor; // cycles per sample, just under the new Nyquist
  const h = new Float32Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1));
    h[i] = sinc * w;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;

  const n = Math.floor(input.length / factor);
  const out = new Float32Array(n);
  for (let o = 0; o < n; o++) {
    const centre = o * factor;
    let acc = 0;
    const lo = Math.max(0, centre - mid);
    const hi = Math.min(input.length - 1, centre + mid);
    for (let i = lo; i <= hi; i++) acc += input[i] * h[i - centre + mid];
    out[o] = acc;
  }
  return out;
}
