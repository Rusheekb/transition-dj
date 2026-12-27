import type { ArtistNumbers } from './artists';
import type { IntakeSong, ParsedLink } from './intake';
import { LinkError, readLinkInfo, resolveSongLink, stripUploadNoise, type LinkInfo, type LinkProvider } from './links';
import { SURE, nameKey, namesIn, rankMatches, sameName, searchText, sharesArtist, standsInFor, type Match, type Wanted } from './match';
import { SourceError, type AppleSource, type FoundSong } from './sources/apple';
import type { Urgent } from './sources/pace';

/**
 * From something pasted to a song that can be played.
 *
 * A link is asked for its name where its service allows that. Then the song is
 * looked for among the best-known songs of its artist, because Apple gives
 * those for many artists at once and does not mind being asked. Only what is
 * not there is searched for, one song at a time. Whatever comes back is scored
 * against what was asked. Songs are independent: each one resolves, or says why
 * it could not, without holding up the others.
 */

export type Problem =
  /** The link's service does not tell other pages what the song is called. */
  | 'no-name'
  /** The service says there is no such song: private, removed or mistyped. */
  | 'bad-link'
  /** Nothing in the catalogue fits. */
  | 'not-found'
  /** Found, but there is no clip to play. */
  | 'no-clip'
  /** Too many requests from this connection. */
  | 'busy'
  /** No answer from Apple: offline or blocked. */
  | 'offline'
  /** No answer from the service that knows what the link is called. */
  | 'unnamed';

/** Problems that pass by themselves, so it is worth trying again. */
export const PASSING: ReadonlySet<string | undefined> = new Set<string | undefined>(['busy', 'offline', 'unnamed'] satisfies Problem[]);

export interface Resolution {
  /** The best name known: the catalogue's once matched, otherwise the one that came with the link or text. */
  title: string;
  artist: string;
  match: FoundSong | null;
  /** 0–1. */
  confidence: number;
  /** The match may be another song or version, so a person should look at it. */
  check: boolean;
  /** Other candidates, best first, for picking by hand. */
  others: FoundSong[];
  problem: Problem | null;
  /** The version that was asked for, when the match is another one: "Extended Mix". */
  standsInFor?: string;
}

/** Services that will tell a web page what a link is called. */
const NAMED: Record<string, LinkProvider> = { spotify: 'spotify', youtube: 'youtube', soundcloud: 'soundcloud' };
const OTHERS_KEPT = 8;
/** How many songs of an artist are looked through at first. Most songs that somebody asks for are among them. */
const BEST_KNOWN = 50;
/** As many as Apple will list. It takes four times as long, so this is for songs that are not among the best known. */
const ALL = 200;
/** A service that is asked too often is left alone for this long. */
const REST_MS = 30_000;
/** Requests for lists that go side by side. Apple takes longer over each the more songs are in it. */
const SIDE_BY_SIDE = 8;

type NameLookup = (link: { provider: LinkProvider; url: string }) => Promise<LinkInfo & { raw?: string; by?: string }>;

export interface ResolverOptions {
  apple: Pick<AppleSource, 'search' | 'byIds'> & Partial<Pick<AppleSource, 'songsBy' | 'artists' | 'answering' | 'wasAnswering'>>;
  country: string;
  nameOf?: NameLookup;
  /** Apple's numbers for artists. */
  artists?: () => Promise<ArtistNumbers>;
  /** The best-known artist for a title, when only the title is known. `alone`: nobody else has a well-known song called that. */
  likelyArtist?: (title: string) => Promise<{ artist: string; alone: boolean } | null>;
  sleep?: (ms: number) => Promise<void>;
}

interface Effort {
  /** Whether somebody is waiting for this song. */
  urgent?: Urgent;
  /** Go to more trouble over one that was not found: another country, and the artist looked up by name. It takes several requests, so it is best left until the other songs have had their turn. */
  deep?: boolean;
  signal?: AbortSignal;
}

