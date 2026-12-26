import type { ArcId } from '../lib/order';
import { GRADE_NAME, type AuditionLength, type MixStyle } from '../lib/pair';
import { bestOrder, followUps, growOrder, numbersFit, sortable, sounds, type FollowUp } from './arrange';
import { onlyExamples } from './bring';
import type { Finder } from './finder';
import { addPair, bringBehind, chainFrom, changeOvers, currentSet, notePair, orderAsPasted, pairKey, placeSong, removeSong, setAside, setAuto, setOrder, splitPair, verdictOn, type PairNote, type Workspace } from './model';
import type { Player, Playing } from './player';
import type { SetStore } from './store';
import { backWords, endWords, workCount } from './words';

/**
 * Going through a set one change-over at a time.
 *
 * The question is always whether two songs go together. "Works" keeps them
 * together and goes on; "Try another" plays the next best song in the same
 * place; "Doesn't work" is remembered and goes on as well. Trying changes
 * nothing in the set until something works, and says nothing about the song
 * that was left: only what somebody actually said is remembered.
 *
 * Sound begins with a press of play. From then until Stop, stepping through the
 * set and answering play on.
 *
 * While the page is the one putting songs in order, whatever lies below the
 * change-over on the player may still move; what lies above never does.
 */

export interface Place {
  from: string;
  to: string;
}

/** What was just changed in the list. The player says so until something is played. */
export interface News {
  kind: 'moved' | 'aside' | 'arranged' | 'recording' | 'file' | 'back';
  lines: string[];
  /** The song it is about. */
  song?: string;
}

export interface RunState {
  /** The change-over on the player. Null with fewer than two songs. */
  at: Place | null;
  /** Nothing has been played or chosen yet on this visit. */
  fresh: boolean;
  /** From a press of play until Stop. Going to another change-over plays it. */
  listening: boolean;
  news: News | null;
  /** True while `to` is only being tried after `from`. */
  trying: boolean;
  /** Songs heard after `from` since coming to this place, the one that was there included. */
  tried: string[];
  /** Change-overs that a move has made, still to be played. */
  joins: [string, string][];
  joinCount: number;
  /** Play was pressed before it was known what comes first; sound starts by itself. */
  starting: boolean;
  /** Go on by itself when a change-over has ended. */
  rolling: boolean;
  /** Never play anything but at a press of play: answers only move on. */
  quiet: boolean;
  /** The end of the set was reached. */
  over: boolean;
  /** Every song that could come next has been tried here. */
  exhausted: boolean;
  /** The song that was last moved by hand, while the order below it may still be sorted. */
  moved: string | null;
  /** For screen readers: what just happened. The number changes with every message. */
  said: { text: string; n: number };
  /** Something about what is playing that is worth reading for a few seconds. */
  remark: { text: string; short: string; n: number } | null;
  /** How often the end has been reached since the set was opened. */
  ends: number;
}

export interface RunDeps {
  store: SetStore;
  finder: Pick<Finder, 'phase' | 'progress' | 'subscribe' | 'ready' | 'fix'>;
  player: Pick<Player, 'playPair' | 'stop' | 'get' | 'anticipate' | 'onFinished' | 'onInterrupted' | 'isOn' | 'wake' | 'progress'> & Partial<Pick<Player, 'keyLock'>>;
  now?: () => number;
}

interface Mark {
  at: Place | null;
  tried: string[];
}

const START: RunState = {
  at: null,
  fresh: true,
  listening: false,
  news: null,
  trying: false,
  tried: [],
  joins: [],
  joinCount: 0,
  starting: false,
  rolling: false,
  quiet: false,
  over: false,
  exhausted: false,
  moved: null,
  said: { text: '', n: 0 },
  remark: null,
  ends: 0,
};
/** A second press this soon is a slip of the finger, about something nobody has heard yet. */
const DOUBLE_PRESS_MS = 400;
/** The pause between two change-overs that play by themselves. */
const BREATH_MS = 400;
/** Songs that can be heard, with known numbers, that are enough to choose a good first pair from. */
const ENOUGH = 8;
/** Someone who has just pasted a list wants to hear something, so choose from what is there by then. */
const FIRST_ORDER_AFTER_MS = 2500;
/** With no press, key or movement for this long, nobody is reaching for a row that is about to move. */
const QUIET_MS = 5000;
/** Long enough after a press for its sound to have started. */
const AFTER_PRESS_MS = 200;
/** Alternatives played by themselves before stopping to ask. */
const TRIES_ALONE = 8;

