import type { RelationId } from '../lib/camelot';
import { SERVICE_NAME, type ParsedLink } from '../lib/intake';
import { KEY_SURE, type PairFit } from '../lib/pair';
import type { FileReport } from './session';
import type { Report } from './bring';
import type { Phase, Progress } from './finder';
import { currentSet, type PairNote, type SetSong, type Verdict, type Workspace } from './model';
import type { PlayerState } from './player';

/** Everything the set page says, so that the same thing is always called by the same name. */

// ── A pair ──────────────────────────────────────────────────────────────────

const KEYS: Record<RelationId, string> = {
  same: 'same key',
  'up-fifth': 'keys go together',
  'down-fifth': 'keys go together',
  relative: 'keys go together',
  diagonal: 'keys go together',
  'energy-boost': 'keys a little apart',
  'energy-drop': 'keys a little apart',
  'semitone-up': 'keys a little apart',
  parallel: 'keys a little apart',
  'semitone-down': 'keys clash',
  clash: 'keys clash',
};

/** The same when at least one of the two keys may well be wrong. */
const DOUBTFUL: Record<string, string> = {
  'same key': 'probably the same key',
  'keys go together': 'keys probably go together',
  'keys clash': 'keys may clash',
};

export function keyWords(fit: PairFit): string {
  const words = KEYS[fit.relation.id];
  return fit.keyTrust < KEY_SURE ? (DOUBTFUL[words] ?? words) : words;
}

/** How the incoming song's speed has to change. */
export function speedWords(fit: PairFit): string {
  if (!fit.beatMatch) return 'speeds too far apart to blend';
  const by = Math.round(Math.abs(fit.tempoPercent));
  const change = by === 0 ? '' : `${by}% ${fit.tempoPercent > 0 ? 'faster' : 'slower'}`;
  if (fit.metric !== 'same') return [`counted at ${fit.metric} speed`, change].filter(Boolean).join(', ');
  return change || 'same speed';
}

/** Only worth a mention when people would notice. */
export function energyWords(fit: PairFit): string | null {
  return Math.abs(fit.energyDelta) < 2 ? null : fit.energyDelta > 0 ? 'more energy' : 'less energy';
}

/** "same key · 2% faster · more energy" */
export function reasons(fit: PairFit): string {
  return [keyWords(fit), speedWords(fit), energyWords(fit)].filter(Boolean).join(' · ');
}

/** 1–4, for four dots or bars beside the word. */
export function strength(fit: PairFit): 1 | 2 | 3 | 4 {
  return ({ hard: 1, tricky: 2, good: 3, great: 4 } as const)[fit.grade];
}

// ── A song ──────────────────────────────────────────────────────────────────

export interface Tag {
  text: string;
  tone: 'quiet' | 'busy' | 'ask' | 'bad';
}

/** The state of a song in a word or two. */
export function songTag(song: SetSong, phase: Phase, reading = false): Tag {
  if (reading) return { text: 'Reading file…', tone: 'busy' };
  if (phase === 'stuck') return { text: problemTag(song), tone: song.problem === 'busy' ? 'busy' : 'bad' };
  if (song.check) return { text: 'Right song?', tone: 'ask' };
  // Its sound is fetched when it is about to be heard, which is nobody's concern.
  if (phase === 'ready' || phase === 'resting' || (phase === 'loading' && song.numbers === 'measured')) {
    return { text: song.audio?.kind === 'file' ? 'Your file' : song.audio?.kind === 'demo' ? 'Example' : 'Clip', tone: 'quiet' };
  }
  if (phase === 'finding') return { text: 'Finding…', tone: 'busy' };
  return { text: song.audio ? 'Loading…' : 'In line', tone: 'busy' };
}

function problemTag(song: SetSong): string {
  switch (song.problem) {
    case 'no-name':
      return 'Needs a name';
    case 'bad-link':
      return 'Link not found';
    case 'not-found':
      return 'Not found';
    case 'busy':
      return 'Waiting for Apple';
    case 'file-gone':
      return 'File missing';
    case 'offline':
      return 'Did not load';
    default:
      return 'No clip';
  }
}

