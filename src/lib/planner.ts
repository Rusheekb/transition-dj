import { camelotLabel, effectiveKey, keyRelation, type KeyRelation, type MusicalKey } from './camelot';
import { clamp, formatBpm, formatPercent, formatTime } from './format';
import { SECTION_LABEL, barCount, sectionAt, type TrackAnalysis } from './types';

/**
 * The transition planner.
 *
 * It turns what DJs do by ear into a search: line the two tracks up bar for
 * bar at every pair of phrase lines, and score how each overlap would sound.
 *
 *  - Phrasing   Transitions start and finish on phrase lines, and the best ones
 *               finish exactly where the incoming track opens a new section.
 *  - Exit       Leave the outgoing track where it is thinning out, late enough
 *               that nothing important is thrown away.
 *  - Entry      Bring the incoming track in over a sparse part of its own, so
 *               it has somewhere to go when the old track is gone.
 *  - Clash      Two melodies or vocals at once is the classic train wreck, and
 *               it matters more the further apart the keys are.
 *  - Energy     The floor should not sag when the hand-over completes.
 *  - Tempo, key How far the incoming track must be stretched, and whether the
 *               keys sit next to each other on the Camelot wheel.
 */

export type TechniqueId = 'bass-swap' | 'fade' | 'filter' | 'echo-out' | 'cut';

export const TECHNIQUE_NAME: Record<TechniqueId, string> = {
  'bass-swap': 'Bass-swap blend',
  fade: 'Smooth fade',
  filter: 'Filter fade',
  'echo-out': 'Echo out, drop in',
  cut: 'Cut on the one',
};

export interface PlanOptions {
  /** Tempo changes keep pitch (master tempo). Without it, pitch follows speed like vinyl. */
  keyLock: boolean;
  /** 'late' plays the outgoing track out; 'early' looks for a quick mix after its first peak. */
  exit: 'late' | 'early';
}

export interface PairInfo {
  /** Playback rate that brings the incoming track to the outgoing track's tempo. */
  rate: number;
  /** Tempo change in percent. */
  tempoPercent: number;
  tempoScore: number;
  keyFrom: MusicalKey;
  /** Incoming key as it will actually sound after the tempo change. */
  keyTo: MusicalKey;
  /** Pitch drift left over when key lock is off, in semitones (−0.5…0.5). */
  detune: number;
  relation: KeyRelation;
  keyScore: number;
  /** Incoming minus outgoing energy rating. */
  energyDelta: number;
  /** Whether a beat-matched blend is realistic at all. */
  blendable: boolean;
}

export interface ScoreParts {
  phrasing: number;
  exit: number;
  entry: number;
  clash: number;
  energy: number;
  tempo: number;
  key: number;
}

export interface CueStep {
  /** Which deck's clock `time` refers to. */
  deck: 'A' | 'B';
  time: number;
  action: string;
  detail: string;
}

export interface TransitionPlan {
  id: string;
  technique: TechniqueId;
  /** Overlap length in bars (0 for cuts). */
  bars: number;
  aStartBar: number;
  aEndBar: number;
  bStartBar: number;
  bEndBar: number;
  /** Seconds on each deck's own clock. */
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
  /** Where the low end changes hands, on deck A's clock. */
  swapTime?: number;
  /** Playback rate for deck B during this transition. */
  rate: number;
  score: number;
  parts: ScoreParts;
  headline: string;
  reasons: string[];
  cautions: string[];
  steps: CueStep[];
}

export interface PlanResult {
  pair: PairInfo;
  plans: TransitionPlan[];
}

const WEIGHTS: ScoreParts = { phrasing: 0.22, exit: 0.16, entry: 0.16, clash: 0.14, energy: 0.12, tempo: 0.1, key: 0.1 };

/** Count the incoming track in half or double time when that brings the tempos closer. */
export function suggestTempoMultiplier(outgoingBpm: number, incomingBpm: number): 0.5 | 1 | 2 {
  const gap = (m: number) => Math.abs(Math.log2(outgoingBpm / (incomingBpm * m)));
  if (gap(2) < gap(1) - 0.05) return 2;
  if (gap(0.5) < gap(1) - 0.05) return 0.5;
  return 1;
}

