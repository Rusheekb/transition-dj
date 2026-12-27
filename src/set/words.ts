import { camelotLabel, type RelationId } from '../lib/camelot';
import { formatBpm } from '../lib/format';
import { NO_SONG, SERVICE_NAME, type ParsedLink } from '../lib/intake';
import { BEAT_SURE, KEY_SURE, type PairFit } from '../lib/pair';
import { isSealed } from '../lib/sealed';
import { numbersOf } from './arrange';
import type { FileReport } from './session';
import type { Report } from './bring';
import type { Phase, Progress } from './finder';
import { changeOvers, currentSet, pairKey, type PairNote, type SetSong, type Verdict, type Workspace } from './model';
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
  if (!fit.speedKnown) return 'speed hard to tell';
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
  if (phase === 'stuck') return { text: problemTag(song), tone: song.problem === 'busy' || song.problem === 'unnamed' ? 'busy' : 'bad' };
  if (song.check) return { text: 'Right song?', tone: 'ask' };
  if (song.audio?.kind === 'demo') return { text: 'Example', tone: 'quiet' };
  // Its sound is fetched when it is about to be heard, which is nobody's concern.
  if (phase === 'ready' || phase === 'resting' || (phase === 'loading' && song.numbers === 'measured')) {
    return { text: song.audio?.kind === 'file' ? 'Your file' : 'Clip', tone: 'quiet' };
  }
  if (phase === 'finding') return { text: 'Finding…', tone: 'busy' };
  if (phase === 'again') return { text: 'Not found yet', tone: 'busy' };
  return { text: song.audio ? 'Loading…' : 'In line', tone: 'busy' };
}

function problemTag(song: SetSong): string {
  switch (song.problem) {
    case 'no-name':
      return 'Needs a name';
    case 'bad-link':
      return 'Link not found';
    case 'not-found':
      return song.file ? 'File missing' : 'Not found';
    case 'busy':
      return 'Waiting for Apple';
    case 'unnamed':
      return 'No name yet';
    case 'offline':
      return 'Did not load';
    case 'cannot-play':
      return 'Cannot be played';
    default:
      return 'No clip';
  }
}

/** Said where nothing from Apple gets in. */
export const SEALED = 'This page is shown in a place that lets nothing in from Apple. Your own files still play.';

/** Why a song cannot be played, and what helps. */
export function problemWords(song: SetSong): string {
  const service = song.asked.link ? SERVICE_NAME[song.asked.link.service] : 'The service';
  switch (song.problem) {
    case 'no-name':
      return `${service} does not tell this page what its links are called. Type the name of the song.`;
    case 'bad-link':
      return `${service} does not know this link. The song may be private or deleted. Type its name, or use your own file.`;
    case 'not-found':
      return song.file ? 'Your file is not in this browser, and the song was not found on Apple Music. Choose the file again, or change the words.' : 'Not found on Apple Music. Change the words, or use your own file.';
    case 'busy':
      return 'Apple has asked this page to slow down. It goes on by itself within a minute.';
    case 'unnamed':
      return `${service} did not answer, so this page does not know the name of this song yet. It asks again by itself. You can also type the name.`;
    case 'offline':
      if (isSealed()) return SEALED;
      return song.audio ? 'The clip did not load. Check your connection and try again.' : 'Apple’s song search cannot be reached from here. Your own files still work.';
    case 'cannot-play':
      return 'This browser cannot play Apple’s clips. Use your own file, or open this page in another browser.';
    default:
      return 'Apple has no clip of this song. Pick another version, or use your own file.';
  }
}

/** The same for a song that is still being looked for after a first search in vain. */
export const NOT_FOUND_YET = 'Not found so far. This page goes on looking, but other words or your own file may be quicker.';

/** What to call a song before it has been found. */
export const songName = (song: Pick<SetSong, 'title' | 'asked'> | undefined): string => song?.title || song?.asked.text || (song?.asked.link ? `${SERVICE_NAME[song.asked.link.service]} link` : 'Unknown song');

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

