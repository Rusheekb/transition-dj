import type { IntakeSong, ParsedLink } from './intake';
import { LinkError, readLinkInfo, resolveSongLink, stripUploadNoise, type LinkInfo, type LinkProvider } from './links';
import { SURE, rankMatches, searchText, sharesArtist, standsInFor, type Match, type Wanted } from './match';
import { SourceError, type AppleSource, type FoundSong } from './sources/apple';

/**
 * From something pasted to a song that can be played.
 *
 * A link is asked for its name where its service allows that, the name is
 * looked for in Apple's catalogue, and the results are scored against what was
 * asked. Songs are independent: each one resolves, or says why it could not,
 * without holding up the others.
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
  /** Too many requests from this connection; it passes by itself. */
  | 'busy'
  /** No answer: offline or blocked. */
  | 'offline';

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

type NameLookup = (link: { provider: LinkProvider; url: string }) => Promise<LinkInfo & { raw?: string; by?: string }>;

export interface ResolverOptions {
  apple: Pick<AppleSource, 'search' | 'byIds'> & Partial<Pick<AppleSource, 'songsBy' | 'artists' | 'answering' | 'wasAnswering'>>;
  country: string;
  nameOf?: NameLookup;
  /** The best-known artist for a title, when only the title is known. */
  likelyArtist?: (title: string) => string | null;
  sleep?: (ms: number) => Promise<void>;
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
  /** Answers with something in them. An empty one may mean anything, so it is never kept. */
  private searches = new Map<string, Promise<FoundSong[]>>();
  private artistSongs = new Map<string, Promise<FoundSong[]>>();
  private made = 0;
  private idBatch: { ids: Map<string, Set<string>>; answers: Promise<Map<string, Promise<Map<string, FoundSong>>>> } | null = null;
  private sleep: (ms: number) => Promise<void>;

