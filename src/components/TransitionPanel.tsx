import type { PlaybackPosition } from '../audio/engine';
import { camelotLabel } from '../lib/camelot';
import { formatBpm, formatPercent, formatTime, plural } from '../lib/format';
import type { PlanOptions, PlanResult, ScoreParts, TransitionPlan } from '../lib/planner';
import type { TrackAnalysis, WaveformData } from '../lib/types';
import { KeyChip, Segmented } from './bits';
import { MixLane } from './MixLane';

interface Props {
  a: TrackAnalysis;
  b: TrackAnalysis;
  waveA: WaveformData;
  waveB: WaveformData;
  result: PlanResult;
  selected: number;
  onSelect: (index: number) => void;
  options: PlanOptions;
  onOptions: (next: PlanOptions) => void;
  previewing: boolean;
  preparing: boolean;
  onPreview: () => void;
  onStop: () => void;
  getPosition: () => PlaybackPosition | null;
}

const PART_LABEL: Record<keyof ScoreParts, [string, string]> = {
  phrasing: ['Phrasing', 'Starts and ends on phrase lines and section changes'],
  exit: ['Exit from A', 'A is thinning out and nothing important is cut off'],
  entry: ['Entry into B', 'B comes in sparse and has somewhere to go'],
  clash: ['No clashes', 'Melodies, vocals and basslines stay out of each other’s way'],
  energy: ['Energy flow', 'The floor does not sag after the hand-over'],
  tempo: ['Tempo', 'How little B has to be sped up or slowed down'],
  key: ['Key', 'How well the two keys sit together on the Camelot wheel'],
};

function verdict(score: number): string {
  if (score >= 88) return 'Seamless';
  if (score >= 78) return 'Smooth';
  if (score >= 66) return 'Workable';
  return 'Rough';
}

