import { useEffect, useMemo, useState } from 'react';
import type { MusicalKey } from '../lib/camelot';
import { formatBpm } from '../lib/format';
import { linkId, type LibraryTrack } from '../lib/library';
import { loadSongIndex, type SongIndex } from '../lib/links';
import { catalogFromLibrary, recommend, type Catalog, type Direction, type Seed } from '../lib/recommend';
import type { TrackAnalysis } from '../lib/types';
import { fromCatalog, fromTrack, type NewSong } from '../set/model';
import { CamelotWheel } from './CamelotWheel';
import { SongPicker, type SeedSong } from './SongPicker';
import { EnergyMeter, KeyChip, Segmented } from './bits';

interface DeckSeed {
  title: string;
  analysis: TrackAnalysis;
  /** Set when the deck holds a saved library track. */
  libraryId: string | null;
}

interface Props {
  catalog: Catalog | null;
  catalogError: string | null;
  deckA: DeckSeed | null;
  deckB: DeckSeed | null;
  keyLock: boolean;
  library: LibraryTrack[];
  onLoad: (id: string, deck: 'A' | 'B') => void;
  /** Put songs into the set. Says how many are new there. */
  onAddToSet: (songs: NewSong[]) => number;
  /** Keep a picked song in the library. Resolves to false if it could not be saved. */
  onSaveSong: (song: SeedSong) => Promise<boolean>;
  /** A song chosen elsewhere on the page to start from; a new nonce applies it. */
  seedRequest: { song: SeedSong; nonce: number } | null;
}

type SeedSource = 'B' | 'A' | 'song';
type Pool = 'catalog' | 'library';

const GENRE_LABEL: Record<string, string> = { edm: 'EDM', latin: 'Latin', pop: 'Pop', 'r&b': 'R&B', rap: 'Rap', rock: 'Rock' };