export function tempoScoreFor(percent: number): number {
  const p = Math.abs(percent);
  if (p <= 1.5) return 1;
  if (p <= 3) return 1 - ((p - 1.5) / 1.5) * 0.08;
  if (p <= 6) return 0.92 - ((p - 3) / 3) * 0.32;
  if (p <= 8) return 0.6 - ((p - 6) / 2) * 0.25;
  if (p <= 12) return 0.35 - ((p - 8) / 4) * 0.25;
  return 0.05;
}

export function describePair(a: TrackAnalysis, b: TrackAnalysis, keyLock: boolean): PairInfo {
  const rate = a.bpm / b.bpm;
  const tempoPercent = (rate - 1) * 100;
  const eff = effectiveKey(b.key, rate, keyLock);
  const relation = keyRelation(a.key, eff.key);
  const keyScore = relation.score * (1 - 0.6 * Math.min(1, Math.abs(eff.detune) / 0.5));
  return {
    rate,
    tempoPercent,
    tempoScore: tempoScoreFor(tempoPercent),
    keyFrom: a.key,
    keyTo: eff.key,
    detune: eff.detune,
    relation,
    keyScore,
    energyDelta: b.energy - a.energy,
    blendable: Math.abs(tempoPercent) <= 10,
  };
}

function mean(src: Float32Array, from: number, to: number): number {
  const a = Math.max(0, Math.min(src.length, from));
  const b = Math.max(a, Math.min(src.length, to));
  if (b === a) return src.length ? src[Math.min(src.length - 1, a)] : 0;
  let s = 0;
  for (let i = a; i < b; i++) s += src[i];
  return s / (b - a);
}

function isSectionStart(t: TrackAnalysis, bar: number): boolean {
  return t.sections.some((s) => s.startBar === bar);
}

function sectionName(t: TrackAnalysis, bar: number): string {
  const s = sectionAt(t, Math.min(bar, barCount(t) - 1));
  return s ? SECTION_LABEL[s.kind].toLowerCase() : 'track';
}

function lengthPrior(bars: number, keyScore: number): number {
  const table: Record<number, [number, number, number]> = {
    // [keys agree, keys workable, keys clash]
    4: [0.72, 0.86, 1],
    8: [0.9, 1, 0.86],
    16: [1, 0.9, 0.55],
    32: [0.95, 0.7, 0.3],
  };
  const row = table[bars] ?? [0.8, 0.8, 0.8];
  return keyScore >= 0.8 ? row[0] : keyScore >= 0.5 ? row[1] : row[2];
}

interface Draft {
  technique: TechniqueId;
  bars: number;
  aStartBar: number;
  bStartBar: number;
  parts: ScoreParts;
  score: number;
  rate: number;
  notes: { midOverlap: number; bassOverlap: number; lostPeak: number; flowDrop: number; aEdgeStart: boolean; aEdgeEnd: boolean; bEdgeEnd: boolean };
}

