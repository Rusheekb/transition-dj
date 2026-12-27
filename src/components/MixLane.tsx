import { useEffect, useRef } from 'react';
import type { PlaybackPosition } from '../audio/engine';
import { formatTime } from '../lib/format';
import type { TransitionPlan } from '../lib/planner';
import { SECTION_LABEL, barCount, type TrackAnalysis, type WaveformData } from '../lib/types';
import { PALETTE_A, PALETTE_B, drawWave, prepareCanvas } from './waveDraw';

interface Props {
  a: TrackAnalysis;
  b: TrackAnalysis;
  waveA: WaveformData;
  waveB: WaveformData;
  plan: TransitionPlan;
  getPosition: () => PlaybackPosition | null;
  playing: boolean;
}

const CONTEXT_BARS = 8;
const LABEL = 22;
const ROW = 78;
const RULER = 30;
const HEIGHT = LABEL + ROW + RULER + ROW + 6;

/** Fader position (0–1) of each deck at fraction x of the overlap. */
function faders(plan: TransitionPlan, x: number, swapAt: number): { a: number; b: number } {
  if (plan.bars === 0) return { a: x < 0 ? 1 : 0, b: x < 0 ? 0 : 1 };
  if (x <= 0) return { a: 1, b: 0 };
  if (x >= 1) return { a: 0, b: 1 };
  if (plan.technique === 'fade') return { a: Math.cos((x * Math.PI) / 2), b: Math.sin((x * Math.PI) / 2) };
  return { a: x < swapAt ? 1 : 1 - (x - swapAt) / (1 - swapAt), b: Math.min(1, x / (swapAt * 0.9)) };
}

/**
 * The two tracks laid over each other the way they will sound: deck B is
 * shifted and tempo-scaled so that its bars sit under deck A's bars, with the
 * overlap, the fader moves and the bass swap drawn on top.
 */
