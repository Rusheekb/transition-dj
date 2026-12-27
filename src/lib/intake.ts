import { fromCamelot, parseCamelot, readKey, type MusicalKey } from './camelot';
import { withoutColumns } from './columns';
import { nameFromFile } from './library';

/**
 * Reading whatever someone pastes.
 *
 * DJs keep songs as links, tracklists, spreadsheet exports, playlist files and
 * notes to self. One box takes all of them: this turns the text into a list of
 * songs to look up, and never needs the person to say what kind of text it is.
 */

export type LinkService =
  | 'spotify'
  | 'youtube'
  | 'soundcloud'
  | 'deezer'
  | 'apple'
  | 'tidal'
  | 'beatport'
  | 'bandcamp'
  | 'traxsource'
  | 'audius'
  | 'shazam';

export const SERVICE_NAME: Record<LinkService, string> = {
  spotify: 'Spotify',
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
  deezer: 'Deezer',
  apple: 'Apple Music',
  tidal: 'TIDAL',
  beatport: 'Beatport',
  bandcamp: 'Bandcamp',
  traxsource: 'Traxsource',
  audius: 'Audius',
  shazam: 'Shazam',
};

export interface ParsedLink {
  service: LinkService;
  /** One song, or a list of them. */
  kind: 'song' | 'album' | 'playlist';
  /** The service's own id, where the link carries one. */
  id: string;
  /** The link, tidied up. */
  url: string;
  /** What the words in the link itself say, for services that put the name there. */
  slug?: { title: string; artist: string };
  /** Two-letter storefront, for Apple Music. */
  country?: string;
}

export interface IntakeSong {
  title: string;
  /** Empty when unknown. */
  artist: string;
  /** Everything that was written about the song, before guessing which part is the artist. */
  text: string;
  link?: ParsedLink;
  /** Numbers that came with the text, when a spreadsheet or DJ export has them. */
  bpm?: number;
  key?: MusicalKey;
  /** 1–10. */
  energy?: number;
  isrc?: string;
  /** Length of the recording, which tells a radio edit from an extended mix. */
  seconds?: number;
  /** What was pasted, for showing next to a problem. */
  raw: string;
}

export interface Intake {
  songs: IntakeSong[];
  /** Playlist and album links, which stand for many songs. */
  collections: { link: ParsedLink; raw: string }[];
  /** Lines that could not be read, with the reason. */
  skipped: { raw: string; reason: string }[];
  /** For a DJ program's whole collection: the playlists in it, so that one can be picked. */
  playlists?: { name: string; songs: IntakeSong[] }[];
  /** The list came with a running order of its own: numbered, timed, or a playlist file. */
  ordered?: boolean;
}

export const MAX_INTAKE = 200;
/** Nobody writes a song down in more letters than this. A longer line is prose, or from a file that is no list. */
export const MAX_NAME = 300;
/** The same for links. */
const MAX_LINK = 2000;

// ── Links ───────────────────────────────────────────────────────────────────

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a stray % sign: keep it as written
  }
};