export function TransitionPanel(props: Props) {
  const { a, b, result, selected, options } = props;
  const plan: TransitionPlan | undefined = result.plans[selected] ?? result.plans[0];
  const pair = result.pair;

  if (!plan) {
    return (
      <section className="mix" aria-labelledby="mix-title">
        <p className="eyebrow">Best moment to mix</p>
        <h1 id="mix-title" className="mix-headline">
          No usable transition point was found.
        </h1>
        <p className="mix-lede">One of these tracks is too short or too unstructured to find phrase lines in. Try another pair.</p>
      </section>
    );
  }

  const isBlend = plan.bars > 0;
  const seconds = plan.aEnd - plan.aStart;

  return (
    <section className="mix" aria-labelledby="mix-title">
      <div className="mix-top">
        <div>
          <p className="eyebrow">Best moment to mix A into B</p>
          <h1 id="mix-title" className="mix-headline">
            {isBlend ? (
              <>
                Bring <b className="ink-b">B</b> in at <time className="ink-a">{formatTime(plan.aStart)}</time>
                <span className="mix-headline-rest">
                  {' '}
                  and have <b className="ink-a">A</b> out by <time className="ink-a">{formatTime(plan.aEnd)}</time>
                </span>
              </>
            ) : (
              <>
                Cut from <b className="ink-a">A</b> to <b className="ink-b">B</b> at <time className="ink-a">{formatTime(plan.aStart)}</time>
              </>
            )}
          </h1>
          <p className="mix-lede">
            {plan.headline}.{' '}
            {isBlend
              ? `B starts from ${formatTime(plan.bStart)} and plays under A for ${plural(plan.bars, 'bar')} (${Math.round(seconds)} seconds).`
              : `B starts from ${formatTime(plan.bStart)} at full level. Nothing overlaps.`}
          </p>
        </div>
        <div className="mix-score" title="Weighted score of phrasing, exit, entry, clashes, energy, tempo and key">
          <span className="mix-score-number">{Math.round(plan.score)}</span>
          <span className="mix-score-label">
            {verdict(plan.score)}
            <small>out of 100</small>
          </span>
        </div>
      </div>

      <div className="pair">
        <dl>
          <div>
            <dt>Tempo</dt>
            <dd>
              <span className="mono">
                {formatBpm(a.bpm)} ← {formatBpm(b.bpm)}
              </span>
              <span className={`pill ${Math.abs(pair.tempoPercent) > 6 ? 'pill-warn' : ''}`}>
                {pair.blendable ? `B ${formatPercent(pair.tempoPercent)}` : 'Too far to beat-match'}
              </span>
            </dd>
          </div>
          <div>
            <dt>Key</dt>
            <dd>
              <KeyChip musicalKey={pair.keyFrom} />
              <span aria-hidden="true">→</span>
              <KeyChip musicalKey={pair.keyTo} />
              <span className={`pill ${pair.keyScore < 0.5 ? 'pill-warn' : ''}`}>{pair.relation.label}</span>
            </dd>
          </div>
          <div>
            <dt>Energy</dt>
            <dd>
              <span className="mono">
                {a.energy} → {b.energy}
              </span>
              <span className="pill">{pair.energyDelta === 0 ? 'Holds' : pair.energyDelta > 0 ? `Lifts ${pair.energyDelta}` : `Drops ${-pair.energyDelta}`}</span>
            </dd>
          </div>
        </dl>
        <div className="pair-controls">
          <Segmented
            label="Where to leave track A"
            value={options.exit}
            onChange={(exit) => props.onOptions({ ...options, exit })}
            options={[
              { value: 'late', label: 'Play A out', hint: 'Leave A as late as possible' },
              { value: 'early', label: 'Quick mix', hint: 'Leave A after its first peak' },
            ]}
          />
          <label className="check" htmlFor="key-lock">
            <input id="key-lock" type="checkbox" checked={options.keyLock} onChange={(e) => props.onOptions({ ...options, keyLock: e.target.checked })} />
            Key lock
          </label>
        </div>
      </div>

      <MixLane a={a} b={b} waveA={props.waveA} waveB={props.waveB} plan={plan} getPosition={props.getPosition} playing={props.previewing} />

      <div className="mix-actions">
        {props.previewing ? (
          <button type="button" className="button button-primary" onClick={props.onStop}>
            <span className="glyph glyph-stop" aria-hidden="true" /> Stop
          </button>
        ) : (
          <button type="button" className="button button-primary" onClick={props.onPreview} disabled={props.preparing}>
            <span className="glyph glyph-play" aria-hidden="true" /> {props.preparing ? 'Preparing…' : 'Hear this transition'}
          </button>
        )}
        <p>
          Plays the last 4 bars before the mix, the whole hand-over and the first bars of B alone, with the fader and EQ moves shown
          above. {options.keyLock ? 'B keeps its pitch.' : 'B’s pitch moves with its speed, like vinyl.'}
        </p>
      </div>

      <div className="mix-grid">
        <div className="card">
          <h3>Cue sheet</h3>
          <ol className="steps">
            {plan.steps.map((s, i) => (
              <li key={i}>
                <span className={`step-time step-${s.deck.toLowerCase()}`}>
                  {s.deck} {formatTime(s.time)}
                </span>
                <div>
                  <strong>{s.action}</strong>
                  <p>{s.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <div className="card">
          <h3>Why this spot</h3>
          <ul className="parts">
            {(Object.keys(PART_LABEL) as (keyof ScoreParts)[]).map((k) => (
              <li key={k} title={PART_LABEL[k][1]}>
                <span>{PART_LABEL[k][0]}</span>
                <span className="bar">
                  <i className={plan.parts[k] < 0.5 ? 'low' : ''} style={{ width: `${Math.round(plan.parts[k] * 100)}%` }} />
                </span>
                <span className="mono">{Math.round(plan.parts[k] * 100)}</span>
              </li>
            ))}
          </ul>
          <ul className="notes">
            {plan.reasons.map((r) => (
              <li key={r} className="note-good">
                {r}
              </li>
            ))}
            {plan.cautions.map((c) => (
              <li key={c} className="note-warn">
                {c}
              </li>
            ))}
          </ul>
        </div>

        <div className="card">
          <h3>Other ways to do it</h3>
          <ul className="options">
            {result.plans.map((p, i) => (
              <li key={p.id}>
                <button type="button" className={i === selected ? 'on' : ''} aria-pressed={i === selected} onClick={() => props.onSelect(i)}>
                  <span className="option-score">{Math.round(p.score)}</span>
                  <span className="option-text">
                    <strong>{p.headline}</strong>
                    <span>
                      {p.bars > 0 ? `A ${formatTime(p.aStart)}–${formatTime(p.aEnd)}` : `A at ${formatTime(p.aStart)}`} · B from {formatTime(p.bStart)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="fine">
            Scores compare {camelotLabel(pair.keyFrom)} into {camelotLabel(pair.keyTo)} at {formatBpm(a.bpm)} BPM across every pair of phrase lines.
          </p>
        </div>
      </div>
    </section>
  );
}