/** A name inside a sentence, near a place where all of it is shown: a long one without what is in brackets, and none longer than this. */
export function brief(name: string): string {
  if (name.length <= 32) return name;
  const bare = name.replace(/\s*[([][^()[\]]*[)\]]/g, '').trim() || name;
  return bare.length <= 40 ? bare : `${bare.slice(0, 38).trimEnd()}…`;
}

/** As many letters as fit into two lines of the player in the narrowest wide window. */
const TWO_LINES = 60;
/** What is said on the player with names in it, or something shorter where that would not fit. */
export const fitting = (words: string, shorter: string): string => (words.length <= TWO_LINES ? words : shorter);

/** What is heard at this moment. On a phone the names are lit up just below, so they are not repeated. */
export function nowWords(part: Part, a: string, b: string, { short = false, overlap = true } = {}): string {
  if (part === 'both') return short ? 'Now: both together' : 'Now: both songs together';
  const which = part === 'first' ? 'Now: the first song' : 'Now: the second song';
  if (short) return which;
  const over = part === 'second' && !overlap ? '. Straight over, no overlap.' : '';
  return fitting(`Now: only “${brief(part === 'first' ? a : b)}”${over}`, which + over);
}

/** Said once, when somebody has heard a transition for the first time. */
export const FIRST_ENDING = 'That was a transition. If it sounds good to you, press Works. If not, try another song.';

/** The one question, after a play. */
export function askWords(a: string, b: string, { short = false, trying = false } = {}): string {
  const brieflyAsked = trying ? 'Does it work here?' : 'Does it work?';
  return short ? brieflyAsked : fitting(`Does “${brief(b)}” work after “${brief(a)}”?`, brieflyAsked);
}

/** The limit is the same as for the words of a fit, so that a key without a question mark never stands beside "probably". */
export const keySure = (song: SetSong): boolean => song.numbers !== 'measured' || (song.keyTrust ?? 1) >= KEY_SURE;

export const speedSure = (song: SetSong): boolean => (numbersOf(song)?.beatTrust ?? 1) >= BEAT_SURE;

/** The speed and key of a song for somebody who hears them read out: "125 BPM, key 10B, uncertain. " */
export function numberWords(song: SetSong): string {
  const words = [song.bpm !== undefined && `${formatBpm(song.bpm)} BPM${speedSure(song) ? '' : ', uncertain'}`, song.key && `key ${camelotLabel(song.key)}${keySure(song) ? '' : ', uncertain'}`].filter(Boolean);
  return words.length ? `${words.join(', ')}. ` : '';
}

/** Why nothing is heard, when that needs saying. */
export function silenceWords(state: PlayerState, songs: Record<string, SetSong>): string | null {
  if (state.problem === 'blocked') return 'Your browser is holding the sound back. Press Play once more.';
  if (state.problem === 'interrupted') return 'The sound was interrupted. Press Play to hear it again.';
  if (state.problem === 'incomplete') return 'A part of this page did not load. Check your connection, then load the page again. Your sets are safe.';
  const song = songs[state.about[0]];
  if (state.problem === 'no-sound') {
    // It may have found its sound since.
    if (song && !song.problem) return null;
    return song ? `No sound for “${brief(songName(song))}”. ${problemWords(song)}` : 'There is no sound for this song.';
  }
  if (state.problem === 'too-short') return `${song ? `“${brief(songName(song))}”` : 'One of the two'} is too short to mix. Use a longer file, or another version.`;
  return state.problem ? 'That did not play. Press Play to try again.' : null;
}

/** What the player says when songs have got files of the person's own. `at`: the transition that was on it. */
export function fileNews(done: string[], songs: Record<string, SetSong>, at: { from: string; to: string } | null): string[] {
  if (done.length > 1) return [`${done.length} songs play from your own files now.`];
  const [id] = done;
  const other = at?.from === id ? at.to : at?.to === id ? at.from : null;
  const first = `“${songName(songs[id])}” plays from your file now.`;
  return other && songs[other]?.audio?.kind === 'apple' ? [first, `Add a file for “${songName(songs[other])}” too to hear the full mix.`] : [first];
}

/** Why own files will not be there on the next visit. */
export const filesOnlyNow = (full: boolean): string =>
  `${full ? 'This browser has no room left to keep all of your files. Those it could not keep' : 'This browser does not let this page keep your files. They'} play until you close the page. Add them again next time.`;

