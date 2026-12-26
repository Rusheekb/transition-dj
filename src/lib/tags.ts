import type { MusicalKey } from './camelot';
import { readKey } from './intake';

/**
 * What a music file says about itself.
 *
 * Shops and DJ programs write the name of the song, the artist, the tempo and
 * the key into the file, in a different place for each kind of file. That is a
 * few hundred bytes out of many millions, and only the parts that lead there are
 * read, so a folder of a hundred songs takes a moment and not a minute.
 *
 * Nothing in a file can be relied on, its lengths least of all. Whatever makes
 * no sense ends the reading, and what was found before that still counts.
 */

export interface FileTags {
  title?: string;
  artist?: string;
  /** 40 to 220. */
  bpm?: number;
  key?: MusicalKey;
}

type Field = 'title' | 'artist' | 'tempo' | 'key' | 'comment';
/** What was found, as it is written in the file. Where a field has several texts, the first is the best. */
type Found = Record<Field, string[]>;
/** Fields that say their own name, which is how programs add what a format has no place for. */
type Slot = Field | 'named';

const FRAMES: Record<string, Slot> = {
  TIT2: 'title',
  TT2: 'title',
  TPE1: 'artist',
  TP1: 'artist',
  TBPM: 'tempo',
  TBP: 'tempo',
  TKEY: 'key',
  TKE: 'key',
  COMM: 'comment',
  COM: 'comment',
  TXXX: 'named',
  TXX: 'named',
};
/** WAV files, and then AIFF files. */
const CHUNKS: Record<string, Field> = { INAM: 'title', IART: 'artist', IBPM: 'tempo', ICMT: 'comment', NAME: 'title', AUTH: 'artist', ANNO: 'comment' };
const ATOMS: Record<string, Slot> = { '©nam': 'title', '©ART': 'artist', tmpo: 'tempo', '©cmt': 'comment', '----': 'named' };
const NAMES = new Map<string, Field>([
  ['title', 'title'],
  ['artist', 'artist'],
  ['bpm', 'tempo'],
  ['tempo', 'tempo'],
  ['initialkey', 'key'],
  ['key', 'key'],
  ['tkey', 'key'],
  ['comment', 'comment'],
  ['description', 'comment'],
]);
const slotCalled = (name: string): Field | undefined => NAMES.get(name.toLowerCase().replace(/[^a-z]/g, ''));

/** Read what a file says about itself. A file that says nothing, or is damaged, gives an empty answer. */
export async function readTags(file: Blob): Promise<FileTags> {
  const found: Found = { title: [], artist: [], tempo: [], key: [], comment: [] };
  try {
    await readAny(new Parts(file), found);
  } catch {
    // The file cannot be read any further, or leads nowhere.
  }
  return settle(found);
}

/** Whether an M4A file holds Apple Lossless. From the outside it looks like any other. */
export async function isAppleLossless(file: Blob): Promise<boolean> {
  try {
    const parts = new Parts(file);
    const movie = await follow(parts, ['moov']);
    if (!movie) return false;
    for await (const track of atoms(parts, movie.from, movie.end)) {
      const formats = track.name === 'trak' ? await follow(parts, ['mdia', 'minf', 'stbl', 'stsd'], track) : null;
      // A version, a count and a length come first.
      if (formats && letters(await parts.at(formats.from + 12, 4)) === 'alac') return true;
    }
  } catch {
    // Too damaged to say.
  }
  return false;
}

/** A file with nothing wrong with it, except that this browser has no way to play its kind. */
export class NoDecoder extends Error {
  /** `problem` is worded to follow the file's name: "is Apple Lossless, …". */
  constructor(readonly problem: string) {
    super(`This ${problem}.`);
  }
}

// ── Getting at the bytes ────────────────────────────────────────────────────

type Bytes = Uint8Array<ArrayBuffer>;

