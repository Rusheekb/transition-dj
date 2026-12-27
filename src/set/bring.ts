import { decodeText, readCopiedPage, readIntake, type Intake, type IntakeSong, type ParsedLink } from '../lib/intake';
import { looksLikeAudio } from '../lib/library';
import { SourceError, type AppleSource, type FoundSong } from '../lib/sources/apple';
import type { Finder } from './finder';
import { addSongs, currentSet, fromIntake, setAuto, setOrder, type NewSong, type Workspace } from './model';
import type { SetStore } from './store';

/**
 * Bringing songs in: whatever is pasted, typed or dropped becomes rows in the
 * set at once. Nothing is asked first; what could not be read is reported
 * afterwards, and the whole step can be undone.
 */

export interface Report {
  /** Songs that are now in the set and were not before. */
  added: string[];
  /** Left out because the set has them already. */
  repeats: number;
  /** Those of the set that were asked for once more. */
  there: string[];
  /** Left out because only so many are taken at once. */
  over: number;
  /** Lines that are not songs, with the reason. */
  skipped: { raw: string; reason: string }[];
  /** Links to lists that this page is not allowed to open. */
  closed: ParsedLink[];
  /** A DJ program's whole collection: one of these playlists has to be picked. */
  playlists: { name: string; songs: IntakeSong[] }[];
  /** The list came in an order of its own, which should be kept. */
  ordered: boolean;
  /** Albums that are being opened, and will report on their own. */
  opening: Promise<Report> | null;
  /** Something went wrong on the way to an album. */
  failed: 'busy' | 'offline' | null;
  /** The set they went into, where another one has been opened since they were asked for. */
  elsewhere: string | null;
}

export interface BringDeps {
  store: SetStore;
  finder: Pick<Finder, 'start' | 'know'>;
  apple: Pick<AppleSource, 'album'>;
}

const nothing = (): Report => ({ added: [], repeats: 0, there: [], over: 0, skipped: [], closed: [], playlists: [], ordered: false, opening: null, failed: null, elsewhere: null });

/** Text from the clipboard, with its HTML when the browser hands that over too. */
export function readPaste(text: string, html = ''): Intake {
  const plain = readIntake(text);
  const page = html ? readCopiedPage(html) : null;
  if (!page) return plain;
  // An article with a full tracklist in words and a link here and there is better read as words.
  const named = plain.songs.filter((s) => s.artist && s.title).length;
  return named > page.songs.length * 1.5 ? plain : page;
}

/** Whether there is nothing in the current set but the built-in example songs. */
export function onlyExamples(ws: Workspace): boolean {
  const { order, crate } = currentSet(ws);
  const ids = [...order, ...crate];
  return ids.length > 0 && ids.every((id) => ws.songs[id]?.audio?.kind === 'demo');
}

/** Take the example songs out, to make room for the person's own. */
export function withoutExamples(ws: Workspace): Workspace {
  if (!onlyExamples(ws)) return ws;
  const emptied = setOrder(ws, []);
  return { ...emptied, sets: emptied.sets.map((s) => (s.id === emptied.current ? { ...s, crate: [], pasted: [] } : s)) };
}

const isEmpty = (ws: Workspace): boolean => currentSet(ws).order.length + currentSet(ws).crate.length === 0;

const songCount = (n: number): string => `${n} song${n === 1 ? '' : 's'}`;

/**
 * Put songs into the set as one step that can be undone. The first songs of a
 * set decide who orders it: a list with an order of its own keeps that, and a
 * loose pile is put in order by the page. `into`: the set they were meant for,
 * which need not be the one that is open by now.
 */
export function putIn(deps: BringDeps, songs: NewSong[], where: 'order' | 'crate' = 'order', { at, ordered = false, into }: { at?: number; ordered?: boolean; into?: string } = {}): Pick<Report, 'added' | 'repeats' | 'there'> {
  let added: string[] = [];
  let repeats = 0;
  let there: string[] = [];
  deps.store.act(`Added ${songCount(songs.length)}`, (ws) => {
    // It may have been deleted meanwhile, and then nobody wants them any more.
    if (into !== undefined && !ws.sets.some((s) => s.id === into)) return ws;
    const before = withoutExamples({ ...ws, current: into ?? ws.current });
    const done = addSongs(isEmpty(before) ? setAuto(before, !ordered) : before, songs, where, at);
    ({ added, repeats, there } = done);
    return done.added.length ? { ...done.ws, current: ws.current } : ws;
  });
  if (added.length) deps.finder.start();
  return { added, repeats, there };
}

export const fromFoundSong = (s: FoundSong): NewSong => ({
  title: s.title,
  artist: s.artist,
  album: s.album || undefined,
  artwork: s.artwork ?? undefined,
  page: s.page,
  seconds: s.seconds,
  audio: s.playable ? { kind: 'apple', id: s.id, country: s.country } : null,
  problem: s.playable ? undefined : 'no-clip',
  asked: { text: `${s.artist} ${s.title}`, title: s.title, artist: s.artist, link: { service: 'apple', kind: 'song', id: s.id, country: s.country, url: s.page } },
});

