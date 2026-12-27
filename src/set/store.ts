import { currentSet, emptyWorkspace, newId, readWorkspace, tidy, touchSet, type DjSet, type PairNote, type SetSong, type Workspace } from './model';

/**
 * Holds the workspace: tells the page when it changes, undoes and redoes what
 * the person did, and keeps it in this browser.
 *
 * Undo covers decisions (order, crate, verdicts, names, which recording to use)
 * and not facts found out meanwhile, so undoing a move never un-finds a song.
 */

const KEY = 'transition-dj:sets';
/** What was there and could not be read, for whoever can repair it. */
const DAMAGED_KEY = `${KEY}:damaged`;
const UNDO_LIMIT = 100;
/** What is found out comes in quick succession and is saved together. */
const SAVE_AFTER_MS = 300;

interface Step {
  /** What was done, in the past tense: "Moved Glue to 4". */
  label: string;
  /** Where the person was at the time, to go back to when it is undone. */
  mark?: unknown;
  sets: DjSet[];
  current: string;
  pairs: Record<string, PairNote>;
  /** Songs the step itself changed, as they were before it. */
  songs: Record<string, SetSong>;
  /** Steps with the same group are undone together: twenty files dropped at once. */
  group?: string;
}

/** Songs that are in both, and not the same any more. */
function changedSongs(before: Workspace, after: Workspace): Record<string, SetSong> {
  if (before.songs === after.songs) return {};
  return Object.fromEntries(Object.entries(before.songs).filter(([id, song]) => after.songs[id] && after.songs[id] !== song));
}

/** The parts of localStorage used, so tests can hand in their own. */
export type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // blocked by the browser's privacy settings
  }
}

/** What a text holds that was saved, or whether a later version of this page saved it, which goes by a higher number. */
function readSaved(raw: string): Workspace | 'later' | null {
  try {
    const data: unknown = JSON.parse(raw);
    const v = (data as { v?: unknown } | null)?.v;
    return typeof v === 'number' && v > 1 ? 'later' : readWorkspace(data);
  } catch {
    return null;
  }
}