/** What is wanted next is usually right behind, so a little more is read each time. */
const READ_AHEAD = 32 * 1024;
/** Far more than any file needs, and few enough that a damaged one, whose lengths can lead anywhere, is given up quickly. */
const MOST_READS = 100;
/** No name is longer, and a comment that long has said what matters. */
const LONGEST_TEXT = 4096;

/** Reads a file here and there instead of from end to end. */
class Parts {
  private held: Bytes = new Uint8Array(0);
  private from = 0;
  private reads = 0;

  constructor(private file: Blob) {}

  get size(): number {
    return this.file.size;
  }

  /** So many bytes from one place on, or fewer where the file ends. */
  async at(from: number, length: number): Promise<Bytes> {
    const to = Math.max(from, Math.min(this.size, from + length));
    if (from < this.from || to > this.from + this.held.length) {
      if (++this.reads > MOST_READS) throw new Error('This file leads nowhere.');
      this.held = new Uint8Array(await this.file.slice(from, Math.max(to, from + READ_AHEAD)).arrayBuffer());
      this.from = from;
    }
    return this.held.subarray(from - this.from, to - this.from);
  }
}

const letters = (bytes: Uint8Array, from = 0, to = bytes.length): string => String.fromCharCode(...bytes.subarray(from, to));
const bigEndian = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const littleEndian = (b: Uint8Array, at: number): number => ((b[at + 3] << 24) | (b[at + 2] << 16) | (b[at + 1] << 8) | b[at]) >>> 0;
/** ID3 leaves the first bit of every byte out of its lengths, so that no player mistakes them for sound. */
const sevenBits = (b: Uint8Array, at: number): number => ((b[at] & 127) << 21) | ((b[at + 1] & 127) << 14) | ((b[at + 2] & 127) << 7) | (b[at + 3] & 127);

function add(found: Found, field: Field, text: string): void {
  // Each line of a comment is about something else.
  for (const line of field === 'comment' ? text.split(/[\r\n]+/) : [text]) {
    const clean = line.replace(/[\p{Cc}\p{Zs}\ufeff\ufffd]+/gu, ' ').trim().slice(0, 300);
    if (clean) found[field].push(clean);
  }
}

/** Text that does not say how it is written: UTF-8 if it can be, and the old Western letters if not. */
function plainText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const text = new TextDecoder('windows-1252').decode(bytes);
    // More accents and signs than plain letters is no Western language but Russian or Japanese, say, from a program that kept quiet about it. The file's name is a better guide than that.
    const foreign = text.match(/[^\p{ASCII}]/gu)?.length ?? 0;
    return foreign > (text.match(/[a-z]/gi)?.length ?? 0) ? '' : text;
  }
}

/** Text with two bytes to a letter. A mark in front says which of them comes first; without it, the zeros of Western letters do. */
function wideText(bytes: Uint8Array, bigFirst: boolean): string {
  const pairs = bytes.subarray(0, bytes.length - (bytes.length % 2));
  let big = bigFirst;
  if (pairs[0] === 0xff && pairs[1] === 0xfe) big = false;
  else if (pairs[0] === 0xfe && pairs[1] === 0xff) big = true;
  else {
    const zeros = [0, 0];
    for (const [i, b] of pairs.entries()) if (b === 0) zeros[i % 2]++;
    if (zeros[0] !== zeros[1]) big = zeros[0] > zeros[1];
  }
  return new TextDecoder(big ? 'utf-16be' : 'utf-16le').decode(pairs);
}

// ── Each kind of file ───────────────────────────────────────────────────────

async function readAny(file: Parts, found: Found): Promise<void> {
  const head = await file.at(0, 12);
  const [name, kind] = [letters(head, 0, 4), letters(head, 8, 12)];
  if (name === 'RIFF' && kind === 'WAVE') return readChunks(file, true, found);
  if (name === 'FORM' && (kind === 'AIFF' || kind === 'AIFC')) return readChunks(file, false, found);
  if (letters(head, 4, 8) === 'ftyp') return readMovie(file, found);
  const behind = await readId3(file, 0, file.size, found);
  if (letters(await file.at(behind, 4)) === 'fLaC') await readFlac(file, behind + 4, found);
}