export function MixLane({ a, b, waveA, waveB, plan, getPosition, playing }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const headRef = useRef<HTMLDivElement>(null);

  const barA = 240 / a.bpm;
  const viewStart = a.barTimes[Math.max(0, plan.aStartBar - CONTEXT_BARS)];
  const viewEnd = plan.aEnd + CONTEXT_BARS * barA;
  const span = viewEnd - viewStart;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const prepared = prepareCanvas(canvas);
      if (!prepared) return;
      const { ctx, width } = prepared;
      const x = (t: number) => ((t - viewStart) / span) * width;
      const xIn = x(plan.aStart);
      const xOut = x(plan.aEnd);
      const rowA = LABEL;
      const rulerTop = rowA + ROW;
      const rowB = rulerTop + RULER;
      const text = 'rgba(233, 231, 242, 0.92)';
      const muted = 'rgba(154, 156, 184, 0.95)';

      // Row backgrounds.
      ctx.fillStyle = 'rgba(255, 159, 67, 0.05)';
      ctx.fillRect(0, rowA, width, ROW);
      ctx.fillStyle = 'rgba(59, 201, 245, 0.05)';
      ctx.fillRect(0, rowB, width, ROW);

      // The hand-over zone: amber gives way to cyan.
      if (plan.bars > 0) {
        const zone = ctx.createLinearGradient(xIn, 0, xOut, 0);
        zone.addColorStop(0, 'rgba(255, 159, 67, 0.22)');
        zone.addColorStop(1, 'rgba(59, 201, 245, 0.22)');
        ctx.fillStyle = zone;
        ctx.fillRect(xIn, rowA, xOut - xIn, ROW + RULER + ROW);
      }

      // Bar grid from deck A, with heavier phrase lines.
      const bars = barCount(a);
      ctx.font = '11px "JetBrains Mono Variable", ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      for (let bar = Math.max(0, plan.aStartBar - CONTEXT_BARS); bar <= plan.aEndBar + CONTEXT_BARS; bar++) {
        const t = bar <= bars ? a.barTimes[bar] : a.barTimes[bars] + (bar - bars) * barA;
        const px = Math.round(x(t)) + 0.5;
        const phrase = (bar - plan.aStartBar) % 8 === 0;
        const four = (bar - plan.aStartBar) % 4 === 0;
        ctx.strokeStyle = phrase ? 'rgba(233, 231, 242, 0.28)' : four ? 'rgba(233, 231, 242, 0.12)' : 'rgba(233, 231, 242, 0.05)';
        ctx.beginPath();
        ctx.moveTo(px, rowA);
        ctx.lineTo(px, rowB + ROW);
        ctx.stroke();
        if (four && px > 4 && px < width - 28) {
          const rel = bar - plan.aStartBar;
          ctx.fillStyle = phrase ? text : muted;
          ctx.fillText(rel === 0 ? '0' : rel > 0 ? `+${rel}` : `−${-rel}`, px + 4, rulerTop + RULER / 2);
        }
      }

      // Deck A, fading where it has left the mix.
      const endA = a.barTimes[bars];
      drawWave(ctx, waveA, a.duration, viewStart, Math.min(plan.aEnd, endA), 0, x(Math.min(plan.aEnd, endA)), rowA + ROW / 2, ROW / 2 - 4, PALETTE_A);
      if (endA > plan.aEnd) {
        drawWave(ctx, waveA, a.duration, plan.aEnd, Math.min(viewEnd, endA), xOut, x(Math.min(viewEnd, endA)), rowA + ROW / 2, ROW / 2 - 4, PALETTE_A, 0.18);
      }
      // Deck B, mapped onto A's clock.
      const bEndInView = plan.bStart + (viewEnd - plan.aStart) * plan.rate;
      drawWave(ctx, waveB, b.duration, plan.bStart, bEndInView, xIn, width, rowB + ROW / 2, ROW / 2 - 4, PALETTE_B);

      // Section names at each section start in view.
      ctx.font = '600 10px "Instrument Sans Variable", system-ui, sans-serif';
      const tag = (label: string, px: number, y: number, colour: string) => {
        const w = ctx.measureText(label).width + 10;
        if (px + w > width) return;
        ctx.fillStyle = 'rgba(13, 15, 26, 0.82)';
        ctx.fillRect(px, y, w, 15);
        ctx.fillStyle = colour;
        ctx.fillText(label, px + 5, y + 8);
      };
      for (const s of a.sections) {
        const t = a.barTimes[s.startBar];
        if (t >= viewStart - 0.01 && t < Math.min(viewEnd, plan.aEnd + 0.01)) tag(SECTION_LABEL[s.kind].toUpperCase(), Math.max(0, x(t)) + 2, rowA + 3, '#ffc078');
      }
      const firstA = a.sections.find((s) => a.barTimes[s.startBar] <= viewStart && a.barTimes[s.endBar] > viewStart);
      if (firstA && a.barTimes[firstA.startBar] < viewStart - 0.01) tag(SECTION_LABEL[firstA.kind].toUpperCase(), 2, rowA + 3, '#ffc078');
      const toA = (tB: number) => plan.aStart + (tB - plan.bStart) / plan.rate;
      for (const s of b.sections) {
        const t = toA(b.barTimes[s.startBar]);
        if (t >= plan.aStart - 0.01 && t < viewEnd) tag(SECTION_LABEL[s.kind].toUpperCase(), x(t) + 2, rowB + ROW - 18, '#8fdcf9');
      }
      const firstB = b.sections.find((s) => b.barTimes[s.startBar] < plan.bStart - 0.01 && b.barTimes[s.endBar] > plan.bStart);
      if (firstB) tag(SECTION_LABEL[firstB.kind].toUpperCase(), xIn + 2, rowB + ROW - 18, '#8fdcf9');

      // Fader curves.
      const swapAt = plan.swapTime !== undefined && plan.aEnd > plan.aStart ? (plan.swapTime - plan.aStart) / (plan.aEnd - plan.aStart) : 0.5;
      const curve = (deck: 'a' | 'b', top: number, colour: string) => {
        ctx.beginPath();
        const from = deck === 'a' ? 0 : xIn;
        const to = deck === 'a' ? Math.min(width, xOut + 1) : width;
        for (let px = from; px <= to; px += 2) {
          const frac = plan.bars > 0 ? (px - xIn) / (xOut - xIn) : px < xIn ? -1 : 2;
          const g = faders(plan, frac, swapAt)[deck];
          const y = top + 4 + (1 - g) * (ROW - 8);
          if (px === from) ctx.moveTo(px, y);
          else ctx.lineTo(px, y);
        }
        ctx.strokeStyle = colour;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.stroke();
      };
      curve('a', rowA, 'rgba(255, 244, 224, 0.9)');
      curve('b', rowB, 'rgba(224, 248, 255, 0.9)');

      // Markers.
      ctx.font = '600 11px "Instrument Sans Variable", system-ui, sans-serif';
      const marker = (px: number, label: string, colour: string, align: 'left' | 'right' | 'center') => {
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(px, LABEL - 4);
        ctx.lineTo(px, rowB + ROW);
        ctx.stroke();
        const w = ctx.measureText(label).width;
        let tx = align === 'left' ? px + 5 : align === 'right' ? px - w - 5 : px - w / 2;
        tx = Math.max(2, Math.min(width - w - 2, tx));
        ctx.fillStyle = colour;
        ctx.fillText(label, tx, 9);
      };
      if (plan.bars > 0) {
        marker(xIn, `B IN · ${formatTime(plan.aStart)}`, '#3bc9f5', 'left');
        marker(xOut, `A OUT · ${formatTime(plan.aEnd)}`, '#ff9f43', 'left');
        if (plan.swapTime !== undefined) {
          const px = x(plan.swapTime);
          ctx.strokeStyle = 'rgba(233, 231, 242, 0.85)';
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px, LABEL - 4);
          ctx.lineTo(px, rowB + ROW);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = text;
          const label = 'BASS SWAP';
          ctx.fillText(label, px - ctx.measureText(label).width / 2, 9);
        }
      } else {
        marker(xIn, `${plan.technique === 'echo-out' ? 'ECHO OUT A' : 'CUT'} · DROP B · ${formatTime(plan.aStart)}`, '#e9e7f2', 'center');
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    document.fonts?.ready.then(draw).catch(() => {});
    return () => observer.disconnect();
  }, [a, b, waveA, waveB, plan, viewStart, viewEnd, span, barA]);

  useEffect(() => {
    const head = headRef.current;
    if (!head) return;
    if (!playing) {
      head.style.opacity = '0';
      return;
    }
    let raf = 0;
    const tick = () => {
      const pos = getPosition();
      const t = pos?.a ?? (pos?.b != null ? plan.aStart + (pos.b - plan.bStart) / plan.rate : null);
      if (t === null || t === undefined || t < viewStart || t > viewEnd) head.style.opacity = '0';
      else {
        head.style.opacity = '1';
        head.style.left = `${((t - viewStart) / span) * 100}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, getPosition, plan, viewStart, viewEnd, span]);

  return (
    <div className="lane">
      <div className="lane-decks" aria-hidden="true">
        <span className="lane-deck lane-deck-a" style={{ top: LABEL + ROW / 2 }}>
          A
        </span>
        <span className="lane-deck lane-deck-b" style={{ top: LABEL + ROW + RULER + ROW / 2 }}>
          B
        </span>
      </div>
      <div className="lane-canvas">
        <canvas
          ref={canvasRef}
          style={{ height: HEIGHT }}
          role="img"
          aria-label={`Deck B starts under deck A at ${formatTime(plan.aStart)} and deck A is out by ${formatTime(plan.aEnd)}.`}
        />
        <div ref={headRef} className="playhead" style={{ top: LABEL - 4, height: HEIGHT - LABEL - 2 }} />
      </div>
    </div>
  );
}
