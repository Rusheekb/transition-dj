import { orderSet } from '../lib/order';
import { pairFit, type PairFit, type SongNumbers } from '../lib/pair';
import { changeOvers, currentSet, pairKey, type SetSong, type Workspace } from './model';

/**
 * Which song should follow which.
 *
 * The numbers (tempo, key, energy) only suggest. As soon as someone has
 * listened, what they said counts for more: a pair that works is kept together
 * and one that does not is kept apart.
 */

/** Tempo, key and energy, or null until they are known. */
export function numbersOf(song: SetSong | undefined): SongNumbers | null {
  if (!song || song.bpm === undefined || !song.key) return null;
  // Whoever has put the beats or the speed right has heard them.
  return { bpm: song.bpm, key: song.key, energy: song.energy ?? 5, keyTrust: song.keyTrust, beatTrust: song.fix?.count || song.fix?.shift ? 1 : song.beatTrust };
}

/** How one song goes into another by the numbers alone, or null until both are known. */
export function numbersFit(ws: Workspace, from: string, to: string, keyLock = true): PairFit | null {
  const a = numbersOf(ws.songs[from]);
  const b = numbersOf(ws.songs[to]);
  return a && b ? pairFit(a, b, keyLock) : null;
}

/** 0–1: how much two songs should be next to each other, all things considered. */
export function pull(ws: Workspace, from: string, to: string, keyLock = true): number {
  const note = ws.pairs[pairKey(from, to)];
  if (note?.verdict === 'works') return 1;
  if (note?.verdict === 'no') return 0;
  const score = (numbersFit(ws, from, to, keyLock)?.score ?? 0) / 100;
  if (note?.verdict === 'maybe') return Math.max(0.7, score);
  // Heard and not kept says something, but less than an outright no.
  return note?.heard ? score * 0.6 : score;
}

/** Whether a song can be put in order: its numbers are known and it has a sound, or will have. */
export const sortable = (song: SetSong | undefined): boolean => numbersOf(song) !== null && !song?.problem;

/** Whether a song has a sound, as far as is known: it was found, and nothing is wrong with it. */
export const sounds = (song: SetSong | undefined): boolean => !!song?.audio && !song.problem;

export interface ArrangeOptions {
  keyLock?: boolean;
  /** Rows at the top that stay exactly as they are: heard, playing or about to play. */
  settled?: number;
}

export interface GrowOptions extends ArrangeOptions {
  /**
   * 0–1: how soon a song can be heard. 1 for one that can play now, 0 for one
   * that has not been found yet. Someone is about to listen, so a song that is
   * here goes before a slightly better one that is not, and only songs that are
   * here or on their way may open the set.
   */
  near?: (id: string) => number;
}

/** Songs of the running order split into those that stay, those that can be sorted, and those that cannot yet. */
function split(ws: Workspace, settled: number) {
  const { order } = currentSet(ws);
  const top = order.slice(0, settled);
  const rest = order.slice(settled);
  return { top, free: rest.filter((id) => sortable(ws.songs[id])), later: rest.filter((id) => !sortable(ws.songs[id])) };
}

/**
 * What is pinned to an end stays there, also when nothing is known about it
 * yet. A transition that works goes along with it.
 */
function pinned(ws: Workspace, order: string[], settled: number): string[] {
  const { opener, closer } = currentSet(ws);
  let out = order;
  if (settled === 0 && opener !== undefined && out.includes(opener)) out = [opener, ...out.filter((id) => id !== opener)];
  const last = closer === undefined ? -1 : out.indexOf(closer);
  if (last < settled || last === out.length - 1) return out;
  let from = last;
  while (from > settled && out[from - 1] !== opener && ws.pairs[pairKey(out[from - 1], out[from])]?.verdict === 'works') from--;
  return [...out.slice(0, from), ...out.slice(last + 1), ...out.slice(from, last + 1)];
}

/**
 * A quick order for while songs are still arriving: the best pair first, then
 * always whatever follows best. Fast enough to redo after every song found.
 */