/** Remember an answer for whoever asks the same, unless there turns out to be nothing in it. */
function keep(answers: Map<string, Promise<FoundSong[]>>, key: string, answer: Promise<FoundSong[]>): void {
  answers.set(key, answer);
  const forget = () => void answers.delete(key);
  answer.then((songs) => songs.length || forget(), forget);
}

/** Runs at most `limit` jobs at a time. */
function gate(limit: number) {
  let busy = 0;
  const line: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (busy >= limit) await new Promise<void>((go) => line.push(go));
    busy++;
    try {
      return await work();
    } finally {
      busy--;
      line.shift()?.();
    }
  };
}

const wanted = (title: string, artist: string, more: Partial<Wanted> = {}): Wanted => ({ title, artist, text: `${artist} ${title}`.trim(), ...more });
const words = (text: string): Wanted => ({ title: text, artist: '', text });

/** Parts of "fisher losing it" that may be the artist: from the front or from the back, the longest first. */
function ends(text: string): string[] {
  const all = nameKey(text).split(' ');
  const out: string[] = [];
  for (let n = Math.min(4, all.length - 1); n > 0; n--) out.push(all.slice(0, n).join(' '), all.slice(-n).join(' '));
  return out;
}

/** Fewer words to search with, for when the full name finds nothing: no version, first artist only. */
function shorter(want: Wanted): string {
  const title = (want.title || want.text)
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\s[-–—]\s.*$/, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const by = want.artist.split(/\s*(?:,|;|&|\/|\bfeat\b|\bft\b|\bx\b|\bvs\b)\s*/i)[0] ?? '';
  return `${by} ${title}`.trim().slice(0, 120);
}

/**
 * The ways a video or upload title can be read, likeliest first.
 *
 * Uploads are named "Artist - Song", "Artist | Song", 'Artist "Song"' or just
 * "Song", and the channel is the artist about as often as it is a label.
 */
