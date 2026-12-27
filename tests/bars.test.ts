import { describe, expect, it } from 'vitest';
import { recount, correct, type ReadySong } from '../src/audio/shelf';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { countedAt, moveBars } from '../src/lib/dsp/bars';
import { phraseOffset } from '../src/lib/pair';
import { otherPlaces } from '../src/lib/places';
import type { TrackAnalysis } from '../src/lib/types';
import { demoExcerpts } from './helpers';

const { features } = demoExcerpts('glasshouse', 40)[1];
const plain = analyzeFeatures(features);
const beat = 60 / plain.bpm;
const song = (analysis: TrackAnalysis = plain): ReadySong => ({ side: { analysis, phrase: phraseOffset(features, analysis), clip: true }, features, waveform: {} as ReadySong['waveform'], gain: 0 });

/** How far the bar lines of one reading lie behind those of another, in beats of the song: from 0 up to a bar. */
function later(a: TrackAnalysis, than: TrackAnalysis, bar = 4): number {
  const from = than.barTimes[2];
  const behind = a.barTimes.reduce((least, t) => (t > from - 0.05 && t - from < least ? t - from : least), Infinity);
  const beats = Math.round((behind / beat) * 4) / 4;
  return beats % bar;
}
/** The gaps between beats, which are all alike in a song made by a machine. */
const uneven = ({ beats }: TrackAnalysis): number => {
  const gaps = Array.from(beats.slice(1), (t, i) => t - beats[i]);
  return Math.max(...gaps) - Math.min(...gaps);
};

describe('moving the bar lines of a song', () => {
  it('moves them later by as many beats, and by parts of one', () => {
    for (const by of [0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
      const moved = moveBars(features, plain, by);
      expect(later(moved, plain), `${by}`).toBe(by);
      expect(uneven(moved), `${by}`).toBeLessThan(0.03);
      expect(moved.bpm).toBe(plain.bpm);
      expect(moved.barTimes[0]).toBeGreaterThanOrEqual(0);
      expect(moved.beats.at(-1)!).toBeLessThanOrEqual(plain.duration);
      // No bar at either end gets lost on the way.
      expect(Math.abs(moved.barTimes.length - plain.barTimes.length), `${by}`).toBeLessThanOrEqual(1);
    }
  });

  it('leaves a whole bar where it is, and goes round', () => {
    expect(moveBars(features, plain, 4)).toBe(plain);
    expect(later(moveBars(features, moveBars(features, plain, 3), 1.5), plain)).toBe(0.5);
  });

  it('counts at half and double speed without moving a bar line', () => {
    for (const by of [0, 1, 2, 3, 0.5, 2.5]) {
      const from = moveBars(features, plain, by);
      const fast = countedAt(features, from, 2);
      expect(fast.bpm).toBe(plain.bpm * 2);
      expect(later(fast, from, 2), `double, ${by}`).toBe(0);
      const slow = countedAt(features, from, 0.5);
      expect(slow.bpm).toBe(plain.bpm / 2);
      // Two bars make one now, and it begins with one of the two.
      expect(later(slow, from, 4), `half, ${by}`).toBe(0);
    }
  });
});

describe('a song counted for its partner after somebody has moved its beats', () => {
  it('has moved there as well, by the same stretch of music', () => {
    for (const shift of [0.5, 1, 2, 3.5]) {
      const moved = correct(song(), { shift });
      for (const count of [0.5, 2] as const) {
        const before = recount(song(), count).side.analysis;
        const after = recount(moved, count).side.analysis;
        expect(later(after, before, count === 2 ? 2 : 8), `${shift} beats at ${count}`).toBe(shift % (count === 2 ? 2 : 8));
        expect(after.options.tempoMultiplier).toBe(count);
      }
    }
  });

  it('can be begun with the other of two bars', () => {
    const slow = (shift: number) => recount(correct(song(), { shift }), 0.5).side.analysis;
    expect(later(slow(4), slow(0), 8)).toBe(4);
    expect(later(slow(6), slow(2), 8)).toBe(4);
  });
});

describe('where else the beats of a song could be', () => {
  const heard = (analysis: TrackAnalysis) => ({ features, analysis });

  it('comes to the right place soon when one of two like songs has been put wrong', () => {
    for (const by of [0.5, 1, 1.5, 2, 2.5, 3, 3.5]) {
      const places = otherPlaces(heard(moveBars(features, plain, by)), heard(plain));
      expect(new Set(places).size, `${by}`).toBe(7);
      // Half a bar further on, music like this is nearly the same, so that may be tried before.
      expect(places.slice(0, 2).map((place) => place / 2), `${by}`).toContain(4 - by);
    }
  });
});