interface Piece {
  /** Four letters. Anything else is no piece, and the reader has lost its way. */
  name: string;
  from: number;
  end: number;
}
const isName = (name: string): boolean => /^[ -~©]{4}$/.test(name);

/** WAV and AIFF files are a row of pieces: four letters, a length, and what is inside. Only WAV counts from the small end. */
async function* chunks(file: Parts, at: number, end: number, small: boolean): AsyncGenerator<Piece> {
  while (at + 8 <= end) {
    const head = await file.at(at, 8);
    const name = letters(head, 0, 4);
    const from = at + 8;
    const size = small ? littleEndian(head, 4) : bigEndian(head, 4);
    if (!isName(name) || from + size > end) return;
    yield { name, from, end: from + size };
    at = from + size;
    // The next one begins at an even place, unless the program that wrote the file forgot about that.
    if (size % 2 && (await file.at(at, 1))[0] === 0) at++;
  }
}

async function readChunks(file: Parts, small: boolean, found: Found): Promise<void> {
  const plain: Found = { title: [], artist: [], tempo: [], key: [], comment: [] };
  const read = async ({ name, from, end }: Piece) => {
    if (CHUNKS[name]) add(plain, CHUNKS[name], plainText(await file.at(from, Math.min(end - from, LONGEST_TEXT))));
  };
  for await (const chunk of chunks(file, 12, file.size, small)) {
    if (/^id3 $/i.test(chunk.name)) await readId3(file, chunk.from, chunk.end, found);
    else if (chunk.name === 'LIST' && letters(await file.at(chunk.from, 4)) === 'INFO') {
      for await (const line of chunks(file, chunk.from + 4, chunk.end, small)) await read(line);
    } else await read(chunk);
  }
  // An ID3 tag has room for every alphabet, and the plain fields do not, so it goes first.
  for (const field of Object.keys(plain) as Field[]) found[field].push(...plain[field]);
}

/** MP4 files are pieces inside pieces: a length, four letters, and what is inside. */
async function* atoms(file: Parts, at: number, end: number): AsyncGenerator<Piece> {
  while (at + 8 <= end) {
    const head = await file.at(at, 16);
    const name = letters(head, 4, 8);
    let from = at + 8;
    let size = bigEndian(head, 0);
    if (size === 0) size = end - at; // the last one reaches to the end
    else if (size === 1) {
      // Too long for its place, so the length follows.
      size = bigEndian(head, 8) * 2 ** 32 + bigEndian(head, 12);
      from = at + 16;
    }
    if (!isName(name) || at + size < from || at + size > end) return;
    yield { name, from, end: at + size };
    at += size;
  }
}

/** Follow a path of names into an MP4 file. */
async function follow(file: Parts, path: string[], start: Piece = { name: '', from: 0, end: file.size }): Promise<Piece | null> {
  let here = start;
  for (const name of path) {
    let next: Piece | null = null;
    for await (const atom of atoms(file, here.from, here.end)) {
      if (atom.name !== name) continue;
      next = atom;
      break;
    }
    if (!next) return null;
    // This one has a version in front of its contents, except when QuickTime wrote it.
    if (name === 'meta' && letters(await file.at(next.from + 4, 4)) !== 'hdlr') next = { ...next, from: next.from + 4 };
    here = next;
  }
  return here;
}

async function readMovie(file: Parts, found: Found): Promise<void> {
  const list = await follow(file, ['moov', 'udta', 'meta', 'ilst']);
  if (!list) return;
  for await (const item of atoms(file, list.from, list.end)) {
    let slot: Slot | undefined = ATOMS[item.name];
    if (!slot) continue;
    for await (const { name, from, end } of atoms(file, item.from, item.end)) {
      const bytes = await file.at(from, Math.min(end - from, LONGEST_TEXT));
      if (name === 'name') slot = slotCalled(plainText(bytes.subarray(4)));
      if (name !== 'data' || !slot || slot === 'named') continue;
      // What sort of value it is, and for which country, comes first.
      const value = bytes.subarray(8);
      if (item.name === 'tmpo') add(found, slot, String(value.reduce((sum, b) => sum * 256 + b, 0)));
      else add(found, slot, bytes[3] === 2 ? wideText(value, true) : plainText(value));
    }
  }
}