export function planTransitions(a: TrackAnalysis, b: TrackAnalysis, options: PlanOptions): PlanResult {
  const pair = describePair(a, b, options.keyLock);
  const barsA = barCount(a);
  const barsB = barCount(b);
  const endA = a.barTimes[barsA];
  const endB = b.barTimes[barsB];
  const tempoGap = Math.abs(pair.tempoPercent);

  const peakBarsA = a.sections.filter((s) => s.kind === 'peak').reduce((n, s) => n + (s.endBar - s.startBar), 0);
  const lostPeakAfter = (bar: number): number => {
    if (!peakBarsA) return 0;
    let lost = 0;
    for (const s of a.sections) if (s.kind === 'peak') lost += Math.max(0, s.endBar - Math.max(s.startBar, bar));
    return lost / peakBarsA;
  };
  // Quick-mix mode aims for the first natural way out once A has made its point: the end of its first peak.
  const firstPeak = a.sections.find((s) => s.kind === 'peak');
  const quickTarget = firstPeak ? firstPeak.endBar : Math.round(barsA / 2);
  const lateness = (bar: number): number => {
    if (options.exit === 'late') return clamp((a.barTimes[Math.min(barsA, bar)] / endA - 0.4) / 0.45);
    if (firstPeak && bar <= firstPeak.startBar) return 0.1;
    return clamp(1 - Math.abs(bar - quickTarget) / 32);
  };
  const lostWeight = options.exit === 'late' ? 0.5 : 0.1;
  const [lateWeight, thinWeight] = options.exit === 'late' ? [0.5, 0.5] : [0.7, 0.3];
  const ratingScore = clamp(1 - 0.15 * Math.max(0, pair.energyDelta - 2, -1 - pair.energyDelta));

  const aStarts = a.phraseStarts.filter((bar) => bar >= Math.min(8, barsA - 4));
  const bStarts = b.phraseStarts.filter((bar) => b.barTimes[bar] <= endB * 0.45 && bar + 8 <= barsB);
  if (!bStarts.length) bStarts.push(0);

  const drafts: Draft[] = [];

  // ── Beat-matched blends ───────────────────────────────────────────────────
  const lengths = !pair.blendable ? [] : tempoGap > 6 ? [4, 8] : [4, 8, 16, 32];
  for (const L of lengths) {
    for (const i0 of aStarts) {
      if (i0 + L > barsA) continue;
      if (a.barTimes[i0 + L] / endA < 0.3) continue;
      for (const j0 of bStarts) {
        if (j0 + L + 4 > barsB) continue;
        const half = Math.max(1, L >> 1);

        const aEdgeStart = isSectionStart(a, i0);
        const aEdgeEnd = i0 + L === barsA || isSectionStart(a, i0 + L);
        const bEdgeStart = j0 === 0 || isSectionStart(b, j0);
        const bEdgeEnd = isSectionStart(b, j0 + L);
        let phrasing =
          0.28 +
          0.2 * +aEdgeStart +
          0.2 * +aEdgeEnd +
          0.12 * +bEdgeStart +
          0.2 * +bEdgeEnd +
          0.05 * +(i0 + L === barsA || a.phraseStarts.includes(i0 + L)) +
          0.05 * +b.phraseStarts.includes(j0 + L);
        phrasing = clamp(phrasing) * (0.8 + 0.2 * lengthPrior(L, pair.keyScore));

        const lostPeak = lostPeakAfter(i0 + L);
        const lastSection = sectionAt(a, i0 + L - 1);
        const midPeakExit = lastSection?.kind === 'peak' && !aEdgeEnd ? 0.25 : 0;
        const thin = 1 - mean(a.barMid, i0 + half, i0 + L);
        const exit = clamp(lateWeight * lateness(i0 + L) + thinWeight * thin - lostWeight * lostPeak - midPeakExit);

        const sparse = 1 - mean(b.barMid, j0, j0 + half);
        const beat = 0.5 + 0.5 * mean(b.barDrums, j0, j0 + L);
        const after = mean(b.barEnergy, j0 + L, j0 + L + 8);
        const during = mean(b.barEnergy, j0, j0 + L);
        const lift = clamp(0.5 + (after - during) * 1.5);
        const skipped = Math.min(0.3, (b.barTimes[j0] / endB) * 0.8);
        const entry = clamp(0.4 * sparse + 0.2 * beat + 0.4 * lift - skipped);

        let midOverlap = 0;
        let bassOverlap = 0;
        let floorMin = 1;
        for (let k = 0; k < L; k++) {
          midOverlap += a.barMid[i0 + k] * b.barMid[j0 + k];
          bassOverlap += a.barBass[i0 + k] * b.barBass[j0 + k];
          // What the room hears if A leads the first half and B the second.
          const x = (k + 0.5) / L;
          const heard = Math.max(a.barEnergy[i0 + k] * clamp(2 - 2 * x), b.barEnergy[j0 + k] * clamp(2 * x));
          if (heard < floorMin) floorMin = heard;
        }
        midOverlap /= L;
        bassOverlap /= L;
        const keyFactor = 0.6 + 1.6 * (1 - pair.keyScore);
        const clash = clamp(1 - 1.3 * midOverlap * keyFactor - 0.15 * bassOverlap);

        const before = mean(a.barEnergy, i0 - 8, i0);
        const flowDrop = before - after;
        const deadAir = Math.max(0, 0.3 - floorMin);
        const energy = clamp(0.7 * (1 - clamp((flowDrop - 0.1) * 1.6)) + 0.3 * ratingScore - deadAir);

        const parts: ScoreParts = { phrasing, exit, entry, clash, energy, tempo: pair.tempoScore, key: pair.keyScore };
        const technique: TechniqueId =
          bassOverlap > 0.3 ? 'bass-swap' : mean(a.barMid, i0, i0 + L) > 0.45 && mean(b.barMid, j0, j0 + L) > 0.45 ? 'filter' : 'fade';
        drafts.push({
          technique,
          bars: L,
          aStartBar: i0,
          bStartBar: j0,
          parts,
          score: total(parts),
          rate: pair.rate,
          notes: { midOverlap, bassOverlap, lostPeak, flowDrop, aEdgeStart, aEdgeEnd, bEdgeEnd },
        });
      }
    }
  }

  // ── Cuts and echo-outs: no overlap, so tempo and key matter far less ──────
  const cutPoints = [...new Set([...a.phraseStarts.filter((bar) => bar >= 8), barsA])];
  for (const i of cutPoints) {
    if (a.barTimes[i] / endA < 0.3) continue;
    for (const j of bStarts) {
      const aEdge = i === barsA || isSectionStart(a, i);
      const bEdge = j === 0 || isSectionStart(b, j);
      const phrasing = 0.4 + 0.3 * +aEdge + 0.3 * +bEdge;
      const lostPeak = lostPeakAfter(i);
      const exit = clamp(0.55 * lateness(i) + 0.45 - lostWeight * lostPeak);
      const hit = mean(b.barEnergy, j, j + 4);
      const skipped = Math.min(0.3, (b.barTimes[j] / endB) * 0.8);
      const entry = clamp(0.65 * hit + 0.35 * mean(b.barDrums, j, j + 4) - skipped);
      const before = mean(a.barEnergy, i - 4, i);
      const flowDrop = before - hit;
      const energy = clamp(0.7 * (1 - clamp((flowDrop - 0.1) * 1.6)) + 0.3 * ratingScore);
      const parts: ScoreParts = {
        phrasing,
        exit,
        entry,
        clash: 0.9,
        energy,
        tempo: Math.max(pair.tempoScore, 0.7),
        key: Math.max(pair.keyScore, 0.6),
      };
      const needsEcho = tempoGap > 6 || pair.keyScore < 0.5;
      // Where a long blend is on offer, a hard cut is the less smooth choice.
      const handicap = needsEcho ? 1 : 0.9;
      drafts.push({
        technique: needsEcho ? 'echo-out' : 'cut',
        bars: 0,
        aStartBar: i,
        bStartBar: j,
        parts,
        score: total(parts) * handicap,
        rate: pair.blendable ? pair.rate : 1,
        notes: { midOverlap: 0, bassOverlap: 0, lostPeak, flowDrop, aEdgeStart: aEdge, aEdgeEnd: aEdge, bEdgeEnd: bEdge },
      });
    }
  }

  drafts.sort((x, y) => y.score - x.score);
  const chosen: Draft[] = [];
  const isBlend = (d: Draft) => d.bars > 0;
  for (const d of drafts) {
    if (chosen.length >= 4) break;
    const similar = chosen.some((c) => {
      if (isBlend(c) !== isBlend(d)) return false;
      const exitGap = Math.abs(c.aStartBar + c.bars - (d.aStartBar + d.bars));
      const entryGap = Math.abs(c.bStartBar - d.bStartBar);
      return isBlend(d) ? exitGap < 8 && entryGap < 8 : exitGap <= 8 && entryGap < 8;
    });
    if (!similar) chosen.push(d);
  }
  // Always offer one no-overlap option and one blend where they exist.
  for (const want of [false, true]) {
    if (!chosen.some((c) => isBlend(c) === want)) {
      const extra = drafts.find((d) => isBlend(d) === want);
      if (extra) chosen.push(extra);
    }
  }
  chosen.sort((x, y) => y.score - x.score);

  return { pair, plans: chosen.map((d, n) => finish(d, n, a, b, pair, options)) };
}

