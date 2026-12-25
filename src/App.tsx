import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analysisClient } from './audio/analysisClient';
import { MixEngine } from './audio/engine';
import { Deck } from './components/Deck';
import { Guide } from './components/Guide';
import { Recommendations } from './components/Recommendations';
import { TransitionPanel } from './components/TransitionPanel';
import { analyzeFeatures } from './lib/dsp/analyze';
import { formatBpm } from './lib/format';
import { planTransitions, suggestTempoMultiplier, type PlanOptions } from './lib/planner';
import { loadCatalog, type Catalog } from './lib/recommend';
import { DEMO_TRACKS } from './lib/synth';
import { useDeck } from './useDeck';

/** State that survives a reload of the page by its host. */
export interface SavedState {
  a?: string;
  b?: string;
  exit?: PlanOptions['exit'];
  keyLock?: boolean;
}

type Playing = null | 'mix' | 'A' | 'B';

const isDemo = (id: unknown): id is string => typeof id === 'string' && DEMO_TRACKS.some((d) => d.id === id);

export function App({ saved = {} }: { saved?: SavedState }) {
  const deckA = useDeck(0, isDemo(saved.a) ? saved.a : 'glasshouse');
  const deckB = useDeck(1, isDemo(saved.b) ? saved.b : 'northern-line');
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

  const engineRef = useRef<MixEngine | null>(null);
  const engine = useCallback(() => {
    if (!engineRef.current) {
      engineRef.current = new MixEngine();
      engineRef.current.onEnded = () => setPlaying(null);
    }
    return engineRef.current;
  }, []);

  useEffect(() => {
    loadCatalog()
      .then(setCatalog)
      .catch(() => setCatalogError('The song catalog could not be loaded. Reload the page to try again.'));
  }, []);

  // Let the host put these choices back after it reloads the page.
  useEffect(() => {
    const state: SavedState = { a: deckA.demoId, b: deckB.demoId, exit: planOptions.exit, keyLock: planOptions.keyLock };
    window.claude?.hot?.snapshot?.(() => state);
  }, [deckA.demoId, deckB.demoId, planOptions]);

  const a = deckA.analysis;
  // Deck B as the planner counts it: at half or double time when that is what matches deck A.
  const counted = useMemo(() => {
    if (!a || !deckB.analysis || !deckB.track) return null;
    const multiplier = suggestTempoMultiplier(a.bpm, deckB.analysis.bpm);
    const combined = (deckB.options.tempoMultiplier ?? 1) * multiplier;
    if (multiplier === 1 || (combined !== 0.5 && combined !== 1 && combined !== 2)) return { analysis: deckB.analysis, multiplier: 1 };
    return { analysis: analyzeFeatures(deckB.track.features, { ...deckB.options, tempoMultiplier: combined }), multiplier };
  }, [a, deckB.analysis, deckB.track, deckB.options]);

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
        stretch: (channels, sampleRate, rate) => analysisClient.stretch(channels, sampleRate, rate),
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

  return (
    <div className="page">
      <header className="masthead">
        <p className="wordmark">
          Transition<span>DJ</span>
        </p>
        <p className="masthead-line">Finds the bar where one track should hand over to the next, and what to play after it.</p>
        <nav aria-label="Sections">
          <a href="#next">What to play next</a>
          <a href="#field-notes">How it decides</a>
        </nav>
      </header>

      <main>
        <div className="decks">
          <Deck
            deck="A"
            role="Playing now"
            state={deckA}
            highlight={plan ? { start: plan.aStart, end: plan.aEnd } : undefined}
            playing={playing === 'mix' || playing === 'A'}
            getPosition={positionA}
            onSeek={(t) => audition('A', t)}
          />
          <Deck
            deck="B"
            role="Coming in next"
            state={deckB}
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

        <div id="next">
          <Recommendations
            catalog={catalog}
            catalogError={catalogError}
            deckA={deckA.track && a ? { title: deckA.track.title, analysis: a } : null}
            deckB={deckB.track && deckB.analysis ? { title: deckB.track.title, analysis: deckB.analysis } : null}
            keyLock={planOptions.keyLock}
          />
        </div>

        <div id="field-notes">
          <Guide />
        </div>
      </main>

      <footer className="colophon">
        <p>
          Everything runs in this browser tab. Audio you load is analysed locally and is not sent anywhere. Tempo, key and structure
          are estimates: trust your ears over the numbers.
        </p>
      </footer>
    </div>
  );
}
