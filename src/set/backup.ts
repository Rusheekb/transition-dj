import { parseLink } from '../lib/intake';
import { newId, pairKey, readWorkspace, splitPair, tidy, type DjSet, type PairNote, type SetSong, type Workspace } from './model';

/**
 * A copy of everything, in one file. A browser may throw away what a page has
 * saved, and Safari does so after seven days without a visit, so whoever has
 * put work into a set needs a way to keep it somewhere else.
 *
 * A copy holds all sets, what their songs are, and what was said about them. It
 * holds no sound: of a song that plays from the person's own file, it only
 * knows which file that was.
 */

/** What tells a copy from every other JSON file. */
const APP = 'transition-dj';
const VERSION = 1;

/** Everything there is, as a file to keep. */
export function saveCopy(ws: Workspace, now = new Date()): { name: string; text: string } {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  return {
    name: `transition-dj-sets-${day}.json`,
    text: `${JSON.stringify({ app: APP, version: VERSION, saved: now.toISOString(), workspace: tidy(ws) }, null, 1)}\n`,
  };
}

// ── Reading one ─────────────────────────────────────────────────────────────

/** Every object has a "constructor" and the like, so a song by such an id would seem to be there after it is gone. This page never makes one up. */
const isPlain = (id: string): boolean => /^[\w-]{1,80}$/.test(id) && !(id in {});

/** Nothing that somebody asks for takes more letters. Names of fifty thousand take minutes to compare, and once they are saved they would do so at every visit. */
const LONGEST_WORDS = 1000;

/** The page presents these as Apple's, so in a file that may be a stranger's they have to be. */
function onlyApples(address: string | undefined): string | undefined {
  try {
    const { protocol, hostname } = new URL(address ?? '');
    return protocol === 'https:' && /(^|\.)(apple|mzstatic)\.com$/.test(hostname) ? address : undefined;
  } catch {
    return undefined;
  }
}

/** A set as it is once it has been saved and read back: without what it still says about songs that have left it. */
function settled(set: DjSet): DjSet {
  const inSet = new Set([...set.order, ...set.crate]);
  return {
    ...set,
    pasted: set.pasted.filter((id) => inSet.has(id)),
    opener: set.order[0] === set.opener ? set.opener : undefined,
    closer: set.order.at(-1) === set.closer ? set.closer : undefined,
  };
}

/** What is left of a workspace when nothing in it is taken on trust. Null when that is no set at all. */
function checked(ws: Workspace): Workspace | null {
  const songs: Record<string, SetSong> = {};
  for (const song of Object.values(ws.songs)) {
    const parsed = parseLink(song.asked.link?.url ?? '');
    const link = parsed?.kind === 'song' ? parsed : undefined;
    if (!isPlain(song.id) || !(song.title || song.asked.text || link || song.audio)) continue;
    const [text, title, artist] = [song.asked.text, song.asked.title, song.asked.artist].map((words) => words.slice(0, LONGEST_WORDS));
    songs[song.id] = { ...song, page: onlyApples(song.page), artwork: onlyApples(song.artwork), asked: { ...song.asked, text, title, artist, link } };
  }
  const known = (ids: string[]) => [...new Set(ids)].filter((id) => Object.hasOwn(songs, id));
  const sets = ws.sets.filter((s) => isPlain(s.id)).map((s) => settled({ ...s, order: known(s.order), crate: known(s.crate), pasted: known(s.pasted) }));
  if (!sets.length) return null;
  const pairs = Object.fromEntries(Object.entries(ws.pairs).filter(([key]) => key.includes('>') && known(splitPair(key)).length === 2));
  return { ...ws, songs, sets, pairs, current: sets.some((s) => s.id === ws.current) ? ws.current : sets[0].id };
}

/** Read a copy, keeping whatever is sound in it. Null for any other file. */
export function readCopy(text: string): Workspace | null {
  let file: { app?: unknown; version?: unknown; workspace?: unknown } | null;
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (file?.app !== APP || file.version !== VERSION) return null;
  const ws = readWorkspace(file.workspace);
  return ws && checked(ws);
}

// ── Which songs are here already ────────────────────────────────────────────