/** Why a song cannot be played, and what helps. */
export function problemWords(song: SetSong): string {
  const service = song.asked.link ? SERVICE_NAME[song.asked.link.service] : 'The service';
  switch (song.problem) {
    case 'no-name':
      return `${service} does not tell this page what its links are called. Type the name of the song.`;
    case 'bad-link':
      return `${service} does not know this link. The song may be private or deleted. Type its name, or use your own file.`;
    case 'not-found':
      return 'Not found on Apple Music. Change the words, or use your own file.';
    case 'busy':
      return 'Apple has asked this page to slow down. It goes on by itself in a moment.';
    case 'file-gone':
      return 'This file is no longer in your library. Choose it again.';
    case 'offline':
      return song.audio ? 'The clip did not load. Check your connection and try again.' : 'Apple’s song search cannot be reached from here. Your own files still work.';
    default:
      return 'Apple has no clip of this song. Pick another version, or use your own file.';
  }
}

/** What to call a song before it has been found. */
export const songName = (song: SetSong | undefined): string => song?.title || song?.asked.text || (song?.asked.link ? `${SERVICE_NAME[song.asked.link.service]} link` : 'Unknown song');

/** Why the page is not sure that it has found the right song. */
export function doubtWords(song: SetSong): string {
  if (song.standsInFor) return `You asked for “${song.standsInFor}”. This is the version that was found.`;
  if (!song.asked.artist) return 'There was only a title to go by, so this may be another song with the same name.';
  return 'The name is close, but not the same.';
}

// ── Listening ───────────────────────────────────────────────────────────────

export const VERDICT_WORDS: Record<Verdict, string> = { works: 'Works', maybe: 'Maybe', no: 'Doesn’t work' };

/** What was said about a pair. An answer given on clips is still to be confirmed once both songs are whole. */
export function verdictWords(note: PairNote | undefined, ownFiles: boolean): string | null {
  if (!note?.verdict) return null;
  return note.clips && ownFiles ? `${VERDICT_WORDS[note.verdict]}, on clips` : VERDICT_WORDS[note.verdict];
}

export type Part = 'first' | 'both' | 'second';

export function nowWords(part: Part, a: string, b: string): string {
  return part === 'both' ? 'Now: both songs together' : `Now: only “${part === 'first' ? a : b}”`;
}

/** Why nothing is heard, when that needs saying. */
export function silenceWords(state: PlayerState, songs: Record<string, SetSong>): string | null {
  if (state.problem === 'blocked') return 'Your browser is holding the sound back. Press Play once more.';
  if (state.problem === 'no-sound') {
    const song = songs[state.about[0]];
    return song ? `No sound for “${songName(song)}”. ${problemWords(song)}` : 'There is no sound for this song.';
  }
  return state.problem ? 'That did not play. Press Play to try again.' : null;
}

/** What to say when everything has been gone through. */
export function endWords(works: number, total: number): string {
  if (works === total) return total === 1 ? 'That one works.' : `All ${total} transitions work. Your set is ready.`;
  return `That was the last one. ${works} of ${total} work.`;
}

