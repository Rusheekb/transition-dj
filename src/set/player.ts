import { PartMissing } from '../audio/analysisClient';
import { SoundBlocked, timing, type MixEngine, type MixTimeline, type PreviewRequest } from '../audio/engine';
import { recount, type AudioRef, type ReadySong, type Shelf } from '../audio/shelf';
import { matchTempo, planPair, type AuditionLength, type MixStyle, type PairPlan } from '../lib/pair';
import type { FoundSong } from '../lib/sources/apple';
import type { Finder } from './finder';
import { currentSet, notePair, pairKey } from './model';
import type { SetStore } from './store';

/**
 * Plays change-overs and single songs for the set being planned.
 *
 * Testing dozens of pairs only works when each starts the moment it is asked
 * for, so the likely next ones are decoded and stretched ahead of time. When a
 * song is still being looked up, the request is remembered and the sound starts
 * by itself as soon as it can.
 */

export type Playing =
  | { kind: 'pair'; from: string; to: string }
  | { kind: 'song'; id: string }
  /** A search result, heard before it is chosen. */
  | { kind: 'recording'; id: string; recording: FoundSong };

export type PlayProblem =
  /** The browser wants another press before it lets sound out. */
  | 'blocked'
  /** Something else took the sound away: a call, another app, or the screen going off. */
  | 'interrupted'
  /** One of the songs has no sound to play. */
  | 'no-sound'
  /** One of the songs has too little sound to be mixed. */
  | 'too-short'
  /** A part of the page itself did not load. */
  | 'incomplete'
  /** Something went wrong. */
  | 'failed';

const problemOf = (error: unknown): PlayProblem => (error instanceof SoundBlocked ? 'blocked' : error instanceof PartMissing ? 'incomplete' : 'failed');

export interface PlayerState {
  /** What is playing or getting ready, and what last played once it is over. */
  now: Playing | null;
  phase: 'idle' | 'getting-ready' | 'playing';
  problem: PlayProblem | null;
  /** Songs that this is about. */
  about: string[];
  length: AuditionLength;
  /** It played to its end, and was not stopped on the way. */
  ended: boolean;
}

/** One change-over, planned. */
export interface Take {
  from: string;
  to: string;
  a: ReadySong;
  /** Counted at half or double time where that is what matches. */
  b: ReadySong;
  pair: PairPlan;
}

export interface PlayerDeps {
  engine: Pick<MixEngine, 'playTransition' | 'playDeck' | 'prepare' | 'stop' | 'wake' | 'progress' | 'position' | 'onEnded' | 'onInterrupted'>;
  shelf: Pick<Shelf, 'part' | 'recording'>;
  finder: Pick<Finder, 'ready' | 'whenReady' | 'prefer' | 'ref'>;
  store: SetStore;
  stretch: PreviewRequest['stretch'];
}

const IDLE: PlayerState = { now: null, phase: 'idle', problem: null, about: [], length: 'short', ended: false };
const TAKES_KEPT = 300;
/** How much of a whole song is played when it is heard on its own. */
const ALONE_SECONDS = 75;

export class Player {
  private state: PlayerState = IDLE;
  private listeners = new Set<() => void>();
  private turn = 0;
  private waiting: AbortController | null = null;
  private takes = new Map<string, Take | null>();
  private heardTimer: ReturnType<typeof setTimeout> | null = null;
  keyLock = true;
  /** Called when something has played to its end by itself, not when it was stopped. */
  onFinished: ((what: Playing) => void) | null = null;
  /** Called when something else has taken the sound away. */
  onInterrupted: (() => void) | null = null;

