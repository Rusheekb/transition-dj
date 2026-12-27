import type { Correction } from '../audio/shelf';
import type { MusicalKey } from '../lib/camelot';
import type { IntakeSong, ParsedLink } from '../lib/intake';
import { plainWords } from '../lib/links';
import type { ArcId } from '../lib/order';
import type { MixStyle } from '../lib/pair';
import type { Problem, Resolution } from '../lib/resolve';
import type { FoundSong } from '../lib/sources/apple';

/**
 * A set being planned: which songs, in what order, and what the person thought
 * of each change-over.
 *
 * Everything here is plain data and pure functions. What someone decided about
 * two songs is stored under the pair itself ("a>b"), never under a position, so
 * moving songs about cannot lose or misplace it.
 */

/** Where a song's sound comes from. Only the id is saved for a clip: its address is asked for again each visit. */
export type SongAudio = { kind: 'apple'; id: string; country: string } | { kind: 'file'; id: string } | { kind: 'demo'; id: string };

/** Why a song cannot be played: something about finding it, or about the person's own file. */
/** 'cannot-play': there is a clip, but this browser cannot play clips at all. */
export type SongProblem = Problem | 'cannot-play';

export interface SetSong {
  id: string;
  title: string;
  /** Empty when unknown. */
  artist: string;
  album?: string;
  artwork?: string;
  /** The song's own page, to link to. */
  page?: string;
  /** Length of the whole recording in seconds. */
  seconds?: number;
  audio: SongAudio | null;
  /** The clip it had before the person's own file, to go back to. */
  clip?: Extract<SongAudio, { kind: 'apple' }>;
  /** A file of the person's own that is not in this browser, and that it is to play from again when it is. */
  file?: string;
  bpm?: number;
  key?: MusicalKey;
  /** 1–10. */
  energy?: number;
  /** Who says so: measured from the sound, or published by someone else. */
  numbers?: 'measured' | 'published';
  /** How far the key can be relied on, 0–1. */
  keyTrust?: number;
  /** How plainly the sound shows where its bars begin, 0–1. */
  barTrust?: number;
  /** How plainly its beat can be heard, 0–1. */
  beatTrust?: number;
  /** What the person put right by hand. */
  fix?: Correction;
  /** The match may be another song or version, so a person should look. */
  check?: boolean;
  /** The recording was chosen by the person, so the page may not put another in its place by itself. */
  byHand?: boolean;
  /** The version that was asked for, when this recording is another one: "Extended Mix". */
  standsInFor?: string;
  /** A version with words taken out. */
  clean?: boolean;
  problem?: SongProblem;
  /** The day it was last looked for in vain, in days since 1970. */
  askedOn?: number;
  /** What was pasted, for finding the song again. */
  asked: { text: string; title: string; artist: string; link?: ParsedLink; seconds?: number; isrc?: string; bpm?: number; key?: MusicalKey };
}

export type Verdict = 'works' | 'maybe' | 'no';

/** What is remembered about playing one song into another. */
export interface PairNote {
  verdict?: Verdict;
  style?: MixStyle;
  /** Which of the planned spots, 0 being the first choice. */
  spot?: number;
  note?: string;
  /** True once the change-over has been played. */
  heard?: boolean;
  /** True when the verdict was given on clips, or on one: with whole songs it has yet to be heard. */
  clips?: boolean;
}

export interface DjSet {
  id: string;
  name: string;
  /** Song ids in playing order. */
  order: string[];
  /** Songs set aside for this set: not in the running order, still at hand. */
  crate: string[];
  /** Songs that must open or close the set. */
  opener?: string;
  closer?: string;
  arc: ArcId;
  /** True while the page puts the songs in order. False once the person has done so. */
  auto: boolean;
  /** Song ids in the order they came in, to go back to. */
  pasted: string[];
  /** Minutes that are played of each song, for how long the set will be. Not set: whole songs. */
  perSong?: number;
  changedAt: number;
}

export interface Workspace {
  v: 1;
  songs: Record<string, SetSong>;
  sets: DjSet[];
  /** Id of the set being worked on. */
  current: string;
  pairs: Record<string, PairNote>;
  /** Names the last thing that somebody did. Two tabs with the same name here differ in nothing but what they have found out. */
  last?: string;
}