function total(parts: ScoreParts): number {
  let s = 0;
  for (const k of Object.keys(WEIGHTS) as (keyof ScoreParts)[]) s += WEIGHTS[k] * parts[k];
  return Math.round(s * 1000) / 10;
}

function finish(d: Draft, n: number, a: TrackAnalysis, b: TrackAnalysis, pair: PairInfo, options: PlanOptions): TransitionPlan {
  const aEndBar = d.aStartBar + d.bars;
  const bEndBar = d.bStartBar + d.bars;
  const aStart = a.barTimes[d.aStartBar];
  const aEnd = a.barTimes[aEndBar];
  const bStart = b.barTimes[d.bStartBar];
  const bEnd = b.barTimes[bEndBar];
  const isBlend = d.bars > 0;
  const swapBar = d.technique === 'bass-swap' ? d.aStartBar + Math.max(1, d.bars >> 1) : undefined;
  const swapTime = swapBar !== undefined ? a.barTimes[swapBar] : undefined;
  const aName = sectionName(a, d.aStartBar);
  const bName = sectionName(b, d.bStartBar);
  const bLanding = sectionName(b, bEndBar);
  const ratePct = (d.rate - 1) * 100;
  const syncText =
    Math.abs(ratePct) < 0.05
      ? `Tempos already match at ${formatBpm(a.bpm)} BPM.`
      : `Set B to ${formatPercent(ratePct)} so it runs at ${formatBpm(a.bpm)} BPM.`;

  const reasons: string[] = [];
  const cautions: string[] = [];

  if (isBlend) {
    if (d.notes.aEdgeStart && d.notes.bEdgeEnd) {
      reasons.push(`Starts as A enters its ${aName} and finishes exactly where B's ${bLanding} begins.`);
    } else if (d.notes.bEdgeEnd) {
      reasons.push(`Finishes exactly where B's ${bLanding} begins, so the new track arrives as the old one leaves.`);
    } else if (d.notes.aEdgeStart) {
      reasons.push(`Starts on a section change in A (${aName}), on a phrase line in both tracks.`);
    } else {
      reasons.push('Starts and ends on phrase lines in both tracks.');
    }
    if (d.notes.midOverlap < 0.08) reasons.push('No melodic overlap: at least one track is drums and bass only for the whole blend.');
    else if (d.notes.midOverlap > 0.3) cautions.push('Both tracks carry melodic parts during the overlap. Keep the outgoing mids low.');
    if (d.technique === 'bass-swap') reasons.push('Both tracks have low end here, so the bass changes hands on the middle phrase line.');
  } else {
    reasons.push(
      d.notes.aEdgeStart
        ? `A is cut at the end of a section (${formatTime(aStart)}), and B comes in on its ${bName}.`
        : `A is cut on a phrase line and B comes in on its ${bName}.`,
    );
    if (!pair.blendable) reasons.push('The tempos are too far apart to beat-match, so nothing overlaps.');
    else if (pair.keyScore < 0.5) reasons.push('The keys clash, so the tracks never sound together.');
  }
  if (d.notes.lostPeak > 0.3) cautions.push(`Leaves ${Math.round(d.notes.lostPeak * 100)}% of A's peak sections unplayed.`);
  if (d.notes.flowDrop > 0.3) cautions.push('Energy dips after the hand-over: B is still building at that point.');
  else if (d.notes.flowDrop < 0.12) reasons.push('Energy holds through the hand-over.');

  if (isBlend) {
    reasons.push(`${camelotLabel(pair.keyFrom)} → ${camelotLabel(pair.keyTo)}: ${pair.relation.label.toLowerCase()}.`);
    if (pair.keyScore < 0.5) cautions.push(`${pair.relation.effect}`);
    if (Math.abs(pair.detune) > 0.15) {
      cautions.push(`Without key lock, B drifts ${Math.abs(pair.detune * 100).toFixed(0)} cents out of tune at this tempo.`);
    }
    if (Math.abs(ratePct) > 6) cautions.push(`B is stretched ${formatPercent(ratePct)}, which is audible. Keep the blend short.`);
  }
  if (!a.steadyTempo || !b.steadyTempo) cautions.push('One of these tracks drifts in tempo, so ride the pitch during the overlap.');
  if (!options.keyLock && isBlend && Math.abs(pair.detune) <= 0.15 && Math.abs(ratePct) > 2.5) {
    reasons.push('Pitch shift from the tempo change lands close to a whole semitone.');
  }

  const steps: CueStep[] = [];
  if (isBlend) {
    steps.push({
      deck: 'B',
      time: bStart,
      action: `Cue B at ${formatTime(bStart)}`,
      detail: `${syncText}${d.technique === 'bass-swap' ? ' Turn B’s low EQ all the way down.' : ''}`,
    });
    steps.push({
      deck: 'A',
      time: aStart,
      action: 'Start B on the one',
      detail: `A reaches bar ${d.aStartBar + 1} (${aName}). Bring B up over the next ${Math.max(1, d.bars >> 1)} bars.`,
    });
    if (d.technique === 'bass-swap' && swapTime !== undefined) {
      steps.push({ deck: 'A', time: swapTime, action: 'Swap the bass', detail: 'On the phrase line, cut A’s lows and open B’s lows in one move.' });
    } else if (d.technique === 'filter') {
      steps.push({
        deck: 'A',
        time: a.barTimes[d.aStartBar + Math.max(1, d.bars >> 1)],
        action: 'Sweep A’s high-pass filter up',
        detail: 'Thin A out from the bottom so its melody fades under B.',
      });
    }
    steps.push({ deck: 'A', time: aEnd, action: 'A fully out', detail: `B lands on its ${bLanding} at ${formatTime(bEnd)}.` });
  } else {
    steps.push({
      deck: 'B',
      time: bStart,
      action: `Cue B at ${formatTime(bStart)}`,
      detail: pair.blendable ? syncText : 'Leave B at its own tempo. Nothing overlaps.',
    });
    if (d.technique === 'echo-out') {
      const beat = 60 / a.bpm;
      steps.push({ deck: 'A', time: aEnd - beat, action: 'Echo out A', detail: 'On the last beat of the phrase, hit a ¾-beat echo and close A’s fader.' });
    }
    steps.push({ deck: 'A', time: aEnd, action: 'Drop B on the one', detail: `B starts at full level on its ${bName} while A’s tail rings out.` });
  }

  const headline = isBlend
    ? `${d.bars}-bar ${TECHNIQUE_NAME[d.technique].toLowerCase()}`
    : TECHNIQUE_NAME[d.technique];

  return {
    id: `${d.technique}-${d.aStartBar}-${d.bStartBar}-${d.bars}-${n}`,
    technique: d.technique,
    bars: d.bars,
    aStartBar: d.aStartBar,
    aEndBar,
    bStartBar: d.bStartBar,
    bEndBar,
    aStart,
    aEnd,
    bStart,
    bEnd,
    swapTime,
    rate: d.rate,
    score: d.score,
    parts: d.parts,
    headline: headline.charAt(0).toUpperCase() + headline.slice(1),
    reasons,
    cautions,
    steps,
  };
}
