import { camelotLabel } from '../lib/camelot';
import { formatBpm, formatTime } from '../lib/format';
import { changeOvers, currentSet, notePair, pairKey, type NewSong, type SetSong, type SongAudio, type Workspace } from './model';

/**
 * Taking a set elsewhere: as text to read or send, as a spreadsheet, and as a
 * link that opens the same set on another device. No sound ever goes along,
 * only what the songs are.
 */

const named = (song: SetSong): string => [song.artist, song.title || song.asked.text].filter(Boolean).join(' - ');

/** "01. FISHER - Losing It (125 BPM, 8A)", one song a line. Can be pasted back in. */
export function setListText(ws: Workspace, { numbers = true }: { numbers?: boolean } = {}): string {
  const { order } = currentSet(ws);
  const width = Math.max(2, String(order.length).length);
  return order
    .map((id, i) => {
      const song = ws.songs[id];
      const facts = [song.bpm !== undefined && `${formatBpm(song.bpm)} BPM`, song.key && camelotLabel(song.key)].filter(Boolean).join(', ');
      return `${String(i + 1).padStart(width, '0')}. ${named(song)}${numbers && facts ? ` (${facts})` : ''}`;
    })
    .join('\n');
}

const SOURCE: Record<SongAudio['kind'], string> = { apple: 'clip', file: 'own file', demo: 'example' };
const ANSWER = { works: 'works', maybe: 'maybe', no: 'does not work' } as const;

/** A cell that a spreadsheet will show as text, never run as a formula. */
function cell(value: string | number | undefined): string {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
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
      note?.verdict ? ANSWER[note.verdict] : note?.heard ? 'heard' : '',
      note?.note,
      s.page ?? s.asked.link?.url,
      s.asked.isrc,
    ].map(cell);
  });
  const head = ['Position', 'Title', 'Artist', 'BPM', 'Key', 'Energy', 'Length', 'Source', 'Into the next', 'Note', 'URL', 'ISRC'];
  // The mark at the front tells Excel that the file is Unicode.
  return `\uFEFF${[head, ...rows].map((r) => r.join(',')).join('\r\n')}\r\n`;
}

// ── A set in a link ─────────────────────────────────────────────────────────
//
// 1.us.Friday%20warm%2Dup.nq2k1x_nq2k9z-Nmy%20song.abc123
// │ │  │                  │                       └ set aside
// │ │  │                  └ running order; "_" joins two songs that work together, "-" any others
// │ │  └ name
// │ └ storefront the ids belong to
// └ version
//
// A song is its Apple id in base 36, or N and its name when it has none. The
// part of an address after # is never sent to a server.

const escape = (text: string): string => encodeURIComponent(text).replace(/[-_.!~*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const unescape = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
};

const SHARED = '#set=';

function token(song: SetSong): string {
  if (song.audio?.kind === 'apple') return BigInt(song.audio.id).toString(36);
  return `N${escape(named(song).slice(0, 160))}`;
}

/** The part of an address that carries the current set. */
export function shareHash(ws: Workspace): string {
  const set = currentSet(ws);
  const shareable = (id: string) => ws.songs[id]?.audio?.kind !== 'demo';
  const order = set.order.filter(shareable);
  const works = new Set(changeOvers(set).filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works').map(([a, b]) => pairKey(a, b)));
  const country = [...order, ...set.crate].map((id) => ws.songs[id].audio).find((a) => a?.kind === 'apple');
  const running = order.map((id, i) => `${i === 0 ? '' : works.has(pairKey(order[i - 1], id)) ? '_' : '-'}${token(ws.songs[id])}`).join('');
  const aside = set.crate.filter(shareable).map((id) => token(ws.songs[id])).join('-');
  return `${SHARED}1.${country?.kind === 'apple' ? country.country : 'us'}.${escape(set.name)}.${running}${aside ? `.${aside}` : ''}`;
}

export interface SharedSet {
  name: string;
  order: NewSong[];
  crate: NewSong[];
  /** Places in the order where a song works into the next one. */
  works: number[];
}

function fromToken(text: string, country: string): NewSong | null {
  if (text.startsWith('N')) {
    const words = unescape(text.slice(1)).replace(/\s+/g, ' ').trim();
    if (!words) return null;
    const dash = words.indexOf(' - ');
    const artist = dash > 0 ? words.slice(0, dash) : '';
    const title = dash > 0 ? words.slice(dash + 3) : words;
    return { title, artist, audio: null, asked: { text: words, title, artist } };
  }
  if (!/^[0-9a-z]{1,13}$/.test(text)) return null;
  const id = [...text].reduce((n, c) => n * 36n + BigInt(parseInt(c, 36)), 0n).toString();
  const url = `https://music.apple.com/${country}/song/${id}`;
  // Its name comes with the clip, in one request for the whole set.
  return { title: '', artist: '', page: url, audio: null, asked: { text: '', title: '', artist: '', link: { service: 'apple', kind: 'song', id, country, url } } };
}

/** Read a set out of an address. Null when there is none in it. */
export function readShareHash(hash: string): SharedSet | null {
  if (!hash.startsWith(SHARED)) return null;
  const [version, country, name, running = '', aside = ''] = hash.slice(SHARED.length).split('.');
  if (version !== '1' || !/^[a-z]{2}$/.test(country ?? '')) return null;
  const order: NewSong[] = [];
  const works: number[] = [];
  let joined = false;
  for (const part of running.split(/([_-])/).slice(0, 401)) {
    if (part === '_' || part === '-') {
      joined = part === '_';
      continue;
    }
    const song = part ? fromToken(part, country) : null;
    if (!song) {
      joined = false;
      continue;
    }
    if (joined && order.length) works.push(order.length - 1);
    order.push(song);
  }
  const crate = aside.split('-').slice(0, 200).map((t) => (t ? fromToken(t, country) : null)).filter((s): s is NewSong => s !== null);
  return order.length + crate.length ? { name: unescape(name ?? '').trim().slice(0, 80) || 'Shared set', order, crate, works } : null;
}

/** Mark the pairs that were sent as working, once the songs are in a set. */
export function applyShared(ws: Workspace, shared: SharedSet): Workspace {
  const { order } = currentSet(ws);
  let next = ws;
  for (const i of shared.works) if (order[i] && order[i + 1]) next = notePair(next, order[i], order[i + 1], { verdict: 'works' });
  return next;
}