  constructor(private options: ResolverOptions) {
    this.named = options.nameOf ?? ((link) => resolveSongLink(link));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Find the song that was meant. Never rejects unless `signal` is aborted.
   *
   * `deep` goes to more trouble over one that was not found: the artist's whole
   * list, and another country. It takes several requests, so it is best left
   * until the other songs have had their turn.
   */
  async resolve(song: IntakeSong, { urgent = false, deep = false, signal }: { urgent?: boolean; deep?: boolean; signal?: AbortSignal } = {}): Promise<Resolution> {
    const name = { title: song.title, artist: song.artist };
    try {
      if (song.link?.service === 'apple') {
        const exact = await this.byId(song.link);
        if (exact) return this.settle([{ candidate: exact, confidence: 1 }], name, false);
        // Not sold in this country any more: fall back to the name, if there is one.
        if (!song.title) return this.nothing(name, 'bad-link');
      }

      let ways: Wanted[] = [];
      const extra = { seconds: song.seconds, isrc: song.isrc };
      if (song.title) ways = song.artist ? [wanted(song.title, song.artist, { ...extra, text: song.text })] : [{ ...words(song.title), ...extra, text: song.text || song.title }];
      const provider = song.link && NAMED[song.link.service];
      if (provider && song.link && (!song.title || !song.artist || song.link.slug)) {
        // Words beside a link are a hint, and the words inside one are only a slug; the service knows better.
        const info = await this.nameOf(provider, song.link).catch((e: unknown) => {
          if (!ways.length) throw e;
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
      return await this.find(ways, name, urgent, deep, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof LinkError) return this.nothing(name, err.reason === 'rejected' ? 'bad-link' : 'offline');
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
    return this.ask(text, true, 25, signal);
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

  private async find(ways: Wanted[], name: { title: string; artist: string }, urgent: boolean, deep: boolean, signal?: AbortSignal): Promise<Resolution> {
    const pool = new Map<string, FoundSong>();
    let best: Match<FoundSong>[] = [];
    let meant = ways[0];
    const asked = new Set<string>();
    /** When answers first and last came back with nothing in them. */
    let empty: [number, number] | null = null;
    const nothingCame = () => (empty = [empty?.[0] ?? Date.now(), Date.now()]);
    const sure = () => best.length > 0 && best[0].confidence >= SURE;
    const consider = (songs: FoundSong[]) => {
      if (!songs.length) nothingCame();
      for (const s of songs) if (!pool.has(s.id)) pool.set(s.id, s);
      const results = [...pool.values()];
      for (const way of ways) {
        const ranked = rankMatches(way, results);
        if (ranked.length && (!best.length || ranked[0].confidence > best[0].confidence)) {
          best = ranked;
          meant = way;
        }
      }
    };
    const artist = ways.find((w) => w.artist)?.artist ?? '';
    /** The search leaves out songs marked explicit, so look through everything the artist has. */
    const lookByArtist = async (id: string | undefined) => {
      if (id && this.options.apple.songsBy) consider(await this.songsBy(id, signal));
    };
    const idInPool = () => (artist ? [...pool.values()].find((s) => s.artistId && sharesArtist(artist, s.artist))?.artistId : undefined);

    // Going to the trouble is for nothing while Apple is not answering.
    const { apple } = this.options;
    if (deep && apple.answering && !(await apple.answering(signal))) return this.nothing(name, 'busy');

    // The full name first, then other readings of it, then fewer words. Each search costs part of a small allowance, so stop as soon as one fits.
    const tries = [...ways.map((want) => ({ want, text: searchText(want) })), { want: ways[0], text: shorter(ways[0]) }].slice(0, 3);
    let known: string | undefined;
    for (const { want, text } of tries) {
      const key = text.toLowerCase();
      if (!text || asked.has(key)) continue;
      asked.add(key);
      consider(await this.ask(text, urgent, want.artist ? 12 : 25, signal));
      if (sure()) break;
      if (!known && (known = idInPool())) await lookByArtist(known);
      if (sure()) break;
    }
    if (deep && !best.length) {
      if (artist && !known && this.options.apple.artists) {
        const artists = await this.options.apple.artists(artist, this.options.country, signal);
        if (!artists.length) nothingCame();
        await lookByArtist(artists.find((a) => sharesArtist(artist, a.name))?.id);
      }
      // Not sold here, perhaps, though it is elsewhere.
      if (!best.length) consider(await this.options.apple.search(searchText(ways[0]), this.options.country === 'us' ? 'gb' : 'us', { urgent, limit: 12, signal }));
    }
    const rest = [...pool.values()];
    if (!best.length) {
      // An empty answer may be a refusal, and then nothing was learnt about the song. The first time round it is enough
      // that Apple is answering just now, because the song is asked for again; the second time it is the last word on it.
      const [first, last] = empty ?? [0, 0];
      const refused = empty && (deep ? apple.wasAnswering && !(await apple.wasAnswering(first, last, signal)) : apple.answering && !(await apple.answering(signal)));
      if (refused) return this.nothing(name, 'busy');
      return { ...this.nothing(name, 'not-found'), others: rest.slice(0, OTHERS_KEPT) };
    }

    const artistKnown = ways.some((w) => w.artist);
    if (!artistKnown) best = this.preferKnownArtist(best, ways[0].title);
    // With only a title to go on, several artists may have a song called that.
    const rivals = new Set(best.filter((m) => m.confidence >= best[0].confidence - 0.06).map((m) => m.candidate.artist.toLowerCase()));
    const settled = this.settle(best, name, best[0].confidence < SURE || (!artistKnown && best[0].confidence < 0.9 && rivals.size > 1), rest);
    const other = standsInFor(meant.title || meant.text, settled.title);
    return other ? { ...settled, standsInFor: other } : settled;
  }

  private songsBy(artistId: string, signal?: AbortSignal): Promise<FoundSong[]> {
    let known = this.artistSongs.get(artistId);
    if (!known) {
      known = this.options.apple.songsBy!(artistId, this.options.country, signal);
      keep(this.artistSongs, artistId, known);
    }
    return known;
  }

  private preferKnownArtist(ranked: Match<FoundSong>[], title: string): Match<FoundSong>[] {
    const artist = this.options.likelyArtist?.(title)?.toLowerCase();
    if (!artist) return ranked;
    const i = ranked.findIndex((m) => m.confidence >= ranked[0].confidence - 0.06 && m.candidate.artist.toLowerCase().includes(artist));
    return i > 0 ? [ranked[i], ...ranked.slice(0, i), ...ranked.slice(i + 1)] : ranked;
  }

  private ask(text: string, urgent: boolean, limit: number, signal?: AbortSignal): Promise<FoundSong[]> {
    const key = `${limit}|${text.toLowerCase()}`;
    let known = this.searches.get(key);
    if (!known) {
      known = this.options.apple.search(text, this.options.country, { urgent, limit, signal });
      this.made++;
      keep(this.searches, key, known);
    }
    return known;
  }

  private async nameOf(provider: LinkProvider, link: ParsedLink): Promise<LinkInfo & { raw?: string; by?: string }> {
    return this.nameGate(async () => {
      try {
        return await this.named({ provider, url: link.url });
      } catch (err) {
        // A service that is briefly overloaded gets one more chance.
        if (!(err instanceof LinkError) || err.reason !== 'unreachable') throw err;
        await this.sleep(2500);
        return this.named({ provider, url: link.url });
      }
    });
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
