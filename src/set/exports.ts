import { camelotLabel } from '../lib/camelot';
import { formatBpm, formatTime } from '../lib/format';
import { MAX_INTAKE, parseLink, readIntake } from '../lib/intake';
import { standsInFor } from '../lib/match';
import { addSongs, currentSet, emptySet, fromIntake, notePair, ownFiles, pairKey, type NewSong, type SetSong, type SongAudio, type Workspace } from './model';
import { verdictWords } from './words';

/**
 * Taking a set elsewhere: as text to read or send, as a spreadsheet, and as a
 * link that opens the same set on another device. No sound ever goes along,
 * only what the songs are.
 */

/** Text in one line, without characters that nobody sees but that turn the words around them the wrong way round. */
const oneLine = (text: string): string => text.replace(/[\s\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim();

/** What a song is called, or its link for as long as nothing else is known. */
const named = (song: SetSong): string => [song.artist, song.title || song.asked.text].map(oneLine).filter(Boolean).join(' - ') || song.asked.link?.url || 'Unknown song';

/**
 * The song's number at Apple, and the country whose store it was found in. A
 * file has one too when it took the place of a clip, whose page is kept.
 */
function atApple(song: SetSong): { id: string; country: string } | null {
  if (song.audio?.kind === 'apple') return song.audio;
  const link = [parseLink(song.page ?? ''), song.asked.link].find((l) => l?.service === 'apple' && l.kind === 'song');
  return link ? { id: link.id, country: link.country ?? 'us' } : null;
}

function applePage(song: SetSong): string | undefined {
  if (parseLink(song.page ?? '')?.service === 'apple') return song.page;
  const at = atApple(song);
  return at ? `https://music.apple.com/${at.country}/song/${at.id}` : undefined;
}

// ── As text ─────────────────────────────────────────────────────────────────

/** Where to leave the first of two songs and where to come in on the second, in seconds. */
export type MixTimes = (from: string, to: string) => { out: number; in: number } | null;

/** What is worth knowing on the way from one song into the next. */
function between(ws: Workspace, from: string, to: string, times?: MixTimes): string {
  const answer = ws.pairs[pairKey(from, to)];
  const files = ownFiles(ws, from, to);
  // A clip begins somewhere in its song, and nobody knows where. A time in it would be a wrong one.
  const at = files ? times?.(from, to) : null;
  const facts = [answer?.verdict === 'works' && verdictWords(answer, files)?.toLowerCase(), at && `at ${formatTime(at.out)} into the next at ${formatTime(at.in)}`];
  return [facts.filter(Boolean).join(', '), oneLine(answer?.note ?? '')].filter(Boolean).join(': ');
}

/** The songs of the set that are not files of the person's own yet, with where Apple has them. Empty when there are none. */
export function stillToGet(ws: Workspace): string {
  const songs = currentSet(ws).order.map((id) => ws.songs[id]).filter((s) => s.audio?.kind !== 'file' && s.audio?.kind !== 'demo');
  const lines = songs.map((song) => {
    const name = named(song);
    const address = applePage(song) ?? song.asked.link?.url;
    const where = address === name ? '' : address ? `: ${address}` : song.problem === 'not-found' ? ' (not found on Apple Music)' : '';
    return `- ${name}${where}${song.standsInFor ? ` (you asked for “${song.standsInFor}”, this is another version)` : ''}`;
  });
  return lines.length ? ['Still to get:', ...lines].join('\n') : '';
}

/**
 * "01. FISHER - Losing It (125 BPM, 8A)", one song a line. Between two songs
 * stands what was said about them, and at the end which songs are still to get.
 * Without `numbers` it is the names alone, which can be pasted back in.
 */
export function setListText(ws: Workspace, { numbers = true, times }: { numbers?: boolean; times?: MixTimes } = {}): string {
  const { order } = currentSet(ws);
  const width = Math.max(2, String(order.length).length);
  const lines = order.flatMap((id, i) => {
    const song = ws.songs[id];
    const line = `${String(i + 1).padStart(width, '0')}. ${named(song)}`;
    if (!numbers) return [line];
    const facts = [song.bpm !== undefined && `${formatBpm(song.bpm)} BPM`, song.key && camelotLabel(song.key)].filter(Boolean).join(', ');
    const next = i + 1 < order.length ? between(ws, id, order[i + 1], times) : '';
    return [facts ? `${line} (${facts})` : line, ...(next ? [`${' '.repeat(width + 2)}↓ ${next}`] : [])];
  });
  return [lines.join('\n'), numbers && stillToGet(ws)].filter(Boolean).join('\n\n');
}

// ── As a spreadsheet ────────────────────────────────────────────────────────

const SOURCE: Record<SongAudio['kind'], string> = { apple: 'clip', file: 'own file', demo: 'example' };
const ANSWER = { works: 'yes', maybe: '', no: 'no' } as const;

/** A cell that a spreadsheet shows as text, and never runs as a formula. The wide signs come from Japanese and Chinese keyboards. */
function cell(value: string | number | undefined): string {
  if (typeof value !== 'string') return String(value ?? '');
  const text = oneLine(value)
    .replace(/^(?=[=+\-@＝＋－＠])/, "'")
    // Where numbers are written with a comma, programs split rows at ";" as well, so a cell may begin there too.
    .replace(/;[\s"]*(?=[=+\-@＝＋－＠])/g, "$&'");
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The set as a CSV file, which can be dropped back in. */
export function setCsv(ws: Workspace): string {
  const { order } = currentSet(ws);
  const rows = order.map((id, i) => {
    const s = ws.songs[id];
    const note = i + 1 < order.length ? ws.pairs[pairKey(id, order[i + 1])] : undefined;
    return [
      i + 1,
      s.title || s.asked.text,
      s.artist,
      s.bpm === undefined ? '' : formatBpm(s.bpm),
      s.key ? camelotLabel(s.key) : '',
      s.energy,
      s.seconds === undefined ? '' : formatTime(s.seconds),
      s.audio ? SOURCE[s.audio.kind] : '',
      note?.verdict ? ANSWER[note.verdict] : '',
      note?.note,
      applePage(s),
      // By this one the song is found again when the file is dropped back in.
      applePage(s) ?? s.asked.link?.url,
      s.asked.isrc,
    ].map(cell);
  });
  const head = ['Position', 'Title', 'Artist', 'BPM', 'Key', 'Energy', 'Length', 'Own file or clip', 'Works with the next song', 'Note', 'Apple page', 'URL', 'ISRC'];
  // The mark at the front tells Excel that the file is Unicode.
  return `\uFEFF${[head, ...rows].map((r) => r.join(',')).join('\r\n')}\r\n`;
}

// ── As a link ───────────────────────────────────────────────────────────────
//
// 1.us.Friday+warm%2Dup.nq2k1x_nq2k9zGB-NBurial~Archangel.abc123
// │ │  │                │      │        │                 └ set aside
// │ │  │                │      │        └ a song without a number: N, then artist ~ title
// │ │  │                │      └ a number from the store of another country
// │ │  │                └ running order, each song by its number at Apple, in base 36
// │ │  └ name
// │ └ country that most of the numbers are from
// └ version
//
// "_" joins two songs that work together, "__" two of which that was said with
// whole songs, "-" any others. The part of an address after # is never sent to
// a server.
//
// Older links write a space as %20 and a name as "N" and "artist - title", and
// have one country for all songs. They must stay readable.
//
// Version 2 is what would come after "1.", made shorter. It is for sets that have
// names where others have numbers.

const SHARED = '#set=';
/** Four hundred songs with Japanese names take about 54,000 characters. */
const LONGEST_LINK = 300_000;
/** From here on a link is made shorter. Below that it stays plain: when a plain one is damaged, the rest of it can still be read. */
const LONG_LINK = 1000;
const LONGEST_NAME = 120;
const LONGEST_SET_NAME = 80;
/** Of a song that has nothing but a link, for example to SoundCloud. */
const LONGEST_ADDRESS = 1000;
/** Every country is a request of its own, so a link may not ask for all there are. */
const COUNTRIES = 8;

/** Countries where Apple has a store. In any other it refuses to answer, and the page would go on asking. */
const STORES = new Set(
  (
    'ae af ag ai al am ao ar at au az ba bb be bf bg bh bj bm bn bo br bs bt bw by bz ca cd cg ch ci cl cm cn co cr cv cy cz de dk dm do dz ec ee eg es fi fj fm fr ga gb gd ge gh gm gr gt gw gy ' +
    'hk hn hr hu id ie il in iq is it jm jo jp ke kg kh kn kr kw ky kz la lb lc lk lr lt lu lv ly ma md me mg mk ml mm mn mo mr ms mt mu mv mw mx my mz na ne ng ni nl no np nr nz om pa pe pg ph ' +
    'pk pl pt pw py qa ro rs ru rw sa sb sc se sg si sk sl sn sr st sv sz tc td tg th tj tm tn to tr tt tw tz ua ug us uy uz vc ve vg vn vu xk ye za zm zw'
  ).split(' '),
);

/** Everything that means something in a link, or that programs take for the end of one, is written as %... */
const escape = (text: string): string =>
  encodeURIComponent(text)
    .replace(/[-_.!~*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');

const unescape = (text: string): string => {
  try {
    return oneLine(decodeURIComponent(text.replace(/\+/g, ' ')));
  } catch {
    return '';
  }
};

/** No longer than that, and not ending in half a character. */
const cut = (text: string, longest: number): string => text.slice(0, longest).replace(/[\uD800-\uDBFF]$/, '').trim();

/**
 * What to send in place of a song's name: it is shorter, and the receiver gets
 * the very same recording. Null when only the name will do.
 */
function numberOf(song: SetSong): { id: string; country: string } | null {
  const at = atApple(song);
  // The page may be of another version than the one asked for, and a file of the person's own need not be.
  const another = song.audio?.kind !== 'apple' && standsInFor(song.asked.title, song.title) !== null;
  return at && !another && /^\d{1,20}$/.test(at.id) ? at : null;
}

function token(song: SetSong, main: string): string {
  const number = numberOf(song);
  if (number) return `${BigInt(number.id).toString(36)}${number.country === main ? '' : number.country.toUpperCase()}`;
  const { asked } = song;
  const title = standsInFor(asked.title, song.title) ? asked.title : song.title || asked.title || asked.text;
  if (!title && asked.link) return `N${escape(asked.link.url)}`;
  const [artist, name] = [song.artist || asked.artist, title].map((text) => escape(cut(oneLine(text), LONGEST_NAME)));
  return `N${artist}~${name}`;
}

/** What comes up most often. The first of them when several do. */
function mostFrequent(values: string[]): string | undefined {
  const count = new Map<string, number>();
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The part of an address that carries the current set. */
export function shareHash(ws: Workspace): string {
  const set = currentSet(ws);
  // The example songs are part of the page, and everybody has them.
  const sent = (ids: string[]) => ids.filter((id) => ws.songs[id] && ws.songs[id].audio?.kind !== 'demo');
  const order = sent(set.order);
  const crate = sent(set.crate);
  const main = mostFrequent([...order, ...crate].flatMap((id) => numberOf(ws.songs[id])?.country ?? [])) ?? 'us';
  const joint = (from: string, to: string) => {
    const answer = ws.pairs[pairKey(from, to)];
    return answer?.verdict !== 'works' ? '-' : ownFiles(ws, from, to) && !answer.clips ? '__' : '_';
  };
  const running = order.map((id, i) => `${i ? joint(order[i - 1], id) : ''}${token(ws.songs[id], main)}`).join('');
  const aside = crate.map((id) => token(ws.songs[id], main)).join('-');
  const plain = `${main}.${escape(cut(oneLine(set.name), LONGEST_SET_NAME))}.${running}${aside ? `.${aside}` : ''}`;
  const packed = plain.length > LONG_LINK ? pack(plain) : plain;
  return packed.length < plain.length ? `${SHARED}2.${packed}` : `${SHARED}1.${plain}`;
}

export interface SharedSet {
  name: string;
  order: NewSong[];
  crate: NewSong[];
  /** Places in the order where a song works into the next one. */
  works: number[];
  /** Those of them where that was said with whole songs, not with clips. */
  whole: number[];
}

/** A song by its number at Apple. Its name comes with the clip, in one request for the whole set. */
function byNumber(digits: string, country: string): NewSong {
  const id = [...digits].reduce((n, c) => n * 36n + BigInt(parseInt(c, 36)), 0n).toString();
  const url = `https://music.apple.com/${country}/song/${id}`;
  return { title: '', artist: '', page: url, audio: null, asked: { text: '', title: '', artist: '', link: { service: 'apple', kind: 'song', id, country, url } } };
}

function byName(text: string): NewSong | null {
  const parts = text.split('~').map(unescape);
  if (parts.length === 1) {
    const [words] = parts;
    if (/^https?:/i.test(words)) {
      // No link that this page has made has words behind it or goes on for ever, and reading either can take minutes.
      if (/\s/.test(words) || words.length > LONGEST_ADDRESS) return null;
      // Read like a link that was pasted: one that is not of a song is not taken for a name.
      const [song] = readIntake(words).songs;
      return song ? fromIntake(song) : null;
    }
    const dash = words.indexOf(' - ');
    if (dash > 0) parts.splice(0, 1, words.slice(0, dash), words.slice(dash + 3));
  }
  const [title, artist = ''] = parts.map((part) => cut(part, LONGEST_NAME)).filter(Boolean).reverse();
  return title ? { title, artist, audio: null, asked: { text: [artist, title].filter(Boolean).join(' - '), title, artist } } : null;
}

/** Read a set out of an address. Null when there is none in it. Anybody can make such an address, so nothing in it is relied on. */
export function readShareHash(hash: string): SharedSet | null {
  if (!hash.startsWith(SHARED) || hash.length > LONGEST_LINK) return null;
  // A full stop or a bracket behind a link is easily taken along with it, so it is over at the last sign that can be in one.
  const [, version, sent = ''] = /^([12])\.(.*[\w%+~-])?/s.exec(hash.slice(SHARED.length)) ?? [];
  const plain = version === '2' ? unpack(sent) : sent;
  const [store, name = '', running = '', aside = ''] = (plain ?? '').split('.');
  if (!/^[a-z]{2}$/.test(store)) return null;

  const main = STORES.has(store) ? store : 'us';
  const others = new Set<string>();
  const countryOf = (code: string): string => {
    if (!STORES.has(code) || (!others.has(code) && others.size >= COUNTRIES)) return main;
    others.add(code);
    return code;
  };
  const taken = new Set<string>();
  /** Null for a song that cannot be read, or that was there before. */
  const read = (part: string): NewSong | null => {
    const number = /^([0-9a-z]{1,13})([A-Z]{2})?$/.exec(part);
    const song = number ? byNumber(number[1], countryOf(number[2]?.toLowerCase() ?? main)) : part[0] === 'N' ? byName(part.slice(1)) : null;
    if (!song) return null;
    const { link, text } = song.asked;
    const key = link ? `${link.service} ${link.id || link.url}` : text.toLowerCase();
    if (taken.has(key)) return null;
    taken.add(key);
    return song;
  };

  const shared: SharedSet = { name: cut(unescape(name), LONGEST_SET_NAME) || 'Shared set', order: [], crate: [], works: [], whole: [] };
  let joint = '-';
  let before = -1;
  for (const part of running.split(/(__|[_-])/).slice(0, 2 * MAX_INTAKE)) {
    if (/^[_-]/.test(part)) {
      joint = part;
      continue;
    }
    const song = read(part);
    const place = song ? shared.order.push(song) - 1 : -1;
    // Only of two songs that were side by side in the link. When the one between them is missing, nothing was said about them.
    if (joint !== '-' && place > 0 && before === place - 1) {
      shared.works.push(before);
      if (joint === '__') shared.whole.push(before);
    }
    before = place;
  }
  for (const part of aside.split('-').slice(0, MAX_INTAKE)) {
    const song = read(part);
    if (song) shared.crate.push(song);
  }
  return shared.order.length + shared.crate.length ? shared : null;
}

/** The song of the current set that a sent one has become, by the same rule it was added by. */
function becameOf(ws: Workspace, song: NewSong): string | undefined {
  const { order } = currentSet(ws);
  const none = emptySet('');
  return addSongs({ ...ws, songs: Object.fromEntries(order.map((id) => [id, ws.songs[id]])), sets: [none], current: none.id }, [song]).added.find((id) => order.includes(id));
}

/** Mark the pairs that were sent as working, once the songs are in a set. What the person has said about them already stays. */
export function applyShared(ws: Workspace, shared: SharedSet): Workspace {
  const { order } = currentSet(ws);
  // A song that turned out to be in the set already was left out, and then the places say nothing any more.
  const ids = order.length === shared.order.length ? order : shared.order.map((song) => becameOf(ws, song));
  let next = ws;
  for (const place of shared.works) {
    const [from, to] = [ids[place], ids[place + 1]];
    if (!from || !to || from === to || next.pairs[pairKey(from, to)]?.verdict) continue;
    next = notePair(next, from, to, { verdict: 'works', clips: shared.whole.includes(place) ? undefined : true });
  }
  return next;
}

// ── Making a long link shorter ──────────────────────────────────────────────
//
// Sixty names take two thousand characters, and seven thousand where each
// letter has to be written as %D0%96 or %E5%A4%9C. But names are easy to guess:
// after "Extended M" comes "ix". So each character is told in seven answers of
// yes or no, and an answer that was to be expected takes up next to no room.
// Both sides guess in the same way, by what has come before, so the guesses need
// not be sent. All of this has to stay exactly as it is for as long as links
// that were made with it are to be read.

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** What the first of five such digits is worth. */
const WORTH = 62 * 62 * 62 * 62;
/** What links are full of, to guess by before there is anything else. */
const USUAL = 'The+Love+You+Me+Remix%29_N~%28Extended+Mix%29-N~%28Original+Mix%29-N%28feat%2E+%26+DJ+Don%27t+I%27m+';

const bitsOf = (text: string): boolean[] => [...text].flatMap((c) => [64, 32, 16, 8, 4, 2, 1].map((bit) => (c.charCodeAt(0) & bit) > 0));

/**
 * Guesses the next answer by how often it was yes and no so far: at this point
 * of any character, of one after the same character, after the same two, and
 * after the same three. The more characters are the same, the more that counts.
 */
function guesser() {
  const yes = new Uint32Array(2 ** 20);
  const no = new Uint32Array(2 ** 20);
  let before: number[] = [];
  /** The answers about this character so far, behind a 1. */
  let answers = 1;
  let alike = [0, 1, 2, 3];
  const places = () => alike.map((n) => Math.imul(n + answers, 0x9e3779b1) >>> 12);
  const learn = (answer: boolean) => {
    for (const at of places()) (answer ? yes : no)[at]++;
    answers = answers * 2 + Number(answer);
    if (answers < 128) return;
    before = [answers, ...before.slice(0, 2)];
    alike = [0, 1, 2, 3].map((n) => before.slice(0, n).reduce((sum, c) => Math.imul(sum + c, 0x2c1b3c6d), n));
    answers = 1;
  };
  bitsOf(USUAL).forEach(learn);
  /** From 0 for a certain no to 1 for a certain yes, without ever being quite certain of that. */
  const likely = () => Math.min(0.9998, places().reduce((p, at) => (yes[at] + 3 * p) / (yes[at] + no[at] + 3), 0.5));
  return { likely, learn };
}

/**
 * All answers together make one long number. Each of them leaves only a part of
 * what the number could still be: a large part when it was likely, a small one
 * when it was not. Digits that are certain by then go to `done`.
 */
function narrower(done: (digit: number) => void) {
  const { likely, learn } = guesser();
  const first = (n: number) => Math.floor(n / WORTH);
  let low = 0;
  let high = 62 * WORTH - 1;
  const tell = (answer: (middle: number) => boolean): boolean => {
    const middle = low + Math.floor((high - low) * likely());
    const yes = answer(middle);
    if (yes) high = middle;
    else low = middle + 1;
    learn(yes);
    while (first(low) === first(high)) {
      done(first(low));
      low = (low % WORTH) * 62;
      high = (high % WORTH) * 62 + 61;
    }
    return yes;
  };
  /** One more digit, after which it does not matter what follows. */
  return { tell, last: () => first(low) + 1 };
}

/** Four digits that another text hardly ever has as well. */
const markOf = (text: string): string => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % (36 * 36 * 36 * 36), 7).toString(36).padStart(4, '0');

function pack(text: string): string {
  let out = '';
  const { tell, last } = narrower((digit) => (out += DIGITS[digit]));
  for (const bit of bitsOf(`${text}\0`)) tell(() => bit);
  return out + DIGITS[last()] + markOf(text);
}

/** Null when it is not what was packed. */
function unpack(packed: string): string | null {
  const digits = [...packed.slice(0, -4)].map((c) => DIGITS.indexOf(c));
  let number = 0;
  let at = 0;
  const more = () => (number = (number % WORTH) * 62 + (digits[at++] ?? 0));
  for (let i = 0; i < 5; i++) more();
  const { tell } = narrower(more);
  let text = '';
  // A damaged one may never say that it is over.
  while (at <= digits.length + 5 && text.length < LONGEST_LINK) {
    let code = 0;
    for (let i = 0; i < 7; i++) code = code * 2 + Number(tell((middle) => number <= middle));
    if (code) text += String.fromCharCode(code);
    else return packed.slice(-4) === markOf(text) ? text : null;
  }
  return null;
}
