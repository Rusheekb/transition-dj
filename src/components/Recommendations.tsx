import { useEffect, useMemo, useState } from 'react';
import type { MusicalKey } from '../lib/camelot';
import { formatBpm } from '../lib/format';
import { recommend, searchCatalog, type Catalog, type CatalogSong, type Direction, type Seed } from '../lib/recommend';
import type { TrackAnalysis } from '../lib/types';
import { CamelotWheel } from './CamelotWheel';
import { EnergyMeter, KeyChip, Segmented } from './bits';

interface DeckSeed {
  title: string;
  analysis: TrackAnalysis;
}

interface Props {
  catalog: Catalog | null;
  catalogError: string | null;
  deckA: DeckSeed | null;
  deckB: DeckSeed | null;
  keyLock: boolean;
}

type SeedSource = 'B' | 'A' | 'song';

const GENRE_LABEL: Record<string, string> = { edm: 'EDM', latin: 'Latin', pop: 'Pop', 'r&b': 'R&B', rap: 'Rap', rock: 'Rock' };

export function Recommendations({ catalog, catalogError, deckA, deckB, keyLock }: Props) {
  const [source, setSource] = useState<SeedSource>('B');
  const [song, setSong] = useState<CatalogSong | null>(null);
  const [query, setQuery] = useState('');
  const [direction, setDirection] = useState<Direction>('hold');
  const [genres, setGenres] = useState<string[]>([]);

  // Start the song picker on something recognisable rather than an empty box.
  useEffect(() => {
    if (catalog && !song) setSong(catalog.songs.find((s) => s.title === "Don't Start Now") ?? catalog.songs[0]);
  }, [catalog, song]);

  const deck = source === 'A' ? deckA : source === 'B' ? deckB : null;
  const seed: (Seed & { title: string; key: MusicalKey }) | null = useMemo(() => {
    if (source === 'song') return song ? { title: `${song.title} by ${song.artist}`, bpm: song.bpm, key: song.key, energy: song.energy } : null;
    return deck ? { title: deck.title, bpm: deck.analysis.bpm, key: deck.analysis.key, energy: deck.analysis.energy } : null;
  }, [source, song, deck]);

  const results = useMemo(() => {
    if (!catalog || !seed) return [];
    return recommend(catalog, seed, {
      direction,
      genres,
      keyLock,
      limit: 12,
      exclude: source === 'song' && song ? { title: song.title, artist: song.artist } : undefined,
    });
  }, [catalog, seed, direction, genres, keyLock, source, song]);

  const matches = useMemo(() => (catalog && query.trim().length >= 2 ? searchCatalog(catalog, query) : []), [catalog, query]);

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
          </p>
        )}
      </header>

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
      </div>

      {source === 'song' && (
        <div className="picker">
          <label className="field field-wide" htmlFor="song-search">
            <span>Find a song in the catalog</span>
            <input id="song-search" type="search" value={query} placeholder="Title or artist" autoComplete="off" onChange={(e) => setQuery(e.target.value)} />
          </label>
          {matches.length > 0 && (
            <ul className="picker-results">
              {matches.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSong(m);
                      setQuery('');
                    }}
                  >
                    <strong>{m.title}</strong>
                    <span>{m.artist}</span>
                    <span className="mono">{formatBpm(m.bpm)}</span>
                    <KeyChip musicalKey={m.key} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {query.trim().length >= 2 && matches.length === 0 && <p className="fine">No song in the catalog matches “{query.trim()}”.</p>}
        </div>
      )}

      <div className="next-body">
        <div>
          {catalogError ? (
            <p className="deck-error" role="alert">
              {catalogError}
            </p>
          ) : !catalog ? (
            <p className="fine">Loading the song catalog…</p>
          ) : results.length === 0 ? (
            <p className="fine">Nothing in the catalog is within 8% of this tempo for the genres selected. Widen the genres or change direction.</p>
          ) : (
            <ol className="recs">
              {results.map((r) => (
                <li key={r.song.id}>
                  <span className="rec-score" title="How well tempo, key and energy fit">
                    {Math.round(r.score)}
                  </span>
                  <div className="rec-main">
                    <strong>{r.song.title}</strong>
                    <span>
                      {r.song.artist}
                      {r.song.year ? ` · ${r.song.year}` : ''} · {r.song.subgenre}
                    </span>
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
                </li>
              ))}
            </ol>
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
            {catalog ? `${catalog.songs.length.toLocaleString('en-US')} songs` : 'Songs'} with tempo, key and energy from Spotify’s audio features, collected in January 2020.
            Automatic key detection is right most of the time, not always, so check by ear before you rely on it.
          </p>
        </aside>
      </div>
    </section>
  );
}
