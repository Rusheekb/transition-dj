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
  verdictOn,
  type PairNote,
  type Workspace,
} from './model';
import type { Player, Playing } from './player';
import type { SetStore } from './store';

/**
 * Going through a set one change-over at a time.
 *
 * The question is always whether two songs go together. "Works" keeps them
 * together and goes on; "Try another" plays the next best song in the same
 * place. Trying changes nothing in the set until something works, and says
 * nothing about the song that was left: only what somebody actually said is
 * remembered.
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
}

export interface RunDeps {
  store: SetStore;
  finder: Pick<Finder, 'phase' | 'progress' | 'subscribe' | 'ready' | 'fix'>;
  player: Pick<Player, 'playPair' | 'stop' | 'get' | 'anticipate' | 'onFinished' | 'isOn' | 'wake' | 'progress'> & Partial<Pick<Player, 'keyLock'>>;
  now?: () => number;
}

interface Mark {
  at: Place | null;
  tried: string[];
}

const START: RunState = { at: null, trying: false, tried: [], joins: [], joinCount: 0, starting: false, rolling: false, quiet: false, over: false, exhausted: false, moved: null, said: { text: '', n: 0 } };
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
  /** The change-over that ended just before this one began by itself. People answer a moment late. */
  private justEnded: Place | null = null;
  /** Follow-ups in the order they had when this place was reached, so that the list does not move while it is used. */
  private ranking: { from: string; known: number; ids: string[] } | null = null;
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
    this.getFirstReady();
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

  /** Whether both songs have a sound, or may still get one. */
  private playable(from: string, to: string): boolean {
    return this.deps.finder.phase(from) !== 'stuck' && this.deps.finder.phase(to) !== 'stuck';
  }

  /** The first change-over from a place on that still wants an answer. Those with a silent song are passed over. */
  private open(start: number, fresh = false): Place | null {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    for (let i = Math.max(0, start); i < pairs.length; i++) {
      const [from, to] = pairs[i];
      const note = this.note(from, to);
      if (!note?.verdict && !(fresh && note?.heard) && this.playable(from, to)) return { from, to };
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
    if (set.id !== this.setId) {
      this.setId = set.id;
      this.size = 0;
      this.touched = false;
      this.firstOrder = this.fullOrder = set.order.length > 1 && this.decided(ws);
      this.hold();
      this.deps.player.stop();
      this.set({ ...START, rolling: this.state.rolling, quiet: this.state.quiet, said: this.state.said, at: this.top() });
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
    // The song at the top may just have turned out to have no sound.
    if (!this.touched && this.state.at && !this.playable(this.state.at.from, this.state.at.to)) this.check();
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
        store.learn((w) => setOrder(w, growOrder(w, { settled: this.settled(), keyLock: this.deps.player.keyLock })));
        if (this.state.starting) this.play();
        else this.getFirstReady();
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
    store.learn((ws) => setOrder(ws, bestOrder(ws, { settled: settled ? settled + 1 : 0, keyLock: this.deps.player.keyLock })));
  }

  // ── Playing ───────────────────────────────────────────────────────────────

  /** Cancel whatever was about to start by itself. */
  private hold(): void {
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.nextTimer = null;
  }

  /** True while it is still open which two songs come first. */
  private undecided(): boolean {
    return !this.touched && !this.firstOrder && currentSet(this.deps.store.get()).auto && currentSet(this.deps.store.get()).order.length > 2;
  }

  /** The very first listen takes a little longer than those after it. */
  usualLength(): AuditionLength {
    return Object.values(this.deps.store.get().pairs).some((note) => note.heard) ? 'short' : 'first';
  }

  /** Play what is on the player. Call it from a press. */
  play(length: AuditionLength = this.usualLength()): void {
    const { at } = this.state;
    this.hold();
    if (!at) return;
    if (this.undecided()) {
      // Whichever two songs were pasted first seldom go together. In a moment it will be known which do.
      void this.deps.player.wake();
      this.set({ starting: true });
      return this.tend();
    }
    this.touched = true;
    this.before = null;
    this.justEnded = null;
    if (this.state.over || this.state.starting) this.set({ over: false, starting: false });
    // Settles the order in which others are offered here, before any answer can change it.
    this.followers(at.from);
    void this.deps.player.playPair(at.from, at.to, length).then(() => {
      if (!this.passOver(at)) this.getNextReady();
    });
  }

  /** A song that was still being looked for turned out to have no sound: go on to one that has. */
  private passOver({ from, to }: Place): boolean {
    const { at, trying, joins } = this.state;
    const { now, problem } = this.deps.player.get();
    if (problem !== 'no-sound' || now?.kind !== 'pair' || now.from !== from || now.to !== to || at?.from !== from || at.to !== to) return false;
    const { phase } = this.deps.finder;
    // With the network gone, everything is stuck, and going on would only run to the end.
    if (joins.length || !currentSet(this.deps.store.get()).order.some((id) => phase(id) !== 'stuck' && id !== from && id !== to)) return false;
    const silent = phase(to) === 'stuck' ? to : from;
    if (trying && silent === to) this.tryNext();
    else {
      const next = this.open(this.index() + 1);
      if (!next) return false;
      this.look(next.from, next.to);
      this.play();
    }
    this.say(`There is no sound for ${this.name(silent)}. Going on to the next.`);
    return true;
  }

  /** What an answer leads to: the next sound, or silence for those who want to press play themselves. */
  private playOn(): void {
    const { at, quiet } = this.state;
    if (quiet) {
      this.stop();
      if (at) void this.deps.player.anticipate([[at.from, at.to]]);
    }
    // A late answer about the one before: this one is playing already.
    else if (!at || !this.deps.player.isOn(at.from, at.to)) this.play();
  }

  stop(): void {
    this.hold();
    if (this.state.starting) this.set({ starting: false });
    this.deps.player.stop();
  }

  toggle(): void {
    if (this.sounding() || this.nextTimer || this.state.starting) this.stop();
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
    this.justEnded = null;
    const trying = order[i + 1] !== to;
    const { at } = this.state;
    const tried = at?.from === from ? [...new Set([...this.state.tried, at.to])] : order[i + 1] ? [order[i + 1]] : [];
    this.heading = trying ? 'other' : 'on';
    this.set({ starting: false, at: { from, to }, trying, tried: tried.includes(to) ? tried : [...tried, to], joins: [], joinCount: 0, over: false, exhausted: false });
  }

  /** Play this one. Asking for it again takes back that it does not work. */
  playAt(from: string, to: string): void {
    if (this.note(from, to)?.verdict === 'no') this.deps.store.learn((ws) => notePair(ws, from, to, { verdict: undefined }));
    this.look(from, to);
    this.play();
  }

  /** Step to the change-over before or after, without answering. Sounds only if something was sounding. */
  step(by: 1 | -1, play = this.sounding() || this.nextTimer !== null): void {
    const pairs = changeOvers(currentSet(this.deps.store.get()));
    const i = this.index();
    // Leaving a song that was only being tried puts back the one whose place it is.
    let j = this.state.trying && by < 0 ? i : i + by;
    while (j >= 0 && j < pairs.length && !this.playable(...pairs[j])) j += by;
    if (j < 0) return;
    if (j >= pairs.length) return this.finish();
    this.heading = 'on';
    this.look(pairs[j][0], pairs[j][1]);
    if (play) this.play();
    else this.deps.player.stop();
  }

  /** Leave this place as it is, without an answer, and go on to the next that wants one. */
  skip(): void {
    if (!this.state.at || this.state.over || this.slip()) return;
    const next = this.open(this.index() + 1);
    this.touched = true;
    if (!next) return this.finish();
    this.heading = 'on';
    this.look(next.from, next.to);
    this.sayNext('Skipped.');
    this.playOn();
  }

  private sayNext(what: string): void {
    const { at } = this.state;
    this.say(at ? `${what} Next: ${this.name(at.from)} into ${this.name(at.to)}.` : what);
  }

  private finish(): void {
    this.stop();
    this.set({ over: true, joins: [], joinCount: 0 });
  }

  /** Have the first sound ready, so that it starts at the press. */
  private getFirstReady(): void {
    const { at } = this.state;
    if (at && !this.touched && !this.undecided()) void this.deps.player.anticipate([[at.from, at.to]]);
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
    const { at, joins, rolling, tried } = this.state;
    if (what.kind !== 'pair' || !at || what.from !== at.from || what.to !== at.to) return;
    const later = (go: () => void) => {
      this.hold();
      this.nextTimer = setTimeout(() => {
        this.nextTimer = null;
        go();
        this.justEnded = at;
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
    this.look(before.from, before.to);
    return this.state.at;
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

  /** These two go together, and stay together. Goes on to the next change-over that wants an answer. */
  keep(): void {
    const { store } = this.deps;
    if (!this.state.at || this.state.over || this.slip()) return;
    const at = this.meant();
    if (!at) return;
    const { trying } = this.state;
    const { from, to } = at;
    const label = `“${this.name(from)}” into “${this.name(to)}” works`;
    if (this.state.joins.length > 1 && !trying) {
      store.act(label, (ws) => notePair(ws, from, to, verdictOn(ws, from, to, 'works')), this.mark());
      return this.playJoin(this.state.joins.slice(1));
    }
    let next: Place | null = null;
    store.act(
      label,
      (ws) => {
        let changed = trying ? bringBehind(ws, from, to) : ws;
        changed = notePair(changed, from, to, verdictOn(ws, from, to, 'works'));
        const set = currentSet(changed);
        if (set.auto) {
          // Everything kept behind it stays, and the rest finds new places from there on.
          const settled = set.order.indexOf(from) + 1 + chainFrom(changed, to).length;
          if (trying || !this.fullOrder) changed = setOrder(changed, growOrder(changed, { settled, keyLock: this.deps.player.keyLock }));
        }
        return changed;
      },
      this.mark(),
    );
    this.touched = true;
    const i = currentSet(store.get()).order.indexOf(to);
    next = this.open(i);
    const pairs = changeOvers(currentSet(store.get()));
    const kept = pairs.filter(([a, b]) => this.note(a, b)?.verdict === 'works').length;
    const count = `${kept} of ${pairs.length} ${kept === 1 ? 'works' : 'work'}.`;
    if (!next) {
      this.say(`Works. ${count}`);
      return this.finish();
    }
    this.heading = 'on';
    this.look(next.from, next.to);
    this.sayNext(`Works. ${count}`);
    this.playOn();
    if (trying && this.fullOrder) setTimeout(() => this.refine(), 200);
  }

  /** Hear the next best song in this place. Says nothing about the one that was heard. */
  another(): void {
    if (!this.state.at || this.state.over || this.slip()) return;
    if (this.meant()) this.tryNext();
  }

  /** These two do not go together, which is remembered. Then as `another`. */
  reject(): void {
    if (!this.state.at || this.state.over || this.slip()) return;
    const at = this.meant();
    if (!at) return;
    const label = `“${this.name(at.from)}” into “${this.name(at.to)}” does not work`;
    this.deps.store.act(label, (ws) => notePair(ws, at.from, at.to, verdictOn(ws, at.from, at.to, 'no')), this.mark());
    this.tryNext();
  }

  /** A good second choice for this place. It is remembered, and the set stays as it is. */
  alsoWorks(): void {
    if (!this.state.at || !this.state.trying || this.slip()) return;
    const at = this.meant();
    if (!at) return;
    const label = `“${this.name(at.from)}” into “${this.name(at.to)}” works too`;
    this.deps.store.act(label, (ws) => notePair(ws, at.from, at.to, verdictOn(ws, at.from, at.to, 'works')), this.mark());
    this.say(`${label}. The set stays as it was.`);
  }

  private tryNext(): void {
    const id = this.nextToTry();
    this.touched = true;
    if (id) {
      this.tryLook(id);
      return this.playOn();
    }
    this.stop();
    this.set({ exhausted: true });
    this.say('No other song left to try here.');
  }

  private tryLook(id: string): void {
    const { at } = this.state;
    if (!at) return;
    this.look(at.from, id);
    this.heading = 'other';
    this.say(`Trying ${this.name(id)}, number ${this.state.tried.indexOf(id) + 1}.`);
  }

  /** Hear a particular song in this place. */
  tryOut(id: string): void {
    this.tryLook(id);
    this.play();
  }

  /**
   * What could follow a song, best first. In an order of the person's own it
   * would stand before the song that is there now, so it has to lead on to that.
   */
  followers(from: string): FollowUp[] {
    const ws = this.deps.store.get();
    const { order, auto } = currentSet(ws);
    const there = order[order.indexOf(from) + 1];
    const { keyLock } = this.deps.player;
    const now = followUps(ws, from, { into: auto ? undefined : there, keyLock });
    const all = auto || !there ? now : [...now, ...followUps(ws, from, { keyLock }).filter((f) => f.id === there)];
    const known = all.filter((f) => f.fit).length;
    if (this.ranking?.from !== from || this.ranking.known !== known) this.ranking = { from, known, ids: all.sort((x, y) => y.rank - x.rank).map((f) => f.id) };
    const place = new Map(this.ranking.ids.map((id, i) => [id, i]));
    return all.sort((x, y) => (place.get(x.id) ?? Infinity) - (place.get(y.id) ?? Infinity) || y.rank - x.rank);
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
    // One that can play now beats a slightly better one that cannot yet.
    const soon = free.find((f) => ['ready', 'resting'].includes(this.deps.finder.phase(f.id)));
    return (soon ?? free.find((f) => this.deps.finder.phase(f.id) !== 'stuck'))?.id ?? null;
  }

  /** Take back that two songs belong together, or that they do not. */
  forget(from: string, to: string): void {
    this.deps.store.act(`Cleared ${this.name(from)} into ${this.name(to)}`, (ws) => notePair(ws, from, to, { verdict: undefined, clips: undefined }), this.mark());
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
    if (!this.rearrangedByHand(`Moved ${this.name(id)} to ${place + 1}`, (ws) => placeSong(ws, id, place))) return;
    const total = currentSet(store.get()).order.length;
    // With fewer than two songs below it there is nothing to sort.
    this.set({ moved: total - place > 2 ? id : null });
    this.say(`${this.name(id)} is now number ${place + 1} of ${total}.`);
  }

  /** Put everything below a song in the order that mixes best from there. What lies above it stays, and so does it. */
  arrangeBelow(id: string): void {
    const { store } = this.deps;
    const i = currentSet(store.get()).order.indexOf(id);
    if (i < 0) return;
    this.stop();
    store.act(`Sorted the songs below ${this.name(id)}`, (ws) => setOrder(ws, bestOrder(ws, { settled: i + 1, keyLock: this.deps.player.keyLock })), this.mark());
    this.restart();
    this.set({ moved: null });
    this.say(`The songs below ${this.name(id)} are sorted.`);
  }

  aside(id: string): void {
    if (this.rearrangedByHand(`Set ${this.name(id)} aside`, (ws) => setAside(ws, id))) this.say(`${this.name(id)} is set aside.`);
  }

  /** Set several songs aside in one step. */
  asideAll(ids: string[]): void {
    const { store } = this.deps;
    if (ids.length < 2) return ids.forEach((id) => this.aside(id));
    const left = currentSet(store.get()).order.filter((id) => !ids.includes(id));
    this.stop();
    store.act(`Set ${ids.length} songs aside`, (ws) => setOrder(ws, left), this.mark());
    this.restart();
    this.say(`${ids.length} songs are set aside. ${left.length} ${left.length === 1 ? 'is' : 'are'} left in the set.`);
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
        return setOrder(shaped, bestOrder(shaped, { keyLock: this.deps.player.keyLock }));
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
    this.set({ at: this.top(), trying: false, tried: [], joins: [], joinCount: 0, over: false, exhausted: false, moved: null });
  }

  /** From the end of the set: give everything that was not kept new neighbours, and play only what is new. */
  rearrangeRest(): void {
    this.arrange();
    const next = this.open(0, true) ?? this.open(0);
    if (!next) return;
    this.look(next.from, next.to);
    this.play();
  }

  /** From the end of the set: hear once more what does not work yet, all of it open again. */
  hearRest(): void {
    this.deps.store.learn((ws) => changeOvers(currentSet(ws)).reduce((w, [a, b]) => (w.pairs[pairKey(a, b)]?.verdict === 'no' ? notePair(w, a, b, { verdict: undefined }) : w), ws));
    const next = this.open(0);
    if (next) this.playAt(next.from, next.to);
  }

  /** The set is long enough: everything below a place is set aside. */
  endAt(id: string): void {
    const { store } = this.deps;
    const { order } = currentSet(store.get());
    const i = order.indexOf(id);
    if (i < 0 || i === order.length - 1) return;
    this.stop();
    store.act(`Ended the set with “${this.name(id)}”`, (ws) => setOrder(ws, order.slice(0, i + 1)), this.mark());
    this.say(`The set ends with ${this.name(id)}. ${order.length - 1 - i} songs are set aside.`);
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