export function growOrder(ws: Workspace, { keyLock = true, settled = 0, near = () => 1 }: GrowOptions = {}): string[] {
  const { top, free, later } = split(ws, settled);
  const set = currentSet(ws);
  const kept = new Map(changeOvers(set).filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works'));
  const leader = new Map([...kept].map(([a, b]) => [b, a]));
  const left = new Set(free);
  const out: string[] = [];
  // The last song and what leads up to it wait until the others have their places.
  const end: string[] = [];
  for (let id = set.closer; id !== undefined && id !== set.opener && left.delete(id); id = leader.get(id)) end.unshift(id);
  /** Take a song with everything that is kept after it. */
  const take = (id: string) => {
    for (let next: string | undefined = id; next !== undefined && left.has(next); next = kept.get(next)) {
      out.push(next);
      left.delete(next);
    }
  };
  /** A song that has to be waited for counts for a little less. */
  const nearness = (id: string) => 0.75 + 0.25 * near(id);
  const best = (from: string, among: Iterable<string>): string | null => {
    let found: string | null = null;
    let most = -1;
    for (const id of among) {
      if (id === from) continue;
      const p = pull(ws, from, id, keyLock) * nearness(id);
      if (p > most) {
        most = p;
        found = id;
      }
    }
    return found;
  };
  // A song in the middle of a kept run comes along with the one before it, so only the first of each run can be chosen.
  const heads = () => [...left].filter((id) => !left.has(leader.get(id) ?? ''));
  if (set.opener && left.has(set.opener)) take(set.opener);
  if (!top.length && !out.length && left.size > 1) {
    // The first change-over anyone hears decides whether they believe the rest, so its bars had better line up.
    const steady = (id: string) => (0.8 + 0.2 * (ws.songs[id].barTrust ?? 0.5)) * nearness(id);
    const here = [...left].filter((id) => near(id) > 0);
    const able = new Set(here.length > 1 ? here : left);
    let start: string[] = [];
    let most = -1;
    for (const a of heads()) {
      if (!able.has(a)) continue;
      for (const b of able) {
        if (a === b) continue;
        const p = pull(ws, a, b, keyLock) * Math.min(steady(a), steady(b));
        if (p > most) {
          most = p;
          start = [a, b];
        }
      }
    }
    for (const id of start) if (heads().includes(id)) take(id);
  }
  while (left.size) {
    const from = out.at(-1) ?? top.at(-1);
    take((from ? best(from, heads()) : null) ?? [...left][0]);
  }
  return pinned(ws, [...top, ...out, ...later, ...end], settled);
}

/** The best order found for everything that is not settled, following the shape chosen for the set. */
export function bestOrder(ws: Workspace, { keyLock = true, settled = 0 }: ArrangeOptions = {}): string[] {
  const { top, free, later } = split(ws, settled);
  if (free.length < 2) return pinned(ws, [...top, ...free, ...later], settled);
  const set = currentSet(ws);
  // The settled rows take part as one block at the front, so what follows them fits too.
  const ids = [...top, ...free];
  const at = new Map(ids.map((id, i) => [id, i]));
  const locked: [number, number][] = top.slice(1).map((_, i) => [i, i + 1]);
  for (const [a, b] of changeOvers(set)) {
    if (ws.pairs[pairKey(a, b)]?.verdict === 'works' && at.has(a) && at.has(b)) locked.push([at.get(a)!, at.get(b)!]);
  }
  const { order } = orderSet({
    n: ids.length,
    fit: (i, j) => pull(ws, ids[i], ids[j], keyLock),
    energy: ids.map((id) => ws.songs[id].energy ?? 5),
    group: ids.map((id) => ws.songs[id].artist.toLowerCase()),
    arc: set.arc,
    locked,
    first: top.length ? 0 : set.opener !== undefined ? (at.get(set.opener) ?? null) : null,
    last: set.closer !== undefined ? (at.get(set.closer) ?? null) : null,
  });
  return pinned(ws, [...order.map((i) => ids[i]), ...later], settled);
}

export interface FollowUp {
  id: string;
  /** By the numbers, coming out of the song that is held. Null until they are known. */
  fit: PairFit | null;
  /** By the numbers, going on into the song after this place, when there is one. */
  onward: PairFit | null;
  /** 0–1, for sorting. */
  rank: number;
}

/**
 * What could come after a song, best first. With `into`, the song has to lead
 * on to that one as well, so the weaker of the two change-overs decides.
 */
export function followUps(ws: Workspace, from: string, { into, keyLock = true }: { into?: string; keyLock?: boolean } = {}): FollowUp[] {
  const set = currentSet(ws);
  const out: FollowUp[] = [];
  for (const id of [...set.order, ...set.crate]) {
    if (id === from || id === into) continue;
    const said = ws.pairs[pairKey(from, id)]?.verdict;
    let rank = pull(ws, from, id, keyLock);
    if (into !== undefined && said !== 'works') rank = Math.min(rank, 0.35 + 0.65 * pull(ws, id, into, keyLock));
    out.push({
      id,
      fit: numbersFit(ws, from, id, keyLock),
      onward: into === undefined ? null : numbersFit(ws, id, into, keyLock),
      // Songs that cannot be played, or were turned down here, are still listed, at the end.
      rank: ws.songs[id]?.problem ? -2 : said === 'no' ? -1 : numbersOf(ws.songs[id]) ? rank : -0.5,
    });
  }
  return out.sort((x, y) => y.rank - x.rank);
}