export class Run {
  private state: RunState = START;
  private listeners = new Set<() => void>();
  private setId: string;
  private size: number;
  private firstOrder: boolean;
  private fullOrder: boolean;
  private waitedFrom: number | null = null;
  private orderTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTimer: ReturnType<typeof setTimeout> | null = null;
  /** Waits for a quiet moment to put the songs in their final order. */
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStir = -Infinity;
  /** What the person is in the middle of, during which no row may move. */
  private occupied = new Set<string>();
  private lastAnswer = -Infinity;
  /** The change-over that ended just before this one began by itself. People answer a moment late. */
  private justEnded: Pick<RunState, 'at' | 'trying' | 'tried' | 'joins' | 'joinCount'> | null = null;
  /** Change-overs to go through once more whatever was said about them. What was said stays until it is answered anew. */
  private round: Set<string> | null = null;
  /** Follow-ups in the order they had when this place was reached, so that the list does not move while it is used. */
  private ranking: { from: string; known: number; ids: string[] } | null = null;
  /** Change-overs there were before a series of moves. */
  private before: Set<string> | null = null;
  /** Which way things go by themselves: on through the set, or on through the alternatives. */
  private heading: 'on' | 'other' = 'on';
  private stops: (() => void)[] = [];
  /** The song whose bar lines are being moved, and where, so that pressing again goes on with the same one. */
  private shifting: { from: string; to: string; id: string; times: number } | null = null;

  constructor(private deps: RunDeps) {
    const ws = deps.store.get();
    const set = currentSet(ws);
    this.setId = set.id;
    this.size = set.order.length;
    // A set from last time is in order already, unless the page was closed half way through finding its songs.
    this.fullOrder = set.order.every((id) => ws.songs[id]?.numbers === 'measured' || ws.songs[id]?.problem !== undefined);
    this.firstOrder = this.fullOrder || this.decided(ws);
    // Somebody comes back to a set they were working on.
    if (this.decided(ws) && !onlyExamples(ws)) this.state = { ...START, news: { kind: 'back', lines: backWords(ws) } };
  }

