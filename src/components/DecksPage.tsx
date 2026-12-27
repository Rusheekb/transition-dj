import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analysisClient } from '../audio/analysisClient';
import { MixEngine } from '../audio/engine';
import { countedAt } from '../lib/dsp/bars';
import { formatBpm } from '../lib/format';
import { planTransitions, suggestTempoMultiplier, type PlanOptions } from '../lib/planner';
import { loadCatalog, type Catalog } from '../lib/recommend';
import { DEMO_TRACKS } from '../lib/synth';
import type { NewSong } from '../set/model';
import { LIBRARY_PREFIX, useDeck } from '../useDeck';
import type { LibraryState } from '../useLibrary';
import { Deck } from './Deck';
import { glide } from './glide';
import { Guide } from './Guide';
import { Library } from './Library';
import { Recommendations } from './Recommendations';
import { giveFocus } from './set/focus';
import type { SeedSong } from './SongPicker';
import { TransitionPanel } from './TransitionPanel';

/** What is on the decks, and how they are mixed. */
export interface DecksState {
  a?: string;
  b?: string;
  exit?: PlanOptions['exit'];
  keyLock?: boolean;
}

/** The parts of this page that can be gone to directly. */
export type DecksPart = 'decks' | 'library' | 'next' | 'field-notes';

interface Props {
  library: LibraryState;
  saved: DecksState;
  /** Where to begin on this page. The number changes with every visit. */
  goTo: { part: DecksPart; n: number };
  /** Told about every change, so that it can be put back later. */
  onState: (state: DecksState) => void;
  /** Put songs into the set. Says how many are new there. */
  onAddToSet: (songs: NewSong[]) => number;
  /** Take a link or a name to the set, where it is found and can be heard. */
  onBring: (text: string) => void;
}

type Playing = null | 'mix' | 'A' | 'B';

/** A deck source worth restoring: a demo, or a saved library track. */
const isSource = (id: unknown): id is string =>
  typeof id === 'string' && (DEMO_TRACKS.some((d) => d.id === id) || (id.startsWith(LIBRARY_PREFIX) && id.length > LIBRARY_PREFIX.length));

const DECKS_KEY = 'transition-dj:decks';

/** The two tracks that were on the decks last time, kept in this browser as a convenience. */
function rememberedDecks(): { a?: unknown; b?: unknown } {
  try {
    const raw = window.localStorage.getItem(DECKS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as { a?: unknown; b?: unknown }) : {};
  } catch {
    return {};
  }
}