export function Recommendations({ catalog, catalogError, deckA, deckB, keyLock, library, onLoad, onAddToSet, onSaveSong, seedRequest }: Props) {
  const [source, setSource] = useState<SeedSource>('B');
  const [song, setSong] = useState<SeedSong | null>(null);
  const [pool, setPool] = useState<Pool>('catalog');
  const [direction, setDirection] = useState<Direction>('hold');
  const [genres, setGenres] = useState<string[]>([]);
  const [index, setIndex] = useState<SongIndex | null>(null);
  const [indexFailed, setIndexFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [toSet, setToSet] = useState('');

  // Start the song picker on something recognisable rather than an empty box.
  useEffect(() => {
    if (!catalog || song) return;
    const s = catalog.songs.find((c) => c.title === "Don't Start Now") ?? catalog.songs[0];
    if (s) setSong({ title: s.title, artist: s.artist, bpm: s.bpm, key: s.key, energy: s.energy, origin: 'database' });
  }, [catalog, song]);

  useEffect(() => {
    if (!seedRequest) return;
    setSong(seedRequest.song);
    setSource('song');
    setSaveFailed(false);
  }, [seedRequest]);

  // The full song database is large, so fetch it only once someone picks a song by name or link.
  useEffect(() => {
    if (source !== 'song' || index || indexFailed) return;
    let alive = true;
    loadSongIndex()
      .then((i) => alive && setIndex(i))
      .catch(() => alive && setIndexFailed(true));
    return () => {
      alive = false;
    };
  }, [source, index, indexFailed]);

  const deck = source === 'A' ? deckA : source === 'B' ? deckB : null;
  const seed: (Seed & { title: string; key: MusicalKey }) | null = useMemo(() => {
    if (source === 'song') {
      return song ? { title: song.artist ? `${song.title} by ${song.artist}` : song.title, bpm: song.bpm, key: song.key, energy: song.energy } : null;
    }
    return deck ? { title: deck.title, bpm: deck.analysis.bpm, key: deck.analysis.key, energy: deck.analysis.energy } : null;
  }, [source, song, deck]);

  const libraryCatalog = useMemo(() => catalogFromLibrary(library), [library]);
  const songId = song ? (song.libraryId ?? linkId(song)) : null;
  const seedLibraryId = source === 'song' ? songId : (deck?.libraryId ?? null);

  const results = useMemo(() => {
    if (!seed) return [];
    const exclude = source === 'song' && song ? { title: song.title, artist: song.artist } : undefined;
    if (pool === 'library') {
      return recommend(libraryCatalog, seed, { direction, genres: [], keyLock, limit: 12, exclude, skip: (s) => library[s.id]?.id === seedLibraryId });
    }
    return catalog ? recommend(catalog, seed, { direction, genres, keyLock, limit: 12, exclude }) : [];
  }, [catalog, libraryCatalog, library, pool, seed, direction, genres, keyLock, source, song, seedLibraryId]);

  const songSaved = source === 'song' && library.some((t) => t.id === songId);

  return (
    <section className="next" aria-labelledby="next-title">
      <header className="next-head">
        <div>
          <p className="eyebrow">What to play next</p>
          <h2 id="next-title">{seed ? <>Songs that mix out of {seed.title}</> : 'Songs that mix well'}</h2>
        </div>
        {seed && (
          <p className="next-seed">
            <span className="mono">{formatBpm(seed.bpm)} BPM</span>
            <KeyChip musicalKey={seed.key} withName />
            <span className="mono">Energy {seed.energy}</span>
            {source === 'song' &&
              song &&
              (songSaved ? (
                <span className="pill">In your library</span>
              ) : (
                <button
                  type="button"
                  className="button button-quiet"
                  onClick={() => {
                    setSaveFailed(false);
                    void onSaveSong(song).then((ok) => setSaveFailed(!ok));
                  }}
                >
                  Save to library
                </button>
              ))}
          </p>
        )}
      </header>
      {saveFailed && (
        <p className="deck-error" role="alert">
          That song could not be saved to your library.
        </p>
      )}

      <div className="next-controls">
        <Segmented
          label="Which track to follow"
          value={source}
          onChange={setSource}
          options={[
            { value: 'B', label: 'After deck B' },
            { value: 'A', label: 'After deck A' },
            { value: 'song', label: 'After a song I pick' },
          ]}
        />
        <Segmented
          label="What the next track should do"
          value={direction}
          onChange={setDirection}
          options={[
            { value: 'hold', label: 'Hold the energy' },
            { value: 'lift', label: 'Lift it' },
            { value: 'cool', label: 'Cool it down' },
          ]}
        />
        <Segmented
          label="Where suggestions come from"
          value={pool}
          onChange={setPool}
          options={[
            { value: 'catalog', label: 'From the song catalog' },
            { value: 'library', label: `From my library (${library.length})` },
          ]}
        />
        {pool === 'catalog' && (
          <div className="chips" role="group" aria-label="Genres">
            <button type="button" className={genres.length === 0 ? 'on' : ''} aria-pressed={genres.length === 0} onClick={() => setGenres([])}>
              All genres
            </button>
            {(catalog?.genres ?? []).map((g) => {
              const on = genres.includes(g);
              return (
                <button key={g} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => setGenres(on ? genres.filter((x) => x !== g) : [...genres, g])}>
                  {GENRE_LABEL[g] ?? g}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {source === 'song' && (
        <SongPicker
          index={index}
          indexFailed={indexFailed}
          onPick={(picked) => {
            setSong(picked);
            setSaveFailed(false);
          }}
        />
      )}

      <div className="next-body">
        <div>
          {pool === 'library' && library.length === 0 ? (
            <p className="fine">Your library is empty. Add tracks in “Your library” above and they will be ranked here.</p>
          ) : pool === 'catalog' && catalogError ? (
            <p className="deck-error" role="alert">
              {catalogError}
            </p>
          ) : pool === 'catalog' && !catalog ? (
            <p className="fine">Loading the song catalog…</p>
          ) : !seed ? (
            <p className="fine">{source === 'song' ? 'Pick a song above to see what goes with it.' : `Suggestions appear once a song is loaded on deck ${source}.`}</p>
          ) : results.length === 0 ? (
            <p className="fine">
              {pool === 'library'
                ? 'Nothing else in your library is within 8% of this tempo. Add more tracks, or switch to the song catalog.'
                : 'Nothing in the catalog is within 8% of this tempo for the genres selected. Widen the genres or change direction.'}
            </p>
          ) : (
            <>
            <p className="fine" role="status">
              {toSet && (
                <>
                  {toSet} <a href="#set">Go to your set and hear it</a>
                </>
              )}
            </p>
            <ol className={`recs ${pool === 'library' ? 'recs-library' : ''}`}>
              {results.map((r) => {
                const saved = pool === 'library' ? library[r.song.id] : undefined;
                return (
                  <li key={saved?.id ?? r.song.id}>
                    <span className="rec-score" title="How well tempo, key and energy fit">
                      {Math.round(r.score)}
                    </span>
                    <div className="rec-main">
                      <strong>{r.song.title}</strong>
                      <span>{[r.song.artist, r.song.year ? String(r.song.year) : '', r.song.subgenre].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="rec-facts">
                      <span className="mono rec-bpm">{formatBpm(r.song.bpm)}</span>
                      <KeyChip musicalKey={r.soundingKey} />
                      <EnergyMeter level={r.song.energy} />
                    </div>
                    <div className="rec-why">
                      <span className={`pill ${r.relation.score < 0.55 ? 'pill-warn' : ''}`}>{r.relation.label}</span>
                      <span>
                        {r.reasons[1]} · {r.reasons[2]}
                      </span>
                      <em>{r.technique}</em>
                    </div>
                    <div className="library-row-actions">
                      {saved?.hasAudio && (
                        <>
                          <button type="button" className="deck-pick deck-pick-a" onClick={() => onLoad(saved.id, 'A')}>
                            <span className="visually-hidden">Load {saved.title} on deck </span>A
                          </button>
                          <button type="button" className="deck-pick deck-pick-b" onClick={() => onLoad(saved.id, 'B')}>
                            <span className="visually-hidden">Load {saved.title} on deck </span>B
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => setToSet(`“${r.song.title}” is in your set ${onAddToSet([saved ? fromTrack(saved) : fromCatalog(r.song)]) ? 'now' : 'already'}.`)}
                      >
                        Add to set<span className="visually-hidden">: {r.song.title}</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
            </>
          )}
        </div>

        <aside className="next-side">
          {seed && <CamelotWheel current={seed.key} />}
          <ul className="legend">
            <li>
              <b>Same number</b> Same key, or its relative major or minor. Safest.
            </li>
            <li>
              <b>One step round</b> A fifth up lifts, a fifth down relaxes.
            </li>
            <li>
              <b>Two steps up</b> The energy boost. Use it once, not every mix.
            </li>
          </ul>
          <p className="fine">
            {pool === 'library'
              ? 'Ranked from the tracks saved in your library, using the tempo, key and energy this app measured or you entered.'
              : `${catalog ? `${catalog.songs.length.toLocaleString('en-US')} songs` : 'Songs'} with tempo, key and energy from Spotify’s audio features, collected in January 2020.`}{' '}
            Automatic key detection is right most of the time, not always, so check by ear before you rely on it.
          </p>
        </aside>
      </div>
    </section>
  );
}
