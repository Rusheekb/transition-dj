import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { matchTempo, pairFit, phraseOffset, planPair, type PairSide } from '../src/lib/pair';
import { DEMO_TRACKS, renderDemoTrack } from '../src/lib/synth';
import { barCount } from '../src/lib/types';
import { TEST_RATE, demoAnalysis, demoExcerpts, demoSpec, type Excerpt } from './helpers';

/** Distance from a beat position to the nearest whole multiple of `every` beats. */
const offBy = (beat: number, every: number) => Math.abs(beat - Math.round(beat / every) * every);

interface Clip {
  cut: Excerpt;
  side: PairSide;
}
let clips: Clip[] = [];

beforeAll(() => {
  clips = DEMO_TRACKS.flatMap((d) =>
    demoExcerpts(d.id, 26.2).map((cut) => {
      const analysis = analyzeFeatures(cut.features);
      return { cut, side: { analysis, phrase: phraseOffset(cut.features, analysis), clip: true } };
    }),
  );
}, 60_000);

describe('thirty-second clips cut from anywhere in a song', () => {
  it('finds the tempo, the beat and the bar line in every clip', () => {
    expect(clips.length).toBeGreaterThan(20);
    for (const { cut, side } of clips) {
      const name = `${cut.spec.title} from ${cut.start.toFixed(1)} s`;
      expect(Math.abs(side.analysis.bpm - cut.spec.bpm), name).toBeLessThan(0.15);
      const beatMs = 60000 / cut.spec.bpm;
      // The start of the first full bar really is a downbeat, within 15 ms.
      expect(offBy(cut.beatAt(side.analysis.barTimes[0]), 4) * beatMs, name).toBeLessThan(15);
      expect(offBy(cut.beatAt(side.analysis.barTimes[barCount(side.analysis)]), 4) * beatMs, name).toBeLessThan(15);
    }
  });

  it('does not hear a fast song as one two thirds as fast', () => {
    // A beat and a half of these repeats nearly as well as a beat does.
    for (const [id, bpm] of [['redshift', 171], ['glasshouse', 164], ['paper-suns', 168]] as const) {
      const audio = renderDemoTrack({ ...demoSpec(id), bpm, seed: 107 }, TEST_RATE);
      const clip = audio.slice(Math.round(41 * TEST_RATE), Math.round(71 * TEST_RATE));
      const heard = analyzeFeatures(extractFeatures(clip, TEST_RATE)).bpm;
      // Half time is fine: that is the same beat counted differently.
      const octave = [1, 2].map((m) => Math.abs((heard * m) / bpm - 1));
      expect(Math.min(...octave), `${id} at ${bpm} was heard as ${heard.toFixed(1)}`).toBeLessThan(0.01);
    }
  });

  it('finds where four-bar phrases start in most clips', () => {
    const right = clips.filter(({ cut, side }) => offBy(cut.beatAt(side.analysis.barTimes[side.phrase]), 16) < 0.1).length;
    expect(right / clips.length).toBeGreaterThan(0.75);
  });
});

