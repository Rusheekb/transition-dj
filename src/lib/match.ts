/**
 * Deciding which search result is the song someone meant.
 *
 * A music search for "Losing It - Fisher" also returns covers, karaoke tracks,
 * sped-up copies and remixes. Playing the wrong one is worse than playing none,
 * so each result is scored on title, artist and version, and the caller is told
 * how sure the match is.
 */

import { plainLetters } from './plain';

export interface Wanted {
  title: string;
  /** Empty when unknown. */
  artist: string;
  /** Everything that was written about the song. */
  text: string;
  seconds?: number;
  isrc?: string;
}

export interface Candidate {
  title: string;
  artist: string;
  seconds?: number;
  isrc?: string;
  /** False when the service has the song but no audio clip for it. */
  playable: boolean;
}

export interface Match<C> {
  candidate: C;
  /** 0–1. */
  confidence: number;
}

/** At or above this the match is right nearly every time. */
export const SURE = 0.78;
/** Below this it is more likely a different song. */
export const POSSIBLE = 0.5;

/** Keeps what was worked out about a text: each file of a dropped folder is compared with every song of a set. */
function remembering<T>(work: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>();
  return (text) => {
    let answer = known.get(text);
    if (answer === undefined) {
      if (known.size >= 4000) known.clear();
      known.set(text, (answer = work(text)));
    }
    return answer;
  };
}

