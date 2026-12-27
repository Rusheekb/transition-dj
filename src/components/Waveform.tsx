import { useEffect, useRef } from 'react';
import { formatTime } from '../lib/format';
import { SECTION_LABEL, type TrackAnalysis, type WaveformData } from '../lib/types';
import { PALETTE_A, PALETTE_B, SECTION_TINT, drawWave, prepareCanvas } from './waveDraw';

interface Props {
  deck: 'A' | 'B';
  wave: WaveformData;
  analysis: TrackAnalysis;
  /** Mix window on this deck's clock. */
  highlight?: { start: number; end: number };
  /** Current playback time on this deck's clock, read every frame while playing. */
  getPosition: () => number | null;
  playing: boolean;
  onSeek: (time: number) => void;
}

const WAVE_HEIGHT = 92;
const STRIP_HEIGHT = 20;

/** Whole-track overview: waveform, section strip, phrase ticks and the chosen mix window. */
export function Waveform({ deck, wave, analysis, highlight, getPosition, playing, onSeek }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const duration = analysis.duration;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const prepared = prepareCanvas(canvas);
      if (!prepared) return;
      const { ctx, width } = prepared;
      const x = (t: number) => (t / duration) * width;
      const accent = deck === 'A' ? '255, 159, 67' : '59, 201, 245';

      // Mix window behind the waveform.
      if (highlight) {
        const a = x(highlight.start);
        const b = Math.max(a + 3, x(highlight.end));
        ctx.fillStyle = `rgba(${accent}, 0.16)`;
        ctx.fillRect(a, 0, b - a, WAVE_HEIGHT);
      }
      drawWave(ctx, wave, duration, 0, duration, 0, width, WAVE_HEIGHT / 2, WAVE_HEIGHT / 2 - 3, deck === 'A' ? PALETTE_A : PALETTE_B);
      if (highlight) {
        const a = x(highlight.start);
        const b = Math.max(a + 3, x(highlight.end));
        ctx.strokeStyle = `rgba(${accent}, 0.95)`;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(a + 0.75, 0.75, b - a - 1.5, WAVE_HEIGHT - 1.5);
      }

      // Section strip: one block per section, brighter where the track is fuller.
      const top = WAVE_HEIGHT + 4;
      ctx.font = '600 10px "Instrument Sans Variable", system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      for (const s of analysis.sections) {
        const a = x(analysis.barTimes[s.startBar]);
        const b = x(analysis.barTimes[s.endBar]);
        ctx.fillStyle = `rgba(${accent}, ${SECTION_TINT[s.kind]})`;
        ctx.fillRect(a + 1, top, Math.max(1, b - a - 2), STRIP_HEIGHT);
        const label = SECTION_LABEL[s.kind].toUpperCase();
        if (b - a > ctx.measureText(label).width + 10) {
          ctx.fillStyle = s.kind === 'peak' ? '#0d0f1a' : 'rgba(233, 231, 242, 0.92)';
          ctx.fillText(label, a + 6, top + STRIP_HEIGHT / 2 + 0.5);
        }
      }
      // Phrase ticks.
      ctx.fillStyle = 'rgba(233, 231, 242, 0.5)';
      for (const bar of analysis.phraseStarts) ctx.fillRect(Math.round(x(analysis.barTimes[bar])), top + STRIP_HEIGHT + 3, 1, 5);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    // Web fonts may arrive after the first paint.
    document.fonts?.ready.then(draw).catch(() => {});
    return () => observer.disconnect();
  }, [wave, analysis, highlight?.start, highlight?.end, deck, duration]);

  useEffect(() => {
    const head = headRef.current;
    if (!head) return;
    if (!playing) {
      head.style.opacity = '0';
      return;
    }
    let raf = 0;
    const tick = () => {
      const t = getPosition();
      if (t === null) head.style.opacity = '0';
      else {
        head.style.opacity = '1';
        head.style.left = `${(t / duration) * 100}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, getPosition, duration]);

  const seek = (clientX: number, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration);
  };

  return (
    <div
      className="wave"
      role="slider"
      tabIndex={0}
      aria-label={`Deck ${deck} waveform. Click to listen from a point.`}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={0}
      aria-valuetext={`Track length ${formatTime(duration)}`}
      onClick={(e) => seek(e.clientX, e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSeek(highlight ? Math.max(0, highlight.start - 8) : 0);
        }
      }}
    >
      <canvas ref={canvasRef} style={{ height: WAVE_HEIGHT + STRIP_HEIGHT + 14 }} />
      <div ref={headRef} className="playhead" style={{ height: WAVE_HEIGHT }} />
    </div>
  );
}
