import { useEffect, useRef } from 'react';
import { timing } from '../../audio/engine';
import type { Player, Take } from '../../set/player';
import type { Part } from '../../set/words';
import { PALETTE_A, PALETTE_B, drawWave, prepareCanvas } from '../waveDraw';

/** One transition from start to end, with a line that shows where the sound is: as waves where there is room, as three blocks where there is not. */

/** Slices the overlap is drawn in, each a little fainter or stronger than the one before. */
const SLICES = 28;

type Times = ReturnType<typeof timing>;

/** How long each part of a transition lasts, or null while it is not planned. */
export function timesOf(take: Take | null): Times | null {
  return take && timing({ plan: take.pair.plan, a: take.a.side.analysis, b: take.b.side.analysis, leadBars: take.pair.leadBars, tailBars: take.pair.tailBars });
}

const seconds = (s: number): string => `${Math.round(s)} second${Math.round(s) === 1 ? '' : 's'}`;

/** The whole of it in a sentence, for those who cannot see it. */
export function inWords(times: Times | null, names: [string, string]): string {
  if (!times) return 'Not ready yet.';
  return times.overlap > 0
    ? `“${names[0]}” alone for ${seconds(times.lead)}, both together for ${seconds(times.overlap)}, then “${names[1]}” alone for ${seconds(times.tail)}.`
    : `“${names[0]}” for ${seconds(times.lead)}, then straight into “${names[1]}” for ${seconds(times.tail)}.`;
}

type Progress = NonNullable<ReturnType<Player['progress']>>;

