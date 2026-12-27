import { camelotLabel, effectiveKey, keyRelation, type KeyRelation, type MusicalKey } from './camelot';
import { clamp, formatBpm, formatPercent } from './format';
import { TECHNIQUE_NAME, planTransitions, suggestTempoMultiplier, tempoScoreFor, type TechniqueId, type TransitionPlan } from './planner';
import { barCount, type FrameFeatures, type TrackAnalysis } from './types';

/**
 * Pairs: how well one song goes into another, and how to play that change-over
 * when all there is to work with is a short clip of each.
 *
 * Two levels, because a set of forty songs has 1,560 possible pairs:
 *  - `pairFit` needs only tempo, key and energy, so every pair can be rated at once;
 *  - `planPair` needs the audio analysis, and finds the bars to blend for one pair.
 */

// ── Fit from numbers alone ──────────────────────────────────────────────────

export interface SongNumbers {
  bpm: number;
  key: MusicalKey;
  /** 1–10. */
  energy: number;
  /** How far the key can be relied on, 0–1. Left out: fully. */
  keyTrust?: number;
  /** The same for the tempo. */
  beatTrust?: number;
}

export type FitGrade = 'great' | 'good' | 'tricky' | 'hard';

export interface PairFit {
  /** 0–100. */
  score: number;
  grade: FitGrade;
  /** Speed the incoming song is played at to match. 1.02 is 2% faster. */
  rate: number;
  tempoPercent: number;
  /** 'half' and 'double': the incoming song is counted at half or double time. */
  metric: 'same' | 'half' | 'double';
  /** False when the tempos are too far apart to overlap the beats, or one of them is not known. */
  beatMatch: boolean;
  /** False when the beat of one of them is too hard to hear to go by its tempo. */
  speedKnown: boolean;
  relation: KeyRelation;
  /** How far the keys can be relied on, 0–1: that of the less certain song. */
  keyTrust: number;
  /** Incoming energy minus outgoing. */
  energyDelta: number;
  /** One line saying what helps or hurts this pair. */
  summary: string;
}

export const GRADE_NAME: Record<FitGrade, string> = { great: 'Great fit', good: 'Good fit', tricky: 'Tricky', hard: 'Hard to mix' };

/** From here on a key is taken at its word. */
export const KEY_SURE = 0.7;
/** What a pair scores for harmony when nobody knows: a little better than two random keys would. */
const UNKNOWN_KEY_SCORE = 0.6;
/** Below this the beat of a song is so hard to hear that its tempo is wrong about half the time. */
export const BEAT_SURE = 0.3;
const UNKNOWN_TEMPO_SCORE = 0.5;

/** Beyond this the incoming song has to be stretched so far that it sounds wrong. */
export const MAX_STRETCH_PERCENT = 10;

export function gradeFor(score: number): FitGrade {
  return score >= 82 ? 'great' : score >= 66 ? 'good' : score >= 48 ? 'tricky' : 'hard';
}

/** Half and double time are the same groove counted differently, so match in whichever is closest. */
export function matchTempo(from: number, to: number): { rate: number; metric: PairFit['metric'] } {
  const multiplier = suggestTempoMultiplier(from, to);
  return { rate: from / (to * multiplier), metric: multiplier === 1 ? 'same' : multiplier === 2 ? 'double' : 'half' };
}

