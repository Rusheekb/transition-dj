import type { ArcId } from '../lib/order';
import type { AuditionLength, MixStyle } from '../lib/pair';
import { bestOrder, followUps, growOrder, sortable, type FollowUp } from './arrange';
import type { Finder } from './finder';
import {
  bringBehind,
  chainFrom,
  changeOvers,
  currentSet,
  notePair,
  orderAsPasted,
  pairKey,
  placeSong,
  setAside,
  setAuto,
  setOrder,
  splitPair,
  type PairNote,
  type Workspace,
} from './model';
import type { Player, Playing } from './player';
import type { SetStore } from './store';

/**
 * Going through a set one change-over at a time.
 *
 * There are two answers: keep the two songs together, or try another song after
 * the first. Either one plays the next thing at once. Trying changes nothing in
 * the set until something is kept, so nobody can lose their place by listening.
 *
 * While the page is the one putting songs in order, whatever lies below the
 * change-over on the player may still move; what lies above never does.
 */

export interface Place {
  from: string;
  to: string;
}

export interface RunState {
  /** The change-over on the player. Null with fewer than two songs. */
  at: Place | null;
  /** True while `to` is only being tried after `from`. */
  trying: boolean;
  /** Songs heard after `from` since coming to this place, the one that was there included. */
  tried: string[];
  /** Change-overs that a move has made, still to be played. */
  joins: [string, string][];
  joinCount: number;
  /** Go on by itself when a change-over has ended. */
  rolling: boolean;
  /** The end of the set was reached. */
  over: boolean;
  /** Every song that could come next has been tried here. */
  exhausted: boolean;
  /** For screen readers: what just happened. The number changes with every message. */
  said: { text: string; n: number };
}

export interface RunDeps {
  store: SetStore;
  finder: Pick<Finder, 'phase' | 'progress' | 'subscribe' | 'ready' | 'fix'>;
  player: Pick<Player, 'playPair' | 'stop' | 'get' | 'anticipate' | 'onFinished' | 'isOn'>;
  now?: () => number;
}

interface Mark {
  at: Place | null;
  tried: string[];
}

const START: RunState = { at: null, trying: false, tried: [], joins: [], joinCount: 0, rolling: false, over: false, exhausted: false, said: { text: '', n: 0 } };
/** A second press this soon is a slip of the finger, about something nobody has heard yet. */
const DOUBLE_PRESS_MS = 400;
/** The pause between two change-overs that play by themselves. */
const BREATH_MS = 400;
/** Songs with known numbers that are enough to choose a good first pair from. */
const ENOUGH = 8;
const FIRST_ORDER_AFTER_MS = 2500;
/** Alternatives played by themselves before stopping to ask. */
const TRIES_ALONE = 8;

export class Run {
  private state: RunState = START;
  private listeners = new Set<() => void>();
  /** False until something has been played or chosen: until then the player simply shows the top of the set. */
  private touched = false;
  private setId: string;
  private size: number;
  private firstOrder: boolean;
  private fullOrder: boolean;
  private waitedFrom: number | null = null;
  private orderTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTimer: ReturnType<typeof setTimeout> | null = null;
  private lastAnswer = -Infinity;
  /** Change-overs there were before a series of moves. */
  private before: Set<string> | null = null;
  /** Which way things go by themselves: on through the set, or on through the alternatives. */
  private heading: 'on' | 'other' = 'on';
  private stops: (() => void)[] = [];
  /** The song whose bar lines are being moved, and where, so that pressing again goes on with the same one. */
  private shifting: { from: string; to: string; id: string } | null = null;

  constructor(private deps: RunDeps) {
    const ws = deps.store.get();
    const set = currentSet(ws);
    this.setId = set.id;
    this.size = set.order.length;
    // A set from last time is in order already, unless the page was closed half way through finding its songs.
    this.fullOrder = set.order.every((id) => ws.songs[id]?.numbers === 'measured' || ws.songs[id]?.problem !== undefined);
    this.firstOrder = this.fullOrder || this.decided(ws);
  }

