import { useEffect, useMemo, useState } from 'react';
import { camelotLabel, shortKeyName, wheelSlots, type MusicalKey } from '../lib/camelot';
import { formatBpm } from '../lib/format';
import { LinkError, PROVIDER_NAME, matchSongs, parseSongLink, resolveSongLink, searchSongs, type KnownSong, type LinkInfo, type SongIndex, type SongLink } from '../lib/links';
import { KeyChip } from './bits';

/** A song chosen as the starting point for suggestions. */
export interface SeedSong {
  title: string;
  artist: string;
  bpm: number;
  key: MusicalKey;
  energy: number;
  /** The link it came from, if any. */
  url?: string;
  /** Where the tempo and key come from. */
  origin: 'database' | 'typed' | 'library';
  /** Set when the song is a saved library track. */
  libraryId?: string;
}

interface Props {
  index: SongIndex | null;
  indexFailed: boolean;
  onPick: (song: SeedSong) => void;
  /** Take a link or a name to the set, where it is found and can be heard. */
  onBring: (text: string) => void;
}

type LinkState =
  | { status: 'reading'; link: SongLink }
  | { status: 'read'; link: SongLink; info: LinkInfo }
  | { status: 'failed'; link: SongLink; reason: LinkError['reason'] };

const KEY_CHOICES = wheelSlots()
  .map((slot) => ({ value: camelotLabel(slot.key), key: slot.key, n: slot.code.n, letter: slot.code.letter }))
  .sort((x, y) => x.n - y.n || x.letter.localeCompare(y.letter));

