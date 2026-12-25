import { describe, expect, it } from 'vitest';
import { camelotLabel } from '../src/lib/camelot';
import { formatTime } from '../src/lib/format';
import { planTransitions, suggestTempoMultiplier, tempoScoreFor, type PlanResult } from '../src/lib/planner';
import { demoAnalysis } from './helpers';

function show(name: string, r: PlanResult) {
  console.log(`\n${name}: tempo ${r.pair.tempoPercent.toFixed(1)}% key ${camelotLabel(r.pair.keyFrom)}→${camelotLabel(r.pair.keyTo)} ${r.pair.relation.label} (${r.pair.keyScore.toFixed(2)})`);
  for (const p of r.plans) {
    console.log(
      `  ${p.score.toFixed(1)}  ${p.headline}: A ${formatTime(p.aStart)}–${formatTime(p.aEnd)} (bars ${p.aStartBar}–${p.aEndBar}) B from ${formatTime(p.bStart)} (bar ${p.bStartBar}) | ` +
        Object.entries(p.parts).map(([k, v]) => `${k.slice(0, 4)} ${v.toFixed(2)}`).join(' '),
    );
    for (const r of p.reasons) console.log(`       + ${r}`);
    for (const c of p.cautions) console.log(`       ! ${c}`);
  }
}

describe('transition planner', () => {
  it('blends compatible house tracks outro-over-intro on phrase lines', () => {
    const a = demoAnalysis('glasshouse');
    const b = demoAnalysis('northern-line');
    const r = planTransitions(a, b, { keyLock: true, exit: 'late' });
    show('Glasshouse → Northern Line', r);
    const best = r.plans[0];
    expect(best.bars).toBeGreaterThanOrEqual(8);
    expect(a.phraseStarts).toContain(best.aStartBar);
    expect(b.phraseStarts).toContain(best.bStartBar);
    // Plays A out: the blend finishes on A's last bar.
    expect(best.aEndBar).toBe(96);
    expect(best.score).toBeGreaterThan(75);
    expect(r.pair.relation.id).toBe('up-fifth');
  });

  it('keeps clashing keys apart', () => {
    const r = planTransitions(demoAnalysis('glasshouse'), demoAnalysis('redshift'), { keyLock: true, exit: 'late' });
    show('Glasshouse → Redshift', r);
    expect(r.pair.relation.id).toBe('clash');
    const best = r.plans[0];
    // Either no overlap at all, or an overlap with no melodic content in common.
    if (best.bars > 0) expect(best.parts.clash).toBeGreaterThan(0.8);
  });

  it('refuses to beat-match across a big tempo gap', () => {
    const r = planTransitions(demoAnalysis('glasshouse'), demoAnalysis('slow-lantern'), { keyLock: true, exit: 'late' });
    show('Glasshouse → Slow Lantern', r);
    expect(r.pair.blendable).toBe(false);
    expect(r.plans.every((p) => p.bars === 0)).toBe(true);
    expect(r.plans[0].technique).toBe('echo-out');
  });

  it('offers an earlier exit in quick-mix mode', () => {
    const a = demoAnalysis('paper-suns');
    const b = demoAnalysis('glasshouse');
    const late = planTransitions(a, b, { keyLock: true, exit: 'late' });
    const early = planTransitions(a, b, { keyLock: true, exit: 'early' });
    show('Paper Suns → Glasshouse (late)', late);
    show('Paper Suns → Glasshouse (early)', early);
    expect(early.plans[0].aEnd).toBeLessThan(late.plans[0].aEnd);
  });

  it('accounts for pitch drift without key lock', () => {
    const a = demoAnalysis('glasshouse');
    const b = demoAnalysis('northern-line');
    const locked = planTransitions(a, b, { keyLock: true, exit: 'late' });
    const vinyl = planTransitions(a, b, { keyLock: false, exit: 'late' });
    expect(vinyl.pair.keyScore).toBeLessThan(locked.pair.keyScore);
    expect(Math.abs(vinyl.pair.detune)).toBeGreaterThan(0.2);
  });

  it('suggests half and double time', () => {
    expect(suggestTempoMultiplier(140, 70)).toBe(2);
    expect(suggestTempoMultiplier(87, 174)).toBe(0.5);
    expect(suggestTempoMultiplier(124, 128)).toBe(1);
    expect(tempoScoreFor(0)).toBe(1);
    expect(tempoScoreFor(5)).toBeLessThan(tempoScoreFor(2));
    expect(tempoScoreFor(12)).toBeLessThan(0.2);
  });
});