/** Lower-case and unaccented, in any alphabet, with punctuation turned into spaces. */
const words = remembering((text: string): readonly string[] =>
  plainLetters(text)
    .replace(/\$/g, 's')
    .replace(/['’`´]/g, '')
    .replace(/&/g, ' and ')
    // Vowel and voicing signs are part of the word in Hindi and Japanese.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean),
);

// The same recording under a different label.
const SAME_RECORDING =
  /^(original|extended|short|long|radio|club|album|single|main|full|length|7|12|inch|mix|edit|version|remaster|remastered|explicit|clean|deluxe|bonus|track|digital|mono|stereo|official|audio|video|music|lyric|lyrics|visualizer|hd|hq|(19|20)\d\d)$/;
const REMIX = /\b(remix|rmx|rework|bootleg|flip|vip|mashup|dub|re-?edit|refix)\b/i;
const REMIX_WORD = /^(remix|rmx|rework|bootleg|flip|mashup|refix|by)$/;
// "(Stonebridge Mix)" and "(Chris Lake Edit)" are records of their own, although nobody calls them remixes.
const MIX = /\b(mix|edit|version|extended|radio)\b/i;
// The same at the end of a name without brackets: "Losing It Extended Mix".
const LOOSE_MIX = /\s(?:[-–—]\s)?((?:original|extended|radio|club|short|long|full|vocal|album|single)\s(?:mix|edit|version))\s*$/i;
// A different performance, or a copy with the sound altered. "(Mixed)" is cut from somebody's DJ mix, with other songs running into it.
const ALTERED =
  /\b(live|alive \d{4}|unplugged|stripped|sessions?|rehearsal|mixed|mix cut|acoustic|instrumental|karaoke|a ?cappella|acapella|(?:sped|speed)[ -]?up|fast|slowed|reverb|nightcore|8d|cover|tribute|made famous|in the style of|originally performed|orchestral|piano version|lo-?fi|workout|ringtone|lullaby|demo|re-?record(?:ed|ing)?|new recording|reprise|interlude|medley|commentary)\b/i;
// People who sell copies of other people's songs say so in their names.
const COPYIST = /\b(karaoke|tribute|covers?|made famous|in the style of|originally performed|(?:sped|speed)[ -]?up|slowed|reverb|nightcore|8d|workout|ringtones?|lullab(?:y|ies))\b/i;
// "Another Brick in the Wall, Pt. 2" and "(Part II)": which of several it is, at the end of the name, in brackets or not.
const PART = /[\s,:]*[([]?\b(?:part|pt)\b\.?\s*(\d{1,2}|i{1,3}|iv|v|one|two|three|four|five)\b[)\]]?(?=\s*(?:$|[([{]|[-–—]\s))/i;
const PART_NUMBER: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, one: 1, two: 2, three: 3, four: 4, five: 5 };
const CREDIT = /\b(?:feat|ft|featuring)\b\.?\s*.*$/i;
const GUESTS = /(?:\b(?:feat|ft|featuring)\b\.?|[([{]\s*with\b)\s*([^)\]}]*)/i;

/** Tracklists end each line with the record label in square brackets, which no music service has in a title. */
function withoutLabel(title: string): string {
  return title.replace(/\s*\[([^\]]*)\]\s*$/, (whole, inner: string) => (REMIX.test(inner) || ALTERED.test(inner) || /\b(mix|edit|version|feat|ft|remaster(ed)?)\b/i.test(inner) ? whole : ''));
}

interface Reading {
  /** The song's name without brackets or version. */
  base: readonly string[];
  /** The name with a " - …" ending kept, which is sometimes part of it. */
  long: readonly string[];
  /** The name with what is in its brackets, unless that is a version. People leave brackets out: "It Goes Like Nanana". */
  open: readonly string[];
  /** Words that name a version: the remixer, "live", and so on. */
  version: string[];
  /** Somebody's remix, mix or edit, and so a different record from the plain title. */
  remix: boolean;
  altered: boolean;
  /** Which part of a song that comes in several. */
  part: number | null;
  /** The same recording cut to another length, for the clubs or for the radio. */
  cut: 'extended' | 'short' | null;
  /** The version as it was written: "Extended Mix". */
  label: string;
  /** Who else is on it. One song with another guest is another recording. */
  guests: readonly (readonly string[])[];
}

const isVersion = (note: string): boolean => MIX.test(note) || REMIX.test(note) || ALTERED.test(note);

const read = remembering((written: string): Reading => {
  const inBrackets: string[] = [];
  let part: number | null = null;
  const title = withoutLabel(written)
    .replace(LOOSE_MIX, ' ($1)')
    .replace(PART, (_whole, which: string) => {
      part = PART_NUMBER[which.toLowerCase()] ?? Number(which);
      return ' ';
    });
  let rest = title.replace(/[([{]([^)\]}]*)[)\]}]/g, (_whole, inner: string) => {
    inBrackets.push(inner);
    return ' ';
  });
  const long = words(rest.replace(CREDIT, ' '));
  const dash = /\s[-–—]\s(.*)$/.exec(rest);
  if (dash) {
    inBrackets.push(dash[1]);
    rest = rest.slice(0, dash.index);
  }
  const notes = inBrackets.map((n) => n.replace(CREDIT, ' ')).join(' ');
  // "(It Goes Like) Nanana": brackets at the front belong to the name.
  const base = words(rest.replace(CREDIT, ' '));
  // Who remixed it matters; that it is called a remix is recorded separately.
  const names = (note: string) => words(note.replace(CREDIT, ' ')).filter((w) => !SAME_RECORDING.test(w) && !REMIX_WORD.test(w));
  const altered = ALTERED.test(notes);
  // Songs have brackets of their own, so each is judged by itself: "B.O.T.A. (Baddest Of Them All) [Edit]" is nobody's edit.
  const versions = inBrackets.filter(isVersion);
  // "(Chris Lake Edit)" names somebody, "(Radio Edit)" does not.
  const named = versions.some((note) => MIX.test(note) && names(note).length > 0);
  const label = versions.map((note) => note.replace(CREDIT, ' ').trim()).join(', ');
  return {
    base: base.length ? base : words(title),
    long: long.length ? long : words(title),
    open: words(title.replace(/[([{]([^)\]}]*)[)\]}]/g, (_whole, inner: string) => (isVersion(inner) ? ' ' : ` ${inner.replace(CREDIT, ' ')} `)).replace(CREDIT, ' ')),
    version: (versions.length ? versions : inBrackets).flatMap(names),
    remix: REMIX.test(notes) || (named && !altered),
    altered,
    part,
    cut: /\b(extended|12|club)\b/i.test(label) ? 'extended' : /\b(radio|short|7)\b/i.test(label) ? 'short' : null,
    label,
    guests: people(GUESTS.exec(title)?.[1] ?? ''),
  };
});