  /** Follow the set and the search. Returns a function that stops. */
  start(): () => void {
    this.stops = [this.deps.store.subscribe(this.check), this.deps.finder.subscribe(this.tend)];
    this.deps.player.onFinished = this.finished;
    this.deps.player.onInterrupted = this.interrupted;
    this.check();
    this.tend();
    this.getFirstReady();
    return () => {
      for (const stop of this.stops) stop();
      this.stops = [];
      this.hold();
      for (const timer of [this.orderTimer, this.quietTimer]) if (timer) clearTimeout(timer);
      this.orderTimer = this.quietTimer = null;
      this.occupied.clear();
      if (this.state.listening || this.state.starting) this.set({ listening: false, starting: false });
      if (this.deps.player.onFinished === this.finished) this.deps.player.onFinished = null;
      if (this.deps.player.onInterrupted === this.interrupted) this.deps.player.onInterrupted = null;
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

  /** For screen readers. */
  say(text: string): void {
    this.set({ said: { text, n: this.state.said.n + 1 } });
  }

  /** For the eyes, on the player for a moment. `short` is for a phone. */
  private remark(text: string, short: string): void {
    this.set({ remark: { text, short, n: (this.state.remark?.n ?? 0) + 1 } });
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

  private get keyLock(): boolean | undefined {
    return this.deps.player.keyLock;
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

  /** Whether both songs have a sound, or may still get one. */
  private playable(from: string, to: string): boolean {
    return this.deps.finder.phase(from) !== 'stuck' && this.deps.finder.phase(to) !== 'stuck';
  }

  /** The first change-over from a place on that still wants an answer. Those with a silent song are passed over. */
  private open(start: number, wanted: 'unanswered' | 'unheard' | 'any' = 'unanswered'): Place | null {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    for (let i = Math.max(0, start); i < pairs.length; i++) {
      const [from, to] = pairs[i];
      const note = this.note(from, to);
      const wants = wanted === 'any' || this.round?.has(pairKey(from, to)) || (!note?.verdict && !(wanted === 'unheard' && note?.heard));
      if (wants && this.playable(from, to)) return { from, to };
    }
    return null;
  }

  private top(): Place | null {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    const first = pairs.find(([a, b]) => this.playable(a, b)) ?? pairs[0];
    return this.open(0) ?? (first ? { from: first[0], to: first[1] } : null);
  }

  /** Keep what is on the player in step with the set, however the set was changed. */
  private check = (): void => {
    const ws = this.deps.store.get();
    const set = currentSet(ws);
    // The example songs make room for the first songs of the person's own, and then it is a new set as well.
    const all = [...set.order, ...set.crate];
    const gone = this.state.at && set.order.length > 1 && !all.includes(this.state.at.from) && !all.includes(this.state.at.to) && !this.decided(ws);
    if (set.id !== this.setId || gone) {
      // A set that comes with its songs measured was in order when it was last here: it opens the way it was left.
      const known = set.id !== this.setId && set.order.every((id) => ws.songs[id]?.numbers === 'measured' || ws.songs[id]?.problem !== undefined);
      this.setId = set.id;
      this.size = 0;
      this.waitedFrom = null;
      this.firstOrder = this.fullOrder = set.order.length > 1 && (known || this.decided(ws));
      this.hold();
      this.deps.player.stop();
      this.set({ ...START, rolling: this.state.rolling, quiet: this.state.quiet, said: this.state.said, at: this.top() });
      return;
    }
    if (set.order.length > this.size) {
      this.fullOrder = false;
      if (this.state.fresh && !this.decided(ws)) this.firstOrder = false;
      if (this.state.over) this.set({ over: false });
    }
    this.size = set.order.length;
    const { at, trying } = this.state;
    if (this.state.fresh) {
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
    if (this.state.fresh && !this.decided(this.deps.store.get())) return 0;
    const i = this.index();
    return i < 0 ? 0 : this.state.trying ? i + 1 : i + 2;
  }

  /** How soon a song can be heard: 1 now, 0 while nobody knows yet whether it has a sound at all. */
  private near = (id: string): number => {
    if (!sounds(this.deps.store.get().songs[id])) return 0;
    return this.deps.finder.ready(id) ? 1 : 0.5;
  };

  /** Called whenever the search has found something out. */
  private tend = (): void => {
    const { store, finder } = this.deps;
    // The song at the top may just have turned out to have no sound.
    if (this.state.fresh && this.state.at && !this.playable(this.state.at.from, this.state.at.to)) this.check();
    const ws = store.get();
    const set = currentSet(ws);
    if (!set.auto || set.order.length < 3 || (this.firstOrder && this.fullOrder)) return;
    const { busy } = finder.progress();
    if (!this.firstOrder) {
      this.waitedFrom ??= this.now();
      const waited = this.now() - this.waitedFrom;
      // A published tempo and key say nothing about whether there is a sound, so only songs that were found count.
      const here = set.order.filter((id) => sortable(ws.songs[id]) && sounds(ws.songs[id])).length;
      if (busy === 0 || here === set.order.length || (here >= 2 && (here >= ENOUGH || waited >= FIRST_ORDER_AFTER_MS))) {
        this.waitedFrom = null;
        this.firstOrder = true;
        store.learn((w) => setOrder(w, growOrder(w, { settled: this.settled(), keyLock: this.keyLock, near: this.near })));
        if (this.state.starting) this.sound(true);
        else this.getFirstReady();
      } else if (waited < FIRST_ORDER_AFTER_MS) {
        this.orderTimer ??= setTimeout(() => {
          this.orderTimer = null;
          this.tend();
        }, FIRST_ORDER_AFTER_MS - waited);
      }
    }
    if (busy === 0 && !this.fullOrder) this.finalOrder();
  };

  /** The person did something with the page: rows had better not move just now. */
  stir(): void {
    this.lastStir = this.now();
  }

  /** The person is in the middle of something, such as dragging a song or looking at a dialog. */
  occupy(what: string, busy: boolean): void {
    if (busy) this.occupied.add(what);
    else this.occupied.delete(what);
    this.stir();
  }

  /** Every song is known, so the order can be made final: with the next press, or once nothing has moved for a while. */
  private finalOrder(): void {
    if (this.fullOrder || !this.firstOrder || !currentSet(this.deps.store.get()).auto) return;
    const left = QUIET_MS - (this.now() - this.lastStir);
    if (!this.occupied.size && left <= 0) {
      if (this.refine()) this.say('The songs below are arranged now.');
      return;
    }
    this.quietTimer ??= setTimeout(
      () => {
        this.quietTimer = null;
        if (this.deps.finder.progress().busy === 0) this.finalOrder();
      },
      Math.max(100, this.occupied.size ? QUIET_MS : left),
    );
  }

  /** Find the best order for everything below, leaving alone what is playing and what comes straight after. True when songs have moved. */
  private refine(): boolean {
    const { store } = this.deps;
    this.fullOrder = true;
    const before = currentSet(store.get());
    if (!before.auto) return false;
    const settled = this.settled();
    store.learn((ws) => setOrder(ws, bestOrder(ws, { settled: settled ? settled + 1 : 0, keyLock: this.keyLock })));
    this.getFirstReady();
    return currentSet(store.get()).order.some((id, i) => before.order[i] !== id);
  }

  /** The same, once the sound of a press has started. `again` is for when a song has left its place. */
  private refineSoon(again = false): void {
    const due = !this.fullOrder && this.firstOrder && this.deps.finder.progress().busy === 0;
    if (due || (again && this.fullOrder)) {
      setTimeout(() => {
        if (this.stops.length) this.refine();
      }, AFTER_PRESS_MS);
    }
  }

  // ── Playing ───────────────────────────────────────────────────────────────

  /** Cancel whatever was about to start by itself. */
  private hold(): void {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
  }

  /** True while it is still open which two songs come first. */
  private undecided(): boolean {
    const set = currentSet(this.deps.store.get());
    return this.state.fresh && !this.firstOrder && set.auto && set.order.length > 2;
  }

  /** The very first listen takes a little longer than those after it. */
  usualLength(): AuditionLength {
    return Object.values(this.deps.store.get().pairs).some((note) => note.heard) ? 'short' : 'first';
  }

  /** Play what is on the player. Call it from a press. */
  play(length: AuditionLength = this.usualLength()): void {
    // What the page has put here by itself is passed over when it has no sound. What somebody chose stays, and says why.
    this.sound(this.state.fresh, length);
  }

  private sound(passing: boolean, length: AuditionLength = this.usualLength()): void {
    const { at } = this.state;
    this.hold();
    if (!at) return;
    if (this.undecided()) {
      // Whichever two songs were pasted first seldom go together. In a moment it will be known which do.
      void this.deps.player.wake();
      this.set({ starting: true, listening: true });
      return this.tend();
    }
    this.before = null;
    this.justEnded = null;
    this.set({ fresh: false, starting: false, listening: true, over: false, news: null });
    // Settles the order in which others are offered here, before any answer can change it.
    this.followers(at.from);
    void this.deps.player.playPair(at.from, at.to, length).then(() => {
      if (passing && this.passOver(at)) return;
      if (this.deps.player.get().problem === 'blocked') this.set({ listening: false });
      this.getNextReady();
    });
  }

  /** A song that listening has come to turned out to have no sound: go on to one that has. */
  private passOver({ from, to }: Place): boolean {
    const { at, trying, joins, rolling } = this.state;
    const { now, problem } = this.deps.player.get();
    if (problem !== 'no-sound' || now?.kind !== 'pair' || now.from !== from || now.to !== to || at?.from !== from || at.to !== to) return false;
    const { phase } = this.deps.finder;
    // With the network gone, everything is stuck, and going on would only run to the end.
    if (!currentSet(this.deps.store.get()).order.some((id) => phase(id) !== 'stuck' && id !== from && id !== to)) return false;
    const silent = phase(to) === 'stuck' ? to : from;
    const what = `There is no sound for ${this.name(silent)}.`;
    if (joins.length > 1) this.playJoin(joins.slice(1), what);
    else if (trying && silent === to) this.tryNext(what);
    else {
      const next = this.open(this.index() + 1, rolling ? 'any' : 'unanswered');
      if (!next) return false;
      this.look(next.from, next.to);
      this.sayNext(what);
      this.playOn();
    }
    return true;
  }

  /** What an answer or a step leads to: the next sound, or silence for those who want to press play themselves. */
  private playOn(): void {
    const { at, quiet } = this.state;
    if (quiet) {
      this.stop();
      if (at) void this.deps.player.anticipate([[at.from, at.to]]);
    }
    // A late answer about the one before: this one is playing already.
    else if (!at || !this.deps.player.isOn(at.from, at.to)) this.sound(true);
  }

  stop(): void {
    this.hold();
    if (this.state.starting || this.state.listening) this.set({ starting: false, listening: false });
    this.deps.player.stop();
  }

  /** A call came in, or the screen went off. It does not start again by itself. */
  private interrupted = (): void => {
    this.hold();
    if (this.state.starting || this.state.listening) this.set({ starting: false, listening: false });
  };

  toggle(): void {
    if (this.sounding() || this.nextTimer || this.state.starting) this.stop();
    else if (this.state.news && this.state.joins.length) this.playJoins();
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
    this.justEnded = null;
    const trying = order[i + 1] !== to;
    const { at } = this.state;
    const tried = at?.from === from ? [...new Set([...this.state.tried, at.to])] : order[i + 1] ? [order[i + 1]] : [];
    this.heading = trying ? 'other' : 'on';
    this.set({ at: { from, to }, fresh: false, starting: false, news: null, trying, tried: tried.includes(to) ? tried : [...tried, to], joins: [], joinCount: 0, over: false, exhausted: false });
  }

  /** Play this one, because somebody asked for just this one. */
  playAt(from: string, to: string): void {
    this.look(from, to);
    this.sound(false);
    this.refineSoon();
  }

  /**
   * Exactly one change-over on or back, without answering. Back from a song that
   * is being tried is the one tried before it, and in the end the one whose
   * place it is. It plays while somebody is listening; otherwise it only moves.
   */
  step(by: 1 | -1, play = this.state.listening && !this.state.quiet): void {
    const { at, trying, tried, joins, over } = this.state;
    if (!at || (over && by > 0)) return;
    const arrive = (what: string) => {
      const { from, to } = this.state.at!;
      this.say(`${what} ${this.name(from)} into ${this.name(to)}.`);
      if (play) this.sound(true);
      else this.deps.player.stop();
      this.refineSoon();
    };
    if (over) {
      this.look(at.from, at.to);
      return arrive('Back to');
    }
    if (by > 0 && joins.length > 1) {
      const [[from, to]] = joins.slice(1);
      this.set({ at: { from, to }, tried: [to], joins: joins.slice(1), news: null, exhausted: false });
      return arrive('Next:');
    }
    const before = trying && by < 0 ? tried[tried.indexOf(at.to) - 1] : undefined;
    if (before !== undefined) {
      this.look(at.from, before);
      return arrive('Back to');
    }
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    const i = this.index();
    let j = i + by;
    let silent: string | undefined;
    while (j >= 0 && j < pairs.length && !this.playable(...pairs[j])) {
      silent ??= pairs[j].find((id) => this.deps.finder.phase(id) === 'stuck' && id !== at.to);
      j += by;
    }
    if (j < 0) return;
    if (j >= pairs.length) return this.finish();
    this.look(pairs[j][0], pairs[j][1]);
    arrive(`${silent ? `There is no sound for ${this.name(silent)}. ` : ''}${by > 0 ? 'Next:' : 'Back to'}`);
  }

  private sayNext(what: string): void {
    const { at } = this.state;
    this.say(at ? `${what} Next: ${this.name(at.from)} into ${this.name(at.to)}.` : what);
  }

  /** How many change-overs of the set work, and how many there are. */
  private tally(): { works: number; all: number } {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    return { works: pairs.filter(([a, b]) => this.note(a, b)?.verdict === 'works').length, all: pairs.length };
  }

  private finish(what = ''): void {
    const { works, all } = this.tally();
    this.stop();
    this.round = null;
    this.set({ over: true, joins: [], joinCount: 0, news: null, ends: this.state.ends + 1 });
    this.say(`${what} ${endWords(works, all)}`.trim());
    this.refineSoon();
  }

  /** Have the first sound ready, so that it starts at the press. */
  private getFirstReady(): void {
    const { at, fresh } = this.state;
    if (at && fresh && !this.undecided()) void this.deps.player.anticipate([[at.from, at.to]]);
  }

  /** Have both next sounds ready: the one for "works" and the one for "another". */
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
    const { at, trying, joins, joinCount, rolling, tried } = this.state;
    if (what.kind !== 'pair' || !at || what.from !== at.from || what.to !== at.to) return;
    const later = (go: () => void) => {
      this.hold();
      this.nextTimer = setTimeout(() => {
        this.nextTimer = null;
        go();
        this.justEnded = { at, trying, tried, joins, joinCount };
      }, BREATH_MS);
    };
    if (joins.length) {
      const [, ...rest] = joins;
      if (rest.length) later(() => this.playJoin(rest));
      else this.set({ joins: [], joinCount: 0 });
    } else if (rolling && !this.state.quiet) {
      if (this.heading === 'on') later(() => this.step(1, true));
      else if (tried.length < TRIES_ALONE) later(() => this.tryNext());
    }
    this.refineSoon();
  };

  setRolling(rolling: boolean): void {
    if (!rolling) this.hold();
    this.set({ rolling });
  }

  setQuiet(quiet: boolean): void {
    if (quiet) this.hold();
    this.set({ quiet });
  }

  // ── Answers ───────────────────────────────────────────────────────────────

  /**
   * Which change-over an answer is about: the one on the player, or the one
   * before it while this one has only just begun by itself. Until its second song
   * has come in there is nothing to say about it yet.
   */
  private meant(): Place | null {
    const { at } = this.state;
    const before = this.justEnded;
    if (!before || !at || !this.sounding()) return at;
    const p = this.deps.player.progress();
    if (p && p.elapsed >= p.inAt) return at;
    this.justEnded = null;
    this.heading = before.trying ? 'other' : 'on';
    this.set({ ...before, over: false, exhausted: false });
    if (before.at) this.remark(`That was about “${this.name(before.at.from)}” into “${this.name(before.at.to)}”.`, 'Noted for the one before.');
    return before.at;
  }

  private slip(): boolean {
    const now = this.now();
    if (now - this.lastAnswer < DOUBLE_PRESS_MS) return true;
    this.lastAnswer = now;
    return false;
  }

  private mark(): Mark {
    return { at: this.state.at, tried: this.state.tried };
  }

  /** On to the next change-over from a place on that wants an answer, or to the end. */
  private goOn(what: string, from: number): void {
    const { joins } = this.state;
    if (joins.length > 1) return this.playJoin(joins.slice(1), what);
    const next = this.open(from);
    if (!next) return this.finish(what);
    this.look(next.from, next.to);
    this.sayNext(what);
    this.playOn();
  }

  /** These two go together, and stay together. Goes on to the next change-over that wants an answer. */
  keep(): void {
    const { store } = this.deps;
    if (!this.state.at || this.state.over || this.slip()) return;
    const at = this.meant();
    if (!at) return;
    const { trying } = this.state;
    const { from, to } = at;
    const were = currentSet(store.get()).order;
    const leader = were[were.indexOf(to) - 1];
    const parted = trying && leader !== undefined && this.note(leader, to)?.verdict === 'works' ? leader : null;
    store.act(
      `“${this.name(from)}” into “${this.name(to)}” works`,
      (ws) => {
        let changed = trying ? bringBehind(ws, from, to) : ws;
        changed = notePair(changed, from, to, verdictOn(ws, from, to, 'works'));
        const set = currentSet(changed);
        if (set.auto && (trying || !this.fullOrder)) {
          // Everything kept behind it stays, and the rest finds new places from there on.
          const settled = set.order.indexOf(from) + 1 + chainFrom(changed, to).length;
          changed = setOrder(changed, growOrder(changed, { settled, keyLock: this.keyLock, near: this.near }));
        }
        return changed;
      },
      this.mark(),
    );
    this.round?.delete(pairKey(from, to));
    const { works, all } = this.tally();
    this.goOn(
      parted
        ? `Works. ${this.name(to)} comes after ${this.name(from)} now. It was kept after ${this.name(parted)}, and that place is open again.`
        : `Works. ${workCount(works, all)}.`,
      currentSet(store.get()).order.indexOf(to),
    );
    this.refineSoon(trying);
  }

  /** Hear the next best song in this place. Says nothing about the one that was heard. */
  another(): void {
    if (!this.state.at || this.state.over || this.slip()) return;
    if (!this.meant()) return;
    this.tryNext();
    this.refineSoon();
  }

  /** These two do not go together, which is remembered. On to the next change-over, or to the next song to try in this place. */
  reject(): void {
    if (!this.state.at || this.state.over || this.slip()) return;
    const at = this.meant();
    if (!at) return;
    const label = `“${this.name(at.from)}” into “${this.name(at.to)}” does not work`;
    this.deps.store.act(label, (ws) => notePair(ws, at.from, at.to, verdictOn(ws, at.from, at.to, 'no')), this.mark());
    this.round?.delete(pairKey(at.from, at.to));
    if (this.state.trying) this.tryNext('Doesn’t work.');
    else this.goOn('Doesn’t work.', this.index() + 1);
    this.refineSoon();
  }

  /** A good second choice for this place. It is remembered, the set stays as it is, and the next song gets its turn. */
  alsoWorks(): void {
    if (!this.state.at || !this.state.trying || this.state.over || this.slip()) return;
    const at = this.meant();
    if (!at || !this.state.trying) return;
    const label = `“${this.name(at.from)}” into “${this.name(at.to)}” works too`;
    this.deps.store.act(label, (ws) => notePair(ws, at.from, at.to, verdictOn(ws, at.from, at.to, 'works')), this.mark());
    this.tryNext('Also works.');
    this.refineSoon();
  }

  private tryNext(what = ''): void {
    const { at } = this.state;
    if (!at) return;
    const id = this.nextToTry();
    if (id) {
      this.tryLook(id, what);
      return this.playOn();
    }
    this.stop();
    this.set({ fresh: false, news: null, exhausted: true });
    this.say(`${what} No other song is left to try after ${this.name(at.from)}.`.trim());
  }

  private tryLook(id: string, what = '', from = this.state.at?.from): void {
    if (!from) return;
    this.look(from, id);
    this.heading = 'other';
    const fit = numbersFit(this.deps.store.get(), from, id, this.keyLock);
    this.say([what, `Trying ${this.name(id)}, number ${this.state.tried.indexOf(id) + 1} of ${this.followers(from).length}.`, fit && `${GRADE_NAME[fit.grade]}.`].filter(Boolean).join(' '));
  }

  /** Put the place after a song on the player, to choose what comes there. Makes no sound. */
  explore(id: string): void {
    const { order } = currentSet(this.deps.store.get());
    const i = order.indexOf(id);
    if (i < 0) return;
    const to = order[i + 1] ?? this.followers(id)[0]?.id;
    if (!to) return;
    this.stop();
    this.look(id, to);
    void this.deps.player.anticipate([[id, to]]);
  }

  /** Hear a particular song in this place, or after another song of the set. */
  tryOut(id: string, from = this.state.at?.from): void {
    this.tryLook(id, '', from);
    this.sound(false);
    this.refineSoon();
  }

  /**
   * What could follow a song, best first. In an order of the person's own it
   * would stand before the song that is there now, so it has to lead on to that.
   */
  followers(from: string): FollowUp[] {
    const ws = this.deps.store.get();
    const { order, auto } = currentSet(ws);
    const there = order[order.indexOf(from) + 1];
    const { keyLock } = this;
    const now = followUps(ws, from, { into: auto ? undefined : there, keyLock });
    const all = auto || !there ? now : [...now, ...followUps(ws, from, { keyLock }).filter((f) => f.id === there)];
    const known = all.filter((f) => f.fit).length;
    if (this.ranking?.from !== from || this.ranking.known !== known) this.ranking = { from, known, ids: all.sort((x, y) => y.rank - x.rank).map((f) => f.id) };
    const place = new Map(this.ranking.ids.map((id, i) => [id, i]));
    return all.sort((x, y) => (place.get(x.id) ?? Infinity) - (place.get(y.id) ?? Infinity) || y.rank - x.rank);
  }

  /** The song that another one is kept after, unless that is the song in question. */
  keptAfter(id: string, from: string): string | null {
    const ws = this.deps.store.get();
    const { order } = currentSet(ws);
    const i = order.indexOf(id);
    const leader = i > 0 ? order[i - 1] : undefined;
    return leader !== undefined && leader !== from && ws.pairs[pairKey(leader, id)]?.verdict === 'works' ? leader : null;
  }

  private nextToTry(): string | null {
    const { at, tried } = this.state;
    if (!at) return null;
    const ws = this.deps.store.get();
    const tied = (id: string) => this.keptAfter(id, at.from) !== null || chainFrom(ws, id).includes(at.from);
    const free = this.followers(at.from).filter((f) => !tried.includes(f.id) && f.id !== at.to && f.rank > -1 && !tied(f.id));
    // One that can play now beats a slightly better one that cannot yet.
    const soon = free.find((f) => ['ready', 'resting'].includes(this.deps.finder.phase(f.id)));
    return (soon ?? free.find((f) => this.deps.finder.phase(f.id) !== 'stuck'))?.id ?? null;
  }

  /** Take back that two songs belong together, or that they do not. */
  forget(from: string, to: string): void {
    this.deps.store.act(`Cleared ${this.name(from)} into ${this.name(to)}`, (ws) => notePair(ws, from, to, { verdict: undefined, clips: undefined }), this.mark());
    this.say('Your answer is cleared.');
  }

  // ── How it is mixed ───────────────────────────────────────────────────────

  /** Hear the change-over at another place in the two songs. */
  anotherSpot(spots: number): void {
    const { at } = this.state;
    if (!at || spots < 2) return;
    const spot = ((this.note(at.from, at.to)?.spot ?? 0) + 1) % spots;
    this.deps.store.act('Tried another spot', (ws) => notePair(ws, at.from, at.to, { spot: spot || undefined }), this.mark());
    this.say(`Spot ${spot + 1} of ${spots}.`);
    this.sound(false);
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
      this.shifting = { from, to, id: by < 0 ? from : to, times: 0 };
    }
    const { id } = this.shifting;
    const shift = ((this.deps.store.get().songs[id]?.fix?.shift ?? 0) + 1) % 4;
    this.deps.finder.fix(id, { shift });
    this.sound(false, this.deps.player.get().length);
    const back = (this.shifting.times = (this.shifting.times + 1) % 4) === 0;
    this.say(back ? `${this.name(id)} is back where it started.` : `Moved ${this.name(id)} by one beat.`);
    if (back) this.remark(`“${this.name(id)}” is back where it started.`, 'Back where it started.');
    else this.remark(`Moved “${this.name(id)}” by one beat. Press again if it still clashes.`, 'Moved by one beat.');
    return id;
  }

  /** Choosing never starts sound. What is already playing starts again with the change. */
  setStyle(style: MixStyle): void {
    const { at } = this.state;
    if (!at) return;
    this.deps.store.act('Changed how it is mixed', (ws) => notePair(ws, at.from, at.to, { style: style === 'auto' ? undefined : style, spot: undefined }), this.mark());
    if (this.sounding()) this.sound(false, this.deps.player.get().length);
  }

  // ── Moving songs ──────────────────────────────────────────────────────────

  /** Change the order by hand, line up the change-overs this has made, and say what has changed. */
  private rearrangedByHand(label: string, change: (ws: Workspace) => Workspace, kind: News['kind'], what: () => string): boolean {
    const { store } = this.deps;
    const were = changeOvers(currentSet(store.get()));
    const before = (this.before ??= new Set(were.map(([a, b]) => pairKey(a, b))));
    if (!store.act(label, change, this.mark())) return false;
    const pairs = changeOvers(currentSet(store.get()));
    const joins = pairs.filter(([a, b]) => !before.has(pairKey(a, b)) && !this.note(a, b)?.verdict);
    this.stop();
    const lines = [what()];
    if (joins.length) lines.push(joins.length === 1 ? '1 new transition.' : `${joins.length} new transitions.`);
    if (kind === 'moved') {
      for (const [a, b] of were) {
        if (this.note(a, b)?.verdict === 'works' && !pairs.some(([c, d]) => c === a && d === b)) lines.push(`“${this.name(a)}” and “${this.name(b)}” worked together. They are apart now.`);
      }
    }
    const news = { kind, lines };
    if (joins.length) {
      const [[from, to]] = joins;
      this.set({ at: { from, to }, fresh: false, trying: false, tried: [to], joins, joinCount: joins.length, over: false, exhausted: false, news });
      void this.deps.player.anticipate(joins.slice(0, 2));
    } else this.set({ fresh: false, joins: [], joinCount: 0, over: false, news });
    return true;
  }

  /** Put a song at a place in the order, counted from 0. */
  move(id: string, index: number): void {
    const { store } = this.deps;
    const { order } = currentSet(store.get());
    const place = Math.max(0, Math.min(order.length - (order.includes(id) ? 1 : 0), index));
    const was = order.indexOf(id);
    if (!this.rearrangedByHand(`Moved ${this.name(id)} to ${place + 1}`, (ws) => placeSong(ws, id, place), 'moved', () => (was < 0 ? `“${this.name(id)}” is back, as number ${place + 1}.` : `“${this.name(id)}” is number ${place + 1} now.`))) return;
    const total = currentSet(store.get()).order.length;
    // With fewer than two songs below it there is nothing to sort.
    this.set({ moved: total - place > 2 ? id : null });
    this.say([`${this.name(id)} is now number ${place + 1} of ${total}.`, ...this.state.news!.lines.slice(1)].join(' '));
  }

  /** Put everything below a song in the order that mixes best from there. What lies above it stays, and so does it. */
  arrangeBelow(id: string): void {
    const { store } = this.deps;
    const i = currentSet(store.get()).order.indexOf(id);
    if (i < 0) return;
    this.stop();
    store.act(`Arranged the songs below ${this.name(id)}`, (ws) => setOrder(ws, bestOrder(ws, { settled: i + 1, keyLock: this.keyLock })), this.mark());
    this.restart({ kind: 'arranged', lines: [`The songs below “${this.name(id)}” are arranged.`, 'What works stayed together.'] });
  }

  aside(id: string): void {
    if (this.rearrangedByHand(`Set ${this.name(id)} aside`, (ws) => setAside(ws, id), 'aside', () => `“${this.name(id)}” is set aside.`)) this.say(this.state.news!.lines.join(' '));
  }

  /** Two songs that are known to go together come into this set. */
  addPair(from: string, to: string): void {
    const names = `“${this.name(from)}” and “${this.name(to)}”`;
    if (!this.rearrangedByHand(`Added ${names}`, (ws) => addPair(ws, from, to), 'moved', () => `${names} are in the set now.`)) return;
    this.say(this.state.news!.lines.join(' '));
  }

  /** Take a song out of the set altogether. */
  remove(id: string): void {
    const name = this.name(id);
    if (this.rearrangedByHand(`Removed ${name}`, (ws) => removeSong(ws, id), 'aside', () => `“${name}” is removed.`)) this.say(this.state.news!.lines.join(' '));
  }

  /** Set several songs aside in one step. */
  asideAll(ids: string[]): void {
    const { store } = this.deps;
    if (ids.length < 2) return ids.forEach((id) => this.aside(id));
    const left = currentSet(store.get()).order.filter((id) => !ids.includes(id));
    this.stop();
    store.act(`Set ${ids.length} songs aside`, (ws) => setOrder(ws, left), this.mark());
    this.restart({ kind: 'aside', lines: [`${ids.length} songs are set aside.`, `${left.length} ${left.length === 1 ? 'is' : 'are'} left in the set.`] });
  }

  /** Play the change-overs a move has made, one after another. */
  playJoins(): void {
    const { joins } = this.state;
    if (!joins.length) return;
    this.toJoin(joins);
    this.sound(true);
  }

  private toJoin(joins: [string, string][]): void {
    const [from, to] = joins[0];
    this.heading = 'on';
    this.set({ at: { from, to }, fresh: false, trying: false, tried: [to], joins, over: false, exhausted: false });
  }

  /** On to the next of the change-overs a move has made. */
  private playJoin(joins: [string, string][], what = ''): void {
    this.toJoin(joins);
    if (what) this.sayNext(what);
    this.playOn();
  }

  /**
   * Something about a song was changed elsewhere, such as which recording it is.
   * The change-over it matters to comes on the player, which says what changed:
   * the one it was on, else the one into the song, else the one out of it.
   */
  tellOf(id: string, news: News): void {
    this.stop();
    const { at } = this.state;
    const { order } = currentSet(this.deps.store.get());
    const i = order.indexOf(id);
    const place: Place | null =
      at && (at.from === id || at.to === id) ? at : i > 0 ? { from: order[i - 1], to: id } : i === 0 && order.length > 1 ? { from: id, to: order[1] } : null;
    if (place && place !== at) this.look(place.from, place.to);
    this.set({ news, fresh: false, over: false });
    this.say(news.lines.join(' '));
    if (place) void this.deps.player.anticipate([[place.from, place.to]]);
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
        return setOrder(shaped, bestOrder(shaped, { keyLock: this.deps.player.keyLock }));
      },
      this.mark(),
    );
    this.firstOrder = this.fullOrder = true;
    const { works } = this.tally();
    this.restart({ kind: 'arranged', lines: works ? ['Arranged again.', 'What works stayed together.'] : ['Arranged by speed, key and energy.'] });
  }

  useMyOrder(): void {
    this.deps.store.act('Kept your own order', (ws) => setAuto(ws, false), this.mark());
  }

  usePastedOrder(): void {
    this.stop();
    this.deps.store.act('Went back to the order you pasted', orderAsPasted, this.mark());
    this.restart({ kind: 'arranged', lines: ['The songs are in the order you pasted.'] });
  }

  private restart(news: News | null = null): void {
    this.round = null;
    this.set({ at: this.top(), fresh: true, trying: false, tried: [], joins: [], joinCount: 0, over: false, exhausted: false, moved: null, news });
    if (news) this.say(news.lines.join(' '));
    this.getFirstReady();
  }

  /** From the end of the set: give everything that was not kept new neighbours, and play only what is new. */
  rearrangeRest(): void {
    this.arrange();
    const next = this.open(0, 'unheard') ?? this.open(0);
    if (!next) return;
    this.look(next.from, next.to);
    this.sayNext('Arranged again. What works stayed together.');
    this.sound(true);
  }

  /** From the end of the set: go once more through everything that does not work, or was left open. */
  hearRest(): void {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    this.round = new Set(pairs.filter(([a, b]) => this.note(a, b)?.verdict !== 'works').map(([a, b]) => pairKey(a, b)));
    const next = this.open(0);
    if (!next) return;
    this.look(next.from, next.to);
    this.sound(true);
  }

  /** From the first change-over to the last without stopping, whatever was said about them. */
  hearAll(): void {
    const next = this.open(0, 'any');
    if (!next) return;
    this.setRolling(true);
    this.look(next.from, next.to);
    this.sound(true);
  }

  /** The set is long enough: everything below a place is set aside. */
  endAt(id: string): void {
    const { store } = this.deps;
    const { order } = currentSet(store.get());
    const i = order.indexOf(id);
    if (i < 0 || i === order.length - 1) return;
    this.stop();
    store.act(`Ended the set with “${this.name(id)}”`, (ws) => setOrder(ws, order.slice(0, i + 1)), this.mark());
    const n = order.length - 1 - i;
    this.restart({ kind: 'aside', lines: [`The set ends with “${this.name(id)}” now.`, `${n} ${n === 1 ? 'song is' : 'songs are'} set aside.`] });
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
    this.before = null;
    this.stop();
    const mark = this.deps.store.returned as Mark | undefined;
    if (mark?.at) {
      this.look(mark.at.from, mark.at.to);
      this.set({ tried: mark.tried });
    }
    this.set({ news: null, moved: null });
    this.check();
    this.say(`${word}: ${label}.`);
  }
}