const unslug = (slug: string): string => decoded(slug).replace(/[-_+]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

/** Recognise a link to a song, album or playlist. Returns null for any other address. */
export function parseLink(text: string): ParsedLink | null {
  const trimmed = text.trim();
  const uri = /^spotify:(track|album|playlist):([A-Za-z0-9]+)$/.exec(trimmed);
  if (uri) {
    const kind = uri[1] === 'track' ? 'song' : (uri[1] as 'album' | 'playlist');
    return { service: 'spotify', kind, id: uri[2], url: `https://open.spotify.com/${uri[1]}/${uri[2]}` };
  }
  if (!/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);

  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const m = /\/(track|album|playlist)\/([A-Za-z0-9]+)/.exec(u.pathname);
    if (!m) return null;
    return { service: 'spotify', kind: m[1] === 'track' ? 'song' : (m[1] as 'album' | 'playlist'), id: m[2], url: `https://open.spotify.com/${m[1]}/${m[2]}` };
  }

  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    const video = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null);
    if (video && video !== 'videoseries' && /^[\w-]{6,}$/.test(video)) return { service: 'youtube', kind: 'song', id: video, url: `https://www.youtube.com/watch?v=${video}` };
    const list = u.searchParams.get('list');
    if (list && /^[\w-]{6,}$/.test(list)) return { service: 'youtube', kind: 'playlist', id: list, url: `https://www.youtube.com/playlist?list=${list}` };
    return null;
  }
  if (host === 'youtu.be') {
    const id = parts[0] ?? '';
    return /^[\w-]{6,}$/.test(id) ? { service: 'youtube', kind: 'song', id, url: `https://www.youtube.com/watch?v=${id}` } : null;
  }

  if (host === 'soundcloud.com') {
    if (parts.length < 2) return null;
    if (parts[1] === 'sets') return parts[2] ? { service: 'soundcloud', kind: 'playlist', id: `${parts[0]}/sets/${parts[2]}`, url: `https://soundcloud.com/${parts[0]}/sets/${parts[2]}` } : null;
    // Profile pages such as /artist/likes are not songs.
    if (/^(likes|tracks|albums|reposts|followers|following|popular-tracks|comments)$/.test(parts[1])) return null;
    // A private link ends in a secret part, and does not open without it.
    const secret = /^s-[\w-]+$/.test(parts[2] ?? '') ? `/${parts[2]}` : '';
    return {
      service: 'soundcloud',
      kind: 'song',
      id: `${parts[0]}/${parts[1]}${secret}`,
      url: `https://soundcloud.com/${parts[0]}/${parts[1]}${secret}`,
      slug: { title: unslug(parts[1]), artist: unslug(parts[0]) },
    };
  }
  if (host === 'on.soundcloud.com' && parts[0]) return { service: 'soundcloud', kind: 'song', id: parts[0], url: `https://on.soundcloud.com/${parts[0]}` };

  if (host === 'deezer.com') {
    const m = /\/(track|album|playlist)\/(\d+)/.exec(u.pathname);
    if (!m) return null;
    return { service: 'deezer', kind: m[1] === 'track' ? 'song' : (m[1] as 'album' | 'playlist'), id: m[2], url: `https://www.deezer.com/${m[1]}/${m[2]}` };
  }

  if (/^((geo|embed|beta)\.)?music\.apple\.com$/.test(host) || host === 'itunes.apple.com') {
    const country = /^[a-z]{2}$/.test(parts[0] ?? '') ? parts[0] : 'us';
    const last = parts.at(-1) ?? '';
    const digits = last.replace(/^id/, '');
    const song = u.searchParams.get('i');
    const slug = parts.length > 2 ? unslug(parts.at(-2)!) : '';
    if (song && /^\d+$/.test(song)) return { service: 'apple', kind: 'song', id: song, country, url: `https://music.apple.com/${country}/song/${song}` };
    if (parts.includes('song') && /^\d+$/.test(digits)) {
      return { service: 'apple', kind: 'song', id: digits, country, url: `https://music.apple.com/${country}/song/${digits}`, slug: slug && slug !== 'song' ? { title: slug, artist: '' } : undefined };
    }
    if (parts.includes('album') && /^\d+$/.test(digits)) return { service: 'apple', kind: 'album', id: digits, country, url: `https://music.apple.com/${country}/album/${digits}` };
    if (parts.includes('playlist') && last.startsWith('pl.')) return { service: 'apple', kind: 'playlist', id: last, country, url: `https://music.apple.com${u.pathname}` };
    return null;
  }

  if (host === 'shazam.com') {
    const at = parts.findIndex((p) => p === 'song' || p === 'track');
    const id = parts[at + 1] ?? '';
    if (at < 0 || !/^\d+$/.test(id)) return null;
    const title = unslug(parts[at + 2] ?? '');
    // "song" is followed by Apple's own number for it, "track" by one that only Shazam knows.
    return { service: 'shazam', kind: 'song', id: parts[at] === 'song' ? id : `track/${id}`, url: `https://www.shazam.com/${parts[at]}/${id}`, slug: title ? { title, artist: '' } : undefined };
  }

  if (host === 'tidal.com' || host === 'listen.tidal.com') {
    const m = /\/(track|album|playlist)\/([\w-]+)/.exec(u.pathname);
    if (!m) return null;
    return { service: 'tidal', kind: m[1] === 'track' ? 'song' : (m[1] as 'album' | 'playlist'), id: m[2], url: `https://tidal.com/browse/${m[1]}/${m[2]}` };
  }

  if (host === 'beatport.com') {
    const at = parts.indexOf('track');
    if (at < 0 || !parts[at + 1]) return null;
    const id = parts[at + 2] ?? '';
    return { service: 'beatport', kind: 'song', id, url: `https://www.beatport.com/track/${parts[at + 1]}/${id}`, slug: { title: unslug(parts[at + 1]), artist: '' } };
  }
  if (host === 'traxsource.com') {
    if (parts[0] !== 'track' || !parts[1]) return null;
    return { service: 'traxsource', kind: 'song', id: parts[1], url: `https://www.traxsource.com/${parts.slice(0, 3).join('/')}`, slug: { title: unslug(parts[2] ?? ''), artist: '' } };
  }
  if (host.endsWith('.bandcamp.com')) {
    if (parts[0] !== 'track' || !parts[1]) return null;
    return { service: 'bandcamp', kind: 'song', id: `${host}/${parts[1]}`, url: `https://${host}/track/${parts[1]}`, slug: { title: unslug(parts[1]), artist: unslug(host.replace('.bandcamp.com', '')) } };
  }
  if (host === 'audius.co') {
    if (parts.length < 2) return null;
    const isList = parts[1] === 'playlist' || parts[1] === 'album';
    const words = unslug(parts.at(-1)!);
    return { service: 'audius', kind: isList ? 'playlist' : 'song', id: parts.join('/'), url: `https://audius.co/${parts.join('/')}`, slug: { title: words, artist: unslug(parts[0]) } };
  }
  return null;
}

