import { useMemo, useState } from 'react';
import { toCamelot } from '../lib/camelot';
import { filesFromDrop } from '../lib/dropFiles';
import { formatBpm, formatTime } from '../lib/format';
import type { LibraryTrack } from '../lib/library';
import { plainWords } from '../lib/links';
import { fromTrack, type NewSong } from '../set/model';
import type { LibraryState } from '../useLibrary';
import { EnergyMeter, KeyChip } from './bits';

interface Props {
  library: LibraryState;
  /** Ids of the saved tracks on deck A and deck B right now. */
  onDeck: { a: string | null; b: string | null };
  onLoad: (id: string, deck: 'A' | 'B') => void;
  /** Put songs into the set. Says how many are new there. */
  onAddToSet: (songs: NewSong[]) => number;
  /** Use a saved song as the starting point for suggestions. */
  onSuggest: (track: LibraryTrack) => void;
}

type SortBy = 'added' | 'title' | 'tempo' | 'key';

const ACCEPT = 'audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif';

function megabytes(bytes: number): string {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

function sorted(tracks: LibraryTrack[], by: SortBy): LibraryTrack[] {
  const list = [...tracks];
  if (by === 'title') list.sort((x, y) => (x.artist || x.title).localeCompare(y.artist || y.title) || x.title.localeCompare(y.title));
  else if (by === 'tempo') list.sort((x, y) => x.bpm - y.bpm);
  else if (by === 'key') {
    // Round the Camelot wheel, minor before major, so neighbours in the list mix with each other.
    const rank = (t: LibraryTrack) => {
      const c = toCamelot(t.key);
      return c.n * 2 + (c.letter === 'B' ? 1 : 0);
    };
    list.sort((x, y) => rank(x) - rank(y) || x.bpm - y.bpm);
  }
  return list;
}

export function Library({ library, onDeck, onLoad, onAddToSet, onSuggest }: Props) {
  const { tracks, importing } = library;
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState('');
  const [sortBy, setSortBy] = useState<SortBy>('added');
  const [confirmClear, setConfirmClear] = useState(false);
  const [toSet, setToSet] = useState('');
  const addToSet = (some: LibraryTrack[]) => {
    const n = onAddToSet(some.map(fromTrack));
    setToSet(n === 0 ? (some.length === 1 ? `“${some[0].title}” is in your set already.` : 'All of these are in your set already.') : n === 1 ? `“${some.length === 1 ? some[0].title : '1 track'}” is in your set now.` : `${n} tracks are in your set now.`);
  };

  const shown = useMemo(() => {
    const words = plainWords(filter).split(' ').filter(Boolean);
    const hits = words.length ? tracks.filter((t) => words.every((w) => plainWords(`${t.title} ${t.artist} ${t.fileName ?? ''}`).includes(w))) : tracks;
    return sorted(hits, sortBy);
  }, [tracks, filter, sortBy]);

  const playable = tracks.filter((t) => t.hasAudio).length;
  const percent = importing ? Math.round(((importing.done + importing.fraction) / importing.total) * 100) : 0;

  return (
    <section
      className={`library ${dragging ? 'library-drop' : ''}`}
      aria-labelledby="library-title"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void filesFromDrop(e.dataTransfer).then(library.addFiles);
      }}
    >
      <header className="next-head">
        <div>
          <p className="eyebrow">Your library</p>
          <h2 id="library-title">
            {tracks.length === 0 ? 'Analyse your tracks once, pick them from a list after that' : `${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'} ready to mix`}
          </h2>
        </div>
        <div className="library-actions">
          <label className="button" htmlFor="library-files">
            Add files
            <input
              id="library-files"
              type="file"
              multiple
              accept={ACCEPT}
              className="visually-hidden"
              onChange={(e) => {
                library.addFiles(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </label>
          <label className="button" htmlFor="library-folder">
            Add a folder
            <input
              id="library-folder"
              type="file"
              multiple
              className="visually-hidden"
              // Not in React's types: lets the picker choose a whole folder.
              {...({ webkitdirectory: '' } as object)}
              onChange={(e) => {
                library.addFiles(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </header>

      {importing && (
        <div className="library-import" role="status">
          <div className="deck-busy-bar">
            <i style={{ width: `${percent}%` }} />
          </div>
          <span>
            Analysing {importing.done + 1} of {importing.total}: {importing.name}
          </span>
          <button type="button" className="button button-quiet" onClick={library.cancelImport}>
            Stop after this one
          </button>
        </div>
      )}

      {(library.lastImport || library.problems.length > 0) && !importing && (
        <div className="library-report" role="status">
          {library.lastImport && <p>{library.lastImport}</p>}
          {library.problems.length > 0 && (
            <ul>
              {library.problems.slice(0, 6).map((p) => (
                <li key={p}>{p}</li>
              ))}
              {library.problems.length > 6 && <li>…and {library.problems.length - 6} more.</li>}
            </ul>
          )}
          <button type="button" className="button button-quiet" onClick={library.dismissProblems}>
            Dismiss
          </button>
        </div>
      )}

      {tracks.length === 0 ? (
        <p className="library-empty">
          Add files or a whole folder, or drop them here. Each track is analysed once and kept in this browser, so next time you
          choose it from this list instead of loading the file again. Nothing is uploaded.
        </p>
      ) : (
        <>
          <div className="library-tools">
            <label className="field" htmlFor="library-filter">
              <span>Find in your library</span>
              <input id="library-filter" type="search" value={filter} placeholder="Title or artist" autoComplete="off" onChange={(e) => setFilter(e.target.value)} />
            </label>
            <label className="field" htmlFor="library-sort">
              <span>Order by</span>
              <select id="library-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)}>
                <option value="added">Newest first</option>
                <option value="title">Name</option>
                <option value="tempo">Tempo</option>
                <option value="key">Key, round the wheel</option>
              </select>
            </label>
            {shown.length > 1 && (
              <button type="button" className="button" onClick={() => addToSet(shown)}>
                Add {shown.length === tracks.length ? 'all' : 'these'} {shown.length} to your set
              </button>
            )}
          </div>
          <p className="fine" role="status">
            {toSet && (
              <>
                {toSet} <a href="#set">Go to your set</a>
              </>
            )}
          </p>

          {shown.length === 0 ? (
            <p className="fine">Nothing in your library matches “{filter.trim()}”.</p>
          ) : (
            <ul className="library-list" aria-label="Saved tracks">
              {shown.map((t) => (
                <li key={t.id}>
                  <div className="rec-main">
                    <strong translate="no">{t.title}</strong>
                    <span>
                      {t.artist ? `${t.artist} · ` : ''}
                      {t.kind === 'link' ? 'Tempo and key only, no audio' : t.hasAudio ? `${formatTime(t.duration)} · ${t.bars} bars${t.onlyNow && library.persistent ? ' · here until you close this page' : ''}` : 'Analysis saved, add the file again to play it'}
                    </span>
                  </div>
                  <div className="rec-facts">
                    <span className="mono rec-bpm">{formatBpm(t.bpm)}</span>
                    <KeyChip musicalKey={t.key} />
                    <EnergyMeter level={t.energy} />
                  </div>
                  <div className="library-row-actions">
                    {t.hasAudio ? (
                      <>
                        <button type="button" className={`deck-pick deck-pick-a ${onDeck.a === t.id ? 'on' : ''}`} aria-pressed={onDeck.a === t.id} onClick={() => onLoad(t.id, 'A')}>
                          <span className="visually-hidden">Load {t.title} on deck </span>A
                        </button>
                        <button type="button" className={`deck-pick deck-pick-b ${onDeck.b === t.id ? 'on' : ''}`} aria-pressed={onDeck.b === t.id} onClick={() => onLoad(t.id, 'B')}>
                          <span className="visually-hidden">Load {t.title} on deck </span>B
                        </button>
                      </>
                    ) : (
                      <span className="pill pill-plain">No audio</span>
                    )}
                    <button type="button" className="link-button" onClick={() => addToSet([t])}>
                      Add to set<span className="visually-hidden">: {t.title}</span>
                    </button>
                    <button type="button" className="link-button" onClick={() => onSuggest(t)}>
                      What’s next<span className="visually-hidden"> after {t.title}</span>
                    </button>
                    <button type="button" className="link-button" onClick={() => library.remove(t.id)}>
                      Remove<span className="visually-hidden"> {t.title}</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <footer className="library-foot">
        <p className="fine">
          {library.persistent
            ? 'Saved in this browser on this device only: the analysis and a copy of each file, so tracks load without the original. '
            : 'This browser is not letting the page keep data, so the library lasts until you close or reload the page. '}
          {library.persistent && library.usage ? `About ${megabytes(library.usage)} of browser storage in use. ` : ''}
          {tracks.length > 0 && playable < tracks.length ? `${playable} of ${tracks.length} can be loaded on a deck.` : ''}
        </p>
        {tracks.length > 0 &&
          (confirmClear ? (
            <span className="library-confirm">
              Remove all {tracks.length}?
              <button
                type="button"
                className="button button-quiet"
                onClick={() => {
                  library.clear();
                  setConfirmClear(false);
                }}
              >
                Yes, clear the library
              </button>
              <button type="button" className="button button-quiet" onClick={() => setConfirmClear(false)}>
                Keep it
              </button>
            </span>
          ) : (
            <button type="button" className="link-button" onClick={() => setConfirmClear(true)}>
              Clear the library
            </button>
          ))}
      </footer>
    </section>
  );
}