/** Moves a line along with the sound, and tells which part is heard. */
function useHead(player: Player, playing: boolean, onPart: (part: Part | null) => void, left: (p: Progress, part: Part) => string) {
  const headRef = useRef<HTMLDivElement>(null);
  const place = useRef(left);
  place.current = left;
  useEffect(() => {
    const head = headRef.current;
    if (!head || !playing) {
      onPart(null);
      if (head) head.style.opacity = '0';
      return;
    }
    let frame = 0;
    let last: Part | null = null;
    const step = () => {
      const p = player.progress();
      if (p) {
        const now: Part = p.elapsed < p.inAt ? 'first' : p.elapsed < p.outAt ? 'both' : 'second';
        head.style.opacity = '1';
        head.style.left = place.current(p, now);
        if (now !== last) onPart((last = now));
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, player, onPart]);
  return headRef;
}

interface Props {
  take: Take | null;
  names: [string, string];
  player: Player;
  playing: boolean;
  part: Part | null;
  onPart: (part: Part | null) => void;
}

/** The song going out above, the one coming in below, bar under bar. */
export function Timeline({ take, names, player, playing, part, onPart }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const headRef = useHead(player, playing, onPart, (p) => `${(p.elapsed / p.total) * 100}%`);
  const times = timesOf(take);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const prepared = prepareCanvas(canvas);
      if (!prepared) return;
      const { ctx, width, height } = prepared;
      const mid = height / 2;
      if (!take || !times) {
        ctx.fillStyle = 'rgba(154, 156, 184, 0.25)';
        ctx.fillRect(0, mid / 2 - 1, width * 0.6, 2);
        ctx.fillRect(width * 0.4, mid + mid / 2 - 1, width * 0.6, 2);
        return;
      }
      const { plan } = take.pair;
      const { aOffset, lead, overlap, tail } = times;
      const total = lead + overlap + tail;
      const x = (t: number) => (t / total) * width;
      const half = mid / 2 - 3;
      const a = take.a.side.analysis;
      const b = take.b.side.analysis;
      if (overlap > 0) {
        const zone = ctx.createLinearGradient(x(lead), 0, x(lead + overlap), 0);
        zone.addColorStop(0, 'rgba(255, 159, 67, 0.2)');
        zone.addColorStop(1, 'rgba(59, 201, 245, 0.2)');
        ctx.fillStyle = zone;
        ctx.fillRect(x(lead), 0, x(overlap), height);
      }
      const partOfA = (from: number, to: number, alpha: number) => drawWave(ctx, take.a.waveform, a.duration, aOffset + from, aOffset + to, x(from), x(to), mid / 2, half, PALETTE_A, alpha);
      const partOfB = (from: number, to: number, alpha: number) =>
        drawWave(ctx, take.b.waveform, b.duration, plan.bStart + (from - lead) * plan.rate, plan.bStart + (to - lead) * plan.rate, x(from), x(to), mid + mid / 2, half, PALETTE_B, alpha);
      partOfA(0, lead, 1);
      for (let i = 0; overlap > 0 && i < SLICES; i++) {
        const from = lead + (overlap * i) / SLICES;
        const to = lead + (overlap * (i + 1)) / SLICES;
        const along = (i + 0.5) / SLICES;
        partOfA(from, to, along < 0.5 ? 1 : 1.25 - along);
        partOfB(from, to, along < 0.5 ? 0.35 + along * 1.3 : 1);
      }
      // An echo rings on for about two bars after the song has stopped.
      if (plan.technique === 'echo-out') partOfA(lead, Math.min(lead + tail, lead + 480 / a.bpm), 0.16);
      partOfB(lead + overlap, total, 1);
      ctx.fillStyle = 'rgba(233, 231, 242, 0.55)';
      ctx.fillRect(Math.round(x(lead)), 0, 1, height);
      if (overlap > 0) ctx.fillRect(Math.round(x(lead + overlap)), 0, 1, height);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
    // The take stands for everything drawn: a change of plan is a new take.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [take]);

  const parts: [Part, string, number][] = times ? [['first', names[0], times.lead], ...(times.overlap > 0 ? [['both', 'Both together', times.overlap] as [Part, string, number]] : []), ['second', names[1], times.tail]] : [];

  return (
    <div className="timeline">
      <div className="timeline-waves" role="img" aria-label={inWords(times, names)}>
        <canvas ref={canvasRef} />
        <div className="timeline-head" ref={headRef} />
      </div>
      <div className="timeline-parts" aria-hidden="true" style={{ gridTemplateColumns: parts.map(([, , s]) => `minmax(0, ${Math.max(0.5, s)}fr)`).join(' ') }}>
        {parts.map(([id, name]) => (
          <span key={id} className={`timeline-${id} ${part === id ? 'on' : ''}`}>
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Pixels taken by "Both" and the gaps beside it. */
const MIDDLE = 64;
const GAP = 2;

/** For a phone: the two songs as buttons, "Both" between them, and the one that is heard lit up. */
export function Blocks({ take, names, player, playing, part, onPart, onOpen }: Props & { onOpen: (which: 0 | 1) => void }) {
  const times = timesOf(take);
  const overlap = !times || times.overlap > 0;
  const headRef = useHead(player, playing, onPart, (p, now) => {
    const between = overlap ? MIDDLE + 2 * GAP : GAP;
    const side = `(100% - ${between}px) / 2`;
    if (now === 'first') return `calc(${side} * ${p.elapsed / Math.max(0.01, p.inAt)})`;
    if (now === 'both') return `calc(${side} + ${GAP + (MIDDLE * (p.elapsed - p.inAt)) / Math.max(0.01, p.outAt - p.inAt)}px)`;
    return `calc(${side} + ${between}px + ${side} * ${(p.elapsed - p.outAt) / Math.max(0.01, p.total - p.outAt)})`;
  });
  return (
    <>
      {/* Beside the blocks and not in them, because they are left out of a low window. */}
      <p className="visually-hidden">{inWords(times, names)}</p>
      <div className="blocks" style={{ gridTemplateColumns: overlap ? `minmax(0, 1fr) ${MIDDLE}px minmax(0, 1fr)` : 'minmax(0, 1fr) minmax(0, 1fr)' }}>
        <button type="button" className={`block block-a ${part === 'first' || part === 'both' ? 'on' : ''}`} onClick={() => onOpen(0)} aria-label={`${names[0]}. Look at this song`}>
          {names[0]}
        </button>
        {overlap && (
          <span className={`block block-both ${part === 'both' ? 'on' : ''}`} aria-hidden="true">
            Both
          </span>
        )}
        <button type="button" className={`block block-b ${part === 'second' || part === 'both' ? 'on' : ''}`} onClick={() => onOpen(1)} aria-label={`${names[1]}. Look at this song`}>
          {names[1]}
        </button>
        <div className="timeline-head" ref={headRef} />
      </div>
    </>
  );
}