describe('planning a transition between two clips', () => {
  it('keeps the drums together for the whole overlap, for every pair', () => {
    let blends = 0;
    let onPhrase = 0;
    let fromQuiet = 0;
    for (const a of clips) {
      for (const b of clips) {
        if (a.cut.spec.id === b.cut.spec.id) continue;
        const { metric } = matchTempo(a.side.analysis.bpm, b.side.analysis.bpm);
        let side = b.side;
        if (metric !== 'same') {
          const analysis = analyzeFeatures(b.cut.features, { tempoMultiplier: metric === 'half' ? 0.5 : 2 });
          side = { analysis, phrase: phraseOffset(b.cut.features, analysis), clip: true };
        }
        const planned = planPair(a.side, side, { keyLock: true, style: 'auto' });
        expect(planned).not.toBeNull();
        const { plan } = planned!;
        // Something of A before the change, and something of B after it.
        expect(plan.aStartBar).toBeGreaterThanOrEqual(2);
        expect(barCount(side.analysis) - plan.bEndBar).toBeGreaterThanOrEqual(2);
        expect(plan.aEnd).toBeLessThanOrEqual(a.side.analysis.duration + 0.01);
        if (!plan.bars) continue;
        blends++;
        const beatMs = 60000 / a.cut.spec.bpm;
        for (const [ta, tb] of [
          [plan.aStart, plan.bStart],
          [plan.aEnd, plan.bEnd],
        ]) {
          const gap = a.cut.beatAt(ta) - b.cut.beatAt(tb);
          expect(offBy(gap, 1) * beatMs, `${a.cut.spec.title} into ${b.cut.spec.title}`).toBeLessThan(20);
        }
        if (offBy(a.cut.beatAt(plan.aStart), 16) < 0.1 && offBy(b.cut.beatAt(plan.bStart), 16) < 0.1) onPhrase++;
        // The last bar of A alone, and the first of B alone, should be worth hearing.
        if (a.side.analysis.barEnergy[plan.aStartBar - 1] < 0.45 || side.analysis.barEnergy[plan.bEndBar] < 0.45) fromQuiet++;
      }
    }
    expect(blends).toBeGreaterThan(100);
    // Chance would be one in sixteen.
    expect(onPhrase / blends).toBeGreaterThan(0.5);
    expect(fromQuiet / blends).toBeLessThan(0.05);
  });

  it('offers different spots, and does what it is asked for', () => {
    const [a, b] = [clips.find((c) => c.cut.spec.id === 'glasshouse')!, clips.find((c) => c.cut.spec.id === 'northern-line')!];
    const auto = planPair(a.side, b.side, { keyLock: true, style: 'auto' })!;
    expect(auto.spots).toBeGreaterThan(1);
    const next = planPair(a.side, b.side, { keyLock: true, style: 'auto', spot: 1 })!;
    expect(next.plan.id).not.toBe(auto.plan.id);
    // Asking past the end comes back to the start.
    expect(planPair(a.side, b.side, { keyLock: true, style: 'auto', spot: auto.spots })!.plan.id).toBe(auto.plan.id);

    expect(planPair(a.side, b.side, { keyLock: true, style: 'cut' })!.plan).toMatchObject({ bars: 0, technique: 'cut' });
    expect(planPair(a.side, b.side, { keyLock: true, style: 'echo' })!.plan).toMatchObject({ bars: 0, technique: 'echo-out' });
    expect(planPair(a.side, b.side, { keyLock: true, style: 'quick' })!.plan.bars).toBeLessThanOrEqual(4);
    expect(planPair(a.side, b.side, { keyLock: true, style: 'blend' })!.plan.bars).toBeGreaterThanOrEqual(6);
  });

  it('does not line up a beat that is too hard to hear, unless somebody asks for it', () => {
    const [a, b] = [clips.find((c) => c.cut.spec.id === 'glasshouse')!.side, clips.find((c) => c.cut.spec.id === 'northern-line')!.side];
    const vague = { ...b, analysis: { ...b.analysis, tempoConfidence: 0.1 } };
    for (const [from, to] of [[a, vague], [vague, a]]) {
      expect(planPair(from, to, { keyLock: true, style: 'auto' })!.plan).toMatchObject({ bars: 0, technique: 'echo-out', rate: 1 });
      expect(planPair(from, to, { keyLock: true, style: 'blend' })!.plan.bars).toBeGreaterThan(0);
    }
  });

  it('overlaps songs that were played by hand only briefly, and where they run together', () => {
    const sides = clips.map((c) => c.side);
    const pairs = sides.flatMap((a) => sides.map((b) => ({ a, b, plan: planPair(a, b, { keyLock: true, style: 'auto' })?.plan })));
    const { a, b } = pairs.find(({ a, b, plan }) => a.analysis.bpm !== b.analysis.bpm && plan?.bars === 8)!;
    // A drummer who pushes for eight bars and drags for the next eight.
    const wander = (t: number) => t + 0.08 * Math.sin((2 * Math.PI * t) / 23) ** 3;
    const { barTimes, beats } = b.analysis;
    const played = { ...b, analysis: { ...b.analysis, steadyTempo: false, barTimes: barTimes.map(wander), beats: beats.map(wander) } };
    const middle = ({ plan }: NonNullable<ReturnType<typeof planPair>>) => {
      let most = 0;
      for (let k = 1; k < plan.bars; k++) {
        const there = a.analysis.barTimes[plan.aStartBar + k] - plan.aStart;
        const here = (played.analysis.barTimes[plan.bStartBar + k] - plan.bStart) / plan.rate;
        most = Math.max(most, Math.abs(there - here));
      }
      return most;
    };
    const long = planPair(a, played, { keyLock: true, style: 'auto' })!;
    expect(long.plan.bars).toBeLessThanOrEqual(4);
    expect(middle(long)).toBeLessThan(0.02);
    expect(planPair(a, played, { keyLock: true, style: 'auto', length: 'short' })!.plan.bars).toBe(2);
  });

  it('keeps a short audition short, with both songs heard on their own', () => {
    for (const a of clips) {
      for (const b of clips) {
        if (a.cut.spec.id === b.cut.spec.id || matchTempo(a.side.analysis.bpm, b.side.analysis.bpm).metric !== 'same') continue;
        const { plan, leadBars, tailBars } = planPair(a.side, b.side, { keyLock: true, style: 'auto', length: 'short' })!;
        const seconds = ((leadBars + plan.bars + tailBars) * 240) / a.side.analysis.bpm;
        const name = `${a.cut.spec.title} into ${b.cut.spec.title}: ${leadBars}+${plan.bars}+${tailBars}`;
        expect(seconds, name).toBeLessThan(14.1);
        expect(tailBars, name).toBeGreaterThanOrEqual(2);
        expect(seconds, name).toBeGreaterThan(7);
        // There is that much of each song in the clip.
        expect(plan.aStartBar, name).toBeGreaterThanOrEqual(leadBars);
        expect(barCount(b.side.analysis) - plan.bEndBar, name).toBeGreaterThanOrEqual(tailBars);
        const long = planPair(a.side, b.side, { keyLock: true, style: 'auto', length: 'long' })!;
        expect(long.leadBars + long.plan.bars + long.tailBars, name).toBeGreaterThan(leadBars + plan.bars + tailBars);
      }
    }
  });

  it('mixes a clip with a whole track', () => {
    const whole: PairSide = { analysis: demoAnalysis('glasshouse'), phrase: 0, clip: false };
    const clip = clips.find((c) => c.cut.spec.id === 'northern-line')!;
    const out = planPair(whole, clip.side, { keyLock: true, style: 'auto' })!;
    expect(out.plan.aStart).toBeGreaterThan(whole.analysis.duration * 0.35);
    const back = planPair(clip.side, whole, { keyLock: true, style: 'auto' })!;
    expect(back.plan.bStart).toBeLessThan(whole.analysis.duration * 0.5);
  });

  it('will not overlap songs whose tempos cannot meet', () => {
    const a = clips[0].side;
    const far: PairSide = { ...clips[1].side, analysis: { ...clips[1].side.analysis, bpm: a.analysis.bpm * 1.2 } };
    for (const style of ['auto', 'blend', 'quick'] as const) {
      const planned = planPair(a, far, { keyLock: true, style })!;
      expect(planned.plan.bars).toBe(0);
      expect(planned.plan.rate).toBe(1);
    }
  });
});