const DAY_MS = 86_400_000;
const midnight = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/** "today at 23:10", "Tuesday at 23:10", "12 December": as exact as anybody remembers it. */
export function whenWords(at: number, now = Date.now()): string {
  const date = new Date(at);
  // Counted in nights, and rounded, because a day may have 23 or 25 hours.
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  if (days > 1 && days < 7) return `${date.toLocaleDateString('en', { weekday: 'long' })} at ${time}`;
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return `${date.getDate()} ${date.toLocaleDateString('en', { month: 'long' })}${sameYear ? '' : ` ${date.getFullYear()}`}`;
}

/** "1 of 6 works", "2 of 6 work". */
export const workCount = (works: number, total: number): string => `${works} of ${total} ${works === 1 ? 'works' : 'work'}`;

/** What greets somebody who comes back to a set on another visit. */
export function backWords(ws: Workspace, now = Date.now()): string[] {
  const set = currentSet(ws);
  const pairs = changeOvers(set);
  const answers = pairs.map(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict);
  const answered = answers.filter(Boolean).length;
  const works = answers.filter((v) => v === 'works').length;
  const lines = set.changedAt ? [`Last changed ${whenWords(set.changedAt, now)}.`] : [];
  if (works === pairs.length) lines.push(`All ${pairs.length} transitions work.`);
  else if (answered === pairs.length) lines.push(`Every transition has an answer, and ${workCount(works, pairs.length)}.`);
  else if (answered) lines.push(`${answered} of ${pairs.length} transitions ${answered === 1 ? 'has' : 'have'} an answer.`);
  return lines;
}

/** What to say when everything has been gone through. `unheard`: how many were passed over without a listen. */
export function endWords(works: number, total: number, unheard = 0): string {
  if (works === total) return total === 1 ? 'That one works.' : `All ${total} transitions work. Your set is ready.`;
  return `That was the last one. ${workCount(works, total)}${unheard ? `, and ${unheard} ${unheard === 1 ? 'was' : 'were'} not heard yet` : ''}.`;
}

// ── The whole set ───────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function roughly(seconds: number): string {
  if (seconds < 20) return 'a few seconds';
  if (seconds < 90) return `about ${Math.round(seconds / 10) * 10} seconds`;
  return `about ${Math.round(seconds / 60)} minutes`;
}

/** How far the search is, in one line. */
export function statusLine(p: Progress): string {
  const aside = p.aside ? ` ${p.aside} set aside.` : '';
  if (!p.total) return p.aside ? (p.aside === 1 ? 'The only song is set aside.' : 'Every song is set aside.') : '';
  if (p.held) return `Apple has asked this page to slow down. It goes on by itself within a minute.${p.ready > 1 ? ` The ${p.ready} songs that are ready can be played.` : ''}`;
  if (p.busy) {
    const left = p.secondsLeft ? `, ${roughly(p.secondsLeft)}` : '';
    return `${plural(p.total, 'song')}. ${p.busy === p.total ? 'Finding them' : `${p.busy} still being found`}${left}.${p.ready > 1 ? ' You can listen already.' : ''}${aside}`;
  }
  if (p.stuck) return `${plural(p.total, 'song')}, ${p.ready} ready to play.${aside}`;
  return (p.total === 1 ? '1 song. Add one more to hear a transition.' : `${plural(p.total, 'song')}, all ready.`) + aside;
}

/** Two songs overlap for about this long when they are mixed. */
const OVERLAP_SECONDS = 25;

/** Minutes and seconds, as on a player: 2.5 is "2:30". */
export const minutesWords = (minutes: number): string => `${Math.floor(minutes)}:${String(Math.round((minutes % 1) * 60)).padStart(2, '0')}`;

/**
 * How long the set would last: "about 1 h 45 min". With whole songs unless the
 * person has said how much of each is played. Null when too few songs say how
 * long they are.
 */