async function readFlac(file: Parts, at: number, found: Found): Promise<void> {
  for (;;) {
    const head = await file.at(at, 4);
    // The end of the file, or nothing where a block should be.
    if (head.length < 4 || head.every((b) => b === 0)) return;
    const size = bigEndian(head, 0) & 0xffffff;
    if ((head[0] & 127) === 4) return readLines(file, at + 4, Math.min(file.size, at + 4 + size), found);
    if (head[0] & 128) return; // the sound begins behind this one
    at += 4 + size;
  }
}

/** Vorbis comments: lines such as "ARTIST=FISHER", each with its length in front. */
async function readLines(file: Parts, at: number, end: number, found: Found): Promise<void> {
  const artists: string[] = [];
  // The program that wrote the file comes first, and then how many lines there are.
  at += 4 + littleEndian(await file.at(at, 4), 0);
  let left = littleEndian(await file.at(at, 4), 0);
  at += 4;
  for (; left > 0 && at + 4 <= end; left--) {
    const size = littleEndian(await file.at(at, 4), 0);
    at += 4;
    if (at + size > end) break;
    const [name, ...text] = plainText(await file.at(at, Math.min(size, LONGEST_TEXT))).split('=');
    const field = slotCalled(name);
    if (field === 'artist') artists.push(text.join('='));
    else if (field) add(found, field, text.join('='));
    at += size;
  }
  // Each artist has a line of their own.
  add(found, 'artist', artists.join(', '));
}

// ── ID3 ─────────────────────────────────────────────────────────────────────

const isFrame = (name: string): boolean => /^[A-Z][A-Z0-9]{2,3}$/.test(name);

/** A longer tag than this is all pictures. */
const LONGEST_PADDED = 8 * 1024 * 1024;

/**
 * Read an ID3 tag, and say where it ends. MP3 files begin with one; WAV and AIFF
 * files keep it in a piece of its own.
 */
async function readId3(file: Parts, start: number, limit: number, found: Found): Promise<number> {
  const head = await file.at(start, 10);
  const [version, flags] = [head[3], head[5]];
  if (letters(head, 0, 3) !== 'ID3' || version < 2 || version > 4) return start;
  const size = sevenBits(head, 6);
  const end = Math.min(limit, start + 10 + size);
  const padded = (flags & 0x80) !== 0;
  // Version 2 has a flag for packed tags, but no way of packing them was ever agreed on.
  if (version === 2 && flags & 0x40) return end;
  if (padded && version < 4) {
    // The lengths inside are from before the padding went in, so that has to come out first.
    const whole = withoutPadding(await file.at(start + 10, Math.min(end - start - 10, LONGEST_PADDED)));
    const clean = new Parts(new Blob([whole]));
    await readFrames(clean, await firstFrame(clean, 0, version, flags), clean.size, version, false, found);
  } else await readFrames(file, await firstFrame(file, start + 10, version, flags), end, version, padded, found);
  return end;
}

/** A tag can begin with a note about itself, of no use here. */
async function firstFrame(file: Parts, at: number, version: number, flags: number): Promise<number> {
  if (version === 2 || !(flags & 0x40)) return at;
  const head = await file.at(at, 4);
  // Some programs announce the note and then leave it out.
  if (isFrame(letters(head))) return at;
  return at + (version === 4 ? sevenBits(head, 0) : 4 + bigEndian(head, 0));
}