export function pairFit(a: SongNumbers, b: SongNumbers, keyLock = true): PairFit {
  const { rate, metric } = matchTempo(a.bpm, b.bpm);
  const tempoPercent = (rate - 1) * 100;
  const speedKnown = Math.min(a.beatTrust ?? 1, b.beatTrust ?? 1) >= BEAT_SURE;
  const beatMatch = speedKnown && Math.abs(tempoPercent) <= MAX_STRETCH_PERCENT;
  const sounding = effectiveKey(b.key, beatMatch ? rate : 1, keyLock);
  const relation = keyRelation(a.key, sounding.key);
  const heard = relation.score * (1 - 0.6 * Math.min(1, Math.abs(sounding.detune) / 0.5));
  // A key taken from half a minute of sound is wrong about as often as not, so a doubtful one may neither make nor break a pair.
  const keyTrust = clamp(Math.min(a.keyTrust ?? 1, b.keyTrust ?? 1));
  const keyScore = keyTrust * heard + (1 - keyTrust) * UNKNOWN_KEY_SCORE;
  const tempoScore = speedKnown ? tempoScoreFor(tempoPercent) * (metric === 'same' ? 1 : 0.86) : UNKNOWN_TEMPO_SCORE;
  const energyDelta = b.energy - a.energy;
  // A step or two either way is normal; a set only stumbles on a big jump, and a big drop is worse than a big lift.
  const energyScore = clamp(1 - 0.22 * Math.max(0, energyDelta - 2, -1.5 - energyDelta));

  let score = 100 * (0.42 * tempoScore + 0.38 * keyScore + 0.2 * energyScore);
  // One impossible ingredient cannot be averaged away by the others.
  if (speedKnown && !beatMatch) score = Math.min(score, 45);
  else if (heard < 0.2 && keyTrust >= KEY_SURE) score = Math.min(score, 62);
  score = Math.round(clamp(score, 0, 100));

  const tempoText = !speedKnown
    ? 'tempo hard to tell'
    : !beatMatch
      ? `tempos too far apart (${formatBpm(a.bpm)} and ${formatBpm(b.bpm)} BPM)`
      : metric !== 'same'
        ? `${metric === 'half' ? 'half' : 'double'}-time feel, ${formatPercent(tempoPercent)}`
        : Math.abs(tempoPercent) < 0.5
          ? 'same tempo'
          : `${formatPercent(tempoPercent)} tempo`;
  const energyText = Math.abs(energyDelta) < 1 ? 'same energy' : `energy ${energyDelta > 0 ? '+' : '−'}${Math.abs(energyDelta)}`;
  return {
    score,
    grade: gradeFor(score),
    rate: beatMatch ? rate : 1,
    tempoPercent,
    metric,
    beatMatch,
    speedKnown,
    relation,
    keyTrust,
    energyDelta,
    summary: `${camelotLabel(a.key)} → ${camelotLabel(sounding.key)} ${relation.label.toLowerCase()} · ${tempoText} · ${energyText}`,
  };
}

// ── Reading a clip ──────────────────────────────────────────────────────────

/**
 * Which bars of a clip start a four-bar phrase: returns 0–3, so that bars p, p + 4, p + 8… do.
 *
 * A clip starts anywhere in the song, so bar 0 means nothing. Parts come and go
 * on phrase lines, which makes the single biggest change of arrangement the best
 * evidence; failing that, most loops start on their home chord.
 */