describe('rating a pair from its numbers', () => {
  const am = { pc: 9, mode: 'minor' } as const;
  const base = { bpm: 124, key: am, energy: 6 };

  it('likes the same tempo and key best, and ranks the usual problems below it', () => {
    const same = pairFit(base, base);
    const neighbour = pairFit(base, { bpm: 126, key: { pc: 4, mode: 'minor' }, energy: 7 });
    const clash = pairFit(base, { bpm: 124, key: { pc: 3, mode: 'minor' }, energy: 6 });
    const far = pairFit(base, { bpm: 145, key: am, energy: 6 });
    expect(same.grade).toBe('great');
    expect(same.score).toBeGreaterThan(neighbour.score);
    expect(neighbour.score).toBeGreaterThan(clash.score);
    expect(clash.score).toBeGreaterThan(far.score);
    expect(far.beatMatch).toBe(false);
    expect(far.rate).toBe(1);
    expect(far.grade).toBe('hard');
  });

  it('meets half and double time in the middle', () => {
    // The incoming song is the one counted differently: 62 at double time, 140 at half time.
    expect(matchTempo(124, 62)).toEqual({ rate: 1, metric: 'double' });
    expect(matchTempo(70, 140)).toEqual({ rate: 1, metric: 'half' });
    expect(matchTempo(124, 128).metric).toBe('same');
    expect(pairFit(base, { ...base, bpm: 62 }).beatMatch).toBe(true);
  });
});