/** How often each pair of neighbouring letters is in a word. */
const pairsOf = remembering((word: string): ReadonlyMap<string, number> => {
  const pairs = new Map<string, number>();
  for (let i = 0; i + 2 <= word.length; i++) {
    const p = word.slice(i, i + 2);
    pairs.set(p, (pairs.get(p) ?? 0) + 1);
  }
  return pairs;
});

/** Similarity of two strings by the letter pairs they share, which forgives small typos. */
function letterPairs(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const inB = pairsOf(b);
  let shared = 0;
  for (const [p, n] of pairsOf(a)) shared += Math.min(n, inB.get(p) ?? 0);
  return (2 * shared) / (a.length + b.length - 2);
}

function similar(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let shared = 0;
  for (const w of new Set(a)) if (setB.has(w)) shared++;
  const byWord = (2 * shared) / (new Set(a).size + setB.size);
  // Steep on purpose: "Glue" and "Blue" share most of their letters and are different songs.
  return Math.max(byWord, 0.95 * Math.pow(letterPairs(a.join(''), b.join('')), 1.5));
}

/** The names in an artist credit: "Disclosure feat. Sam Smith & Nile Rodgers" is three. */
const people = remembering((credit: string) =>
  credit
    .split(/\s*(?:,|;|&|\/|\band\b|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b|\bwith\b|\bvs\b\.?|\bpres(?:ents)?\b\.?|\bx\b|\+)\s*/i)
    .map(words)
    .filter((w) => w.length > 0),
);

const SMALL_WORDS = new Set(['the', 'dj']);
const withoutSmallWords = (name: readonly string[]): readonly string[] => {
  const rest = name.filter((w) => !SMALL_WORDS.has(w));
  return rest.length ? rest : name;
};

/** As alike as this, two names may be one: with the same title that is nearly enough, but somebody has to look. */
const PERHAPS = 0.44;

/**
 * How alike two names are. Adam Port and Adam Lambert share a first name and
 * nothing else, but "Rufus" is RÜFÜS DU SOL and the Chemical Bros are the
 * Chemical Brothers. Robin S and Robin Schulz both sang "Show Me Love".
 */
function sameAct(a: readonly string[], b: readonly string[]): number {
  const [x, y] = [withoutSmallWords(a), withoutSmallWords(b)];
  const alike = similar(x, y);
  if (alike > 0.6 || x.every((w) => y.includes(w)) || y.every((w) => x.includes(w))) return alike;
  return alike > 0.5 ? PERHAPS : 0;
}

function sameArtist(want: string, have: string): number {
  let best = sameAct(words(want), words(have));
  // Any one name in common is enough: services disagree about who is credited.
  for (const w of people(want)) for (const h of people(have)) best = Math.max(best, sameAct(w, h));
  return best < PERHAPS ? 0 : best;
}

/** Whether somebody in a credit is the one who made this version: "Four Tet - Opus (Four Tet Remix)" is filed under Eric Prydz. */
const madeVersion = (credit: string, { version }: Reading): boolean => version.length > 0 && people(credit).some((name) => name.every((w) => version.includes(w)));

const ARTICLES = new Set(['the', 'a', 'an']);
const withoutArticle = (name: readonly string[]): readonly string[] => (name.length > 1 && ARTICLES.has(name[0]) ? name.slice(1) : name);

function nameScore(want: Reading, have: Reading): number {
  return Math.max(
    similar(want.base, have.base),
    // "Bells" is "The Bells" to everybody who plays it.
    0.98 * similar(withoutArticle(want.base), withoutArticle(have.base)),
    similar(want.long, have.long),
    0.99 * similar(want.open, have.open),
    0.97 * similar(want.long, have.base),
    0.97 * similar(want.base, have.long),
  );
}

