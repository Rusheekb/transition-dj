import { describe, expect, it } from 'vitest';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { stretch } from '../src/lib/dsp/stretch';
import { camelotLabel } from '../src/lib/camelot';
import { DEMO_TRACKS, renderDemoTrack } from '../src/lib/synth';

describe('key-lock time stretch', () => {
  it('changes tempo but not key', () => {
    const spec = DEMO_TRACKS.find((d) => d.id === 'northern-line')!;
    const sr = 22050;
    const audio = renderDemoTrack(spec, sr).subarray(0, sr * 80);
    const rate = 124 / 126;
    const t0 = performance.now();
    const out = stretch(audio, sr, rate);
    console.log(`stretch 80 s at 22 kHz: ${(performance.now() - t0).toFixed(0)} ms`);
    expect(Math.abs(out.length - audio.length / rate)).toBeLessThan(4);
    const a = analyzeFeatures(extractFeatures(out, sr));
    expect(Math.abs(a.bpm - 124)).toBeLessThan(0.1);
    expect(camelotLabel(a.key)).toBe(camelotLabel(spec.key));
    // Level is preserved: no dropouts or doubling from the overlap-add.
    const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
    expect(rms(out) / rms(audio)).toBeGreaterThan(0.9);
    expect(rms(out) / rms(audio)).toBeLessThan(1.1);
  });

  it('returns a copy at rate 1', () => {
    const x = Float32Array.from([0.1, 0.2, 0.3]);
    expect(Array.from(stretch(x, 44100, 1))).toEqual(Array.from(x));
  });
});