export class SetStore {
  private ws: Workspace;
  private listeners = new Set<() => void>();
  private past: Step[] = [];
  private future: Step[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** What this tab last wrote or read, to tell another tab's changes from its own. */
  private lastSaved: string | null = null;
  /** What had been done last, at every earlier time. A tab that still saves one of these has not heard of what was done since. */
  private gone = new Set<string>();
  /** What was last saved again because of that. Never twice, or two tabs could go on like this forever. */
  private insisted: string | undefined;
  /** False when the browser would not keep the last save. */
  saved = true;
  /** What is wrong with the sets that are saved in this browser: a later version of this page has saved them, or they cannot be read. */
  trouble: 'later' | 'damaged' | null = null;
  /** Nothing is saved, because that would destroy what is there. */
  private locked = false;
  /** The mark of the step that was last undone or redone. */
  returned: unknown = undefined;
  /** Grows with every step that is taken, taken back or done again. While it stays the same, Undo is still about the same step. */
  turns = 0;
  /** Called when songs may have become others than they were: after undoing, and when another tab has saved. */
  onSwitched: (() => void) | null = null;

  /** Nothing had been saved in this browser when the page was opened. */
  readonly isNew: boolean;

  constructor(private storage: Storage | null = browserStorage()) {
    const saved = this.load();
    this.isNew = saved === null;
    this.ws = saved ?? emptyWorkspace();
  }

  get = (): Workspace => this.ws;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Whether what is here came from another tab, and nobody has done anything in this one since. */
  borrowed = false;
  /** Whether somebody did something here that is not saved yet. */
  private unsaved = false;

  /** Something the person did. Can be undone. */
  act(label: string, change: (ws: Workspace) => Workspace, mark?: unknown, group?: string): boolean {
    let next = change(this.ws);
    if (next === this.ws) return false;
    // An answer belongs to two songs and not to a set, but it was given while working on this one.
    if (next.sets === this.ws.sets && next.current === this.ws.current && next.pairs !== this.ws.pairs) next = touchSet(next);
    const songs = changedSongs(this.ws, next);
    const last = this.past.at(-1);
    if (group !== undefined && last?.group === group) {
      last.songs = { ...songs, ...last.songs };
      last.label = label;
    } else {
      this.past.push({ ...this.snapshot(label, mark), songs, group });
      this.turns++;
    }
    if (this.past.length > UNDO_LIMIT) this.past.shift();
    this.future = [];
    this.replace(this.named(next), true);
    return true;
  }

  /** The steps there are now, for something that begins now and is done later. */
  steps = (): readonly unknown[] => [...this.past];

  /**
   * Something that was begun when there were only the steps in `since`, and the
   * groups in it were on their way, is done now: a file has been read. Undo
   * first takes back what somebody has done meanwhile, or done again, and Redo
   * is still there. `label` is told whether this is a step of its own or goes
   * to an earlier one of the same group.
   */
  finish(change: (ws: Workspace) => Workspace, { since = this.past, group, label }: { since?: readonly unknown[]; group: string; label: (own: boolean) => string }): void {
    const next = change(this.ws);
    if (next === this.ws) return;
    const songs = changedSongs(this.ws, next);
    /** How many steps there are up to the last one that is meant. */
    const upTo = (meant: (step: Step) => boolean) => {
      let n = this.past.length;
      while (n > 0 && !meant(this.past[n - 1])) n--;
      return n;
    };
    const known = upTo((step) => step.group === group);
    const its: Step | undefined = this.past[known - 1];
    let place = known || upTo((step) => since.includes(step));
    // Files that were dropped before these stand there already.
    while (!known && since.includes(this.past[place]?.group)) place++;
    // What was done to the same songs meanwhile has to be undone after this, or they would not get back what they had.
    const last = this.past.slice(place).some((step) => Object.keys(songs).some((id) => step.songs[id]));
    if (its && !last) {
      its.songs = { ...songs, ...its.songs };
      its.label = label(false);
    } else {
      const after = last ? undefined : this.past[place];
      const step: Step = { ...(after ?? this.snapshot('')), label: label(true), mark: undefined, songs, group };
      if (after) this.past.splice(place, 0, step);
      else {
        this.past.push(step);
        this.turns++;
      }
      if (this.past.length > UNDO_LIMIT) this.past.shift();
    }
    this.replace(this.named(next), true);
  }

  private named(next: Workspace): Workspace {
    if (this.ws.last) this.gone.add(this.ws.last);
    return { ...next, last: newId('') };
  }

  /** Something found out. `own`: what somebody did here, but too small to undo on its own (a change-over was heard). */
  learn(change: (ws: Workspace) => Workspace, own = false): void {
    const next = change(this.ws);
    if (next !== this.ws) this.replace(next, own);
  }

  /** A song goes by another id from now on. Earlier steps have to know, or undoing would bring back one that no longer exists. */
  renamed(from: string, to: string): void {
    if (from === to) return;
    const swap = (list: string[]) => [...new Set(list.map((id) => (id === from ? to : id)))];
    for (const step of [...this.past, ...this.future]) {
      step.sets = step.sets.map((s) => {
        const order = swap(s.order);
        return { ...s, order, crate: swap(s.crate).filter((id) => !order.includes(id)), pasted: swap(s.pasted), opener: s.opener === from ? to : s.opener, closer: s.closer === from ? to : s.closer };
      });
      step.pairs = Object.fromEntries(Object.entries(step.pairs).map(([key, note]) => [key.split('>').map((id) => (id === from ? to : id)).join('>'), note]));
      delete step.songs[from];
    }
  }

  get undoLabel(): string | null {
    return this.past.at(-1)?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.future.at(-1)?.label ?? null;
  }

  /** Returns what was undone. */
  undo(): string | null {
    return this.travel(this.past, this.future);
  }

  redo(): string | null {
    return this.travel(this.future, this.past);
  }

  private travel(from: Step[], to: Step[]): string | null {
    const step = from.pop();
    if (!step) return null;
    const now = Object.fromEntries(Object.keys(step.songs).flatMap((id) => (this.ws.songs[id] ? [[id, this.ws.songs[id]]] : [])));
    to.push({ ...this.snapshot(step.label, step.mark), songs: now, group: step.group });
    this.returned = step.mark;
    this.turns++;
    this.replace(this.named({ ...this.ws, sets: step.sets, current: step.current, pairs: step.pairs, songs: { ...this.ws.songs, ...step.songs } }), true);
    this.onSwitched?.();
    return step.label;
  }

  private snapshot(label: string, mark?: unknown): Step {
    const { sets, current, pairs } = this.ws;
    return { label, mark, sets, current, pairs, songs: {} };
  }

  private replace(next: Workspace, own: boolean): void {
    this.ws = next;
    if (own) {
      this.unsaved = true;
      this.borrowed = false;
      // What somebody does is saved at once. Two tabs that both had something to save would write over each other.
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer ??= setTimeout(() => this.save(), own ? 0 : SAVE_AFTER_MS);
    this.tell();
  }

  private tell(): void {
    for (const l of [...this.listeners]) l();
  }

  private load(): Workspace | null {
    let raw: string | null;
    try {
      raw = this.storage?.getItem(KEY) ?? null;
    } catch {
      return null;
    }
    if (!raw) return null;
    const saved = readSaved(raw);
    if (saved === 'later') this.makeWay();
    else if (saved) {
      this.lastSaved = raw;
      return saved;
    } else {
      this.trouble = 'damaged';
      this.locked = !this.putAside(raw);
    }
    return null;
  }

  /** A later version of this page has saved in this browser. This one must not write over that. */
  private makeWay(): void {
    this.trouble = 'later';
    this.locked = true;
  }

  private putAside(raw: string): boolean {
    try {
      // The longer one has more in it.
      if ((this.storage!.getItem(DAMAGED_KEY)?.length ?? 0) < raw.length) this.storage!.setItem(DAMAGED_KEY, raw);
      return true;
    } catch {
      return false;
    }
  }

  /** Write now. Called by itself soon after a change, and by the page when it is about to close. */
  save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const before = this.saved;
    try {
      if (!this.storage) throw new Error('no storage');
      // Another tab may have saved while this one was asleep, or a moment ago.
      const there = this.storage.getItem(KEY);
      const theirs = there && there !== this.lastSaved ? readSaved(there) : null;
      if (theirs === 'later') this.makeWay();
      if (this.locked) throw new Error('not to be written over');
      if (there && theirs && theirs !== 'later' && !this.unsaved && !this.isOld(theirs)) return this.take(there, theirs);
      const text = JSON.stringify(tidy(this.ws));
      if (text !== there) this.storage.setItem(KEY, text);
      this.lastSaved = text;
      this.saved = true;
      this.unsaved = false;
    } catch {
      this.saved = false;
    }
    if (this.saved !== before) this.tell();
  }

  /** Another tab saved. Take its version, unless somebody did something in this one that is not saved yet. */
  adopt(raw: string | null): void {
    if (raw === null || raw === this.lastSaved) return;
    const ws = readSaved(raw);
    if (ws === 'later') {
      this.makeWay();
      this.tell();
    } else if (ws && !this.unsaved) {
      if (this.isOld(ws)) {
        this.unsaved = true;
        this.save();
      } else this.take(raw, ws);
    }
  }

  /**
   * Whether a tab saved this before it heard of what was done here. Browsers
   * need a moment to tell one tab what another has saved, and a tab that is
   * looking for songs saves several times a second.
   */
  private isOld({ last }: Workspace): boolean {
    if (!last || !this.gone.has(last) || this.insisted === this.ws.last) return false;
    this.insisted = this.ws.last;
    return true;
  }

  /** What was found out here and is not saved yet goes. It can be found out again, and what somebody did in the other tab cannot. */
  private take(raw: string, ws: Workspace): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.lastSaved = raw;
    this.borrowed = true;
    const were = this.ws;
    // Keep looking at the same set as before, if it still exists.
    const current = currentSet(were).id;
    this.ws = ws.sets.some((s) => s.id === current) ? { ...ws, current } : ws;
    if (ws.last === were.last) {
      // Only found out about songs. What was done here can still be undone, and that may need songs which are in no set any more.
      this.ws = { ...this.ws, songs: { ...were.songs, ...ws.songs } };
    } else {
      if (were.last) this.gone.add(were.last);
      this.past = [];
      this.future = [];
    }
    this.tell();
    this.onSwitched?.();
  }

  /** Follow other tabs, and save before the page goes away. Returns a function that stops. */
  connect(target: Window = window): () => void {
    const look = () => {
      let there: string | null = null;
      try {
        there = this.storage?.getItem(KEY) ?? null;
      } catch {
        // The browser has closed the storage meanwhile.
      }
      this.adopt(there);
    };
    const onStorage = (e: StorageEvent) => {
      // What the event brings may be older than what this tab has saved since.
      if (e.key === KEY) look();
    };
    const onHide = () => {
      if (this.timer) this.save();
    };
    const onVisibility = () => {
      if (target.document.visibilityState === 'hidden') onHide();
      else look();
    };
    target.addEventListener('storage', onStorage);
    target.addEventListener('pagehide', onHide);
    // A page that was left and is gone back to has not been told anything meanwhile.
    target.addEventListener('pageshow', look);
    target.document.addEventListener('visibilitychange', onVisibility);
    return () => {
      target.removeEventListener('storage', onStorage);
      target.removeEventListener('pagehide', onHide);
      target.removeEventListener('pageshow', look);
      target.document.removeEventListener('visibilitychange', onVisibility);
    };
  }
}
