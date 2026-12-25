import { useState } from 'react';
import { shortKeyName } from '../lib/camelot';
import { formatBpm, formatTime } from '../lib/format';
import type { LibraryTrack } from '../lib/library';
import { DEMO_TRACKS } from '../lib/synth';
import { barCount } from '../lib/types';
import { LIBRARY_PREFIX, displayName, type DeckState } from '../useDeck';
import { EnergyMeter, KeyChip, Readout } from './bits';
import { Waveform } from './Waveform';

interface Props {
  deck: 'A' | 'B';
  role: string;
  state: DeckState;
  /** Tracks in the saved library, offered in the picker. */
  saved: LibraryTrack[];
  highlight?: { start: number; end: number };
  playing: boolean;
  getPosition: () => number | null;
  onSeek: (time: number) => void;
  /** Shown when the planner counts this deck at half or double its detected tempo. */
  note?: string;
}

export function Deck({ deck, role, state, saved, highlight, playing, getPosition, onSeek, note }: Props) {
  const playable = saved.filter((t) => t.hasAudio);
  const known = state.source === '' || DEMO_TRACKS.some((d) => d.id === state.source) || playable.some((t) => `${LIBRARY_PREFIX}${t.id}` === state.source);
  const { track, analysis, busy, error } = state;
  const [dragging, setDragging] = useState(false);
  const id = `deck-${deck.toLowerCase()}`;
  const multiplier = state.options.tempoMultiplier ?? 1;
  const shift = state.options.downbeatShift ?? 0;

  return (
    <section
      className={`deck deck-${deck.toLowerCase()} ${dragging ? 'deck-drop' : ''}`}
      aria-labelledby={`${id}-title`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        const file = e.dataTransfer.files[0];
        if (file) state.loadFile(file);
      }}
    >
      <header className="deck-head">
        <span className="deck-badge" aria-hidden="true">
          {deck}
        </span>
        <div className="deck-titles">
          <p className="eyebrow">{role}</p>
          <h2 id={`${id}-title`}>{track?.title ?? 'Loading…'}</h2>
          <p className="deck-sub">{track?.subtitle ?? ' '}</p>
        </div>
        <div className="deck-source">
          <label className="field" htmlFor={`${id}-demo`}>
            <span>Track</span>
            <select
              id={`${id}-demo`}
              value={state.source}
              onChange={(e) => {
                const value = e.target.value;
                if (value.startsWith(LIBRARY_PREFIX)) state.loadSaved(value.slice(LIBRARY_PREFIX.length));
                else state.loadDemo(value);
              }}
            >
              {!known && <option value={state.source}>{track?.title ?? 'Your file'}</option>}
              {state.source === '' && <option value="">Your file</option>}
              <optgroup label="Demo tracks">
                {DEMO_TRACKS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} · {d.bpm} BPM
                  </option>
                ))}
              </optgroup>
              {playable.length > 0 && (
                <optgroup label="Your library">
                  {playable.map((t) => (
                    <option key={t.id} value={`${LIBRARY_PREFIX}${t.id}`}>
                      {displayName(t)} · {formatBpm(t.bpm)} BPM
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          <label className="button button-quiet" htmlFor={`${id}-file`}>
            Load audio file
            <input
              id={`${id}-file`}
              type="file"
              accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif"
              className="visually-hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) state.loadFile(file);
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </header>

      {error && (
        <p className="deck-error" role="alert">
          {error}
        </p>
      )}

      <dl className="readouts">
        <Readout label="Tempo">
          <span className="big-number">{analysis ? formatBpm(analysis.bpm) : '–'}</span>
          <span className="unit">BPM</span>
        </Readout>
        <Readout label="Key">
          {analysis ? (
            <>
              <KeyChip musicalKey={analysis.key} />
              <span className="unit">{shortKeyName(analysis.key)}</span>
            </>
          ) : (
            '–'
          )}
        </Readout>
        <Readout label="Energy">
          {analysis ? (
            <>
              <span className="big-number">{analysis.energy}</span>
              <EnergyMeter level={analysis.energy} deck={deck} />
            </>
          ) : (
            '–'
          )}
        </Readout>
        <Readout label="Length">
          <span className="big-number">{analysis ? formatTime(analysis.duration) : '–'}</span>
          {analysis && <span className="unit">{barCount(analysis)} bars</span>}
        </Readout>
      </dl>

      {busy ? (
        <div className="deck-busy" role="status">
          <div className="deck-busy-bar">
            <i style={{ width: `${Math.round(busy.fraction * 100)}%` }} />
          </div>
          <span>{busy.label}…</span>
        </div>
      ) : track && analysis ? (
        <Waveform deck={deck} wave={track.waveform} analysis={analysis} highlight={highlight} getPosition={getPosition} playing={playing} onSeek={onSeek} />
      ) : (
        <div className="deck-busy" />
      )}

      <footer className="deck-foot">
        <p>
          {note ??
            (analysis && !analysis.steadyTempo
              ? 'Tempo drifts in this track, so the grid follows the drummer.'
              : 'Click the waveform to listen from that point. Drop a file anywhere on this deck.')}
        </p>
        {analysis && (
          <details className="grid-tools">
            <summary>Fix the grid</summary>
            <div className="grid-tools-body">
              <p>Tempo and downbeat are estimates. If the count is off, correct it here and the plan updates.</p>
              <div className="grid-tools-row">
                <span>Tempo</span>
                {([0.5, 1, 2] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={multiplier === m ? 'on' : ''}
                    aria-pressed={multiplier === m}
                    onClick={() => state.setOptions({ ...state.options, tempoMultiplier: m })}
                  >
                    {m === 0.5 ? 'Half' : m === 1 ? 'As detected' : 'Double'}
                  </button>
                ))}
              </div>
              <div className="grid-tools-row">
                <span>Downbeat</span>
                <button type="button" onClick={() => state.setOptions({ ...state.options, downbeatShift: (shift + 3) % 4 })}>
                  One beat earlier
                </button>
                <button type="button" onClick={() => state.setOptions({ ...state.options, downbeatShift: (shift + 1) % 4 })}>
                  One beat later
                </button>
              </div>
            </div>
          </details>
        )}
      </footer>
    </section>
  );
}