export function readings(info: { title: string; artist: string; raw?: string; by?: string }): Wanted[] {
  const raw = (info.raw ?? info.title).trim();
  const noise = /\s*[-–—|]\s*(?:the\s+)?(?:official\b.*|lyrics?(?:\s+video)?|music video|audio|visuali[sz]er|full song|out now.*)$/i;
  const text = raw.replace(noise, '');
  const dash = /\s[-–—]\s/.test(text);
  const pipe = /\s\|\s/.test(text);
  const channel = info.by ?? info.artist;
  const out: Wanted[] = [];
  if (dash) {
    const named = readLinkInfo('youtube', text, channel);
    out.push(wanted(named.title, named.artist));
  } else if (pipe) {
    // "BICEP | GLUE": either side may be the artist, so search for all of it.
    out.push(words(stripUploadNoise(text.replace(/\s\|\s/g, ' · ')).replace(/·/g, ' ').replace(/\s{2,}/g, ' ')));
    const left = readLinkInfo('youtube', text, channel);
    out.push(wanted(left.title, left.artist));
  } else {
    const named = readLinkInfo('youtube', text, channel);
    out.push(wanted(named.title, named.artist));
    // The channel may be a label or a fan rather than the artist.
    out.push(words(named.title.replace(/["“”]/g, ' ').replace(/\s{2,}/g, ' ').trim()));
  }
  return out;
}

export class Resolver {
  private named: NameLookup;
  private nameGate = gate(5);
  private names = new Map<string, ReturnType<NameLookup>>();
  /** Services that want to be asked less, and until when nobody asks them. */
  private resting = new Map<LinkProvider, number>();
  /** Answers with something in them. An empty one may mean anything, so it is never kept. */
  private searches = new Map<string, Promise<FoundSong[]>>();
  private lists = new Map<string, Promise<FoundSong[]>>();
  private made = 0;
  private idBatch: { ids: Map<string, Set<string>>; answers: Promise<Map<string, Promise<Map<string, FoundSong>>>> } | null = null;
  private listBatches = new Map<string, { urgent: Set<string>; others: Set<string>; answers: Promise<Map<string, Promise<Map<string, FoundSong[]>>>> }>();
  private numbers: Promise<ArtistNumbers> | null = null;
  /** Numbers of artists that came with songs, for the next song by the same people. */
  private learnt = new Map<string, string>();
  private sleep: (ms: number) => Promise<void>;

  constructor(private options: ResolverOptions) {
    this.named = options.nameOf ?? ((link) => resolveSongLink(link));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Find the song that was meant. Never rejects unless `signal` is aborted. */
  async resolve(song: IntakeSong, how: Effort = {}): Promise<Resolution> {
    return (await this.look(song, true, how))!;
  }

  /**
   * The same without a search, for a whole list at once. Null when that is not
   * enough and the song has to be searched for.
   */
  async quick(song: IntakeSong, how: Effort = {}): Promise<Resolution | null> {
    return this.look(song, false, how);
  }

  private async look(song: IntakeSong, search: boolean, how: Effort): Promise<Resolution | null> {
    const name = { title: song.title, artist: song.artist };
    try {
      if (song.link?.service === 'apple' || (song.link?.service === 'shazam' && /^\d+$/.test(song.link.id))) {
        const exact = await this.byId(song.link);
        if (exact) return this.settle([{ candidate: exact, confidence: 1 }], name, false);
        // Not sold in this country any more: fall back to the name, if there is one.
        if (!song.title) return this.nothing(name, 'bad-link');
      }

      let ways: Wanted[] = [];
      const extra = { seconds: song.seconds, isrc: song.isrc };
      if (song.title) ways = song.artist ? [wanted(song.title, song.artist, { ...extra, text: song.text })] : [{ ...words(song.title), ...extra, text: song.text || song.title }];
      const provider = song.link && NAMED[song.link.service];
      let unnamed = false;
      if (provider && song.link && (!song.title || !song.artist || song.link.slug)) {
        // Words beside a link are a hint, and the words inside one are only a slug; the service knows better.
        const info = await this.nameOf(provider, song.link).catch((e: unknown) => {
          if (!ways.length) throw e;
          unnamed = !(e instanceof LinkError && e.reason === 'rejected');
          return null;
        });
        if (info) {
          name.title = info.title;
          name.artist = info.artist;
          ways = provider === 'spotify' || provider === 'soundcloud' ? [info.artist ? wanted(info.title, info.artist, extra) : { ...words(info.title), ...extra }] : readings(info);
          if (provider === 'soundcloud' && info.artist) ways.push(words(info.title));
        }
      }
      if (!ways.length) return this.nothing(name, 'no-name');
      const answer = await this.find(ways, name, { ...how, search, typed: !song.link });
      // The words around it were not enough, but by what the service calls it, it may well be found.
      return unnamed && answer?.problem === 'not-found' ? { ...answer, problem: 'unnamed' } : answer;
    } catch (err) {
      if (how.signal?.aborted) throw err;
      if (err instanceof LinkError) return this.nothing(name, err.reason === 'rejected' ? 'bad-link' : 'unnamed');
      if (err instanceof SourceError) return this.nothing(name, err.reason);
      return this.nothing(name, 'offline');
    }
  }

  /** Searches made so far. */
  get asked(): number {
    return this.made;
  }

  /** Look for a song again by words the person typed. Every result is offered. */
  async search(text: string, signal?: AbortSignal): Promise<FoundSong[]> {
    return this.ask(text, () => true, 25, signal);
  }

  private nothing(name: { title: string; artist: string }, problem: Problem): Resolution {
    return { ...name, match: null, confidence: 0, check: false, others: [], problem };
  }

  private settle(ranked: Match<FoundSong>[], name: { title: string; artist: string }, check: boolean, rest: FoundSong[] = []): Resolution {
    const top = ranked[0];
    const seen = new Set([top.candidate.id]);
    const others: FoundSong[] = [];
    for (const s of [...ranked.slice(1).map((m) => m.candidate), ...rest]) {
      if (seen.has(s.id) || others.length >= OTHERS_KEPT) continue;
      seen.add(s.id);
      others.push(s);
    }
    return {
      title: top.candidate.title || name.title,
      artist: top.candidate.artist || name.artist,
      match: top.candidate,
      confidence: top.confidence,
      check,
      others,
      problem: top.candidate.playable ? null : 'no-clip',
    };
  }

  private async find(ways: Wanted[], name: { title: string; artist: string }, { search, typed, urgent, deep = false, signal }: Effort & { search: boolean; typed: boolean }): Promise<Resolution | null> {
    const { apple, country } = this.options;
    const pool = new Map<string, FoundSong>();
    let best: Match<FoundSong>[] = [];
    let meant = ways[0];
    const asked = new Set<string>();
    /** When answers first and last came back with nothing in them. */
    let empty: [number, number] | null = null;
    const nothingCame = () => (empty = [empty?.[0] ?? Date.now(), Date.now()]);
    const sure = () => best.length > 0 && best[0].confidence >= SURE;
    /** Part of an artist's songs may have one that only sounds like the right one. A search would have shown both. */
    const certain = () => sure() && sameName(meant, best[0].candidate);
    const consider = (songs: FoundSong[], as = ways) => {
      signal?.throwIfAborted();
      if (!songs.length) nothingCame();
      for (const s of songs) if (!pool.has(s.id)) pool.set(s.id, s);
      const results = [...pool.values()];
      for (const way of as) {
        const ranked = rankMatches(way, results);
        if (ranked.length && (!best.length || ranked[0].confidence > best[0].confidence)) {
          best = ranked;
          meant = way;
        }
      }
    };
    const artist = ways.find((w) => w.artist)?.artist ?? '';
    const listed = new Set<string>();
    /** Look through what these artists have made. Songs marked explicit are only found this way: the search leaves them out. */
    const lookByArtist = async (ids: string[], each = ALL, as = ways, where = country) => {
      if (!ids.length || !apple.songsBy) return;
      for (const id of ids) listed.add(id);
      consider((await Promise.all(ids.map((id) => this.songsBy(id, each, where, urgent)))).flat(), as);
    };
    const done = (check: boolean) => {
      this.learn(best[0].candidate);
      const settled = this.settle(best, name, check, [...pool.values()]);
      const other = standsInFor(meant.title || meant.text, settled.title);
      return other ? { ...settled, standsInFor: other } : settled;
    };

    // Whose song it is, as far as anybody can tell: the names in the credit, then the title in case the two were written the other way round.
    const credits = ways.filter((w) => w.artist);
    const by = await this.numbersOf(credits.flatMap((w) => namesIn(w.artist)));
    if (by.length) {
      await lookByArtist(by[0], BEST_KNOWN);
      if (!certain()) await lookByArtist(by.flat().slice(0, 3));
    } else {
      const guessed = artist ? null : await this.options.likelyArtist?.(ways[0].title);
      if (guessed) {
        const as = [wanted(ways[0].title, guessed.artist, { seconds: ways[0].seconds })];
        const [theirs = []] = await this.numbersOf(namesIn(guessed.artist));
        await lookByArtist(theirs, BEST_KNOWN, as);
        if (!certain()) await lookByArtist(theirs, ALL, as);
        if (certain()) return done(!guessed.alone);
        best = [];
      }
      const others = await this.numbersOf(artist ? credits.flatMap((w) => namesIn(w.title)) : typed ? ends(ways[0].title) : []);
      await lookByArtist(others.slice(0, 2).flat(), BEST_KNOWN);
    }
    if (certain()) return done(false);
    if (!search) return null;
    signal?.throwIfAborted();

    // Going to the trouble is for nothing while Apple is not answering.
    if (deep && apple.answering && !(await apple.answering(signal))) return this.nothing(name, 'busy');

    // The full name first, then other readings of it, then fewer words. Searches are few, so stop as soon as one fits.
    const idInPool = () => (artist ? [...pool.values()].find((s) => s.artistId && !listed.has(s.artistId) && sharesArtist(artist, s.artist))?.artistId : undefined);
    const tries = [...ways.map((want) => ({ want, text: searchText(want) })), { want: ways[0], text: shorter(ways[0]) }].slice(0, 3);
    for (const { want, text } of tries) {
      const key = text.toLowerCase();
      if (!text || asked.has(key)) continue;
      asked.add(key);
      consider(await this.ask(text, urgent, want.artist ? 12 : 25, signal));
      if (sure()) break;
      const whose = idInPool();
      if (whose) await lookByArtist([whose]);
      if (sure()) break;
    }
    if (deep && !best.length) {
      if (artist && !listed.size && apple.artists) {
        const artists = await apple.artists(artist, country, signal);
        if (!artists.length) nothingCame();
        const found = artists.find((a) => sharesArtist(artist, a.name));
        if (found) await lookByArtist([found.id]);
      }
      // Not sold here, perhaps, though it is elsewhere.
      const abroad = country === 'us' ? 'gb' : 'us';
      if (!best.length && by.length) await lookByArtist(by[0], ALL, ways, abroad);
      if (!best.length) consider(await apple.search(searchText(ways[0]), abroad, { urgent, limit: 12, signal }));
    }
    if (!best.length) {
      // An empty answer may be a refusal, and then nothing was learnt about the song. The first time round it is enough
      // that Apple is answering just now, because the song is asked for again; the second time it is the last word on it.
      const [first, last] = empty ?? [0, 0];
      const refused = empty && (deep ? apple.wasAnswering && !(await apple.wasAnswering(first, last, signal)) : apple.answering && !(await apple.answering(signal)));
      if (refused) return this.nothing(name, 'busy');
      return { ...this.nothing(name, 'not-found'), others: [...pool.values()].slice(0, OTHERS_KEPT) };
    }

    if (!artist) best = await this.preferKnownArtist(best, ways[0].title);
    // With only a title to go on, several artists may have a song called that.
    const rivals = new Set(best.filter((m) => m.confidence >= best[0].confidence - 0.06).map((m) => m.candidate.artist.toLowerCase()));
    return done(best[0].confidence < SURE || (!artist && best[0].confidence < 0.9 && rivals.size > 1));
  }

  /** Who a song is by is worth remembering: the next one by the same people need not be searched for. */
  private learn({ artist, artistId }: FoundSong): void {
    // The number is that of whoever is named first.
    if (artistId) for (const name of namesIn(artist).slice(0, 2)) this.learnt.set(name, artistId);
  }

  /** Apple's numbers for those of these names that it is known for, a group for each name. */
  private async numbersOf(names: string[]): Promise<string[][]> {
    if (!names.length) return [];
    this.numbers ??= this.options.artists?.() ?? Promise.resolve(() => []);
    const table = await this.numbers.catch((): ArtistNumbers => {
      this.numbers = null;
      return () => [];
    });
    return names.map((name) => [...new Set([this.learnt.get(name) ?? [], table(name)].flat())]).filter((ids) => ids.length > 0);
  }

  /** The best-known songs of an artist. Lists wanted within the same moment share their requests. */
  private songsBy(artistId: string, each: number, country: string, urgent?: Urgent): Promise<FoundSong[]> {
    const key = `${each}|${country}|${artistId}`;
    let known = this.lists.get(key) ?? this.lists.get(`${ALL}|${country}|${artistId}`);
    if (!known) {
      const kind = `${each}|${country}`;
      let batch = this.listBatches.get(kind);
      if (!batch) {
        const some = { urgent: new Set<string>(), others: new Set<string>() };
        const answers = this.sleep(15).then(() => {
          this.listBatches.delete(kind);
          return this.askForLists([...some.urgent], [...some.others].filter((id) => !some.urgent.has(id)), each, country);
        });
        this.listBatches.set(kind, (batch = { ...some, answers }));
      }
      batch[urgent?.() ? 'urgent' : 'others'].add(artistId);
      const { answers } = batch;
      known = answers.then(async (groups) => (await groups.get(artistId)!).get(artistId) ?? []);
      keep(this.lists, key, known);
    }
    return known;
  }

  /** What somebody is waiting for goes in a request of its own, and long lists of artists are cut up: the answer to a request is as slow as it is long. */
  private askForLists(urgent: string[], others: string[], each: number, country: string): Map<string, Promise<Map<string, FoundSong[]>>> {
    const groups = new Map<string, Promise<Map<string, FoundSong[]>>>();
    const size = Math.max(Math.ceil(ALL / each), Math.ceil(others.length / SIDE_BY_SIDE));
    const ask = (ids: string[], hurry: boolean) => {
      const answer = this.options.apple.songsBy!(ids, country, { each, urgent: () => hurry });
      for (const id of ids) groups.set(id, answer);
    };
    if (urgent.length) ask(urgent, true);
    for (let i = 0; i < others.length; i += size) ask(others.slice(i, i + size), false);
    return groups;
  }

  private async preferKnownArtist(ranked: Match<FoundSong>[], title: string): Promise<Match<FoundSong>[]> {
    const artist = (await this.options.likelyArtist?.(title))?.artist.toLowerCase();
    if (!artist) return ranked;
    const i = ranked.findIndex((m) => m.confidence >= ranked[0].confidence - 0.06 && m.candidate.artist.toLowerCase().includes(artist));
    return i > 0 ? [ranked[i], ...ranked.slice(0, i), ...ranked.slice(i + 1)] : ranked;
  }

  private ask(text: string, urgent: Urgent | undefined, limit: number, signal?: AbortSignal): Promise<FoundSong[]> {
    const key = `${limit}|${text.toLowerCase()}`;
    let known = this.searches.get(key);
    if (!known) {
      known = this.options.apple.search(text, this.options.country, { urgent, limit, signal });
      this.made++;
      keep(this.searches, key, known);
    }
    return known;
  }

  /** What a service calls its link. Asked once, though a song that has to be searched for comes by twice. */
  private nameOf(provider: LinkProvider, link: ParsedLink): ReturnType<NameLookup> {
    let known = this.names.get(link.url);
    if (!known) {
      const ask = async () => {
        if (Date.now() < (this.resting.get(provider) ?? 0)) throw new LinkError('busy', 'It has asked for a rest');
        try {
          return await this.named({ provider, url: link.url });
        } catch (err) {
          if (err instanceof LinkError && err.reason === 'busy') this.resting.set(provider, Date.now() + REST_MS);
          throw err;
        }
      };
      known = this.nameGate(async () => {
        try {
          return await ask();
        } catch (err) {
          // One that is briefly overloaded gets one more chance.
          if (!(err instanceof LinkError) || err.reason !== 'unreachable') throw err;
          await this.sleep(2500);
          return ask();
        }
      });
      this.names.set(link.url, known);
      known.catch(() => this.names.delete(link.url));
    }
    return known;
  }

  /** Songs wanted by id within the same moment share one request for each country, and only those of a country that does not answer go without. */
  private async byId(link: ParsedLink): Promise<FoundSong | null> {
    if (!this.idBatch) {
      const ids = new Map<string, Set<string>>();
      const answers = this.sleep(15).then(() => {
        this.idBatch = null;
        return new Map([...ids].map(([country, wantedIds]) => [country, this.options.apple.byIds([...wantedIds], country)]));
      });
      this.idBatch = { ids, answers };
    }
    const country = link.country ?? this.options.country;
    this.idBatch.ids.set(country, (this.idBatch.ids.get(country) ?? new Set()).add(link.id));
    return (await (await this.idBatch.answers).get(country)!).get(link.id) ?? null;
  }
}