/** Whether a song is called what was asked for, word for word. "Stay High" is a good match for "Stay", but only when there is no "Stay". */
export function sameName(want: Wanted, have: Candidate): boolean {
  const same = (a: string, b: string) => nameScore(read(a), read(b)) >= 0.97;
  if (want.artist) return same(want.title, have.title) || same(want.artist, have.title);
  return same(want.title, have.title) || same(want.text, `${have.artist} ${have.title}`);
}

/** Title and artist together. A shared artist cannot make up for a title that does not fit. */
function together(title: number, artist: number): number {
  const both = 0.6 * title + 0.4 * artist;
  if (title < 0.5) return Math.min(both, 0.45);
  // "Feel So Good" and "Feel So Close" are by the same man. With a word missing or another in its place, somebody has to look.
  return title < 0.92 ? Math.min(both, SURE - 0.01) : both;
}

/** How well a result fits, 0–1, and how far it stands behind one that fits as well but is the plainer recording of the two. */
function score(want: Wanted, have: Candidate): [fit: number, behind: number] {
  if (want.isrc && have.isrc && want.isrc.toUpperCase() === have.isrc.replace(/-/g, '').toUpperCase()) return [1, 0];
  const title = read(have.title);
  let wanted = read(want.title);
  let value: number;
  if (want.artist) {
    // Whoever made the version is as good a name for it as whoever made the song.
    const by = (credit: string) => Math.max(sameArtist(credit, have.artist), !title.altered && madeVersion(credit, title) ? 0.9 : 0);
    value = together(nameScore(wanted, title), by(want.artist));
    // "Song - Artist" is written about as often as the other way round.
    const swapped = read(want.artist);
    const other = together(nameScore(swapped, title), sameArtist(want.title, have.artist)) - 0.02;
    if (other > value) {
      value = other;
      wanted = { ...swapped, version: [...swapped.version, ...wanted.version], remix: swapped.remix || wanted.remix, altered: swapped.altered || wanted.altered, part: swapped.part ?? wanted.part };
    }
    if (!have.artist) {
      // A file called "Losing It.mp3" may well be the one, but does not say so.
      value = 0.72 * nameScore(wanted, title);
    } else if (by(want.artist) === 0 && sameArtist(want.title, have.artist) === 0) {
      // The right name by somebody else entirely is a cover or another song.
      value = Math.min(value, 0.45);
    }
  } else {
    // No separator to go by: the words may be the title alone, or the title and artist in any order.
    const all = read(want.text || want.title);
    wanted = all;
    const by = words(have.artist);
    value = Math.max(
      ...[title.base, title.open].map((name) => {
        const pool = new Set(all.base);
        const inTitle = name.filter((w) => pool.has(w)).length / Math.max(1, name.length);
        const left = all.base.filter((w) => !name.includes(w));
        const explained = left.length ? left.filter((w) => by.includes(w)).length / left.length : 1;
        // Knowing only the title leaves the artist open, so such a match is never certain.
        return 0.6 * Math.max(inTitle * explained, left.length ? 0 : inTitle, 0.95 * letterPairs(all.base.join(''), name.join(''))) + (left.length ? 0.4 * explained : 0.2);
      }),
    );
  }

  if (wanted.remix || title.remix) {
    // Chris Lake and Chris Lorenzo share a name and nothing else. A plain "(Remix)" is the same as another one.
    if (wanted.remix && title.remix) value -= wanted.version.length || title.version.length ? Math.min(0.35, 0.6 * (1 - similar(wanted.version, title.version))) : 0;
    else value -= 0.3;
  }
  // Of two lengths of one recording, the one that was asked for; a plain name means the usual one.
  if (wanted.cut) value += wanted.cut === title.cut ? 0.03 : -0.03;
  else if (title.cut === 'extended') value -= 0.02;
  // Somebody who names no part, or finds a song that does, may well mean this one, but has to say so.
  if (wanted.part !== title.part) value = wanted.part && title.part ? value - 0.3 : Math.min(value, SURE - 0.01);
  if (title.altered && !wanted.altered) value -= 0.4;
  if (wanted.altered && !title.altered) value -= 0.25;
  if (COPYIST.test(have.artist) || /karaoke|tribute/i.test(have.title)) value -= wanted.altered ? 0 : 0.3;
  if (want.seconds && have.seconds) {
    const gap = Math.abs(want.seconds - have.seconds);
    value += gap <= 3 ? 0.06 : gap > 45 ? -0.06 : 0;
  }
  // "Woman Like Me" was made with Nicki Minaj, and once more with Ms Banks. The cast of a musical is credited like a guest, too.
  const present = [...title.guests, ...people(have.artist)];
  const missing = wanted.guests.length > 0 && !wanted.guests.some((guest) => present.some((name) => sameAct(guest, name) > 0.5));
  if (missing && title.guests.length) value = Math.min(value - 0.1, SURE - 0.01);
  return [value, missing || (title.guests.length > 0 && !wanted.guests.length) ? BEHIND : 0];
}