  /** Follow the set and the search. Returns a function that stops. */
  start(): () => void {
    this.stops = [this.deps.store.subscribe(this.check), this.deps.finder.subscribe(this.tend)];
    this.deps.player.onFinished = this.finished;
    this.check();
    this.tend();
    return () => {
      for (const stop of this.stops) stop();
      this.stops = [];
      this.hold();
      if (this.orderTimer) clearTimeout(this.orderTimer);
      this.orderTimer = null;
      if (this.deps.player.onFinished === this.finished) this.deps.player.onFinished = null;
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get = (): RunState => this.state;

  private set(change: Partial<RunState>): void {
    this.state = { ...this.state, ...change };
    for (const l of [...this.listeners]) l();
  }

  say(text: string): void {
    this.set({ said: { text, n: this.state.said.n + 1 } });
  }

  private now(): number {
    return this.deps.now?.() ?? performance.now();
  }

  private name(id: string): string {
    const song = this.deps.store.get().songs[id];
    return song?.title || song?.asked.text || 'this song';
  }

  private note(from: string, to: string): PairNote | undefined {
    return this.deps.store.get().pairs[pairKey(from, to)];
  }

  // ── Where we are ──────────────────────────────────────────────────────────

  /** Position of the change-over on the player, counted from 0, or -1. */
  index(): number {
    const { at } = this.state;
    return at ? currentSet(this.deps.store.get()).order.indexOf(at.from) : -1;
  }

  private decided(ws: Workspace): boolean {
    return changeOvers(currentSet(ws)).some(([a, b]) => {
      const note = ws.pairs[pairKey(a, b)];
      return note?.heard || note?.verdict !== undefined;
    });
  }

  /** The first change-over from a place on that still wants an answer. */
  private open(start: number, fresh = false): Place | null {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    for (let i = Math.max(0, start); i < pairs.length; i++) {
      const [from, to] = pairs[i];
      const note = this.note(from, to);
      if (!note?.verdict && !(fresh && note?.heard)) return { from, to };
    }
    return null;
  }

  private top(): Place | null {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    return this.open(0) ?? (pairs.length ? { from: pairs[0][0], to: pairs[0][1] } : null);
  }

  /** Keep what is on the player in step with the set, however the set was changed. */
  private check = (): void => {
    const ws = this.deps.store.get();
    const set = currentSet(ws);
    if (set.id !== this.setId) {
      this.setId = set.id;
      this.size = 0;
      this.touched = false;
      this.firstOrder = this.fullOrder = set.order.length > 1 && this.decided(ws);
      this.hold();
      this.deps.player.stop();
      this.set({ ...START, rolling: this.state.rolling, said: this.state.said, at: this.top() });
      return;
    }
    if (set.order.length > this.size) {
      this.fullOrder = false;
      if (!this.touched && !this.decided(ws)) this.firstOrder = false;
      if (this.state.over) this.set({ over: false });
    }
    this.size = set.order.length;
    const { at, trying } = this.state;
    if (!this.touched) {
      const top = this.top();
      if (top?.from !== at?.from || top?.to !== at?.to) this.set({ at: top, trying: false, tried: [] });
      return;
    }
    if (!at) {
      if (set.order.length > 1) this.set({ at: this.top(), trying: false, tried: [] });
      return;
    }
    const i = set.order.indexOf(at.from);
    const follows = i >= 0 && set.order[i + 1] === at.to;
    if (follows) {
      if (trying) this.set({ trying: false });
    } else if (!(trying && i >= 0 && (set.order.includes(at.to) || set.crate.includes(at.to)))) {
      // What was on the player is no longer a pair: stay as near to it as possible.
      const j = set.order.indexOf(at.to);
      const next: Place | null = i >= 0 && set.order[i + 1] ? { from: at.from, to: set.order[i + 1] } : j > 0 ? { from: set.order[j - 1], to: at.to } : this.top();
      if (this.deps.player.isOn(at.from, at.to)) this.deps.player.stop();
      this.set({ at: next, trying: false, tried: [], exhausted: false });
    }
  };

  // ── Putting songs in order meanwhile ──────────────────────────────────────

  /** Rows that stay as they are: down to what is on the player, and the song it goes into. */
  private settled(): number {
    if (!this.touched && !this.decided(this.deps.store.get())) return 0;
    const i = this.index();
    return i < 0 ? 0 : this.state.trying ? i + 1 : i + 2;
  }

  /** Called whenever the search has found something out. */
  private tend = (): void => {
    const { store, finder } = this.deps;
    const ws = store.get();
    const set = currentSet(ws);
    if (!set.auto || set.order.length < 3 || (this.firstOrder && this.fullOrder)) return;
    const { busy } = finder.progress();
    if (!this.firstOrder) {
      const known = set.order.filter((id) => sortable(ws.songs[id])).length;
      if (known < 2) return;
      this.waitedFrom ??= this.now();
      const waited = this.now() - this.waitedFrom;
      if (known >= ENOUGH || known === set.order.length || busy === 0 || waited >= FIRST_ORDER_AFTER_MS) {
        this.waitedFrom = null;
        this.firstOrder = true;
        store.learn((w) => setOrder(w, growOrder(w, { settled: this.settled() })));
      } else {
        this.orderTimer ??= setTimeout(() => {
          this.orderTimer = null;
          this.tend();
        }, FIRST_ORDER_AFTER_MS - waited);
      }
    }
    if (busy === 0 && !this.fullOrder) {
      this.fullOrder = true;
      this.refine();
    }
  };

  /** Find the best order for everything below, leaving alone what is playing and what comes straight after. */
  private refine(): void {
    const { store } = this.deps;
    if (!currentSet(store.get()).auto) return;
    const settled = this.settled();
    store.learn((ws) => setOrder(ws, bestOrder(ws, { settled: settled ? settled + 1 : 0 })));
  }

  // ── Playing ───────────────────────────────────────────────────────────────

  /** Cancel whatever was about to start by itself. */
  private hold(): void {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
  }

  /** Play what is on the player. */
  play(length: AuditionLength = 'short'): void {
    const { at } = this.state;
    this.hold();
    if (!at) return;
    this.touched = true;
    this.before = null;
    if (this.state.over) this.set({ over: false });
    void this.deps.player.playPair(at.from, at.to, length).then(() => this.getNextReady());
  }

  stop(): void {
    this.hold();
    this.deps.player.stop();
  }

  toggle(): void {
    if (this.sounding() || this.nextTimer) this.stop();
    else this.play();
  }

  /** Whether a change-over is playing or about to. */
  sounding(): boolean {
    const { phase, now } = this.deps.player.get();
    return phase !== 'idle' && now?.kind === 'pair';
  }

  /** Put a change-over on the player. It need not be one of the set: then it is being tried. */
  look(from: string, to: string): void {
    const { order } = currentSet(this.deps.store.get());
    const i = order.indexOf(from);
    if (i < 0 || from === to) return;
    this.hold();
    this.touched = true;
    const trying = order[i + 1] !== to;
    const same = this.state.at?.from === from;
    const tried = same ? this.state.tried : order[i + 1] ? [order[i + 1]] : [];
    this.heading = trying ? 'other' : 'on';
    this.set({ at: { from, to }, trying, tried: tried.includes(to) ? tried : [...tried, to], joins: [], joinCount: 0, over: false, exhausted: false });
  }

  playAt(from: string, to: string): void {
    this.look(from, to);
    this.play();
  }

  /** Step to the change-over before or after, without answering. Sounds only if something was sounding. */
  step(by: 1 | -1, play = this.sounding() || this.nextTimer !== null): void {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    const i = this.index();
    // Leaving a song that was only being tried puts back the one whose place it is.
    const j = this.state.trying && by < 0 ? i : i + by;
    if (j < 0) return;
    if (j >= pairs.length) return this.finish();
    this.heading = 'on';
    this.look(pairs[j][0], pairs[j][1]);
    if (play) this.play();
    else this.deps.player.stop();
  }

  private finish(): void {
    this.stop();
    this.set({ over: true, joins: [], joinCount: 0 });
  }

  /** Have both next sounds ready: the one for "keep" and the one for "another". */
  private getNextReady(): void {
    const { at, trying, joins } = this.state;
    if (!at || !this.sounding()) return;
    const next: [string, string][] = [];
    if (joins.length > 1) next.push(joins[1]);
    const other = this.nextToTry();
    const on = trying ? null : this.open(this.index() + 1);
    if (this.heading === 'other' && other) next.push([at.from, other]);
    if (on) next.push([on.from, on.to]);
    if (this.heading === 'on' && other) next.push([at.from, other]);
    void this.deps.player.anticipate(next);
  }

  private finished = (what: Playing): void => {
    const { at, joins, rolling, tried } = this.state;
    if (what.kind !== 'pair' || !at || what.from !== at.from || what.to !== at.to) return;
    const later = (go: () => void) => {
      this.hold();
      this.nextTimer = setTimeout(() => {
        this.nextTimer = null;
        // A press that comes just now was about the one before.
        this.lastAnswer = this.now();
        go();
      }, BREATH_MS);
    };
    if (joins.length) {
      const [, ...rest] = joins;
      if (rest.length) later(() => this.playJoin(rest));
      else this.set({ joins: [], joinCount: 0 });
    } else if (rolling) {
      if (this.heading === 'on') later(() => this.step(1, true));
      else if (tried.length < TRIES_ALONE) later(() => this.tryNext());
    }
  };

  setRolling(rolling: boolean): void {
    if (!rolling) this.hold();
    this.set({ rolling });
  }

  // ── The two answers ───────────────────────────────────────────────────────

  private slip(): boolean {
    const now = this.now();
    if (now - this.lastAnswer < DOUBLE_PRESS_MS) return true;
    this.lastAnswer = now;
    return false;
  }

  private mark(): Mark {
    return { at: this.state.at, tried: this.state.tried };
  }

  /** These two stay together. Goes on to the next change-over that wants an answer. */
  keep(): void {
    const { store } = this.deps;
    const { at, trying } = this.state;
    if (!at || this.state.over || this.slip()) return;
    const { from, to } = at;
    if (this.state.joins.length > 1 && !trying) {
      store.act(`Kept ${this.name(from)} into ${this.name(to)}`, (ws) => notePair(ws, from, to, { verdict: 'works', heard: true }), this.mark());
      return this.playJoin(this.state.joins.slice(1));
    }
    let next: Place | null = null;
    store.act(
      `Kept ${this.name(from)} into ${this.name(to)}`,
      (ws) => {
        let changed = trying ? bringBehind(ws, from, to) : ws;
        changed = notePair(changed, from, to, { verdict: 'works', heard: true });
        const set = currentSet(changed);
        if (set.auto) {
          // Everything kept behind it stays, and the rest finds new places from there on.
          const settled = set.order.indexOf(from) + 1 + chainFrom(changed, to).length;
          if (trying || !this.fullOrder) changed = setOrder(changed, growOrder(changed, { settled }));
        }
        return changed;
      },
      this.mark(),
    );
    this.touched = true;
    const i = currentSet(store.get()).order.indexOf(to);
    next = this.open(i);
    const kept = changeOvers(currentSet(store.get())).filter(([a, b]) => this.note(a, b)?.verdict === 'works').length;
    this.say(`Kept. ${kept} of ${currentSet(store.get()).order.length - 1}.`);
    if (!next) return this.finish();
    this.heading = 'on';
    this.look(next.from, next.to);
    this.play();
    if (trying && this.fullOrder) setTimeout(() => this.refine(), 200);
  }

  /** Not these two: hear the next best song after the first one. */
  another(): void {
    const { store } = this.deps;
    const { at } = this.state;
    if (!at || this.state.over || this.slip()) return;
    // Only what has been heard can have been turned down.
    const note = this.note(at.from, at.to);
    if (note?.heard && note.verdict !== 'works' && note.verdict !== 'no') {
      store.act(`Passed ${this.name(at.from)} into ${this.name(at.to)}`, (ws) => notePair(ws, at.from, at.to, { verdict: 'no' }), this.mark());
    }
    this.tryNext();
  }

  private tryNext(): void {
    const id = this.nextToTry();
    this.touched = true;
    if (id) return this.tryOut(id);
    this.stop();
    this.set({ exhausted: true });
  }

  /** Hear a particular song in this place. */
  tryOut(id: string): void {
    const { at } = this.state;
    if (!at) return;
    this.look(at.from, id);
    this.heading = 'other';
    const { tried } = this.state;
    this.say(`Trying ${this.name(id)}, number ${tried.indexOf(id) + 1}.`);
    this.play();
  }

  /** What could follow the song on the player, best first, without those already tied to another place. */
  followers(from: string): FollowUp[] {
    return followUps(this.deps.store.get(), from);
  }

  private nextToTry(): string | null {
    const { at, tried } = this.state;
    if (!at) return null;
    const ws = this.deps.store.get();
    const { order } = currentSet(ws);
    const tied = (id: string) => {
      const i = order.indexOf(id);
      const leader = i > 0 ? order[i - 1] : undefined;
      return (leader !== undefined && leader !== at.from && ws.pairs[pairKey(leader, id)]?.verdict === 'works') || chainFrom(ws, id).includes(at.from);
    };
    const free = this.followers(at.from).filter((f) => !tried.includes(f.id) && f.id !== at.to && f.rank > -1 && !tied(f.id));
    // One that is ready now beats a slightly better one that is not.
    return (free.find((f) => this.deps.finder.phase(f.id) === 'ready') ?? free.find((f) => this.deps.finder.phase(f.id) !== 'stuck'))?.id ?? null;
  }

  /** Take back that two songs belong together, or that they do not. */
  forget(from: string, to: string): void {
    this.deps.store.act(`Cleared ${this.name(from)} into ${this.name(to)}`, (ws) => notePair(ws, from, to, { verdict: undefined }), this.mark());
  }

  // ── How it is mixed ───────────────────────────────────────────────────────

  /** Hear the change-over at another place in the two songs. */
  anotherSpot(spots: number): void {
    const { at } = this.state;
    if (!at || spots < 2) return;
    const spot = ((this.note(at.from, at.to)?.spot ?? 0) + 1) % spots;
    this.deps.store.act('Tried another spot', (ws) => notePair(ws, at.from, at.to, { spot: spot || undefined }), this.mark());
    this.play();
  }

  /**
   * The beats do not line up: one of the two has its bar lines in the wrong
   * place. Moves those of the less certain song on by a beat and plays again.
   * Returns that song's id.
   */
  shiftBeats(): string | null {
    const { at } = this.state;
    if (!at) return null;
    const { from, to } = at;
    if (this.shifting?.from !== from || this.shifting.to !== to) {
      // A song that already goes well with another has its bar lines where they belong.
      const { pairs } = this.deps.store.get();
      const proven = (id: string) => Object.entries(pairs).filter(([key, note]) => note.verdict === 'works' && key !== pairKey(from, to) && splitPair(key).includes(id)).length;
      const certain = (id: string) => this.deps.finder.ready(id)?.side.analysis.barConfidence ?? 0;
      const by = proven(from) - proven(to) || certain(from) - certain(to);
      this.shifting = { from, to, id: by < 0 ? from : to };
    }
    const { id } = this.shifting;
    this.deps.finder.fix(id, { shift: (this.deps.store.get().songs[id]?.fix?.shift ?? 0) + 1 });
    this.say(`Moved ${this.name(id)} by one beat.`);
    this.play(this.deps.player.get().length);
    return id;
  }

  /** Choosing never starts sound. What is already playing starts again with the change. */
  setStyle(style: MixStyle): void {
    const { at } = this.state;
    if (!at) return;
    this.deps.store.act('Changed how it is mixed', (ws) => notePair(ws, at.from, at.to, { style: style === 'auto' ? undefined : style, spot: undefined }), this.mark());
    if (this.sounding()) this.play(this.deps.player.get().length);
  }

  // ── Moving songs ──────────────────────────────────────────────────────────

  /** Change the order by hand, and line up the change-overs this has made. */
  private rearrangedByHand(label: string, change: (ws: Workspace) => Workspace): boolean {
    const { store } = this.deps;
    const before = (this.before ??= new Set(changeOvers(currentSet(store.get())).map(([a, b]) => pairKey(a, b))));
    this.touched = true;
    if (!store.act(label, change, this.mark())) return false;
    const joins = changeOvers(currentSet(store.get())).filter(([a, b]) => !before.has(pairKey(a, b)) && !this.note(a, b)?.verdict);
    this.stop();
    if (joins.length) this.set({ at: { from: joins[0][0], to: joins[0][1] }, trying: false, tried: [joins[0][1]], joins, joinCount: joins.length, over: false, exhausted: false });
    else this.set({ joins: [], joinCount: 0 });
    return true;
  }

  /** Put a song at a place in the order, counted from 0. */
  move(id: string, index: number): void {
    const { store } = this.deps;
    const { order } = currentSet(store.get());
    const place = Math.max(0, Math.min(order.length - (order.includes(id) ? 1 : 0), index));
    if (this.rearrangedByHand(`Moved ${this.name(id)} to ${place + 1}`, (ws) => placeSong(ws, id, place))) this.say(`${this.name(id)} is now number ${place + 1} of ${currentSet(store.get()).order.length}.`);
  }

  aside(id: string): void {
    if (this.rearrangedByHand(`Set ${this.name(id)} aside`, (ws) => setAside(ws, id))) this.say(`${this.name(id)} is set aside.`);
  }

  /** Play the change-overs a move has made, one after another. */
  playJoins(): void {
    if (this.state.joins.length) this.playJoin(this.state.joins);
  }

  private playJoin(joins: [string, string][]): void {
    const [from, to] = joins[0];
    this.set({ at: { from, to }, trying: false, tried: [to], joins, over: false, exhausted: false });
    this.heading = 'on';
    this.play();
  }

  // ── The order as a whole ──────────────────────────────────────────────────

  /** Let the page order everything that is not kept together. */
  arrange(arc?: ArcId): void {
    const { store } = this.deps;
    this.stop();
    store.act(
      'Put the songs in order',
      (ws) => {
        const shaped = setAuto(arc ? setOrder(ws, currentSet(ws).order, arc) : ws, true);
        return setOrder(shaped, bestOrder(shaped));
      },
      this.mark(),
    );
    this.firstOrder = this.fullOrder = true;
    this.restart();
  }

  useMyOrder(): void {
    this.deps.store.act('Kept your own order', (ws) => setAuto(ws, false), this.mark());
  }

  usePastedOrder(): void {
    this.stop();
    this.deps.store.act('Went back to the order you pasted', orderAsPasted, this.mark());
    this.restart();
  }

  private restart(): void {
    this.touched = false;
    this.set({ at: this.top(), trying: false, tried: [], joins: [], joinCount: 0, over: false, exhausted: false });
  }

  /** From the end of the set: give everything that was not kept new neighbours, and play only what is new. */
  rearrangeRest(): void {
    this.arrange();
    const next = this.open(0, true) ?? this.open(0);
    if (!next) return;
    this.look(next.from, next.to);
    this.play();
  }

  /** From the end of the set: hear what was not kept once more. */
  hearRest(): void {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    const next = pairs.find(([a, b]) => this.note(a, b)?.verdict !== 'works');
    if (next) this.playAt(next[0], next[1]);
  }

  // ── Undo ──────────────────────────────────────────────────────────────────

  undo(): void {
    this.back(this.deps.store.undo(), 'Undone');
  }

  redo(): void {
    this.back(this.deps.store.redo(), 'Done again');
  }

  private back(label: string | null, word: string): void {
    if (label === null) return;
    this.hold();
    this.before = null;
    this.deps.player.stop();
    const mark = this.deps.store.returned as Mark | undefined;
    if (mark?.at) {
      this.look(mark.at.from, mark.at.to);
      this.set({ tried: mark.tried });
      this.check();
    }
    this.say(`${word}: ${label}.`);
  }
}
