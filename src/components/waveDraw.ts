import type { SectionKind, WaveformData } from '../lib/types';

export interface WavePalette {
  low: string;
  mid: string;
  high: string;
}

export const PALETTE_A: WavePalette = { low: '#d9480f', mid: '#ff9f43', high: '#ffe8b8' };
export const PALETTE_B: WavePalette = { low: '#1971c2', mid: '#3bc9f5', high: '#d6f6ff' };

export const SECTION_TINT: Record<SectionKind, number> = { intro: 0.22, build: 0.45, peak: 0.85, break: 0.3, outro: 0.22 };

/** Size a canvas for the device pixel ratio and return a context scaled to CSS pixels. */
export function prepareCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; width: number; height: number } | null {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

/**
 * Draw a mirrored three-band waveform for the time span [t0, t1] into the box
 * [x0, x1] × [yMid ± half]. Lows sit at the back and reach furthest; highs sit
 * on top, so a glance shows where the kick, the body and the hats are.
 */
export function drawWave(
  ctx: CanvasRenderingContext2D,
  wave: WaveformData,
  duration: number,
  t0: number,
  t1: number,
  x0: number,
  x1: number,
  yMid: number,
  half: number,
  palette: WavePalette,
  alpha = 1,
): void {
  const width = x1 - x0;
  if (width <= 0 || t1 <= t0) return;
  const step = 2;
  const perSecond = wave.n / duration;
  ctx.globalAlpha = alpha;
  for (const [band, colour, reach] of [
    [wave.low, palette.low, 1],
    [wave.mid, palette.mid, 0.82],
    [wave.high, palette.high, 0.5],
  ] as const) {
    ctx.fillStyle = colour;
    for (let x = 0; x < width; x += step) {
      const ta = t0 + ((t1 - t0) * x) / width;
      const tb = t0 + ((t1 - t0) * (x + step)) / width;
      if (tb < 0 || ta > duration) continue;
      const ca = Math.max(0, Math.floor(ta * perSecond));
      const cb = Math.min(wave.n, Math.max(ca + 1, Math.ceil(tb * perSecond)));
      let peak = 0;
      for (let c = ca; c < cb; c++) if (band[c] > peak) peak = band[c];
      const h = Math.max(0.5, (peak / 255) * half * reach);
      ctx.fillRect(x0 + x, yMid - h, step - 0.5, h * 2);
    }
  }
  ctx.globalAlpha = 1;
}