export function phraseOffset(f: FrameFeatures, a: TrackAnalysis): number {
  const n = barCount(a);
  if (n < 6) return 0;
  const T = a.barTimes;
  const mean = (x: Float32Array, hop: number, t0: number, t1: number) => {
    const i0 = Math.max(0, Math.min(x.length - 1, Math.floor(t0 / hop)));
    const i1 = Math.max(i0 + 1, Math.min(x.length, Math.ceil(t1 / hop)));
    let s = 0;
    for (let i = i0; i < i1; i++) s += x[i];
    return s / (i1 - i0);
  };
  const bands = [f.low, f.mid, f.high, f.tonal].map((x) => Float32Array.from({ length: n }, (_, b) => Math.log1p(40 * mean(x, f.hop, T[b], T[b + 1]))));

  const jumps = [0, 0, 0, 0];
  for (let b = 2; b + 2 <= n; b++) {
    const back = Math.min(4, b);
    const ahead = Math.min(4, n - b);
    let jump = 0;
    for (const band of bands) {
      let was = 0;
      let is = 0;
      for (let j = 1; j <= back; j++) was += band[b - j];
      for (let j = 0; j < ahead; j++) is += band[b + j];
      jump += Math.abs(is / ahead - was / back);
    }
    jumps[b % 4] = Math.max(jumps[b % 4], jump);
  }

  const triad = new Float32Array(12);
  triad[a.key.pc] = 1;
  triad[(a.key.pc + (a.key.mode === 'minor' ? 3 : 4)) % 12] = 0.8;
  triad[(a.key.pc + 7) % 12] = 0.8;
  const frames = f.chroma.length / 12;
  const home = [0, 0, 0, 0];
  const bars = [0, 0, 0, 0];
  for (let b = 0; b < n; b++) {
    const c0 = Math.max(0, Math.min(frames - 1, Math.floor((T[b] + 0.04) / f.chromaHop)));
    const c1 = Math.max(c0 + 1, Math.min(frames, Math.ceil(T[b + 1] / f.chromaHop)));
    let dot = 0;
    let norm = 1e-9;
    for (let pc = 0; pc < 12; pc++) {
      let s = 0;
      for (let c = c0; c < c1; c++) s += f.chroma[c * 12 + pc];
      dot += s * triad[pc];
      norm += s * s;
    }
    home[b % 4] += dot / Math.sqrt(norm);
    bars[b % 4]++;
  }
  for (let p = 0; p < 4; p++) home[p] /= Math.max(1, bars[p]);
  const homeTotal = home[0] + home[1] + home[2] + home[3] || 1;

  let best = 0;
  let bestScore = -1;
  for (let p = 0; p < 4; p++) {
    const score = Math.max(0, jumps[p] - 0.6) + (3 * home[p]) / homeTotal;
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best;
}

// ── Planning one change-over ────────────────────────────────────────────────

export type MixStyle = 'auto' | 'blend' | 'quick' | 'echo' | 'cut';

export const STYLE_NAME: Record<MixStyle, string> = {
  auto: 'Best for this pair',
  blend: 'Long blend',
  quick: 'Quick swap',
  echo: 'Echo out',
  cut: 'Straight cut',
};

export interface PairSide {
  analysis: TrackAnalysis;
  /** From `phraseOffset`. Only used for clips. */
  phrase: number;
  /** True for a short excerpt, false for a whole track. */
  clip: boolean;
}

/** 'short' is for telling whether two songs fit; 'long' is for enjoying how. 'first' is a short one for somebody who has never heard one. */
export type AuditionLength = 'first' | 'short' | 'long';

export interface PairPlanOptions {
  keyLock: boolean;
  style: MixStyle;
  /** 0 is the best spot found; 1, 2… are the next best different ones. */
  spot?: number;
  length?: AuditionLength;
}

export interface PairPlan {
  plan: TransitionPlan;
  /** How many different spots there are to try. */
  spots: number;
  /** Bars of each song to play on its own, before and after. */
  leadBars: number;
  tailBars: number;
}

/** A short audition stays under this many seconds, so thirty change-overs take seven minutes and not twenty. */
const SHORT_SECONDS = 14.5;
/**
 * Bars of the first song alone, of both together, and of the second alone, best
 * first. The first song has usually just been heard, so one bar of it will do.
 * The second always gets two: that is where it shows whether it carries on well,
 * and it leaves time to answer.
 */
const SHORT_SHAPES = [
  [2, 4, 2],
  [1, 4, 2],
  [2, 2, 2],
  [1, 2, 2],
] as const;

/** The longest shape that fits, for bars of this many seconds. */
function shortShape(barSeconds: number, overlap?: number): (typeof SHORT_SHAPES)[number] {
  const shapes = SHORT_SHAPES.filter((s) => overlap === undefined || s[1] === overlap);
  return shapes.find((s) => (s[0] + s[1] + s[2]) * barSeconds <= SHORT_SECONDS) ?? shapes[shapes.length - 1] ?? SHORT_SHAPES[SHORT_SHAPES.length - 1];
}

/** Bars to play either side of a change-over that is already planned. */
function around(overlap: number, barSeconds: number, length: AuditionLength): { leadBars: number; tailBars: number } {
  if (length === 'long') return { leadBars: 4, tailBars: overlap ? 4 : 5 };
  if (overlap === 2 || overlap === 4) {
    const [leadBars, , tailBars] = shortShape(barSeconds, overlap);
    return { leadBars: length === 'first' ? 2 : leadBars, tailBars };
  }
  // A cut has nothing to overlap, so both songs get a little longer to make themselves known.
  return overlap ? { leadBars: 2, tailBars: 2 } : { leadBars: barSeconds > 2.2 ? 2 : 3, tailBars: barSeconds > 2.2 ? 2 : 3 };
}

interface Spot {
  i: number;
  j: number;
  bars: number;
  score: number;
  midOverlap: number;
  bassOverlap: number;
}

function average(src: Float32Array, from: number, to: number): number {
  const lo = Math.max(0, Math.min(src.length - 1, from));
  const hi = Math.max(lo + 1, Math.min(src.length, to));
  let s = 0;
  for (let i = lo; i < hi; i++) s += src[i];
  return s / (hi - lo);
}

/**
 * Whether two passages are both loud enough to judge a mix by, 0–1. Bars rated
 * below about 0.35 are breakdowns more than ten decibels under the rest of the
 * song, and a blend into one says nothing about how two songs go together.
 */
function audible(leaving: number, landing: number): number {
  return 0.5 + 0.5 * clamp((Math.min(leaving, landing) - 0.35) / 0.25);
}

/** Bars where a change-over may start (outgoing side) or land (incoming side), each with a preference of 0–1. */
function anchors(side: PairSide, role: 'out' | 'in'): Map<number, number> {
  const a = side.analysis;
  const n = barCount(a);
  const out = new Map<number, number>();
  if (side.clip) {
    for (let b = 0; b <= n; b++) {
      const offset = (((b - side.phrase) % 4) + 4) % 4;
      out.set(b, offset === 0 ? 1 : offset === 2 ? 0.72 : 0.45);
    }
    return out;
  }
  // A whole track: leave late, on a phrase line, and come in early on one.
  const end = a.barTimes[n];
  for (const b of a.phraseStarts) {
    const x = a.barTimes[b] / end;
    if (role === 'out' ? x > 0.4 : x < 0.45) {
      const onSection = a.sections.some((s) => s.startBar === b);
      out.set(b, (onSection ? 1 : 0.8) * (role === 'out' ? 0.6 + 0.4 * clamp((x - 0.4) / 0.4) : 1 - 0.5 * x));
    }
  }
  if (!out.size) out.set(0, 1);
  return out;
}

/** How far bar lines come apart within an overlap whose ends fall together, in seconds. Only songs played by people do that. */
function straying(a: TrackAnalysis, b: TrackAnalysis, i: number, j: number, bars: number): number {
  if (a.steadyTempo && b.steadyTempo) return 0;
  const [from, to] = [a.barTimes[i], b.barTimes[j]];
  const rate = (b.barTimes[j + bars] - to) / (a.barTimes[i + bars] - from);
  let most = 0;
  for (let k = 1; k < bars; k++) most = Math.max(most, Math.abs(a.barTimes[i + k] - from - (b.barTimes[j + k] - to) / rate));
  return most;
}

/** Find the bars to blend. Returns the best spot for each distinct place, best first. */
function findSpots(a: PairSide, b: PairSide, lengths: number[], keyScore: number): Spot[] {
  const A = a.analysis;
  const B = b.analysis;
  const barsA = barCount(A);
  const barsB = barCount(B);
  const from = anchors(a, 'out');
  const to = anchors(b, 'in');
  const keyFactor = 0.5 + 1.3 * (1 - keyScore);
  const spots: Spot[] = [];
  for (const L of lengths) {
    for (const [i, onPhraseA] of from) {
      // Something of A has to be heard before B arrives, and something of B after A has gone.
      if (i < 2 || i + L > barsA) continue;
      for (const [j, onPhraseB] of to) {
        if (j + L + 2 > barsB) continue;
        const half = Math.max(1, L >> 1);
        let midOverlap = 0;
        let bassOverlap = 0;
        for (let k = 0; k < L; k++) {
          midOverlap += A.barMid[i + k] * B.barMid[j + k];
          bassOverlap += A.barBass[i + k] * B.barBass[j + k];
        }
        midOverlap /= L;
        bassOverlap /= L;
        const lead = clamp(i / 4);
        const tail = clamp((barsB - j - L) / 6);
        const clear = clamp(1 - midOverlap * keyFactor);
        const landing = average(B.barEnergy, j + L, j + L + 4);
        const leaving = average(A.barEnergy, i - 2, i);
        const lift = clamp(0.5 + (landing - average(B.barEnergy, j, j + half)) * 1.4);
        const thin = 1 - average(A.barMid, i + half, i + L);
        const drive = average(B.barDrums, j, j + L);
        const phrasing = onPhraseA * onPhraseB;
        const length = L >= 8 ? (keyScore >= 0.55 ? 1 : 0.75) : keyScore >= 0.8 ? 0.85 : 1;
        const score = 0.29 * phrasing + 0.1 * lead + 0.13 * tail + 0.13 * clear + 0.14 * landing + 0.1 * leaving + 0.04 * lift + 0.02 * thin + 0.05 * drive;
        // Two drums a sixtieth of a second apart still pass for one.
        const together = 1 - 0.5 * clamp((straying(A, B, i, j, L) - 0.015) / 0.05);
        spots.push({ i, j, bars: L, score: score * audible(leaving, landing) * together * (0.85 + 0.15 * length), midOverlap, bassOverlap });
      }
    }
  }
  spots.sort((x, y) => y.score - x.score);
  const distinct: Spot[] = [];
  for (const s of spots) {
    if (distinct.length >= 5) break;
    if (!distinct.some((d) => Math.abs(d.i - s.i) < 2 && Math.abs(d.j - s.j) < 2)) distinct.push(s);
  }
  return distinct;
}

/** Find bars to cut between with no overlap: the end of a phrase in A, a full bar of B. */
function findCuts(a: PairSide, b: PairSide): Spot[] {
  const A = a.analysis;
  const B = b.analysis;
  const barsA = barCount(A);
  const barsB = barCount(B);
  const spots: Spot[] = [];
  for (const [i, onPhraseA] of anchors(a, 'out')) {
    if (i < 2 || i > barsA) continue;
    for (const [j, onPhraseB] of anchors(b, 'in')) {
      if (j + 3 > barsB) continue;
      const hit = average(B.barEnergy, j, j + 2);
      const leaving = average(A.barEnergy, i - 2, i);
      const score = (0.4 * onPhraseA * onPhraseB + 0.25 * hit + 0.1 * leaving + 0.1 * clamp(i / 4) + 0.15 * clamp((barsB - j) / 8)) * audible(leaving, hit);
      spots.push({ i, j, bars: 0, score, midOverlap: 0, bassOverlap: 0 });
    }
  }
  spots.sort((x, y) => y.score - x.score);
  const distinct: Spot[] = [];
  for (const s of spots) {
    if (distinct.length >= 5) break;
    if (!distinct.some((d) => Math.abs(d.i - s.i) < 2 && Math.abs(d.j - s.j) < 2)) distinct.push(s);
  }
  return distinct;
}

/**
 * Plan the change-over between two songs, either of which may be a clip.
 *
 * Returns null when a song is too short to work with. `b` must already be
 * counted in the octave that matches `a` (see `matchTempo`).
 */
export function planPair(a: PairSide, b: PairSide, options: PairPlanOptions): PairPlan | null {
  const A = a.analysis;
  const B = b.analysis;
  if (barCount(A) < 3 || barCount(B) < 3) return null;
  const length = options.length ?? 'long';
  const barSeconds = 240 / A.bpm;
  const steady = A.steadyTempo && B.steadyTempo;
  const told = Math.min(A.tempoConfidence, B.tempoConfidence) >= BEAT_SURE;

  // Two whole tracks, and time to listen: plan it the way the decks do.
  if (!a.clip && !b.clip && options.style === 'auto' && length === 'long' && steady && told) {
    const { plans } = planTransitions(A, B, { keyLock: options.keyLock, exit: 'late' });
    if (plans.length) return { plan: plans[(options.spot ?? 0) % plans.length], spots: plans.length, leadBars: 4, tailBars: 4 };
  }

  const roughRate = A.bpm / B.bpm;
  const percent = (roughRate - 1) * 100;
  let style = options.style;
  // A beat that is hard to hear cannot be lined up. Somebody who asks for a blend can put it right by ear.
  const beatMatch = Math.abs(percent) <= MAX_STRETCH_PERCENT && (told || style === 'blend' || style === 'quick');
  const relation = keyRelation(A.key, effectiveKey(B.key, beatMatch ? roughRate : 1, options.keyLock).key);

  // An overlap at two different tempos is a train wreck whatever was asked for.
  if (!beatMatch && (style === 'auto' || style === 'blend' || style === 'quick')) style = 'echo';
  const overlap = style === 'auto' || style === 'blend' || style === 'quick';
  const lengths =
    style === 'quick'
      ? [length === 'long' ? 4 : 2, 2]
      : style === 'blend'
        ? [8, 6, 4]
        : length !== 'long'
          ? shortShape(barSeconds)[1] === 4 && steady
            ? [4, 2]
            : [2, 4]
          : Math.abs(percent) > 6 || relation.score < 0.45 || !steady
            ? [4, 2]
            : [8, 4];

  // Left to itself, a long audition weighs a longer blend against a shorter one. A short one has room for one length only.
  let spots = overlap ? findSpots(a, b, lengths.slice(0, style === 'auto' && length === 'long' ? 2 : 1), relation.score) : findCuts(a, b);
  if (overlap && !spots.length) spots = findSpots(a, b, [4, 2, 1], relation.score);
  if (!spots.length) spots = findCuts(a, b);
  if (!spots.length) return null;

  const spot = spots[(options.spot ?? 0) % spots.length];
  const technique: TechniqueId =
    spot.bars === 0
      ? style === 'cut'
        ? 'cut'
        : 'echo-out'
      : spot.midOverlap > 0.55 && relation.score < 0.55
        ? 'filter'
        : spot.bassOverlap > 0.12
          ? 'bass-swap'
          : 'fade';

  const aStart = A.barTimes[spot.i];
  const aEnd = A.barTimes[spot.i + spot.bars];
  const bStart = B.barTimes[spot.j];
  const bEnd = B.barTimes[spot.j + spot.bars];
  // Match over the bars that actually overlap, so a drummer who drifts still lands on the last bar line.
  const rate = spot.bars > 0 ? (bEnd - bStart) / (aEnd - aStart) : beatMatch ? roughRate : 1;
  const swapBar = technique === 'bass-swap' ? spot.i + Math.max(1, spot.bars >> 1) : undefined;
  const headline = spot.bars > 0 ? `${spot.bars}-bar ${TECHNIQUE_NAME[technique].toLowerCase()}` : TECHNIQUE_NAME[technique];
  return {
    spots: spots.length,
    ...around(spot.bars, barSeconds, length),
    plan: {
      id: `pair-${technique}-${spot.i}-${spot.j}-${spot.bars}`,
      technique,
      bars: spot.bars,
      aStartBar: spot.i,
      aEndBar: spot.i + spot.bars,
      bStartBar: spot.j,
      bEndBar: spot.j + spot.bars,
      aStart,
      aEnd,
      bStart,
      bEnd,
      swapTime: swapBar !== undefined ? A.barTimes[swapBar] : undefined,
      rate,
      score: Math.round(spot.score * 1000) / 10,
      parts: { phrasing: 0, exit: 0, entry: 0, clash: 0, energy: 0, tempo: tempoScoreFor(percent), key: relation.score },
      headline: headline.charAt(0).toUpperCase() + headline.slice(1),
      reasons: [],
      cautions: [],
      steps: [],
    },
  };
}