/** Links that only lead to another link, which a web page is not allowed to follow. */
const SHORT_LINK = /^https?:\/\/(spotify\.link|spotify\.app\.link|link\.tospotify\.com|(link|dzr\.page|deezer\.page)\.(deezer\.com|link)|bit\.ly|t\.co|tinyurl\.com|lnk\.to|[\w-]+\.lnk\.to|fanlink\.\w+|ffm\.to|amzn\.to|found\.ee|hypeddit\.com|song\.link|album\.link)\//i;

function whyNot(url: string): string {
  if (SHORT_LINK.test(url)) return 'A short link. Open it, then copy the address of the page it leads to';
  if (/open\.spotify\.com\/(intl-\w+\/)?artist|music\.apple\.com\/\w+\/artist|deezer\.com\/(\w+\/)?artist/i.test(url)) return 'A link to an artist, not to a song';
  return 'Not a link to a song, album or playlist this page knows';
}

// ── Lines of text ───────────────────────────────────────────────────────────

/** Remove list numbers, bullets, boxes to tick and cue times from the front of a tracklist line. */
function stripLead(line: string): string {
  let text = line.trim();
  for (;;) {
    const next = text
      .replace(/^[-–—•*·▶►>\s]+/, '')
      .replace(/^\[[ x✓✔]?\]\s*/i, '')
      .replace(/^[[(]?\d{1,2}(:\d{2}){1,2}[\])]?\s*[-–—|.]?\s*/, '')
      .replace(/^#?\d{1,3}\s*[.):]\s+/, '')
      // "311 - Amber" is by a band called 311.
      .replace(/^(?:\d{1,2}|\d{3}(?=\s+[-–—]\s.*\s[-–—]\s))\s+[-–—]\s+/, '')
      .replace(/^w\/\s*/i, '');
    if (next === text) return text;
    text = next;
  }
}

const TEMPO_WORD = /^(\d{2,3}(?:[.,]\d{1,2})?)(?:bpm)?$/i;
const CODE_WORD = /^(1[0-2]|[1-9])([ab])$/i;

/** Read a length: "4:29", "269", "269000" with `milliseconds`. Returns undefined when it is no song length. */
export function readLength(text: string, milliseconds = false): number | undefined {
  const t = text.trim();
  const clock = /^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,]\d+)?$/.exec(t);
  const plain = /^\d+(?:[.,]\d+)?$/.test(t) ? Number(t.replace(',', '.')) : NaN;
  const seconds = clock ? Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : milliseconds || plain > 20000 ? plain / 1000 : plain;
  return seconds >= 20 && seconds <= 5400 ? Math.round(seconds) : undefined;
}

/** Pull tempo, key and length out of notes such as "(124 BPM, 8A)" or a trailing "124 BPM 8A" or "3:48". */
function readNumbers(text: string): { text: string; bpm?: number; key?: MusicalKey; seconds?: number } {
  let bpm: number | undefined;
  let key: MusicalKey | undefined;
  const setTempo = (value: number) => {
    if (value >= 40 && value <= 220) bpm ??= value;
  };
  const setKey = (code: string) => {
    const parsed = parseCamelot(code);
    if (parsed) key ??= fromCamelot(parsed);
  };

  // A bracket holding nothing but numbers of this kind is a note, not part of the name.
  let rest = text.replace(/[[(]([^\])]{1,40})[\])]/g, (whole, inner: string) => {
    const words = inner.split(/[\s,;|/·–—-]+/).filter(Boolean);
    const isNote =
      words.length > 0 && words.every((w) => /^bpm$/i.test(w) || CODE_WORD.test(w) || TEMPO_WORD.test(w)) && (/bpm/i.test(inner) || words.some((w) => CODE_WORD.test(w)));
    if (!isNote) return whole;
    for (const w of words) {
      if (CODE_WORD.test(w)) setKey(w);
      else if (TEMPO_WORD.test(w)) setTempo(Number(TEMPO_WORD.exec(w)![1].replace(',', '.')));
    }
    return ' ';
  });

  const tempo = /(?:^|[\s,;|/·–—-])(\d{2,3}(?:[.,]\d{1,2})?)\s*bpm\b/i.exec(rest);
  if (tempo) {
    setTempo(Number(tempo[1].replace(',', '.')));
    rest = rest.replace(tempo[0], ' ');
  }
  // A bare code is only trusted at the end of the line, and only next to a tempo or a divider.
  const code = /(1[0-2]|[1-9])[AB]$/.exec(rest.trimEnd());
  if (code) {
    const before = rest.slice(0, code.index);
    const name = before.replace(/[\s,;|/·–—-]+$/, '');
    const divider = before.slice(name.length);
    if (divider && (bpm !== undefined || /[|/·]/.test(divider))) {
      setKey(code[0]);
      rest = name;
    }
  }
  let seconds: number | undefined;
  rest = rest.replace(/\s+[[(]?(\d{1,2}:\d{2})[\])]?\s*$/, (_whole, length: string) => {
    seconds = readLength(length);
    return '';
  });
  // Tabs separate columns pasted from a spreadsheet, so they survive.
  return { text: rest.replace(/[\s,;|/·–—-]+$/, '').replace(/ {2,}/g, ' ').trim(), bpm, key, seconds };
}

