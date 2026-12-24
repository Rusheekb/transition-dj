import { describe, expect, it } from 'vitest';
import { camelotLabel } from '../src/lib/camelot';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { DEMO_LEAD_IN, DEMO_TRACKS, demoBars, renderDemoTrack } from '../src/lib/synth';

const SR = 22050;

describe('analysis of the demo tracks', () => {
  for (const spec of DEMO_TRACKS) {
    it(`recovers tempo, key, downbeat and structure of ${spec.title}`, () => {
      const t0 = performance.now();
      const audio = renderDemoTrack(spec, SR);
      const t1 = performance.now();
      const features = extractFeatures(audio, SR);
      const t2 = performance.now();
      const a = analyzeFeatures(features);
      const t3 = performance.now();
      const bars = a.barTimes.length - 1;
      console.log(
        `${spec.title}: bpm ${a.bpm.toFixed(3)} (true ${spec.bpm}) steady=${a.steadyTempo} conf=${a.tempoConfidence.toFixed(2)} key ${camelotLabel(a.key)} (true ${camelotLabel(spec.key)}) conf=${a.key.confidence.toFixed(2)} energy ${a.energy} bars ${bars} (true ${demoBars(spec)}) firstBar ${a.barTimes[0].toFixed(3)} loud ${features.loudnessDb.toFixed(1)} | render ${(t1 - t0).toFixed(0)}ms feat ${(t2 - t1).toFixed(0)}ms analyze ${(t3 - t2).toFixed(0)}ms`,
      );
      console.log('  sections: ' + a.sections.map((s) => `${s.kind}[${s.startBar}-${s.endBar}] e=${s.energy.toFixed(2)}`).join(' '));
      console.log('  truth:    ' + (() => { let b = 0; return spec.layout.map((s) => { const r = `${s.name}[${b}-${b + s.bars}]`; b += s.bars; return r; }).join(' '); })());
      console.log('  phrases:  ' + a.phraseStarts.join(','));
      const m = (src: Float32Array, x: number, y: number) => (Array.from(src.slice(x, y)).reduce((p, c) => p + c, 0) / Math.max(1, y - x)).toFixed(2);
      for (const s of a.sections) console.log(`    ${s.kind.padEnd(6)} ${s.startBar}-${s.endBar}: E ${m(a.barEnergy, s.startBar, s.endBar)} bass ${m(a.barBass, s.startBar, s.endBar)} mid ${m(a.barMid, s.startBar, s.endBar)} drums ${m(a.barDrums, s.startBar, s.endBar)}`);

      expect(Math.abs(a.bpm - spec.bpm)).toBeLessThan(0.05);
      expect(a.steadyTempo).toBe(true);
      expect(camelotLabel(a.key)).toBe(camelotLabel(spec.key));
      // The first bar line sits on the first downbeat, within 15 ms.
      const beat = 60 / spec.bpm;
      const offset = (a.barTimes[0] - DEMO_LEAD_IN) / (4 * beat);
      expect(Math.abs(offset - Math.round(offset)) * 4 * beat).toBeLessThan(0.015);
      expect(Math.abs(bars - demoBars(spec))).toBeLessThanOrEqual(1);
    });
  }
});