/** Where the sound comes from, or would if the file were here. A file is told by its name and size, because its date is often another once it has been copied to another computer. */
const soundOf = ({ audio, file }: SetSong): string | null => {
  const own = file ?? (audio?.kind === 'file' ? audio.id : undefined);
  return own !== undefined ? `file:${own.replace(/^(a-\w+-\w+)-.+$/, '$1')}` : audio && `${audio.kind}:${audio.id}`;
};
/** What was asked for stays the same, whatever is found out about a song later. One link can be written in several ways. */
const askedOf = ({ asked: { text, title, artist, link } }: SetSong): string => JSON.stringify([text, title, artist, link?.service, link?.id || link?.url]);
/** The page is sure which recording it is, and nobody has chosen another. */
const isCertain = (song: SetSong): boolean => !song.check && !song.standsInFor && !song.byHand;

/** Whether a song that goes by the same id here is the one in the copy, perhaps at another time. */
function isSameSong(here: SetSong, copy: SetSong): boolean {
  if (here.audio && soundOf(here) === soundOf(copy)) return true;
  if (askedOf(here) !== askedOf(copy)) return false;
  // On one side it may not have been found yet, or a file may have taken the place of the very clip that is in the copy.
  return !here.audio || !copy.audio || (here.audio.kind === 'file' && copy.audio.kind === 'apple' && here.clip?.id === copy.audio.id);
}

/** Whether two songs with different ids are plainly one: two versions can share a clip, and are two songs all the same. */
const isSameRecording = (here: SetSong, copy: SetSong): boolean =>
  soundOf(here) === soundOf(copy) && ((isCertain(here) && isCertain(copy) && here.audio !== null) || (askedOf(here) === askedOf(copy) && here.standsInFor === copy.standsInFor));

/** The songs of a copy that are here already, with the id they go by here. No two of them become one. */
function alreadyHere(here: Record<string, SetSong>, copied: SetSong[]): Map<string, string> {
  const found = new Map<string, string>();
  const taken = new Set<string>();
  const find = (copy: SetSong, one: SetSong | undefined) => {
    if (!one) return;
    found.set(copy.id, one.id);
    taken.add(one.id);
  };
  for (const copy of copied) if (Object.hasOwn(here, copy.id) && isSameSong(here[copy.id], copy)) find(copy, here[copy.id]);
  const like = new Map<string, SetSong[]>();
  const keyOf = (song: SetSong) => soundOf(song) ?? askedOf(song);
  for (const song of Object.values(here)) like.set(keyOf(song), [...(like.get(keyOf(song)) ?? []), song]);
  for (const copy of copied) if (!found.has(copy.id)) find(copy, like.get(keyOf(copy))?.find((song) => !taken.has(song.id) && isSameRecording(song, copy)));
  return found;
}

// ── Putting two together ────────────────────────────────────────────────────

/** A song as it is here, with what only the copy knows about it. */
function withMore(here: SetSong, copy: SetSong): SetSong {
  if (!here.audio && copy.audio) return { ...copy, id: here.id };
  if (soundOf(here) !== soundOf(copy)) return here;
  const more: Partial<SetSong> = {};
  if (here.check && !copy.check) more.check = undefined;
  // What was put right by hand, together with the numbers it led to.
  if (!here.fix && copy.fix) Object.assign(more, { fix: copy.fix, bpm: copy.bpm, key: copy.key, keyTrust: copy.keyTrust });
  // A file that came in by itself here may have taken the place of a clip over there.
  if (here.audio?.kind === 'file' && !here.clip && copy.clip) Object.assign(more, { clip: copy.clip, page: copy.page, album: copy.album, artwork: copy.artwork });
  return Object.keys(more).length ? { ...here, ...more } : here;
}

const LONGEST_NOTE = 500;

/** An answer as it is here, with what only the copy knows. Whether it was given on clips belongs to the answer, and a spot to the way of mixing. */
function withMoreSaid(here: PairNote, copy: PairNote): PairNote {
  const more: PairNote = {};
  if (!here.verdict && copy.verdict) Object.assign(more, { verdict: copy.verdict }, copy.clips && { clips: true });
  // The same was said of whole songs over there, so it need not be asked again.
  if (here.clips && here.verdict === copy.verdict && !copy.clips) more.clips = undefined;
  if (here.style === undefined && here.spot === undefined) Object.assign(more, copy.style && { style: copy.style }, copy.spot !== undefined && { spot: copy.spot });
  if (!here.heard && copy.heard) more.heard = true;
  if (copy.note && !here.note?.includes(copy.note)) {
    const both = [here.note, copy.note].filter(Boolean).join(' / ').slice(0, LONGEST_NOTE);
    if (both !== here.note) more.note = both;
  }
  return Object.keys(more).length ? { ...here, ...more } : here;
}