/** "Artist - Song" or "Song by Artist". Without a separator the whole line is the title. */
export function splitName(text: string): { title: string; artist: string } {
  const tab = text.split('\t').map((s) => s.trim()).filter(Boolean);
  if (tab.length >= 2) return { artist: tab[1], title: tab[0] };
  const dash = /^(.{1,120}?)\s+[-–—]\s+(.+)$/.exec(text);
  if (dash) return { artist: dash[1].trim(), title: dash[2].trim() };
  // A capital "By" is usually part of the title: "Stand By Me".
  const by = /^[“"]?(.{1,120}?)[”"]?\s+by\s+([^"“”]{2,80})$/.exec(text);
  if (by) return { title: by[1].trim(), artist: by[2].trim() };
  return { title: text.replace(/^[“"](.*)[”"]$/, '$1').trim(), artist: '' };
}

/** Whether lines count upwards, by number or by cue time: then someone put them in this order on purpose. */
function countsUp(lines: string[]): boolean {
  const marks: number[] = [];
  let filled = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    filled++;
    const time = /^\s*[[(]?(\d{1,2}(?::\d{2}){1,2})[\])]?\s/.exec(line)?.[1];
    const number = /^\s*#?(\d{1,3})(?:\s*[.):]\s|\s+[-–—]\s)/.exec(line)?.[1];
    if (time) marks.push(time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0));
    else if (number) marks.push(Number(number));
  }
  return marks.length >= 3 && marks.length >= filled * 0.7 && marks.every((m, i) => !i || m > marks[i - 1]);
}

/**
 * A row copied from a program that lists songs can have twenty columns, and
 * the name is in the first ones. Returns null for a line that is just long.
 */
function firstColumns(line: string): string | null {
  if (line.length <= MAX_NAME) return line;
  const end = line.lastIndexOf('\t', MAX_NAME);
  return end > 0 ? line.slice(0, end) : null;
}