export function setLength(ws: Workspace): string | null {
  const { order, perSong } = currentSet(ws);
  if (order.length < 2) return null;
  let minutes = perSong ? Math.round(perSong * order.length) : 0;
  if (!perSong) {
    const known = order.map((id) => ws.songs[id]?.seconds).filter((s): s is number => s !== undefined);
    if (known.length < order.length * 0.6) return null;
    const mean = known.reduce((sum, s) => sum + s, 0) / known.length;
    minutes = Math.round((mean * order.length - OVERLAP_SECONDS * (order.length - 1)) / 60);
  }
  if (minutes < 1) return null;
  if (minutes < 60) return `about ${plural(minutes, 'minute')}`;
  // Nobody plans to the minute at that length, and it is not known that well either.
  const five = Math.round(minutes / 5) * 5;
  return `about ${Math.floor(five / 60)} h${five % 60 ? ` ${five % 60} min` : ''}`;
}

/** The same as a sentence for the top of the list. */
export function lengthLine(ws: Workspace): string | null {
  const length = setLength(ws);
  const { perSong } = currentSet(ws);
  return length && `${length[0].toUpperCase()}${length.slice(1)} ${perSong ? `at ${minutesWords(perSong)} a song` : 'if you play whole songs'}.`;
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

/** Where a song is that somebody has tried to add once more. */
function alreadyWords(ws: Workspace, id: string): string {
  const at = currentSet(ws).order.indexOf(id);
  return `“${songName(ws.songs[id])}” is in the set already, ${at < 0 ? 'among the songs you set aside' : `as number ${at + 1}`}.`;
}

/** Everything worth saying after songs were brought in, most important first. */
export function reportLines(report: Report & Partial<Pick<FileReport, 'replacing' | 'other' | 'opened'>>, ws: Workspace): string[] {
  const lines: string[] = [];
  const { added, repeats, over, closed, failed, playlists } = report;
  const replacing = report.replacing?.length ?? 0;
  const other = report.other ?? [];
  const { opened } = report;
  if (opened) lines.push(opened.sets ? `${plural(opened.sets, 'set')} came in from the copy${opened.songs ? `, with ${plural(opened.songs, 'new song')}` : ''}.` : 'Everything in that copy is here already.');
  if (opened?.missing) {
    lines.push(opened.missing === 1 ? 'One song played from a file that is not in this browser. It plays from a clip until you drop the file here.' : `${opened.missing} songs played from files that are not in this browser. They play from clips until you drop the files here.`);
  }
  for (const service of new Set(closed.map((l) => l.service))) lines.push(closedListWords(closed.find((l) => l.service === service)!));
  if (failed) lines.push(failed === 'busy' ? 'Apple has asked this page to slow down. Try the album again in a minute.' : 'Apple’s song search cannot be reached from here, so the album could not be opened.');
  if (replacing) lines.push(replacing === 1 ? 'Your file takes the place of a song that is in the set.' : `${replacing} of your files take the place of songs that are in the set.`);
  if (over) lines.push(`Only the first 200 songs were added. ${over} were left out.`);
  if (repeats) lines.push(added.length ? `${plural(repeats, 'repeat')} left out.` : report.elsewhere ? `Those songs are in “${report.elsewhere}” already.` : new Set(report.there).size === 1 ? alreadyWords(ws, report.there[0]) : 'Those songs are in the set already.');
  const others = report.skipped.filter((s) => s.reason === NO_SONG).map((s) => `“${s.raw}”`);
  if (others.length === 1) lines.push(`${others[0]} does not look like a song and was left out.`);
  else if (others.length) lines.push(`${others.length === 2 ? others.join(' and ') : `${others[0]}, ${others[1]} and ${plural(others.length - 2, 'more line')}`} do not look like songs and were left out.`);
  const reasons = new Map<string, number>();
  for (const s of report.skipped) if (s.reason !== NO_SONG) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1);
  for (const [reason, n] of reasons) lines.push(`${plural(n, 'line')} skipped: ${reason}.`);
  if (other.length === 1) lines.push(`“${other[0]}” is not a music file or a list of songs.`);
  else if (other.length) lines.push(`${other.length} files are neither music nor lists of songs.`);
  const nothing = !opened && !added.length && !repeats && !closed.length && !failed && !replacing && !other.length && !playlists.length && !report.opening && !report.skipped.length;
  if (nothing) lines.push(NOTHING_READ);
  return lines;
}