const MARK = ' (from the copy)';
const LONGEST_NAME = 80;
const plainName = (name: string): string => name.replace(/ \(from the copy\)( \d+)?$/, '');
/** As much of a long name as is still there once the mark is behind it. */
const startOfName = (name: string): string => plainName(name).slice(0, LONGEST_NAME - `${MARK} 99`.length);

/** "Friday" stays "Friday" while nothing else is called that, and becomes "Friday (from the copy)" otherwise. */
function nameApart(name: string, taken: Set<string>): string {
  let wanted = name;
  for (let n = 1; taken.has(wanted); n++) {
    const end = n === 1 ? MARK : `${MARK} ${n}`;
    wanted = plainName(name).slice(0, LONGEST_NAME - end.length) + end;
  }
  return wanted;
}

/** All that a set says, apart from its id and when it was last touched. Two sets that say the same are one. */
const contentOf = (set: DjSet): string =>
  JSON.stringify(Object.entries({ ...settled(set), id: '', name: startOfName(set.name), changedAt: 0 }).filter(([, value]) => value !== undefined).sort());

/** A set that the page made by itself and that nobody has put anything of their own into. */
const isUntouched = (ws: Workspace, set: DjSet): boolean => /^My set( \d+)?$/.test(set.name) && [...set.order, ...set.crate].every((id) => ws.songs[id]?.audio?.kind === 'demo');

/**
 * Put the sets of a copy beside those that are here. Nothing that is here is
 * changed or lost: where both have an answer about the same two songs, the one
 * here stays. Songs that are here already are used again, and a set that is
 * here just as it is in the copy is not added. Returns the same workspace when
 * the copy has nothing new, and says how many sets and songs came in.
 */
export function mergeCopy(ws: Workspace, copy: Workspace): { ws: Workspace; sets: number; songs: number } {
  const songs = { ...ws.songs };
  const ids = alreadyHere(ws.songs, Object.values(copy.songs));
  let changed = false;
  for (const song of Object.values(copy.songs)) {
    let id = ids.get(song.id);
    if (id !== undefined) {
      const more = withMore(songs[id], song);
      changed ||= more !== songs[id];
      songs[id] = more;
      continue;
    }
    for (id = song.id; Object.hasOwn(songs, id) || (id !== song.id && Object.hasOwn(copy.songs, id)); ) id = newId('s');
    ids.set(song.id, id);
    songs[id] = { ...song, id };
    changed = true;
  }

  const pairs = { ...ws.pairs };
  for (const [key, said] of Object.entries(copy.pairs)) {
    const [from, to] = splitPair(key).map((id) => ids.get(id));
    if (!from || !to) continue;
    const at = pairKey(from, to);
    const more = pairs[at] ? withMoreSaid(pairs[at], said) : said;
    changed ||= more !== pairs[at];
    pairs[at] = more;
  }

  const became = (list: string[]) => list.flatMap((id) => ids.get(id) ?? []);
  const wanted = copy.sets.filter((s) => s.order.length + s.crate.length > 0 || !isUntouched(copy, s));
  const sets = wanted.length && ws.sets.length === 1 && isUntouched(ws, ws.sets[0]) ? [] : [...ws.sets];
  const [here, taken, contents] = [new Set(sets.map((s) => s.id)), new Set(sets.map((s) => s.name)), new Set(sets.map(contentOf))];
  let { current } = ws;
  let added = 0;
  for (const s of wanted) {
    const set: DjSet = { ...s, order: became(s.order), crate: became(s.crate), pasted: became(s.pasted), opener: s.opener && ids.get(s.opener), closer: s.closer && ids.get(s.closer) };
    if (contents.has(contentOf(set))) continue;
    contents.add(contentOf(set));
    if (here.has(set.id)) set.id = newId('set');
    here.add(set.id);
    set.name = nameApart(set.name, taken);
    taken.add(set.name);
    sets.push(set);
    // It opens at the set the copy was made at, or at the first one that is new.
    if (!added || s.id === copy.current) current = set.id;
    added++;
  }
  if (!added && !changed) return { ws, sets: 0, songs: 0 };
  const fresh = new Set(sets.flatMap((s) => [...s.order, ...s.crate]).filter((id) => !Object.hasOwn(ws.songs, id)));
  return { ws: { ...ws, songs, sets, current, pairs }, sets: added, songs: fresh.size };
}