function SongRows({ songs, onPick, url }: { songs: KnownSong[]; onPick: (song: SeedSong) => void; url?: string }) {
  return (
    <ul className="picker-results">
      {songs.map((m, i) => (
        <li key={`${m.title}|${m.artist}|${i}`}>
          <button type="button" onClick={() => onPick({ title: m.title, artist: m.artist, bpm: m.bpm, key: m.key, energy: m.energy, url, origin: 'database' })}>
            <strong translate="no">{m.title}</strong>
            <span translate="no">{m.artist}</span>
            <span className="mono">{formatBpm(m.bpm)}</span>
            <KeyChip musicalKey={m.key} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Tempo and key typed in by hand, for songs the database does not know. */
function TypedSong({ title, artist, url, onPick }: { title: string; artist: string; url?: string; onPick: (song: SeedSong) => void }) {
  const [name, setName] = useState(title);
  const [by, setBy] = useState(artist);
  const [bpm, setBpm] = useState('');
  const [key, setKey] = useState('8A');
  const [energy, setEnergy] = useState('6');

  useEffect(() => {
    setName(title);
    setBy(artist);
  }, [title, artist]);

  const tempo = Number(bpm);
  const valid = name.trim().length > 0 && Number.isFinite(tempo) && tempo >= 40 && tempo <= 220;

  return (
    <form
      className="typed-song"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const choice = KEY_CHOICES.find((k) => k.value === key) ?? KEY_CHOICES[0];
        onPick({ title: name.trim(), artist: by.trim(), bpm: Math.round(tempo * 10) / 10, key: choice.key, energy: Number(energy), url, origin: 'typed' });
      }}
    >
      <label className="field" htmlFor="typed-title">
        <span>Song</span>
        <input id="typed-title" type="text" value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field" htmlFor="typed-artist">
        <span>Artist (optional)</span>
        <input id="typed-artist" type="text" value={by} autoComplete="off" onChange={(e) => setBy(e.target.value)} />
      </label>
      <label className="field typed-small" htmlFor="typed-bpm">
        <span>Tempo, BPM</span>
        <input id="typed-bpm" type="number" inputMode="decimal" min={40} max={220} step="0.1" value={bpm} placeholder="e.g. 124" onChange={(e) => setBpm(e.target.value)} />
      </label>
      <label className="field typed-small" htmlFor="typed-key">
        <span>Key</span>
        <select id="typed-key" value={key} onChange={(e) => setKey(e.target.value)}>
          {KEY_CHOICES.map((k) => (
            <option key={k.value} value={k.value}>
              {k.value} · {shortKeyName(k.key)}
            </option>
          ))}
        </select>
      </label>
      <label className="field typed-small" htmlFor="typed-energy">
        <span>Energy, 1–10</span>
        <select id="typed-energy" value={energy} onChange={(e) => setEnergy(e.target.value)}>
          {Array.from({ length: 10 }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button" disabled={!valid}>
        Use this song
      </button>
    </form>
  );
}

/** What a name alone cannot do: be heard. */
function HearIt({ onPress }: { onPress: () => void }) {
  return (
    <p className="picker-hear">
      <button type="button" className="button button-primary" onClick={onPress}>
        Hear it in your set
      </button>
      <span className="fine">There this page finds a clip of the song, measures its speed and key by listening, and plays it into your other songs.</span>
    </p>
  );
}

export function SongPicker({ index, indexFailed, onPick, onBring }: Props) {
  const [query, setQuery] = useState('');
  const [linkState, setLinkState] = useState<LinkState | null>(null);

  const link = useMemo(() => parseSongLink(query), [query]);
  const linkUrl = link?.url ?? null;
  const looksLikeUrl = /^https?:\/\//i.test(query.trim());

  // Ask the service what the link points to. Only the link itself is sent.
  useEffect(() => {
    if (!link) {
      setLinkState(null);
      return;
    }
    let alive = true;
    setLinkState({ status: 'reading', link });
    resolveSongLink(link)
      .then((info) => alive && setLinkState({ status: 'read', link, info }))
      .catch((err: unknown) => alive && setLinkState({ status: 'failed', link, reason: err instanceof LinkError ? err.reason : 'unreachable' }));
    return () => {
      alive = false;
    };
    // The tidied link is the identity; the object is rebuilt on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkUrl]);

  const text = query.trim();
  const found = useMemo(() => (index && !looksLikeUrl && text.length >= 2 ? searchSongs(index, text) : []), [index, looksLikeUrl, text]);
  const linkMatches = useMemo(
    () => (index && linkState?.status === 'read' ? matchSongs(index, linkState.info.title, linkState.info.artist).map((m) => m.song) : []),
    [index, linkState],
  );

  const pick = (song: SeedSong) => {
    onPick(song);
    setQuery('');
  };

  const waitingForIndex = !index && !indexFailed;

  return (
    <div className="picker">
      <label className="field" htmlFor="song-search">
        <span>Type a song’s name, or paste a Spotify, YouTube or SoundCloud link</span>
        <input id="song-search" type="search" value={query} placeholder="Title, artist or link" autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
      </label>

      {looksLikeUrl && !link && <p className="fine">That is not a song link this page can read. Paste a link to one track on Spotify, YouTube or SoundCloud, or type the song’s name.</p>}

      {linkState?.status === 'reading' && (
        <p className="fine" role="status">
          Asking {PROVIDER_NAME[linkState.link.provider]} what this link is…
        </p>
      )}

      {linkState?.status === 'read' && (
        <div className="picker-found" role="status">
          <p>
            {PROVIDER_NAME[linkState.link.provider]} says this is <strong>{linkState.info.title}</strong>
            {linkState.info.artist ? ` by ${linkState.info.artist}` : ''}.
          </p>
          <HearIt onPress={() => onBring(linkState.link.url)} />
          {waitingForIndex ? (
            <p className="fine">Loading the song database…</p>
          ) : linkMatches.length > 0 ? (
            <>
              <p className="fine">{linkMatches.length === 1 ? 'Or choose it here to see which songs go with it:' : 'Or choose the right version here to see which songs go with it:'}</p>
              <SongRows songs={linkMatches} onPick={pick} url={linkState.link.url} />
              <details className="picker-more">
                <summary>Not the right song? Enter its tempo and key</summary>
                <TypedSong title={linkState.info.title} artist={linkState.info.artist} url={linkState.link.url} onPick={pick} />
              </details>
            </>
          ) : (
            <>
              <p className="fine">It is not in this page’s own song database, which stops at early 2020. To see which songs go with it, enter its tempo and key:</p>
              <TypedSong title={linkState.info.title} artist={linkState.info.artist} url={linkState.link.url} onPick={pick} />
            </>
          )}
        </div>
      )}

      {linkState?.status === 'failed' && (
        <div className="picker-found" role="status">
          <p>
            {linkState.reason === 'rejected'
              ? `${PROVIDER_NAME[linkState.link.provider]} does not recognise that link. It may be private, removed or mistyped.`
              : `${PROVIDER_NAME[linkState.link.provider]} could not be reached from this page, so the link’s song name is unknown.`}{' '}
            Type the song’s name in the box above, or enter its details here.
          </p>
          <TypedSong title="" artist="" url={linkState.link.url} onPick={pick} />
        </div>
      )}

      {!looksLikeUrl && text.length >= 2 && (
        <>
          {waitingForIndex && <p className="fine">Loading the song database…</p>}
          {indexFailed && <p className="fine">The song database could not be loaded.</p>}
          {found.length > 0 && <SongRows songs={found} onPick={pick} />}
          {(indexFailed || (index && found.length === 0)) && (
            <div className="picker-found">
              {index && <p>This page’s own song database, which stops at early 2020, has nothing called “{text}”.</p>}
              <HearIt onPress={() => onBring(text)} />
              <p className="fine">Or enter its tempo and key to see which songs go with it:</p>
              <TypedSong title={text} artist="" onPick={pick} />
            </div>
          )}
        </>
      )}

      <p className="fine">A link that you paste here is sent to the service it belongs to, to ask what the song is called, and nowhere else.</p>
    </div>
  );
}