/** More than any difference in place among the results of a search. */
const BEHIND = 0.06;

/** Rank search results against what was asked for, best first. Results that are clearly something else are left out. */
export function rankMatches<C extends Candidate>(want: Wanted, results: C[]): Match<C>[] {
  return results
    .map((candidate, i) => {
      const [fit, behind] = score(want, candidate);
      // Services list the best-known recording first, which settles ties.
      const raw = fit - Math.min(0.05, i * 0.005);
      return { candidate, raw: raw - behind, confidence: Math.max(0, Math.min(1, raw)) };
    })
    .filter((m) => m.confidence >= POSSIBLE)
    .sort((x, y) => Number(y.candidate.playable) - Number(x.candidate.playable) || y.raw - x.raw)
    .map(({ candidate, confidence }) => ({ candidate, confidence }));
}

/** A name as it is looked up in a table: lower case, no accents, single spaces. `plain` in scripts/build_artists.py does the same. */
export const nameKey = (name: string): string => words(name).join(' ');

/** The names a credit may be filed under. As a whole first, since "Above & Beyond" is one act, then everybody in it. */
export function namesIn(credit: string): string[] {
  // Tracklists tell artists of the same name apart by country: "FISHER (OZ)".
  const plain = credit.replace(/\s*\([A-Z]{2,3}\)/g, '');
  return [...new Set([nameKey(plain), ...people(plain).map((w) => w.join(' '))])].filter(Boolean);
}

/** Whether two credits have an artist in common. */
export const sharesArtist = (a: string, b: string): boolean => sameArtist(a, b) >= 0.8;

/**
 * The version that was asked for, when a recording is not that one: "Extended
 * Mix" for a plain "Losing It". Null when it is, or when no version was named.
 */
export function standsInFor(askedTitle: string, foundTitle: string): string | null {
  const asked = read(askedTitle);
  const found = read(foundTitle);
  if (!asked.label) return null;
  const same = asked.cut === found.cut && asked.remix === found.remix && asked.altered === found.altered && (!(asked.remix || asked.altered) || similar(asked.version, found.version) >= 0.75 || !asked.version.length);
  return same ? null : asked.label;
}

/** What to type into a music search box for this song. */
export function searchText(want: Wanted): string {
  const title = withoutLabel(want.title || want.text);
  // Upload notes and "feat." credits only make a search miss.
  const clean = title
    .replace(/[([{][^)\]}]*\b(official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|premiere|out now|free download|explicit|clean)\b[^)\]}]*[)\]}]/gi, ' ')
    .replace(/[([{]\s*(?:feat|ft|featuring)\b[^)\]}]*[)\]}]/gi, ' ')
    .replace(CREDIT, ' ')
    .replace(/[[\](){}]/g, ' ');
  // Tracklists tell artists of the same name apart by country: "FISHER (OZ)".
  const by = people(want.artist)[0]?.length ? want.artist.replace(CREDIT, ' ').replace(/\s*\([A-Z]{2,3}\)/g, '').split(/\s*[,;]\s*/)[0] : '';
  return `${by} ${clean}`.replace(/\s{2,}/g, ' ').trim().slice(0, 120);
}