async function readFrames(file: Parts, at: number, end: number, version: number, padded: boolean, found: Found): Promise<void> {
  const headLength = version === 2 ? 6 : 10;
  while (at + headLength < end) {
    const head = await file.at(at, headLength);
    // A name of three letters can turn up in a place for four.
    const name = letters(head, 0, version === 2 ? 3 : 4).replace(/\0$/, '');
    // Behind the last frame is empty space.
    if (!isFrame(name)) return;
    const size = version === 2 ? bigEndian(head, 2) & 0xffffff : version === 3 ? bigEndian(head, 4) : await frameSize(file, at, end, head);
    const from = at + headLength;
    if (from + size > end) return;
    const slot = FRAMES[name];
    const lead = version === 2 ? 0 : leadIn(version, head[9]);
    if (slot && lead !== null) {
      const bytes = await file.at(from + lead, Math.min(size - lead, LONGEST_TEXT));
      readFrame(slot, version === 4 && (padded || head[9] & 0x02) ? withoutPadding(bytes) : bytes, found);
    }
    at = from + size;
  }
}

/** Version 4 took a bit out of every byte of these lengths too, but some programs went on as before. What follows the frame tells which it is. */
async function frameSize(file: Parts, at: number, end: number, head: Uint8Array): Promise<number> {
  const [now, before] = [sevenBits(head, 4), bigEndian(head, 4)];
  if (now === before) return now;
  if (head.subarray(4, 8).some((b) => b > 127)) return before;
  for (const size of [now, before]) if (at + 10 + size < end && isFrame(letters(await file.at(at + 10 + size, 4)))) return size;
  return now;
}

/** How many bytes stand in front of what a frame says, or null when that is packed or locked away. */
function leadIn(version: number, flags: number): number | null {
  if (version === 3) return flags & 0xc0 ? null : flags & 0x20 ? 1 : 0;
  return flags & 0x0c ? null : (flags & 0x40 ? 1 : 0) + (flags & 0x01 ? 4 : 0);
}

/** So that no player mistakes them for sound, every 255 may have a zero behind it that means nothing. */
function withoutPadding(bytes: Bytes): Bytes {
  const out = new Uint8Array(bytes.length);
  let length = 0;
  // A plain loop, because with the picture of the cover in it this can be millions of bytes.
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i - 1] === 0xff) {
      // Some programs announce this and then do not do it.
      if (bytes[i] >= 0xe0) return bytes;
      if (bytes[i] === 0) continue;
    }
    out[length++] = bytes[i];
  }
  return out.subarray(0, length);
}

function readFrame(slot: Slot, bytes: Uint8Array, found: Found): void {
  // How it is written comes first, and a comment then names its language.
  const from = slot === 'comment' ? 4 : 1;
  const wide = bytes[0] === 1 || bytes[0] === 2;
  const texts = (wide ? wideText(bytes.subarray(from), bytes[0] === 2) : plainText(bytes.subarray(from))).split('\0');
  if (slot === 'comment') {
    // iTunes keeps its own numbers in comments that are named after it.
    if (!/^iTun/.test(texts[0])) add(found, slot, (texts.length > 1 ? texts.slice(1) : texts).join('\n'));
  } else if (slot === 'named') {
    const field = slotCalled(texts[0]);
    if (field) add(found, field, texts[1] ?? '');
  } else {
    const all = texts.map((t) => t.replace('\ufeff', '').trim()).filter(Boolean);
    add(found, slot, slot === 'artist' ? all.join(', ') : (all[0] ?? ''));
  }
}

// ── What it all means ───────────────────────────────────────────────────────

/** What programs write when they do not know a name. */
const NO_TITLE = /^(?:unknown|untitled|no ?title|title|(?:audio ?)?track ?\d*|(?:piste|pista|titel|faixa) ?\d+)$/i;
const NO_ARTIST = /^(?:unknown|(?:unknown|no|various) ?artists?|artist|va)$/i;