// ── The whole set ───────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function roughly(seconds: number): string {
  if (seconds < 20) return 'a few seconds';
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} seconds`;
  return `about ${Math.round(seconds / 60)} minutes`;
}

/** How far the search is, in one line. */
export function statusLine(p: Progress, waitingForApple = false): string {
  if (!p.total) return '';
  if (waitingForApple) return `Apple has asked this page to slow down. It goes on by itself in a moment.${p.ready > 1 ? ` The ${p.ready} songs that are ready can be played.` : ''}`;
  if (p.busy) {
    const left = p.secondsLeft ? `, ${roughly(p.secondsLeft)}` : '';
    return `${plural(p.total, 'song')}. ${p.busy === p.total ? 'Finding them' : `${p.busy} still being found`}${left}.${p.ready > 1 ? ' You can listen already.' : ''}`;
  }
  if (p.stuck) return `${plural(p.total, 'song')}, ${p.ready} ready to play.`;
  return p.total === 1 ? '1 song. Add one more to hear a transition.' : `${plural(p.total, 'song')}, all ready.`;
}

/** Two songs overlap for about this long when they are mixed. */
const OVERLAP_SECONDS = 25;

/** How long the set would last: "about 1 h 45 min". Null when too few songs say how long they are. */
export function setLength(ws: Workspace): string | null {
  const { order } = currentSet(ws);
  const known = order.map((id) => ws.songs[id]?.seconds).filter((s): s is number => s !== undefined);
  if (order.length < 2 || known.length < order.length * 0.6) return null;
  const mean = known.reduce((sum, s) => sum + s, 0) / known.length;
  const minutes = Math.round((mean * order.length - OVERLAP_SECONDS * (order.length - 1)) / 60);
  if (minutes < 1) return null;
  if (minutes < 60) return `about ${plural(minutes, 'minute')}`;
  // Nobody plans to the minute at that length, and it is not known that well either.
  const five = Math.round(minutes / 5) * 5;
  return `about ${Math.floor(five / 60)} h${five % 60 ? ` ${five % 60} min` : ''}`;
}

/** What a play of a whole set would take. */
export function listeningTime(changeOvers: number, each = 13): string {
  const minutes = (changeOvers * each) / 60;
  return minutes < 1 ? 'under a minute' : `about ${plural(Math.round(minutes), 'minute')}`;
}

// ── What a paste or a drop has done ─────────────────────────────────────────

const PLAYLIST_HELP: Partial<Record<ParsedLink['service'], string>> = {
  spotify:
    'This page cannot open Spotify playlists. In the Spotify app on a computer, click one song, press Ctrl+A and Ctrl+C (Cmd on a Mac), and paste here. Or export the playlist at exportify.app and drop the file here, which also brings the artists.',
  apple: 'This page cannot open Apple Music playlists. In the Music app on a Mac, select the songs, choose Edit, then Copy, and paste here.',
};

export function closedListWords(link: ParsedLink): string {
  return PLAYLIST_HELP[link.service] ?? `This page cannot open ${SERVICE_NAME[link.service]} playlists. Copy the song names and paste them here.`;
}

export const NOTHING_READ = 'No song names or links in that text. Put one song on each line, for example: Daft Punk - One More Time';

/** Everything worth saying after songs were brought in, most important first. */
export function reportLines(report: Report & Partial<Pick<FileReport, 'replacing' | 'other'>>): string[] {
  const lines: string[] = [];
  const { added, repeats, over, closed, failed, playlists } = report;
  const replacing = report.replacing?.length ?? 0;
  const other = report.other ?? [];
  for (const service of new Set(closed.map((l) => l.service))) lines.push(closedListWords(closed.find((l) => l.service === service)!));
  if (failed) lines.push(failed === 'busy' ? 'Apple has asked this page to slow down. Try the album again in a minute.' : 'Apple’s song search cannot be reached from here, so the album could not be opened.');
  if (replacing) lines.push(replacing === 1 ? 'Your file takes the place of a song that is in the set.' : `${replacing} of your files take the place of songs that are in the set.`);
  if (over) lines.push(`Only the first 200 songs were added. ${over} were left out.`);
  if (repeats) lines.push(added.length ? `${plural(repeats, 'repeat')} left out.` : repeats === 1 ? 'That song is in the set already.' : 'Those songs are in the set already.');
  const reasons = new Map<string, number>();
  for (const s of report.skipped) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
  for (const [reason, n] of reasons) lines.push(`${plural(n, 'line')} skipped: ${reason}.`);
  if (other.length === 1) lines.push(`“${other[0]}” is not a music file or a list of songs.`);
  else if (other.length) lines.push(`${other.length} files are neither music nor lists of songs.`);
  const nothing = !added.length && !repeats && !closed.length && !failed && !replacing && !other.length && !playlists.length && !report.opening && !report.skipped.length;
  if (nothing) lines.push(NOTHING_READ);
  return lines;
}