let counter = 0;
/** Short ids that do not repeat, in this tab or another. */
export function newId(prefix: string): string {
  counter = (counter + 1) % 1296;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36).padStart(2, '0')}${Math.floor(Math.random() * 1296).toString(36).padStart(2, '0')}`;
}

export const pairKey = (from: string, to: string): string => `${from}>${to}`;
export function splitPair(key: string): [string, string] {
  const at = key.indexOf('>');
  return [key.slice(0, at), key.slice(at + 1)];
}

export function emptySet(name: string): DjSet {
  return { id: newId('set'), name, order: [], crate: [], arc: 'peak', auto: true, pasted: [], changedAt: Date.now() };
}

export function emptyWorkspace(): Workspace {
  const first = emptySet('My set');
  return { v: 1, songs: {}, sets: [first], current: first.id, pairs: {} };
}

export const currentSet = (ws: Workspace): DjSet => ws.sets.find((s) => s.id === ws.current) ?? ws.sets[0];

/** The set was worked on just now, although nothing in it has moved. */
export const touchSet = (ws: Workspace): Workspace => withSet(ws, (s) => ({ ...s }));

/** Plan with so many minutes of each song, or with whole songs. */
export const planMinutes = (ws: Workspace, perSong: number | undefined): Workspace => withSet(ws, (s) => (s.perSong === perSong ? s : { ...s, perSong }));

/** Neighbouring songs of the running order, as pairs. */
export function changeOvers(set: DjSet): [string, string][] {
  return set.order.slice(1).map((id, i) => [set.order[i], id]);
}

// ── Telling songs apart ─────────────────────────────────────────────────────

const audioKey = (audio: SongAudio | null): string | null => (audio ? `${audio.kind}:${audio.id}` : null);
/** The same name and artist, however they were typed. */
const nameKey = (title: string, artist: string): string => `${plainWords(artist)}|${plainWords(title)}`;
const linkKey = (link: ParsedLink | undefined): string | null => (link ? `${link.service}:${link.id || link.url}` : null);

function identities(song: Pick<SetSong, 'audio' | 'title' | 'artist' | 'asked'>): string[] {
  const out: string[] = [];
  const audio = audioKey(song.audio);
  if (audio) out.push(audio);
  const link = linkKey(song.asked.link);
  if (link) out.push(link);
  // A title alone does not identify a song.
  if (song.asked.title && song.asked.artist) out.push(nameKey(song.asked.title, song.asked.artist));
  if (song.audio && song.audio.kind !== 'demo' && song.title && song.artist) out.push(nameKey(song.title, song.artist));
  if (!song.asked.artist && !song.asked.link && song.asked.text) out.push(`text|${plainWords(song.asked.text)}`);
  return out;
}

// ── Changing a set ──────────────────────────────────────────────────────────

function withSet(ws: Workspace, change: (set: DjSet) => DjSet, id = ws.current): Workspace {
  let changed = false;
  const sets = ws.sets.map((s) => {
    if (s.id !== id) return s;
    const next = change(s);
    if (next === s) return s;
    changed = true;
    const { opener, closer, order } = next;
    // A pin means "stays at this end". Moving another song past it, or it away, lets go of it.
    return { ...next, opener: opener === order[0] ? opener : undefined, closer: closer === order.at(-1) ? closer : undefined, changedAt: Date.now() };
  });
  return changed ? { ...ws, sets } : ws;
}

export interface NewSong extends Omit<SetSong, 'id'> {}

export function fromIntake(song: IntakeSong): NewSong {
  const numbers = song.bpm !== undefined || song.key !== undefined || song.energy !== undefined;
  return {
    title: song.title || song.link?.slug?.title || '',
    artist: song.artist || (song.title ? '' : (song.link?.slug?.artist ?? '')),
    seconds: song.seconds,
    audio: null,
    bpm: song.bpm,
    key: song.key,
    energy: song.energy,
    numbers: numbers ? 'published' : undefined,
    asked: { text: song.text, title: song.title, artist: song.artist, link: song.link, seconds: song.seconds, isrc: song.isrc, bpm: song.bpm, key: song.key },
  };
}

/** A track of the person's own library. */
export const fromTrack = (t: { id: string; title: string; artist: string; bpm: number; key: MusicalKey; energy: number; duration: number; hasAudio: boolean }): NewSong => ({
  title: t.title,
  artist: t.artist,
  audio: t.hasAudio ? { kind: 'file', id: t.id } : null,
  ...(t.hasAudio ? { seconds: t.duration } : {}),
  bpm: t.bpm,
  key: t.key,
  energy: t.energy,
  numbers: t.hasAudio ? 'measured' : 'published',
  asked: { text: [t.artist, t.title].filter(Boolean).join(' - '), title: t.title, artist: t.artist },
});

/** One of the well-known songs that are suggested. It still has to be found. */
export const fromCatalog = (s: { title: string; artist: string; bpm: number; key: MusicalKey; energy: number }): NewSong => ({
  title: s.title,
  artist: s.artist,
  audio: null,
  bpm: s.bpm,
  key: s.key,
  energy: s.energy,
  numbers: 'published',
  asked: { text: `${s.artist} - ${s.title}`, title: s.title, artist: s.artist },
});

/** The song of the current set that this one is, if it is there already. */
export function songInSet(ws: Workspace, song: NewSong): string | null {
  const wanted = new Set(identities(song));
  const { order, crate } = currentSet(ws);
  return [...order, ...crate].find((id) => ws.songs[id] && identities(ws.songs[id]).some((k) => wanted.has(k))) ?? null;
}

/**
 * Second choices: for each song of the running order, the others of the set
 * that were said to work after it, besides the one that follows.
 */
export function secondChoices(ws: Workspace): Map<string, string[]> {
  const { order, crate } = currentSet(ws);
  const here = new Set([...order, ...crate]);
  const next = new Map(order.map((id, i) => [id, order[i + 1]]));
  const found = new Map<string, string[]>();
  for (const [key, note] of Object.entries(ws.pairs)) {
    if (note.verdict !== 'works') continue;
    const [from, to] = splitPair(key);
    if (next.has(from) && here.has(to) && next.get(from) !== to) found.set(from, [...(found.get(from) ?? []), to]);
  }
  return found;
}

export interface Added {
  ws: Workspace;
  /** Songs now in the set that were not before, in the order given. */
  added: string[];
  /** How many were left out because the set already has them. */
  repeats: number;
  /** Which songs of the set those were. */
  there: string[];
}

/**
 * Put songs into the current set, at the end of the running order or in the
 * crate. A song known from another set is reused, so what was decided about it
 * there still counts; one that is already in this set is left where it is.
 */
export function addSongs(ws: Workspace, songs: NewSong[], where: 'order' | 'crate' = 'order', at?: number): Added {
  const known = new Map<string, string>();
  for (const s of Object.values(ws.songs)) for (const k of identities(s)) if (!known.has(k)) known.set(k, s.id);
  const set = currentSet(ws);
  const here = new Set([...set.order, ...set.crate]);
  const all = { ...ws.songs };
  const added: string[] = [];
  const there: string[] = [];
  let repeats = 0;
  for (const song of songs) {
    const keys = identities(song);
    const twin = keys.map((k) => known.get(k)).find((id) => id !== undefined);
    if (twin !== undefined && here.has(twin)) {
      repeats++;
      there.push(twin);
      continue;
    }
    let id = twin;
    if (id === undefined) {
      id = newId('s');
      all[id] = { ...song, id };
      for (const k of keys) known.set(k, id);
    }
    here.add(id);
    added.push(id);
  }
  if (!added.length) return { ws, added, repeats, there };
  const next = withSet({ ...ws, songs: all }, (s) => {
    const pasted = [...s.pasted.filter((id) => here.has(id) && !added.includes(id)), ...added];
    if (where === 'crate') return { ...s, pasted, crate: [...s.crate, ...added] };
    const i = at === undefined ? s.order.length : Math.max(0, Math.min(s.order.length, at));
    return { ...s, pasted, order: [...s.order.slice(0, i), ...added, ...s.order.slice(i)] };
  });
  return { ws: next, added, repeats, there };
}

/** Put a song at a position of the running order, wherever it was before. From then on the order is the person's own. */
export function placeSong(ws: Workspace, id: string, index: number): Workspace {
  if (!ws.songs[id]) return ws;
  return withSet(ws, (s) => {
    const from = s.order.indexOf(id);
    const rest = s.order.filter((x) => x !== id);
    const i = Math.max(0, Math.min(rest.length, index));
    if (from === i) return s;
    return { ...s, auto: false, order: [...rest.slice(0, i), id, ...rest.slice(i)], crate: s.crate.filter((x) => x !== id) };
  });
}

/** A song with everything that is kept after it, in order. */
export function chainFrom(ws: Workspace, id: string): string[] {
  const { order } = currentSet(ws);
  const chain = [id];
  for (let i = order.indexOf(id); i >= 0 && i + 1 < order.length && ws.pairs[pairKey(order[i], order[i + 1])]?.verdict === 'works'; i++) chain.push(order[i + 1]);
  return chain;
}

/** Put a song straight after another, bringing along what is kept behind it. */
export function bringBehind(ws: Workspace, from: string, id: string): Workspace {
  if (!ws.songs[id] || id === from) return ws;
  let chain = chainFrom(ws, id);
  // It leads up to the very song it should follow, so it has to come alone.
  if (chain.includes(from)) chain = [id];
  return withSet(ws, (s) => {
    const rest = s.order.filter((x) => !chain.includes(x));
    const at = rest.indexOf(from) + 1;
    if (!at) return s;
    return { ...s, order: [...rest.slice(0, at), ...chain, ...rest.slice(at)], crate: s.crate.filter((x) => x !== id) };
  });
}

/** Put two songs that go together into the running order, one after the other. One that is there already stays where it is. */
export function addPair(ws: Workspace, from: string, to: string): Workspace {
  if (!ws.songs[from] || !ws.songs[to] || from === to) return ws;
  return withSet(ws, (s) => {
    const more = [from, to].filter((id) => !s.order.includes(id));
    if (!more.length) return s;
    const [a, b] = [s.order.indexOf(from), s.order.indexOf(to)];
    const at = a >= 0 ? a + 1 : b >= 0 ? b : s.order.length;
    return { ...s, order: [...s.order.slice(0, at), ...more, ...s.order.slice(at)], crate: s.crate.filter((id) => !more.includes(id)), pasted: [...s.pasted, ...more.filter((id) => !s.pasted.includes(id))] };
  });
}

/** Whose job the order is: the page's, or the person's. */
export function setAuto(ws: Workspace, auto: boolean): Workspace {
  return withSet(ws, (s) => (s.auto === auto ? s : { ...s, auto }));
}

/** Back to the order the songs came in. */
export function orderAsPasted(ws: Workspace): Workspace {
  return withSet(ws, (s) => {
    const inOrder = new Set(s.order);
    const known = s.pasted.filter((id) => inOrder.has(id));
    const had = new Set(known);
    return { ...s, auto: false, order: [...known, ...s.order.filter((id) => !had.has(id))] };
  });
}

/** Take a song out of the running order but keep it at hand. */
export function setAside(ws: Workspace, id: string): Workspace {
  return withSet(ws, (s) => (s.order.includes(id) ? { ...s, order: s.order.filter((x) => x !== id), crate: [id, ...s.crate] } : s));
}

/** Take all songs that are set aside out of the set. */
export const clearAside = (ws: Workspace): Workspace => withSet(ws, (s) => (s.crate.length ? { ...s, crate: [] } : s));

/** Take a song out of the set altogether. */
export function removeSong(ws: Workspace, id: string): Workspace {
  return withSet(ws, (s) =>
    s.order.includes(id) || s.crate.includes(id) ? { ...s, order: s.order.filter((x) => x !== id), crate: s.crate.filter((x) => x !== id) } : s,
  );
}

/** Replace the running order. Songs missing from it go to the crate, so none can be lost. */
export function setOrder(ws: Workspace, order: string[], arc?: ArcId): Workspace {
  return withSet(ws, (s) => {
    const wanted = order.filter((id, i) => ws.songs[id] && order.indexOf(id) === i);
    const left = [...s.order, ...s.crate].filter((id) => !wanted.includes(id));
    return { ...s, order: wanted, crate: left, arc: arc ?? s.arc };
  });
}

/** Make a song open or close the set, or stop doing so. */
export function pin(ws: Workspace, id: string, end: 'opener' | 'closer', on: boolean): Workspace {
  if (!ws.songs[id]) return ws;
  return withSet(ws, (s) => {
    if (!on) return s[end] === id ? { ...s, [end]: undefined } : s;
    const rest = s.order.filter((x) => x !== id);
    const other = end === 'opener' ? 'closer' : 'opener';
    return {
      ...s,
      [end]: id,
      [other]: s[other] === id ? undefined : s[other],
      order: end === 'opener' ? [id, ...rest] : [...rest, id],
      crate: s.crate.filter((x) => x !== id),
    };
  });
}

/** Change what is remembered about a pair. Fields set to undefined are forgotten. */
export function notePair(ws: Workspace, from: string, to: string, change: Partial<PairNote>): Workspace {
  const key = pairKey(from, to);
  const next: PairNote = { ...ws.pairs[key], ...change };
  for (const k of Object.keys(next) as (keyof PairNote)[]) if (next[k] === undefined || next[k] === '') delete next[k];
  const pairs = { ...ws.pairs };
  if (Object.keys(next).length) pairs[key] = next;
  else delete pairs[key];
  return { ...ws, pairs };
}

/** Whether both songs are the person's own files. */
export const ownFiles = (ws: Workspace, from: string, to: string): boolean => ws.songs[from]?.audio?.kind === 'file' && ws.songs[to]?.audio?.kind === 'file';

/** How a verdict given now is remembered. */
export const verdictOn = (ws: Workspace, from: string, to: string, verdict: Verdict): Partial<PairNote> => ({
  verdict,
  heard: true,
  clips: [from, to].some((id) => ws.songs[id]?.audio?.kind === 'apple') || undefined,
});

/** Neighbours marked as working. A suggested order keeps these together. */
export function keptPairs(ws: Workspace, set = currentSet(ws)): [string, string][] {
  return changeOvers(set).filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works');
}

// ── Several sets ────────────────────────────────────────────────────────────

/** A name no other set has: "My set", "My set 2"… */
function freeName(ws: Workspace, wanted: string): string {
  const taken = new Set(ws.sets.map((s) => s.name));
  if (!taken.has(wanted)) return wanted;
  const base = wanted.replace(/ \d+$/, '');
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

export function createSet(ws: Workspace, name = 'My set'): Workspace {
  const set = emptySet(freeName(ws, name));
  return { ...ws, sets: [...ws.sets, set], current: set.id };
}

export function copySet(ws: Workspace): Workspace {
  const from = currentSet(ws);
  const set: DjSet = { ...from, id: newId('set'), name: freeName(ws, `${from.name} copy`), changedAt: Date.now() };
  return { ...ws, sets: [...ws.sets, set], current: set.id };
}

export function renameSet(ws: Workspace, name: string): Workspace {
  const clean = name.trim().slice(0, 80);
  return withSet(ws, (s) => (clean && clean !== s.name ? { ...s, name: clean } : s));
}

export function deleteSet(ws: Workspace, id: string): Workspace {
  const sets = ws.sets.filter((s) => s.id !== id);
  if (sets.length === ws.sets.length) return ws;
  if (!sets.length) sets.push(emptySet('My set'));
  return { ...ws, sets, current: ws.current === id ? sets[sets.length - 1].id : ws.current };
}

/** A set that was started and then left with nothing in it. */
const isBlank = (set: DjSet): boolean => /^My set( \d+)?$/.test(set.name) && set.order.length + set.crate.length === 0;

/** Turn to another set. A blank one that is left behind goes, so that they do not pile up. */
export function openSet(ws: Workspace, id: string): Workspace {
  if (ws.current === id || !ws.sets.some((s) => s.id === id)) return ws;
  return { ...ws, sets: ws.sets.filter((s) => s.id === id || !isBlank(s)), current: id };
}

// ── What is found out about a song ──────────────────────────────────────────

function fromFound(found: FoundSong): Partial<SetSong> {
  return {
    title: found.title,
    artist: found.artist,
    album: found.album || undefined,
    artwork: found.artwork ?? undefined,
    page: found.page,
    seconds: found.seconds,
    clean: found.clean,
    audio: found.playable ? { kind: 'apple', id: found.id, country: found.country } : null,
  };
}

/** Two entries turned out to be the same song: the sets and answers with the older one in place of the other, now or as they were earlier. */
export function asOne(were: Pick<Workspace, 'sets' | 'pairs'>, keep: string, drop: string): Pick<Workspace, 'sets' | 'pairs'> {
  const swap = (list: string[]): string[] => {
    if (!list.includes(drop)) return list;
    return list.includes(keep) ? list.filter((id) => id !== drop) : list.map((id) => (id === drop ? keep : id));
  };
  const sets = were.sets.map((s) => {
    if (![s.order, s.crate, s.pasted].some((list) => list.includes(drop))) return s;
    const pasted = swap(s.pasted);
    const order = s.crate.includes(keep) && s.order.includes(drop) ? s.order.map((id) => (id === drop ? keep : id)) : swap(s.order);
    const crate = swap(s.crate).filter((id) => !order.includes(id));
    return { ...s, order, crate, pasted, opener: s.opener === drop ? keep : s.opener, closer: s.closer === drop ? keep : s.closer };
  });
  const pairs: Record<string, PairNote> = {};
  for (const [key, note] of Object.entries(were.pairs)) {
    const [a, b] = splitPair(key).map((id) => (id === drop ? keep : id));
    // What was said about the two of them says nothing any more.
    if (a === b) continue;
    const at = pairKey(a, b);
    pairs[at] = { ...note, ...pairs[at] };
  }
  return { sets, pairs };
}

/** Record what a search came back with. Returns the id the song goes by from now on, which changes when it was here already. */
export function settleSong(ws: Workspace, id: string, found: Resolution): { ws: Workspace; id: string } {
  const song = ws.songs[id];
  if (!song) return { ws, id };
  const base: SetSong = {
    ...song,
    title: found.title || song.title,
    artist: found.artist || song.artist,
    check: found.check || undefined,
    problem: found.problem ?? undefined,
    standsInFor: found.standsInFor,
    ...(found.match ? fromFound(found.match) : {}),
  };
  // Two versions may both be played by the one recording there is, and are two songs all the same.
  const certain = (s: SetSong) => !s.check && !s.standsInFor && !s.byHand;
  const twin = base.audio && certain(base) ? Object.values(ws.songs).find((s) => s.id !== id && certain(s) && audioKey(s.audio) === audioKey(base.audio)) : undefined;
  const next = { ...ws, songs: { ...ws.songs, [id]: base } };
  if (!twin) return { ws: next, id };
  const songs = { ...ws.songs };
  delete songs[id];
  return { ws: { ...ws, songs, ...asOne(ws, twin.id, id) }, id: twin.id };
}

/**
 * Use another recording for a song, chosen by hand. Its place stays. What was
 * said about the old recording does not carry over, except notes in words.
 */
export function changeRecording(ws: Workspace, id: string, found: FoundSong): Workspace {
  const song = ws.songs[id];
  if (!song) return ws;
  const pairs: Record<string, PairNote> = {};
  for (const [key, note] of Object.entries(ws.pairs)) {
    if (!splitPair(key).includes(id)) pairs[key] = note;
    else if (note.note) pairs[key] = { note: note.note };
  }
  const next: SetSong = { ...song, ...fromFound(found), file: undefined, byHand: true, check: undefined, standsInFor: undefined, problem: found.playable ? undefined : 'no-clip', bpm: undefined, key: undefined, energy: undefined, numbers: undefined, keyTrust: undefined, barTrust: undefined, beatTrust: undefined, fix: undefined };
  return { ...ws, pairs, songs: { ...ws.songs, [id]: next } };
}

/** Play a song from the person's own file from now on. */
export function attachFile(ws: Workspace, id: string, file: { id: string; title: string; artist: string; bpm: number; key: MusicalKey; energy: number; duration: number }): Workspace {
  const song = ws.songs[id];
  if (!song) return ws;
  const next: SetSong = {
    ...song,
    title: song.title || file.title,
    artist: song.artist || file.artist,
    seconds: file.duration || song.seconds,
    audio: { kind: 'file', id: file.id },
    clip: song.audio?.kind === 'apple' ? song.audio : song.clip,
    file: undefined,
    bpm: file.bpm,
    key: file.key,
    energy: file.energy,
    numbers: 'measured',
    // The clip started somewhere else in the song, so what was put right about its bars says nothing about the file.
    keyTrust: undefined,
    barTrust: undefined,
    beatTrust: undefined,
    fix: song.fix?.key ? { key: song.fix.key } : undefined,
    check: undefined,
    standsInFor: undefined,
    clean: undefined,
    problem: undefined,
  };
  return { ...ws, songs: { ...ws.songs, [id]: next } };
}

/** The file of a song is not here: until it is, the song plays from its clip, or is looked for like any other. */
export function missFile(ws: Workspace, id: string): Workspace {
  const song = ws.songs[id];
  if (song?.audio?.kind !== 'file') return ws;
  const { clip, audio, ...rest } = song;
  const next: SetSong = { ...rest, audio: clip ?? null, file: audio.id, numbers: song.bpm === undefined ? undefined : 'published', keyTrust: undefined, barTrust: undefined, beatTrust: undefined, fix: song.fix?.key ? { key: song.fix.key } : undefined, problem: undefined };
  return { ...ws, songs: { ...ws.songs, [id]: next } };
}

/** Play a song from its clip again. The library is not to give it a file again by itself, which `byHand` sees to. */
export function backToClip(ws: Workspace, id: string): Workspace {
  const song = ws.songs[id];
  if (!song?.clip) return ws;
  const { clip, ...rest } = song;
  const next: SetSong = { ...rest, audio: clip, byHand: true, bpm: undefined, key: undefined, energy: undefined, numbers: undefined, keyTrust: undefined, barTrust: undefined, beatTrust: undefined, fix: song.fix?.key ? { key: song.fix.key } : undefined, problem: undefined };
  return { ...ws, songs: { ...ws.songs, [id]: next } };
}

export function patchSong(ws: Workspace, id: string, change: Partial<SetSong>): Workspace {
  const song = ws.songs[id];
  return song ? { ...ws, songs: { ...ws.songs, [id]: { ...song, ...change, id } } } : ws;
}

// ── Saving and reading back ─────────────────────────────────────────────────

/** Songs that no set holds any more are remembered for what was said about them, up to this many. */
const REMEMBERED = 1000;

/**
 * What is worth keeping: the songs of all sets, and those that were taken out
 * after somebody had said how they go with another song. Pasted again, they
 * still have their answers. Of those the oldest go first. Everybody has the
 * example songs, so nothing about them is kept once they are gone.
 */
export function tidy(ws: Workspace): Workspace {
  const used = new Set(ws.sets.flatMap((s) => [...s.order, ...s.crate]));
  const isOwn = (id: string) => used.has(id) || (ws.songs[id] !== undefined && ws.songs[id].audio?.kind !== 'demo');
  const said = new Set<string>();
  for (const [key, note] of Object.entries(ws.pairs)) {
    const both = splitPair(key);
    if ((note.verdict || note.note) && both.every(isOwn)) for (const id of both) if (!used.has(id)) said.add(id);
  }
  const kept = new Set(Object.keys(ws.songs).filter((id) => said.has(id)).slice(-REMEMBERED));
  for (const id of used) kept.add(id);
  const songs = Object.fromEntries(Object.entries(ws.songs).filter(([id]) => kept.has(id)));
  const pairs = Object.fromEntries(Object.entries(ws.pairs).filter(([key]) => splitPair(key).every((id) => kept.has(id))));
  return { ...ws, songs, pairs };
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const isNumber = (v: unknown, low: number, high: number): v is number => typeof v === 'number' && v >= low && v <= high;
/** Whether music can have this many beats a minute, counted double or half included. */
export const isTempo = (v: unknown): v is number => isNumber(v, 30, 260);
const isKey = (v: unknown): v is MusicalKey => {
  const k = v as MusicalKey | null;
  return !!k && typeof k === 'object' && Number.isInteger(k.pc) && k.pc >= 0 && k.pc < 12 && (k.mode === 'major' || k.mode === 'minor');
};
/** Only ordinary web addresses are ever turned into links or pictures. */
const webAddress = (v: unknown): string | undefined => (isText(v) && /^https:\/\//i.test(v) ? v : undefined);

const VERDICTS = new Set(['works', 'maybe', 'no']);
const PROBLEMS = new Set<SongProblem>(['no-name', 'bad-link', 'not-found', 'no-clip', 'busy', 'offline', 'unnamed', 'cannot-play']);
const STYLES = new Set(['auto', 'blend', 'quick', 'echo', 'cut']);
const ARCS = new Set(['build', 'peak', 'waves', 'steady', 'wind-down']);

function readAudio(v: unknown): SongAudio | null {
  const a = v as SongAudio | null;
  if (!a || typeof a !== 'object' || !isText(a.id)) return null;
  if (a.kind === 'apple') return /^\d+$/.test(a.id) ? { kind: 'apple', id: a.id, country: isText(a.country) && /^[a-z]{2}$/.test(a.country) ? a.country : 'us' } : null;
  return a.kind === 'file' || a.kind === 'demo' ? { kind: a.kind, id: a.id } : null;
}

function readClip(v: unknown): SetSong['clip'] {
  const audio = readAudio(v);
  return audio?.kind === 'apple' ? audio : undefined;
}

function readFix(v: unknown): Correction | undefined {
  const f = v as Correction | null;
  if (!f || typeof f !== 'object') return undefined;
  const fix: Correction = {};
  if (f.count === 0.5 || f.count === 2) fix.count = f.count;
  // Quarters of a beat, and no more than two bars of them.
  if (isNumber(f.shift, 0.25, 7.75) && f.shift % 0.25 === 0) fix.shift = f.shift;
  if (isKey(f.key)) fix.key = { pc: f.key.pc, mode: f.key.mode };
  return Object.keys(fix).length ? fix : undefined;
}

function readSong(v: unknown, id: string): SetSong | null {
  const s = v as Partial<SetSong> | null;
  if (!s || typeof s !== 'object') return null;
  const asked = (s.asked ?? {}) as Partial<SetSong['asked']>;
  const link = asked.link as ParsedLink | undefined;
  const song: SetSong = {
    id,
    title: isText(s.title) ? s.title.slice(0, 300) : '',
    artist: isText(s.artist) ? s.artist.slice(0, 300) : '',
    album: isText(s.album) ? s.album : undefined,
    artwork: webAddress(s.artwork),
    page: webAddress(s.page),
    seconds: isNumber(s.seconds, 1, 36000) ? s.seconds : undefined,
    audio: readAudio(s.audio),
    clip: readClip(s.clip),
    file: isText(s.file) && s.file ? s.file.slice(0, 200) : undefined,
    bpm: isTempo(s.bpm) ? s.bpm : undefined,
    key: isKey(s.key) ? { pc: s.key.pc, mode: s.key.mode } : undefined,
    energy: isNumber(s.energy, 1, 10) ? s.energy : undefined,
    numbers: s.numbers === 'measured' || s.numbers === 'published' ? s.numbers : undefined,
    keyTrust: isNumber(s.keyTrust, 0, 1) ? s.keyTrust : undefined,
    fix: readFix(s.fix),
    check: s.check === true || undefined,
    byHand: s.byHand === true || undefined,
    standsInFor: isText(s.standsInFor) && s.standsInFor ? s.standsInFor.slice(0, 120) : undefined,
    clean: s.clean === true || undefined,
    problem: s.problem && PROBLEMS.has(s.problem) ? s.problem : undefined,
    askedOn: isNumber(s.askedOn, 0, 1e6) ? s.askedOn : undefined,
    barTrust: isNumber(s.barTrust, 0, 1) ? s.barTrust : undefined,
    beatTrust: isNumber(s.beatTrust, 0, 1) ? s.beatTrust : undefined,
    asked: {
      text: isText(asked.text) ? asked.text : '',
      title: isText(asked.title) ? asked.title : '',
      artist: isText(asked.artist) ? asked.artist : '',
      link: link && typeof link === 'object' && isText(link.service) && isText(link.id) && webAddress(link.url) ? link : undefined,
      seconds: isNumber(asked.seconds, 1, 36000) ? asked.seconds : undefined,
      isrc: isText(asked.isrc) ? asked.isrc : undefined,
      bpm: isNumber(asked.bpm, 30, 260) ? asked.bpm : undefined,
      key: isKey(asked.key) ? { pc: asked.key.pc, mode: asked.key.mode } : undefined,
    },
  };
  return song.title || song.asked.text || song.asked.link || song.audio ? song : null;
}

/** Read saved data, keeping whatever is sound. Returns null when it is not a workspace at all. */
export function readWorkspace(data: unknown): Workspace | null {
  const w = data as Partial<Workspace> | null;
  if (!w || typeof w !== 'object' || w.v !== 1 || !Array.isArray(w.sets) || !w.songs || typeof w.songs !== 'object') return null;
  const songs: Record<string, SetSong> = {};
  for (const [id, raw] of Object.entries(w.songs)) {
    const song = id === '__proto__' ? null : readSong(raw, id);
    if (song) songs[id] = song;
  }
  // Not just any name leads to a song: every object has a "constructor" as well.
  const isSong = (id: string) => Object.hasOwn(songs, id);
  const sets: DjSet[] = [];
  for (const raw of w.sets as Partial<DjSet>[]) {
    if (!raw || !isText(raw.id) || !isList(raw.order) || sets.some((s) => s.id === raw.id)) continue;
    const seen = new Set<string>();
    const real = (id: string) => isSong(id) && !seen.has(id) && !!seen.add(id);
    const order = raw.order.filter(real);
    const crate = isList(raw.crate) ? raw.crate.filter(real) : [];
    sets.push({
      id: raw.id,
      name: isText(raw.name) && raw.name.trim() ? raw.name.slice(0, 80) : 'My set',
      order,
      crate,
      opener: isText(raw.opener) && order[0] === raw.opener ? raw.opener : undefined,
      closer: isText(raw.closer) && order[order.length - 1] === raw.closer ? raw.closer : undefined,
      arc: isText(raw.arc) && ARCS.has(raw.arc) ? raw.arc : 'peak',
      auto: raw.auto === true,
      pasted: isList(raw.pasted) ? raw.pasted.filter((id) => seen.has(id)) : [],
      ...(isNumber(raw.perSong, 0.5, 20) ? { perSong: raw.perSong } : {}),
      changedAt: isNumber(raw.changedAt, 0, Number.MAX_SAFE_INTEGER) ? raw.changedAt : 0,
    });
  }
  if (!sets.length) sets.push(emptySet('My set'));
  const pairs: Record<string, PairNote> = {};
  for (const [key, raw] of Object.entries((w.pairs ?? {}) as Record<string, PairNote>)) {
    const [from, to] = splitPair(key);
    if (!raw || typeof raw !== 'object' || !isSong(from) || !isSong(to) || from === to) continue;
    const note: PairNote = {};
    if (isText(raw.verdict) && VERDICTS.has(raw.verdict)) note.verdict = raw.verdict;
    if (raw.clips === true && note.verdict) note.clips = true;
    if (isText(raw.style) && STYLES.has(raw.style)) note.style = raw.style;
    if (isNumber(raw.spot, 0, 20)) note.spot = Math.round(raw.spot);
    if (isText(raw.note)) note.note = raw.note.slice(0, 500);
    if (raw.heard === true) note.heard = true;
    if (Object.keys(note).length) pairs[key] = note;
  }
  return { v: 1, songs, sets, current: isText(w.current) && sets.some((s) => s.id === w.current) ? w.current : sets[0].id, pairs, ...(isText(w.last) && w.last.length <= 40 ? { last: w.last } : {}) };
}