/** Two songs looked at closely: every bar of both, the best moments to mix, and what could come after. */
export default function DecksPage({ library, saved, goTo, onState, onAddToSet, onBring }: Props) {
  const [remembered] = useState(rememberedDecks);
  const startA = [saved.a, remembered.a].find(isSource) ?? 'glasshouse';
  const startB = [saved.b, remembered.b].find(isSource) ?? 'northern-line';
  const deckA = useDeck(0, startA, 'glasshouse', library);
  const deckB = useDeck(1, startB, 'northern-line', library);
  const [planOptions, setPlanOptions] = useState<PlanOptions>({
    keyLock: saved.keyLock ?? true,
    exit: saved.exit === 'early' ? 'early' : 'late',
  });
  const [selected, setSelected] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [playing, setPlaying] = useState<Playing>(null);
  const [preparing, setPreparing] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [seedRequest, setSeedRequest] = useState<{ song: SeedSong; nonce: number } | null>(null);

  const engineRef = useRef<MixEngine | null>(null);
  const engine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new MixEngine();
      engineRef.current.onEnded = engineRef.current.onInterrupted = () => setPlaying(null);
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    loadCatalog()
      .then(setCatalog)
      .catch(() => setCatalogError('The song catalog could not be loaded. Reload the page to try again.'));
  }, []);

  // Sound belongs to the page it was started on.
  useEffect(() => () => engineRef.current?.close(), []);

  useEffect(() => {
    const part = document.getElementById(goTo.part);
    if (goTo.part === 'decks') window.scrollTo(0, 0);
    else part?.scrollIntoView({ block: 'start' });
    // Reading, and going on by keyboard, begins at what was chosen.
    const start = goTo.part === 'decks' ? part : part?.querySelector<HTMLElement>('h2');
    if (!goTo.n || !start) return;
    start.tabIndex = -1;
    giveFocus(start);
  }, [goTo]);

  useEffect(() => {
    onState({ a: deckA.source, b: deckB.source, exit: planOptions.exit, keyLock: planOptions.keyLock });
    try {
      window.localStorage.setItem(DECKS_KEY, JSON.stringify({ a: deckA.source, b: deckB.source }));
    } catch {
      // No storage here: the decks simply start on the demos next time.
    }
  }, [deckA.source, deckB.source, planOptions, onState]);

  const a = deckA.analysis;
  // Deck B as the planner counts it: at half or double time when that is what matches deck A.
  const counted = useMemo(() => {
    if (!a || !deckB.analysis || !deckB.track) return null;
    const multiplier = suggestTempoMultiplier(a.bpm, deckB.analysis.bpm);
    const { options } = deckB.analysis;
    const tempoMultiplier = ([0.5, 1, 2] as const).find((m) => m === options.tempoMultiplier * multiplier);
    if (multiplier === 1 || !tempoMultiplier) return { analysis: deckB.analysis, multiplier: 1 };
    // Its bar lines stay where they are in the music.
    return { analysis: { ...countedAt(deckB.track.features, deckB.analysis, multiplier), options: { ...options, tempoMultiplier } }, multiplier };
  }, [a, deckB.analysis, deckB.track]);

  const result = useMemo(() => (a && counted ? planTransitions(a, counted.analysis, planOptions) : null), [a, counted, planOptions]);

  useEffect(() => {
    setSelected(0);
    engineRef.current?.stop();
    setPlaying(null);
  }, [result]);

  const plan = result ? (result.plans[selected] ?? result.plans[0]) : undefined;

  const stop = useCallback(() => {
    engineRef.current?.stop();
    setPlaying(null);
    setPreparing(false);
  }, []);

  const preview = useCallback(() => {
    if (!plan || !a || !counted || !deckA.track || !deckB.track) return;
    setAudioError(null);
    setPreparing(true);
    engine()
      .playTransition({
        bufferA: deckA.track.buffer,
        bufferB: deckB.track.buffer,
        a,
        b: counted.analysis,
        plan,
        keyLock: planOptions.keyLock,
        stretch: (channels, sampleRate, rate, beats) => analysisClient.stretch(channels, sampleRate, rate, beats),
      })
      .then(() => {
        setPreparing(false);
        if (engineRef.current?.isPlaying) setPlaying('mix');
      })
      .catch(() => {
        setPreparing(false);
        setAudioError('This browser blocked audio playback. Click the button again, or check that sound is allowed for this page.');
      });
  }, [plan, a, counted, deckA.track, deckB.track, planOptions.keyLock, engine]);

  const audition = useCallback(
    (which: 'A' | 'B', time: number) => {
      const track = which === 'A' ? deckA.track : deckB.track;
      if (!track) return;
      setAudioError(null);
      engine()
        .playDeck(track.buffer, time, which === 'A' ? 'a' : 'b')
        .then(() => setPlaying(which))
        .catch(() => setAudioError('This browser blocked audio playback. Check that sound is allowed for this page.'));
    },
    [deckA.track, deckB.track, engine],
  );

  const positionA = useCallback(() => engineRef.current?.position()?.a ?? null, []);
  const positionB = useCallback(() => engineRef.current?.position()?.b ?? null, []);
  const position = useCallback(() => engineRef.current?.position() ?? null, []);

  const loading = !a || !counted || !result || !deckA.track || !deckB.track;

  const loadSaved = useCallback(
    (id: string, deck: 'A' | 'B') => {
      stop();
      (deck === 'A' ? deckA : deckB).loadSaved(id);
      document.getElementById(`deck-${deck.toLowerCase()}-title`)?.scrollIntoView({ block: 'center', behavior: glide() });
    },
    [stop, deckA, deckB],
  );

  const saveSong = library.saveLink;
  const onSaveSong = useCallback((song: SeedSong) => saveSong(song).then((saved) => saved !== null), [saveSong]);

  return (
    <main id="decks" aria-label="Two decks">
      <div className="decks">
        <Deck
          deck="A"
          role="Playing now"
          state={deckA}
          saved={library.tracks}
          highlight={plan ? { start: plan.aStart, end: plan.aEnd } : undefined}
          playing={playing === 'mix' || playing === 'A'}
          getPosition={positionA}
          onSeek={(t) => audition('A', t)}
        />
        <Deck
          deck="B"
          role="Coming in next"
          state={deckB}
          saved={library.tracks}
          highlight={plan ? { start: plan.bStart, end: plan.bEnd } : undefined}
          playing={playing === 'mix' || playing === 'B'}
          getPosition={positionB}
          onSeek={(t) => audition('B', t)}
          note={
            counted && counted.multiplier !== 1 && deckB.analysis
              ? `Counted in ${counted.multiplier === 2 ? 'double' : 'half'} time for this mix: ${formatBpm(counted.analysis.bpm)} BPM against deck A.`
              : undefined
          }
        />
      </div>

      {(playing === 'A' || playing === 'B') && (
        <div className="now-playing" role="status">
          <span>Listening to deck {playing}.</span>
          <button type="button" className="button button-quiet" onClick={stop}>
            <span className="glyph glyph-stop" aria-hidden="true" /> Stop
          </button>
        </div>
      )}
      {audioError && (
        <p className="deck-error" role="alert">
          {audioError}
        </p>
      )}

      {loading ? (
        <section className="mix mix-loading" aria-busy="true">
          <p className="eyebrow">Best moment to mix A into B</p>
          <p className="mix-headline">Listening to both tracks…</p>
          <p className="mix-lede">Finding tempo, key, bar lines and sections. This takes a few seconds per track.</p>
        </section>
      ) : (
        <TransitionPanel
          a={a}
          b={counted.analysis}
          waveA={deckA.track!.waveform}
          waveB={deckB.track!.waveform}
          result={result}
          selected={selected}
          onSelect={(i) => {
            stop();
            setSelected(i);
          }}
          options={planOptions}
          onOptions={setPlanOptions}
          previewing={playing === 'mix'}
          preparing={preparing}
          onPreview={preview}
          onStop={stop}
          getPosition={position}
        />
      )}

      <div id="library">
        <Library
          library={library}
          onDeck={{ a: deckA.track?.libraryId ?? null, b: deckB.track?.libraryId ?? null }}
          onLoad={loadSaved}
          onAddToSet={onAddToSet}
          onSuggest={(t) => {
            setSeedRequest((prev) => ({
              song: { title: t.title, artist: t.artist, bpm: t.bpm, key: t.key, energy: t.energy, url: t.url, origin: 'library', libraryId: t.id },
              nonce: (prev?.nonce ?? 0) + 1,
            }));
            document.getElementById('next')?.scrollIntoView({ block: 'start', behavior: glide() });
          }}
        />
      </div>

      <div id="next">
        <Recommendations
          catalog={catalog}
          catalogError={catalogError}
          deckA={deckA.track && a ? { title: deckA.track.title, analysis: a, libraryId: deckA.track.libraryId } : null}
          deckB={deckB.track && deckB.analysis ? { title: deckB.track.title, analysis: deckB.analysis, libraryId: deckB.track.libraryId } : null}
          keyLock={planOptions.keyLock}
          library={library.tracks}
          onLoad={loadSaved}
          onAddToSet={onAddToSet}
          onBring={onBring}
          onSaveSong={onSaveSong}
          seedRequest={seedRequest}
        />
      </div>

      <div id="field-notes">
        <Guide />
      </div>
    </main>
  );
}