  constructor(private deps: PlayerDeps) {
    deps.engine.onEnded = () => {
      const { now } = this.state;
      this.set({ ...this.state, phase: 'idle', ended: true });
      if (now) this.onFinished?.(now);
    };
    deps.engine.onInterrupted = () => {
      this.stop();
      this.fail('interrupted', []);
      this.onInterrupted?.();
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): PlayerState => this.state;

  private set(next: PlayerState): void {
    this.state = next;
    for (const l of [...this.listeners]) l();
  }

  isOn(from: string, to: string): boolean {
    const { now, phase } = this.state;
    return phase !== 'idle' && now?.kind === 'pair' && now.from === from && now.to === to;
  }

  progress(): (MixTimeline & { elapsed: number }) | null {
    return this.state.now?.kind === 'pair' ? this.deps.engine.progress() : null;
  }

  isOnSong(id: string): boolean {
    const { now, phase } = this.state;
    return phase !== 'idle' && now !== null && now.kind !== 'pair' && now.id === id;
  }

  // ── Planning ──────────────────────────────────────────────────────────────

  /**
   * How one song goes into another, with the style and spot kept for the pair.
   * Null while either has not been measured, or when a clip is too short.
   */
  take(from: string, to: string, length: AuditionLength = 'short'): Take | null {
    const a = this.deps.finder.ready(from);
    const b = this.deps.finder.ready(to);
    if (!a || !b) return null;
    const note = this.deps.store.get().pairs[pairKey(from, to)];
    const style: MixStyle = note?.style ?? 'auto';
    const spot = note?.spot ?? 0;
    const key = [from, to, idOf(a), idOf(b), style, spot, length, this.keyLock].join('|');
    let known = this.takes.get(key);
    if (known === undefined) {
      const { metric } = matchTempo(a.side.analysis.bpm, b.side.analysis.bpm);
      const counted = recount(b, metric === 'double' ? 2 : metric === 'half' ? 0.5 : 1);
      const pair = planPair(a.side, counted.side, { keyLock: this.keyLock, style, spot, length });
      known = pair ? { from, to, a, b: counted, pair } : null;
      this.takes.set(key, known);
      while (this.takes.size > TAKES_KEPT) this.takes.delete(this.takes.keys().next().value!);
    }
    return known;
  }

  private ref(id: string): AudioRef | null {
    const song = this.deps.store.get().songs[id];
    return song ? this.deps.finder.ref(song) : null;
  }

  private async request(take: Take): Promise<PreviewRequest> {
    const refA = this.ref(take.from);
    const refB = this.ref(take.to);
    if (!refA || !refB) throw new Error('no sound');
    const { plan, leadBars, tailBars } = take.pair;
    const what = { plan, a: take.a.side.analysis, b: take.b.side.analysis, leadBars, tailBars };
    const { aOffset, bFrom, bSpan } = timing(what);
    const [a, b] = await Promise.all([this.deps.shelf.part(refA, aOffset, plan.aEnd + 0.2), this.deps.shelf.part(refB, bFrom, plan.bStart + bSpan + 0.1)]);
    return { ...what, bufferA: a.buffer, fromA: a.from, bufferB: b.buffer, fromB: b.from, keyLock: this.keyLock, stretch: this.deps.stretch, gainA: take.a.gain, gainB: take.b.gain };
  }

  // ── Playing ───────────────────────────────────────────────────────────────

  /**
   * Play the change-over between two songs. Call it straight from a click or a
   * key press, because that is when a browser lets sound start; the songs may
   * still be on their way.
   */
  async playPair(from: string, to: string, length: AuditionLength = 'short'): Promise<void> {
    const { engine, finder } = this.deps;
    const turn = this.begin({ kind: 'pair', from, to }, length);
    const awake = this.wake();
    finder.prefer([from, to]);
    try {
      const { signal } = (this.waiting = new AbortController());
      const [a, b] = await Promise.all([finder.whenReady(from, signal), finder.whenReady(to, signal)]);
      if (turn !== this.turn) return;
      if (!a || !b) return this.fail('no-sound', [...(a ? [] : [from]), ...(b ? [] : [to])]);
      const take = this.take(from, to, length);
      if (!take) return this.fail('too-short', [a.side.analysis.duration <= b.side.analysis.duration ? from : to]);
      const req = await this.request(take);
      await engine.prepare(req);
      await awake;
      if (turn !== this.turn) return;
      await engine.playTransition(req);
      if (turn !== this.turn) return;
      this.set({ ...this.state, phase: 'playing' });
      this.noteHeard(turn, from, to);
    } catch (error) {
      if (turn === this.turn) this.fail(problemOf(error), [from, to]);
    }
  }

  /** Play one song on its own, from a part that shows what it is like. */
  async playSong(id: string): Promise<void> {
    const { engine, finder, shelf } = this.deps;
    const turn = this.begin({ kind: 'song', id });
    const awake = this.wake();
    finder.prefer([id]);
    try {
      const { signal } = (this.waiting = new AbortController());
      const song = await finder.whenReady(id, signal);
      if (turn !== this.turn) return;
      const ref = this.ref(id);
      if (!song || !ref) return this.fail('no-sound', [id]);
      const start = tellingMoment(song);
      const { buffer, from } = await shelf.part(ref, start, start + ALONE_SECONDS);
      await awake;
      if (turn !== this.turn) return;
      await engine.playDeck(buffer, start - from, 'a', song.gain);
      if (turn === this.turn) this.set({ ...this.state, phase: 'playing' });
    } catch (error) {
      if (turn === this.turn) this.fail(problemOf(error), [id]);
    }
  }

  /** Play a clip that belongs to no song of the set. */
  async playRecording(recording: FoundSong): Promise<void> {
    const { engine, shelf } = this.deps;
    const turn = this.begin({ kind: 'recording', id: recording.id, recording });
    const awake = this.wake();
    if (!recording.preview) return this.fail('no-sound', [recording.id]);
    try {
      const { buffer, gain } = await shelf.recording(recording.preview);
      await awake;
      if (turn !== this.turn) return;
      await engine.playDeck(buffer, 0, 'a', gain);
      if (turn === this.turn) this.set({ ...this.state, phase: 'playing' });
    } catch (error) {
      if (turn === this.turn) this.fail(problemOf(error), [recording.id]);
    }
  }

  stop(): void {
    this.turn++;
    this.waiting?.abort();
    this.waiting = null;
    this.unnoteHeard();
    this.deps.engine.stop();
    if (this.state.phase !== 'idle' || this.state.problem) this.set({ ...this.state, phase: 'idle', problem: null, about: [] });
  }

  private begin(now: Playing, length: AuditionLength = 'short'): number {
    this.waiting?.abort();
    this.unnoteHeard();
    this.deps.engine.stop();
    const turn = ++this.turn;
    this.set({ now, phase: 'getting-ready', problem: null, about: [], length, ended: false });
    return turn;
  }

  /** Get permission for sound inside a press, for something that starts a little later. */
  wake(): Promise<void> {
    const awake = this.deps.engine.wake();
    // Looked at later, when the songs are here; until then a refusal is nobody's unhandled error.
    awake.catch(() => undefined);
    return awake;
  }

  private fail(problem: PlayProblem, about: string[]): void {
    this.set({ ...this.state, phase: 'idle', problem, about });
  }

  /** A change-over counts as heard once both songs have been playing together, or once the cut has gone by. */
  private noteHeard(turn: number, from: string, to: string): void {
    const timeline = this.deps.engine.progress();
    if (!timeline) return;
    this.heardTimer = setTimeout(
      () => {
        if (turn === this.turn && !this.deps.store.get().pairs[pairKey(from, to)]?.heard) {
          this.deps.store.learn((ws) => notePair(ws, from, to, { heard: true }), true);
        }
      },
      ((timeline.inAt + timeline.outAt) / 2 + 0.3) * 1000,
    );
  }

  private unnoteHeard(): void {
    if (this.heardTimer) clearTimeout(this.heardTimer);
    this.heardTimer = null;
  }

  // ── Getting ready ahead of time ───────────────────────────────────────────

  /**
   * Get change-overs ready that are likely to be asked for next, most likely
   * first. One at a time, so that the first is not held up by the others.
   */
  async anticipate(pairs: [string, string][]): Promise<void> {
    const turn = this.turn;
    this.deps.finder.prefer([...new Set(pairs.flat())]);
    for (const [from, to] of pairs) {
      const take = this.take(from, to);
      if (!take) continue;
      try {
        await this.deps.engine.prepare(await this.request(take));
      } catch {
        // It will say what is wrong if it is actually played.
      }
      if (turn !== this.turn) return;
    }
  }

  /** Neighbours of the current set around a place in it. */
  around(index: number): [string, string][] {
    const { order } = currentSet(this.deps.store.get());
    const out: [string, string][] = [];
    for (const i of [index, index + 1, index - 1]) if (i >= 0 && i + 1 < order.length) out.push([order[i], order[i + 1]]);
    return out;
  }
}

let nextId = 1;
const ids = new WeakMap<ReadySong, number>();
/** Tells one measurement from another, so a plan made for a replaced clip is not used again. */
function idOf(song: ReadySong): number {
  let id = ids.get(song);
  if (id === undefined) ids.set(song, (id = nextId++));
  return id;
}

/** Where to start a song so that it is recognised: the top of a clip, or a whole track's first full section. */
export function tellingMoment(song: ReadySong): number {
  const a = song.side.analysis;
  if (song.side.clip || a.duration < 60) return 0;
  const full = a.sections.filter((s) => s.endBar - s.startBar >= 4);
  const loudest = Math.max(0, ...full.map((s) => s.energy));
  const bar = full.find((s) => s.startBar > 0 && s.energy >= loudest * 0.92)?.startBar;
  return bar === undefined ? a.duration * 0.3 : a.barTimes[bar];
}