async function openAlbums(deps: BringDeps, albums: ParsedLink[], where: 'order' | 'crate'): Promise<Report> {
  const report = nothing();
  // It can take a while until Apple answers, and somebody may be working on another set by then.
  const into = currentSet(deps.store.get()).id;
  for (const album of albums) {
    try {
      const { songs } = await deps.apple.album(album.id, album.country ?? 'us');
      deps.finder.know(songs);
      const { added, repeats, there } = putIn(deps, songs.map(fromFoundSong), where, { ordered: true, into });
      report.added.push(...added);
      report.there.push(...there);
      report.repeats += repeats;
      if (!songs.length) report.skipped.push({ raw: album.url, reason: 'Apple Music does not have this album in your country' });
    } catch (error) {
      report.failed = error instanceof SourceError ? error.reason : 'offline';
    }
  }
  const { sets, current } = deps.store.get();
  if (current !== into) report.elsewhere = sets.find((s) => s.id === into)?.name ?? null;
  return report;
}

/** Put everything that was read into the set, and say what happened to each part of it. */
export function bring(deps: BringDeps, intake: Intake, where: 'order' | 'crate' = 'order'): Report {
  const report = nothing();
  report.ordered = intake.ordered === true;
  const playlists = intake.playlists ?? [];
  if (playlists.length > 1) {
    // The program always exports everything it has, so adding it all is never what is wanted.
    report.playlists = playlists;
    return report;
  }
  const songs = playlists.length ? playlists[0].songs : intake.songs;
  if (playlists.length) report.ordered = true;
  if (songs.length) Object.assign(report, putIn(deps, songs.map(fromIntake), where, { ordered: report.ordered }));
  for (const s of intake.skipped) {
    const extra = /^(\d+) more$/.exec(s.raw)?.[1];
    if (extra) report.over = Number(extra);
    else report.skipped.push(s);
  }
  const albums = intake.collections.map((c) => c.link).filter((l) => l.service === 'apple' && l.kind === 'album');
  report.closed = intake.collections.map((c) => c.link).filter((l) => !albums.includes(l));
  if (albums.length) report.opening = openAlbums(deps, albums, where);
  return report;
}

// ── Files ───────────────────────────────────────────────────────────────────

const LIST_FILE = /\.(txt|text|csv|tsv|m3u8?|xml|nml)$/i;
/** What `saveCopy` makes. Whether it really is one is only known when it is read. */
const COPY_FILE = /\.json$/i;
/** A rekordbox collection of tens of thousands of tracks is still under this. */
const LIST_FILE_LIMIT = 80 * 1024 * 1024;

export interface SortedFiles {
  audio: File[];
  lists: File[];
  /** Copies of all sets, to be opened with `readCopy`. */
  copies: File[];
  /** Names of files that are none of these. */
  other: string[];
}

export function sortFiles(files: File[]): SortedFiles {
  const out: SortedFiles = { audio: [], lists: [], copies: [], other: [] };
  for (const file of files) {
    // Folders bring along hidden files and cover pictures that nobody meant to add.
    if (/^\.|^(thumbs\.db|desktop\.ini)$/i.test(file.name)) continue;
    // Playlist files are often announced as "audio/x-mpegurl", so the name decides first.
    if (LIST_FILE.test(file.name) && file.size <= LIST_FILE_LIMIT) out.lists.push(file);
    else if (COPY_FILE.test(file.name) && file.size <= LIST_FILE_LIMIT) out.copies.push(file);
    else if (looksLikeAudio(file)) out.audio.push(file);
    else if (/^text\//.test(file.type) && file.size <= LIST_FILE_LIMIT) out.lists.push(file);
    else out.other.push(file.name);
  }
  return out;
}

export async function readListFile(file: File): Promise<Intake> {
  return readIntake(decodeText(await file.arrayBuffer()));
}

/** Several reports about one drop, told as one. */
export function combine(reports: Report[]): Report {
  const out = nothing();
  for (const r of reports) {
    out.added.push(...r.added);
    out.there.push(...r.there);
    out.repeats += r.repeats;
    out.over += r.over;
    out.skipped.push(...r.skipped);
    out.closed.push(...r.closed);
    out.playlists.push(...r.playlists);
    out.failed ??= r.failed;
    out.elsewhere ??= r.elsewhere;
  }
  out.ordered = reports.length === 1 && reports[0].ordered;
  const opening = reports.map((r) => r.opening).filter((o): o is Promise<Report> => o !== null);
  out.opening = opening.length ? Promise.all(opening).then(combine) : null;
  return out;
}
