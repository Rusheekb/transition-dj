import { describe, expect, it } from 'vitest';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { SAME_SPEED, findHits, stretch, stretchChannels, varispeed } from '../src/lib/dsp/stretch';
import { camelotLabel } from '../src/lib/camelot';
import { DEMO_TRACKS, renderDemoTrack } from '../src/lib/synth';

const SR = 44100;
const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const tone = (seconds: number, notes: [hz: number, level: number][]) => {
  const x = new Float32Array(Math.round(seconds * SR));
  for (const [hz, level] of notes) for (let i = 0; i < x.length; i++) x[i] += level * Math.sin((2 * Math.PI * hz * i) / SR + hz);
  return x;
};
/** A short, sharp click. */
const click = (x: Float32Array, seconds: number, level: number) => {
  const at = Math.round(seconds * SR);
  for (let i = 0; i < 200 && at + i < x.length; i++) x[at + i] += level * Math.exp(-i / 20) * (i % 2 ? -1 : 1);
};
/** How far from where it is due the sharpest sample is, in milliseconds. */
const offBy = (y: Float32Array, due: number, search = 0.025) => {
  const middle = Math.round(due * SR);
  let best = middle;
  const sharp = (i: number) => Math.abs((y[i] ?? 0) - (y[i - 1] ?? 0));
  for (let i = middle - Math.round(search * SR); i < middle + search * SR; i++) if (sharp(i) > sharp(best)) best = i;
  return ((best - middle) / SR) * 1000;
};
/** The level of short pieces, in decibels: how far apart the loudest and the quietest twentieth of them are. */
const wobble = (y: Float32Array) => {
  const piece = Math.round(0.046 * SR);
  const levels: number[] = [];
  for (let i = SR >> 1; i + piece < y.length - SR; i += 441) levels.push(20 * Math.log10(rms(y.subarray(i, i + piece))));
  levels.sort((a, b) => a - b);
  return levels[Math.floor(levels.length * 0.95)] - levels[Math.floor(levels.length * 0.05)];
};

describe('key-lock time stretch', () => {
  it('changes tempo but not key', () => {
    const spec = DEMO_TRACKS.find((d) => d.id === 'northern-line')!;
    const sr = 22050;
    const audio = renderDemoTrack(spec, sr).subarray(0, sr * 80);
    const rate = 124 / 126;
    const out = stretch(audio, sr, rate);
    expect(Math.abs(out.length - audio.length / rate)).toBeLessThan(4);
    const a = analyzeFeatures(extractFeatures(out, sr));
    expect(Math.abs(a.bpm - 124)).toBeLessThan(0.1);
    expect(camelotLabel(a.key)).toBe(camelotLabel(spec.key));
    // Level is preserved: no dropouts or doubling from the overlap-add.
    expect(rms(out) / rms(audio)).toBeGreaterThan(0.9);
    expect(rms(out) / rms(audio)).toBeLessThan(1.1);
  });

  it('leaves every hit exactly in time, over a bass that would rather slide', () => {
    const bass = tone(12, [[55, 0.3]]);
    for (let t = 0.5; t < 12; t += 0.5) click(bass, t, 0.7);
    for (const rate of [0.93, 0.98, 1.001, 1.03, 1.07]) {
      const y = stretch(bass, SR, rate);
      for (let t = 0.5; t < 11; t += 0.5) expect(Math.abs(offBy(y, t / rate))).toBeLessThan(0.3);
    }
  });

  it('finds the quiet hits between two beats when it knows where the beats are', () => {
    const beats = Array.from({ length: 25 }, (_, i) => i * 0.48);
    // Noise as loud as this hides a small hit from anyone who does not know where to listen.
    let seed = 1;
    const noise = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
    const x = Float32Array.from({ length: 12 * SR }, () => noise() * 0.1);
    for (const t of beats) for (let i = 0; i < 700; i++) x[Math.round((t + 0.24) * SR) + i] += noise() * 0.14 * Math.exp(-i / 400);
    const between = (hits: number[]) => beats.slice(0, 24).filter((t) => hits.some((h) => Math.abs(h / SR - t - 0.24) < 0.006)).length;
    expect(between(findHits(x, SR, beats))).toBeGreaterThan(20);
    expect(between(findHits(x, SR))).toBeLessThan(between(findHits(x, SR, beats)));
  });

  it('does not imagine hits in a chord that is held, which stays even', () => {
    const chord = tone(8, [[43.65, 0.3], [87.3, 0.15], [174.6, 0.08], [261.6, 0.08], [349.2, 0.05], [523.3, 0.03], [1046.5, 0.015]]);
    const beats = Array.from({ length: 17 }, (_, i) => i * 0.48);
    expect(findHits(chord, SR, beats)).toEqual([]);
    for (const rate of [0.96, 1.03]) expect(wobble(stretch(chord, SR, rate, beats))).toBeLessThan(0.3);
  });

  it('moves both channels alike', () => {
    const left = tone(4, [[55, 0.3], [440, 0.1]]);
    click(left, 1, 0.6);
    const right = left.map((v) => v * 0.5);
    const [l, r] = stretchChannels([left, right], SR, 0.97);
    expect(l.reduce((most, v, i) => Math.max(most, Math.abs(v / 2 - r[i])), 0)).toBeLessThan(1e-6);
  });

  it('returns a copy at rate 1, or as good as 1', () => {
    const x = Float32Array.from([0.1, 0.2, 0.3]);
    for (const rate of [1, 1 + SAME_SPEED / 2]) {
      expect(Array.from(stretch(x, 44100, rate))).toEqual(Array.from(x));
      expect(Array.from(varispeed([x], rate)[0])).toEqual(Array.from(x));
    }
    expect(stretch(x, 44100, 1)).not.toBe(x);
  });
});

describe('faster or slower like a record', () => {
  it('moves the pitch with the speed, and keeps the treble', () => {
    for (const rate of [0.95, 1.04]) {
      for (const hz of [100, 3000, 12000, 17000]) {
        const [y] = varispeed([tone(1, [[hz, 0.5]])], rate);
        expect(Math.abs(y.length - SR / rate)).toBeLessThan(2);
        // All of the sound is at the new pitch: nothing lost, and nothing beside it.
        let [c, s, n] = [0, 0, 0];
        for (let i = 1000; i < y.length - 1000; i++, n++) {
          c += y[i] * Math.cos((2 * Math.PI * hz * rate * i) / SR);
          s += y[i] * Math.sin((2 * Math.PI * hz * rate * i) / SR);
        }
        const level = (2 * Math.hypot(c, s)) / n;
        expect(20 * Math.log10(level / 0.5)).toBeGreaterThan(-0.3);
        expect(20 * Math.log10(level / 0.5)).toBeLessThan(0.3);
      }
    }
  });

  it('keeps hits in time', () => {
    const x = tone(6, [[55, 0.2]]);
    for (let t = 0.5; t < 6; t += 0.5) click(x, t, 0.7);
    const [y] = varispeed([x], 0.94);
    for (let t = 0.5; t < 5.5; t += 0.5) expect(Math.abs(offBy(y, t / 0.94))).toBeLessThan(0.1);
  });
});