const MUSIC_FILE = /\.(?:mp3|wave?|flac|m4a|aac|og[ga]|opus|aiff?|webm|mp4)["'”]?$/i;

/** The name of a music file in a list of files, which may be a whole path: "C:\Music\01 FISHER - Losing It.mp3". */
function withoutFolders(line: string): string {
  const text = line.trim();
  if (!MUSIC_FILE.test(text) || LINK.test(text)) return line;
  const name = text.replace(/["'”]$/, '').split(/[\\/]/).at(-1)!.replace(/^["'“]/, '');
  // Underscores stand for spaces, unless there are spaces too.
  return /\s/.test(name) ? name : name.replace(/_/g, ' ');
}

const SHAZAMED = /^i(?:['’]ve)?(?: just)? used [#@]?shazam to discover\s+/i;
const SHARED_ON = /^(?:(?:check out|listen to|hear)\s+)?(\S.*?)\s+(?:on|via)\s+[#@]?(?:soundcloud|spotify|apple ?music|tidal|deezer|youtube(?: ?music)?|bandcamp|beatport|audius|shazam)[\s.:!]*$/i;

/** What an app writes around the name of a song that is shared from it: "Listen to … on #SoundCloud", "I used Shazam to discover …". */
function withoutSharing(words: string): string {
  const text = words.trim();
  return SHARED_ON.exec(text)?.[1] ?? text.replace(SHAZAMED, '').replace(/[\s.:]+$/, '');
}

/** The link may stand under the sentence that goes with it. The two are about one song. */
function withLinks(lines: string[]): string[] {
  const out: string[] = [];
  let sentence = false;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (sentence && /^\s*https?:\/\/\S+\s*$/i.test(line)) out.push(`${out.pop()} ${line.trim()}`);
    else out.push(line);
    sentence = line.length <= MAX_NAME && !/https?:/i.test(line) && (SHARED_ON.test(line.trim()) || SHAZAMED.test(line.trim()));
  }
  return out;
}

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** An unreleased track in a tracklist has no name to look up: "ID - ID", "Unknown Artist - ID (Unreleased)", "???". */
function isUnnamed(text: string): boolean {
  const words = wordsIn(text);
  if (!words.length) return text.includes('?');
  const none = (list: string[]) => list.some((w) => w === 'id' || w === 'unknown') && list.every((w) => ['id', 'unknown', 'artist', 'track', 'title'].includes(w));
  const outside = wordsIn(text.replace(/[([][^()[\]]*[)\]]/g, ' '));
  // "Unknown (To You)" is a song, so one such word in front of a bracket is not enough.
  return none(words) || (none(outside) && (outside.length > 1 || /unreleased|forthcoming|dub ?plate/i.test(text)));
}

/** The reason given for a line that stands above or between the songs of a list and is none. */
export const NO_SONG = 'Not a song';
/** Parts of a set. As songs they come with an artist: "The xx - Intro". */
const PART_WORDS = /^(?:intro|outro|interlude|encore)$/i;
const LIST_WORDS = /^(?:(?:the|full|complete|official)\s+)*(?:track\s?list(?:ing)?|set\s?list|play\s?list|song\s?list|tracks|songs)$/i;
/** "01. ", "[1:02:10] " or "3 - " in front of a name. */
const COUNTED = /^\s*[[(#]?\d{1,3}(?:[.):\]]|\s+[-–—]\s)/;
const LINK = /https?:/i;
const withoutEdges = (text: string): string => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const hasArtist = (line: string): boolean => /\t|\S\s+[-–—]\s+\S/.test(stripLead(line));
/** Headings are short, and looking for them in a line that goes on for ever would take as long. */
const isShort = (line: string): boolean => line.trim().length <= 80;

/** "Tracklist:", "--- later ---", "## Closing", "#house #techno". Whatever has a number, a time or an artist is one of the songs. */
function isHeading(line: string): boolean {
  const text = line.trim();
  if (!isShort(text) || LINK.test(text)) return false;
  if (PART_WORDS.test(readNumbers(stripLead(text)).text)) return true;
  const words = withoutEdges(text);
  if (!words || COUNTED.test(text) || /\t|\s[-–—]\s/.test(words)) return false;
  return /:$|^#{1,6}\s|^([-–—=*~_+|•·<>#])\1.*\1\1$|^(?:#[^\s#]+\s*){2,}$/.test(text) || LIST_WORDS.test(words);
}

/** What the list is called, in its first line: "SATURDAY @ THE BASEMENT", or anything without an artist above songs that all have one. */
function isListName(first: string, below: string[]): boolean {
  const songs = below.filter((line) => !isHeading(line));
  if (songs.length < 3 || !isShort(first) || LINK.test(first) || COUNTED.test(first) || hasArtist(first) || splitName(first.trim()).artist) return false;
  return /\s@\s+\p{L}/u.test(first) || (songs.length > 3 && songs.every((line) => LINK.test(line) || hasArtist(line)));
}

/** The lines of a list that are none of its songs, though they may look like one. */
function notSongs(lines: string[]): Set<string> {
  const filled = lines.filter((line) => line.trim());
  // On its own, even "Setlist:" may be a song that somebody looks for.
  if (filled.length < 2) return new Set();
  const out = new Set(filled.filter(isHeading));
  if (isListName(filled[0], filled.slice(1))) out.add(filled[0]);
  // The words around the tracklist of a mix: what stands above "Tracklist:", and whatever has no number where the songs have one.
  const isPlain = (line: string): boolean => !COUNTED.test(line) && !hasArtist(line);
  const start = filled.findIndex((line) => isShort(line) && LIST_WORDS.test(withoutEdges(line)));
  const above = filled.slice(0, Math.max(0, start));
  const counted = filled.filter((line) => COUNTED.test(line) && /\p{L}/u.test(line));
  const numbered = counted.length > 2 && counted.filter(hasArtist).length >= counted.length * 0.6;
  for (const line of numbered ? filled : above.every(isPlain) ? above : []) if (isPlain(line) && !LINK.test(line)) out.add(line);
  return out;
}

function readLine(raw: string, out: Intake): void {
  const line = raw.trim();
  if (!line) return;
  const urls = line.match(/(?:https?:\/\/|spotify:(?:track|album|playlist):)[^\s<>"']+/gi) ?? [];
  if (urls.length) {
    // Words beside a link are usually its name; keep them as a hint.
    const words = urls.length === 1 ? line.replace(urls[0], ' ') : '';
    const label = words.length <= MAX_NAME ? readNumbers(stripLead(withoutSharing(words).replace(/[|:]\s*$/, ''))).text : '';
    const name = splitName(label);
    for (const url of urls) {
      const link = url.length <= MAX_LINK ? parseLink(url.replace(/[),.;]+$/, '')) : null;
      if (!link && name.artist && name.title.length > 1) {
        // Wherever it leads, what stands beside it says which song that is.
        out.songs.push({ ...name, text: label, raw: line });
      } else if (!link) {
        out.skipped.push({ raw: url, reason: whyNot(url) });
      } else if (link.kind === 'song') {
        const named = name.title.length > 2;
        const known = named ? name : (link.slug ?? { title: '', artist: '' });
        out.songs.push({ ...known, text: named ? label : [known.artist, known.title].filter(Boolean).join(' '), link, raw: url });
      } else {
        out.collections.push({ link, raw: url });
      }
    }
    return;
  }
  const row = firstColumns(line);
  if (row === null) {
    out.skipped.push({ raw: `${line.slice(0, 80)}…`, reason: 'Too long to be the name of a song' });
    return;
  }
  const { text, bpm, key, seconds } = readNumbers(stripLead(row));
  if (isUnnamed(text)) {
    out.skipped.push({ raw: line, reason: 'An unidentified track' });
    return;
  }
  if (wordsIn(text).join('').length < 2) return;
  const file = MUSIC_FILE.exec(text);
  const name = file ? nameFromFile(text) : splitName(text);
  out.songs.push({ ...name, text: (file ? text.slice(0, file.index) : text).replace(/\t/g, ' '), bpm, key, seconds, raw: line });
}

// ── Spreadsheets ────────────────────────────────────────────────────────────

/** Split delimited text into rows, honouring quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

type Column = 'position' | 'title' | 'artist' | 'bpm' | 'key' | 'mode' | 'energy' | 'isrc' | 'url' | 'spotifyId' | 'milliseconds' | 'length' | 'mix';

/** What the headings of the common exports mean: Exportify, TuneMyMusic, Soundiiz, rekordbox, Serato, Engine DJ, Mixed In Key. */
const HEADINGS: [Column, RegExp][] = [
  ['position', /^(position|pos|#|no|nr|order)\.?$/],
  ['title', /^(track ?name|track ?title|song ?name|song|title|name|track)$/],
  ['artist', /^(artist ?name\(?s?\)?|artists?|artist ?names?)$/],
  ['bpm', /^(bpm|tempo)$/],
  ['key', /^(key|key ?result|camelot( ?key)?|initial ?key|musical ?key)$/],
  ['mode', /^mode$/],
  ['energy', /^(energy|energy ?level)$/],
  ['isrc', /^isrc$/],
  ['url', /^(url|link|song ?link|track ?ur[li]|uri|spotify ?ur[li]|external ?url)$/],
  ['spotifyId', /^(spotify ?-? ?id|spotify)$/],
  ['milliseconds', /^((track|song) ?)?duration ?\(?ms\)?$/],
  ['length', /^((track|song) ?)?(duration|length|time)$/],
  // Beatport and rekordbox keep "Extended Mix" in a column of its own.
  ['mix', /^(mix ?name|mix|version)$/],
];

function readHeadings(cells: string[]): Map<Column, number> {
  const found = new Map<Column, number>();
  cells.forEach((cell, i) => {
    const text = cell.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[_\s]+/g, ' ');
    for (const [column, pattern] of HEADINGS) if (!found.has(column) && pattern.test(text)) found.set(column, i);
  });
  return found;
}

function readRows(rows: string[][], columns: Map<Column, number>, out: Intake): void {
  const at = (row: string[], c: Column) => {
    const i = columns.get(c);
    // An apostrophe in front only tells a spreadsheet that what follows is not a formula.
    return i === undefined ? '' : (row[i] ?? '').slice(0, MAX_LINK).trim().replace(/^'(?=[=+\-@])/, '');
  };
  for (const row of rows) {
    const mix = at(row, 'mix');
    const name = at(row, 'title');
    const title = name && mix && !name.toLowerCase().includes(mix.toLowerCase()) ? `${name} (${mix})` : name;
    const spotifyId = at(row, 'spotifyId');
    const urlText = at(row, 'url') || (/^[A-Za-z0-9]{22}$/.test(spotifyId) ? `https://open.spotify.com/track/${spotifyId}` : spotifyId);
    const link = parseLink(urlText) ?? undefined;
    if (!title && link?.kind !== 'song') continue;
    const tempo = Number(at(row, 'bpm').replace(',', '.'));
    const keyText = at(row, 'key');
    const modeText = at(row, 'mode');
    // Spotify exports give the key as a pitch number with the mode in its own column.
    const numeric = /^\d{1,2}$/.test(keyText) && /^[01]$/.test(modeText) && Number(keyText) < 12;
    const key = numeric ? ({ pc: Number(keyText), mode: modeText === '1' ? 'major' : 'minor' } as MusicalKey) : readKey(keyText);
    const energyText = at(row, 'energy');
    const e = Number(energyText.replace(',', '.'));
    // Spotify's energy is 0–1; Mixed In Key's is 1–10.
    const energy = energyText && Number.isFinite(e) && e > 0 ? Math.min(10, Math.max(1, Math.round(e <= 1 && energyText.includes('.') ? e * 10 : e))) : undefined;
    const isrc = at(row, 'isrc').replace(/-/g, '').toUpperCase();
    // Exports list every artist; the first is enough to find the song.
    const artist = at(row, 'artist').split(/\s*[;,]\s*/)[0] ?? '';
    out.songs.push({
      title,
      artist,
      text: `${artist} ${title}`.trim(),
      link: link?.kind === 'song' ? link : undefined,
      bpm: tempo >= 40 && tempo <= 220 ? tempo : undefined,
      key,
      energy,
      isrc: /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? isrc : undefined,
      seconds: readLength(at(row, 'milliseconds'), true) ?? readLength(at(row, 'length')),
      raw: [at(row, 'artist'), title].filter(Boolean).join(' - ') || urlText,
    });
  }
}

function tryTable(text: string, out: Intake): boolean {
  // What the file is may be written above the headings, as in the library that Shazam gives out.
  const top = text.slice(0, 4000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 2);
  for (const line of top) {
    for (const delimiter of ['\t', ',', ';']) {
      if (!line.includes(delimiter)) continue;
      const headings = readHeadings(parseDelimited(line, delimiter)[0] ?? []);
      if (!headings.has('title') && !headings.has('url')) continue;
      if (headings.size < 2) continue;
      const rows = parseDelimited(text.slice(text.indexOf(line)), delimiter);
      readRows(rows.slice(1), headings, out);
      if (headings.has('position')) out.ordered = true;
      return true;
    }
  }
  return false;
}

// ── Playlist files ──────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, code: string) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
  });

/**
 * Every element of a kind that says something about itself, with what it holds.
 * Each part of the text is looked at once, so a file that is broken, or was
 * made to be, cannot keep the page busy.
 */
function* elements(text: string, name: string, saying = /./): Generator<{ attributes: string; inside: string }> {
  const opening = new RegExp(`<${name}\\s([^<>]*)>`, 'gi');
  const closing = new RegExp(`</${name}>`, 'gi');
  for (let tag = opening.exec(text); tag; tag = opening.exec(text)) {
    if (!saying.test(tag[1])) continue;
    closing.lastIndex = opening.lastIndex;
    const end = closing.exec(text);
    if (!end) return;
    yield { attributes: tag[1], inside: text.slice(opening.lastIndex, end.index) };
    opening.lastIndex = closing.lastIndex;
  }
}

const attribute = (attributes: string, name: string): string => {
  const found = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes);
  return found ? decodeEntities(found[1]).trim() : '';
};
const tempoOf = (text: string): number | undefined => {
  const n = Number(text);
  return n >= 40 && n <= 220 ? n : undefined;
};

/**
 * A rekordbox collection. The program always exports everything it has, so the
 * playlists inside matter more than the pile: a DJ wants one of them, in order.
 */
function readRekordbox(text: string, out: Intake): void {
  const byKey = new Map<string, IntakeSong>();
  for (const [, says] of text.matchAll(/<TRACK\s([^<>]*)>/g)) {
    const title = attribute(says, 'Name');
    if (!title) continue; // playlist entries repeat a track by its key only
    const artist = attribute(says, 'Artist');
    const song: IntakeSong = {
      title,
      artist,
      text: `${artist} ${title}`.trim(),
      bpm: tempoOf(attribute(says, 'AverageBpm')),
      key: readKey(attribute(says, 'Tonality')),
      seconds: readLength(attribute(says, 'TotalTime')),
      raw: [artist, title].filter(Boolean).join(' - '),
    };
    out.songs.push(song);
    for (const key of [attribute(says, 'TrackID'), attribute(says, 'Location')]) if (key) byKey.set(key, song);
  }
  const [from, to] = [text.indexOf('<PLAYLISTS>'), text.lastIndexOf('</PLAYLISTS>')];
  if (from < 0 || to < from) return;
  const open: { name: string; songs: IntakeSong[] }[] = [];
  const found: { name: string; songs: IntakeSong[] }[] = [];
  for (const [tag, says, key] of text.slice(from, to).matchAll(/<NODE\b([^<>]*)>|<\/NODE>|<TRACK\s+Key="([^"]*)"\s*\/?>/g)) {
    if (key !== undefined) {
      const song = byKey.get(decodeEntities(key).trim());
      if (song) open.at(-1)?.songs.push(song);
    } else if (tag === '</NODE>') {
      const done = open.pop();
      if (done?.songs.length) found.push({ name: [...open.map((n) => n.name), done.name].filter((n) => n && n !== 'ROOT').join(' / ') || 'Playlist', songs: done.songs });
    } else if (!says.endsWith('/')) open.push({ name: attribute(says, 'Name'), songs: [] });
  }
  if (found.length) out.playlists = found;
}

/** A Traktor collection. Its keys are numbers: 0–11 are the major keys from C up, 12–23 the minor ones. */
function readTraktor(text: string, out: Intake): void {
  for (const { attributes, inside } of elements(text, 'ENTRY')) {
    const title = attribute(attributes, 'TITLE');
    if (!title) continue;
    const artist = attribute(attributes, 'ARTIST');
    const within = (tag: string, name: string) => attribute(new RegExp(`<${tag}\\s([^<>]*)`).exec(inside)?.[1] ?? '', name);
    const key = within('MUSICAL_KEY', 'VALUE');
    const tempo = Number(within('TEMPO', 'BPM'));
    out.songs.push({
      title,
      artist,
      text: `${artist} ${title}`.trim(),
      bpm: tempoOf(String(Math.round(tempo * 100) / 100)),
      key: /^\d{1,2}$/.test(key) && Number(key) < 24 ? { pc: Number(key) % 12, mode: Number(key) < 12 ? 'major' : 'minor' } : undefined,
      seconds: readLength(within('INFO', 'PLAYTIME')),
      raw: [artist, title].filter(Boolean).join(' - '),
    });
  }
}

function readM3u(text: string, out: Intake): void {
  const found: { line: string; seconds?: number }[] = [];
  let named = false;
  for (const raw of text.split(/\r?\n/)) {
    // One letter more than a link can have still shows that it is too long.
    const line = raw.trim().slice(0, MAX_LINK + 1);
    if (!line) continue;
    const info = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/.exec(line);
    if (info) {
      found.push({ line: info[2], seconds: readLength(info[1]) });
      named = true;
    } else if (!line.startsWith('#')) {
      if (!named) found.push({ line: /^https?:/i.test(line) ? line : withoutFolders(decoded(line)) });
      named = false;
    }
  }
  const lines = withoutColumns(found.map((f) => f.line));
  found.forEach(({ seconds }, i) => {
    const before = out.songs.length;
    readLine(lines[i], out);
    if (out.songs.length > before) out.songs.at(-1)!.seconds ??= seconds;
  });
}

// ── Everything ──────────────────────────────────────────────────────────────

function identity(song: IntakeSong): string {
  if (song.link) return `${song.link.service}:${song.link.id}`;
  return `${song.artist}|${song.title}`.toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, ' ');
}

const cut = (text: string): string => (text.length > MAX_NAME ? text.slice(0, MAX_NAME) : text);

/** Whatever a file or a link claims a song is called, nothing after this has to deal with more than a line of it. */
const inShort = (song: IntakeSong): IntakeSong => ({ ...song, title: cut(song.title), artist: cut(song.artist), text: cut(song.text), raw: cut(song.raw) });

/** The same song pasted twice is one song. */
function once(songs: IntakeSong[]): IntakeSong[] {
  const seen = new Set<string>();
  return songs.filter((s) => {
    const id = identity(s);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The lines of a list. In a set copied from this page, what stands between two songs is about them, and what is still to get is in the set above it already. */
function linesOf(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const rest = lines.findIndex((line) => line.trim() === 'Still to get:');
  const songs = rest >= 0 && lines.slice(0, rest).some((line) => line.trim()) ? lines.slice(0, rest) : lines.filter((_, i) => i !== rest);
  return songs.filter((line) => !/^\s*↓/.test(line));
}

/** Turn pasted text or the contents of a text file into songs. */
export function readIntake(text: string): Intake {
  const out: Intake = { songs: [], collections: [], skipped: [] };
  const clean = text.replace(/^\uFEFF/, '').replace(/\u00a0/g, ' ');
  if (/<DJ_PLAYLISTS/i.test(clean)) readRekordbox(clean, out);
  else if (/<NML\b/.test(clean)) readTraktor(clean, out);
  else if (/^\s*#EXTM3U/.test(clean) || /^#EXTINF:/m.test(clean)) {
    readM3u(clean, out);
    out.ordered = true;
  } else if (!tryTable(clean, out)) {
    const written = linesOf(clean);
    const lines = withoutColumns(written.map(withoutFolders));
    const others = notSongs(lines);
    const as = new Map(lines.map((line, i) => [line, written[i]]));
    for (const line of withLinks(lines)) {
      if (others.has(line)) out.skipped.push({ raw: cut(as.get(line)!.trim()), reason: NO_SONG });
      else readLine(line, out);
    }
    if (countsUp(lines.filter((line) => !others.has(line)))) out.ordered = true;
  }

  out.songs = once(out.songs.map(inShort));
  if (out.playlists) out.playlists = out.playlists.map((p) => ({ ...p, songs: once(p.songs.map(inShort)).slice(0, MAX_INTAKE) }));
  if (out.songs.length > MAX_INTAKE) {
    const extra = out.songs.length - MAX_INTAKE;
    out.songs = out.songs.slice(0, MAX_INTAKE);
    out.skipped.push({ raw: `${extra} more`, reason: `Only the first ${MAX_INTAKE} songs are added at once` });
  }
  return out;
}

const plainText = (html: string): string => decodeEntities(html.replace(/<[^<>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
/** A page about whoever made the song, on any of the services. */
const ARTIST_PAGE = /\/artists?\/|youtube\.com\/(?:@|channel\/|c\/|user\/)|soundcloud\.com\/[^/]+\/?(?:[?#]|$)/i;

/**
 * Songs in something copied from a web page.
 *
 * Text copied from a playlist page loses its links and falls apart into lines
 * such as "3", "Losing It", "FISHER", "4:08". The copied HTML still has a link
 * on every song and artist, which is enough to put each song back together.
 * Returns null when there are not at least two songs to be found that way.
 */
export function readCopiedPage(html: string): Intake | null {
  const songs: IntakeSong[] = [];
  let current: IntakeSong | null = null;
  const address = /(?:^|\s)href\s*=\s*["']([^"']+)["']/i;
  for (const { attributes, inside } of elements(html, 'a', address)) {
    const href = decodeEntities(address.exec(attributes)![1]);
    const label = plainText(inside);
    if (!label) continue; // the cover picture links to the same place
    const link = parseLink(href);
    if (link?.kind === 'song') {
      if (current?.link?.id === link.id) continue;
      current = { title: label, artist: '', text: label, link, raw: label };
      songs.push(current);
    } else if (current && !current.artist && !link && ARTIST_PAGE.test(href)) {
      current.artist = label;
      current.text = `${label} ${current.title}`;
      current.raw = `${label} - ${current.title}`;
    }
  }
  const named = once(songs.filter((s) => !/^https?:/i.test(s.title)));
  // Prose with a link or two in it is better read as text.
  return named.length >= 2 ? { songs: named.slice(0, MAX_INTAKE).map(inShort), collections: [], skipped: [] } : null;
}

/** Decode a text file. DJ programs on Windows still write UTF-16, and old playlist files predate Unicode. */
export function decodeText(bytes: ArrayBuffer): string {
  const b = new Uint8Array(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // UTF-16 without its marker: every other byte of plain Latin text is zero.
  const head = b.subarray(0, 400);
  const zeros = head.reduce((n, v, i) => n + (v === 0 && i % 2 === 1 ? 1 : 0), 0);
  if (head.length > 8 && zeros > head.length * 0.3) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