function settle(found: Found): FileTags {
  const title = nameIn(found.title, NO_TITLE);
  const artist = nameIn(found.artist, NO_ARTIST);
  // Its own field knows best. In a comment anybody may have written anything.
  const numbers = [title, artist, ...found.comment.map(takeNumbers)];
  const key = [...found.key.map(keyIn), ...numbers.map((n) => n.key)].find((k) => k !== undefined);
  const bpm = [...found.tempo.map(tempoIn), ...numbers.map((n) => n.bpm)].find((t) => t !== undefined);
  return {
    ...(title.rest ? { title: title.rest } : {}),
    ...(artist.rest ? { artist: artist.rest } : {}),
    ...(bpm !== undefined ? { bpm } : {}),
    ...(key !== undefined ? { key } : {}),
  };
}

interface Numbers {
  /** What is left of the text without them. */
  rest: string;
  key?: MusicalKey;
  bpm?: number;
}

function nameIn(texts: string[], empty: RegExp): Numbers {
  const text = texts.find((t) => !empty.test(t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim())) ?? '';
  const numbers = takeNumbers(text);
  // A name made of nothing else is the name after all.
  return numbers.rest ? numbers : { rest: text };
}

function tempoIn(text: string): number | undefined {
  const bpm = Number(/^(\d{2,3}(?:[.,]\d+)?) ?(?:bpm)?$/i.exec(text)?.[1].replace(',', '.'));
  return bpm >= 40 && bpm <= 220 ? Math.round(bpm * 100) / 100 : undefined;
}

/** "8A", "08A", "5m", "Am", "A min", or two of them: "8A (Am)", "C#/Db minor". */
function keyIn(text: string): MusicalKey | undefined {
  const [first, second] = text
    .split(/[/|,;()[\]]| - /)
    .map((part) => readKey(part.trim().replace(/^0(?=\d)/, '')))
    .filter((key) => key !== undefined);
  // One key by two names, of which only the second says that it is minor.
  return second && second.pc === first.pc ? second : first;
}

// "8A" as Mixed In Key writes it, or "5m" and "12d" as Traktor does.
const CODE = '(?:0?[1-9]|1[0-2])[ABdm]';
const TEMPO = '\\d{2,3}(?:[.,]\\d+)?(?: ?[Bb][Pp][Mm])?';
const NOTE = '[A-G][#♯b♭]?(?: ?(?:min|maj)(?:or)?|m)?';
const WORD = `(?:[Ee]nergy \\d+|${CODE}|${TEMPO}|${NOTE})(?![\\p{L}\\p{N}#♯♭])`;
// No program writes more than a handful. Without an end to them, a long row such as "12,13,14" could be taken apart in more ways than there is time for.
const WORDS = `${WORD}(?:(?: ?[-–—|/,;] ?| )${WORD}){0,5}`;
const EACH_WORD = new RegExp(WORD, 'gu');
const IN_FRONT = new RegExp(`^(${WORDS})(?: ?[-–—|/,;] |$)`, 'u');
const BEHIND = new RegExp(`(?:^| [-–—|/,;] ?)(${WORDS})$`, 'u');

/** Take off what DJ programs put in front of a name or a comment, or behind it: "8A - 126 - Losing It". */
export function takeNumbers(text: string): Numbers {
  const out: Numbers = { rest: text };
  for (const edge of [IN_FRONT, BEHIND]) {
    const match = edge.exec(out.rest);
    const words = match?.[1].match(EACH_WORD) ?? [];
    const code = words.find((w) => /^\d+[ABdm]$/.test(w));
    const note = words.find((w) => /^[A-G](?!nergy)/.test(w));
    const tempo = words.map(tempoIn).find((t) => t !== undefined);
    // A number or a letter by itself can be part of the name: "112 - Cupid".
    if (!match || !(code || (tempo && (note || /bpm/i.test(match[1]))))) continue;
    out.key ??= keyIn(code ?? note ?? '');
    out.bpm ??= tempo;
    out.rest = (out.rest.slice(0, match.index) + out.rest.slice(match.index + match[0].length)).trim();
  }
  return out;
}
