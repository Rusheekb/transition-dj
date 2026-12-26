import { describe, expect, it } from 'vitest';
import { arcTarget, orderSet, type ArcId } from '../src/lib/order';
import { pairFit, type SongNumbers } from '../src/lib/pair';

/** A repeatable pile of songs. */
function pile(n: number, seed = 1): SongNumbers[] {
  let x = seed;
  const next = () => (x = (x * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, () => ({
    bpm: 118 + Math.round(next() * 120) / 10,
    key: { pc: Math.floor(next() * 12), mode: next() < 0.6 ? ('minor' as const) : ('major' as const) },
    energy: 1 + Math.floor(next() * 10),
  }));
}
const fitOf = (songs: SongNumbers[]) => (i: number, j: number) => pairFit(songs[i], songs[j]).score / 100;
const sorted = (order: number[]) => [...order].sort((a, b) => a - b);

describe('putting a set in order', () => {
  it('uses every song exactly once and beats the order they arrived in', () => {
    for (const n of [2, 3, 12, 40]) {
      const songs = pile(n, n);
      const fit = fitOf(songs);
      const { order, meanFit } = orderSet({ n, fit, energy: songs.map((s) => s.energy), arc: 'peak' });
      expect(sorted(order)).toEqual(Array.from({ length: n }, (_, i) => i));
      let given = 0;
      for (let k = 1; k < n; k++) given += fit(k - 1, k);
      // With two or three songs the energy shape can outweigh a slightly better pair.
      expect(meanFit).toBeGreaterThan(given / (n - 1) + (n >= 12 ? 0.1 : -0.1));
    }
  });

  it('gives the same answer every time', () => {
    const songs = pile(20, 5);
    const input = { n: 20, fit: fitOf(songs), energy: songs.map((s) => s.energy), arc: 'waves' as ArcId };
    expect(orderSet(input).order).toEqual(orderSet(input).order);
  });

  it('follows the energy shape it is given', () => {
    const songs = pile(24, 9).map((s) => ({ ...s, bpm: 124, key: { pc: 9, mode: 'minor' as const } }));
    const run = (arc: ArcId) => {
      const { order } = orderSet({ n: 24, fit: () => 0.9, energy: songs.map((s) => s.energy), arc });
      const e = order.map((i) => songs[i].energy);
      const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
      return { start: mean(e.slice(0, 6)), late: mean(e.slice(14, 20)), end: mean(e.slice(-3)) };
    };
    const build = run('build');
    expect(build.end).toBeGreaterThan(build.start + 4);
    const down = run('wind-down');
    expect(down.start).toBeGreaterThan(down.end + 4);
    const peak = run('peak');
    expect(peak.late).toBeGreaterThan(peak.start + 3);
    expect(peak.late).toBeGreaterThan(peak.end);
  });

  it('keeps locked pairs together and pinned songs in place', () => {
    const songs = pile(16, 3);
    const { order } = orderSet({
      n: 16,
      fit: fitOf(songs),
      energy: songs.map((s) => s.energy),
      arc: 'build',
      // The last two contradict earlier ones and are ignored rather than breaking the order.
      locked: [
        [4, 9],
        [9, 2],
        [11, 5],
        [2, 4],
        [4, 7],
      ],
      first: 7,
      last: 0,
    });
    expect(sorted(order)).toEqual(Array.from({ length: 16 }, (_, i) => i));
    expect(order[0]).toBe(7);
    expect(order[15]).toBe(0);
    expect(order[order.indexOf(4) + 1]).toBe(9);
    expect(order[order.indexOf(9) + 1]).toBe(2);
    expect(order[order.indexOf(11) + 1]).toBe(5);
  });

  it('keeps an artist from following themselves when it can', () => {
    const songs = pile(12, 4).map((s) => ({ ...s, bpm: 124, key: { pc: 9, mode: 'minor' as const }, energy: 5 }));
    const group = songs.map((_, i) => ['a', 'b', 'c'][i % 3]);
    const { order } = orderSet({ n: 12, fit: () => 0.8, energy: songs.map((s) => s.energy), group, arc: 'steady' });
    for (let k = 1; k < 12; k++) expect(group[order[k]]).not.toBe(group[order[k - 1]]);
  });

  it('copes with nothing and with one song', () => {
    expect(orderSet({ n: 0, fit: () => 0, energy: [], arc: 'build' }).order).toEqual([]);
    expect(orderSet({ n: 1, fit: () => 0, energy: [5], arc: 'build' }).order).toEqual([0]);
  });

  it('keeps every arc inside the range it is asked for', () => {
    for (const arc of ['build', 'peak', 'waves', 'steady', 'wind-down'] as ArcId[]) {
      for (let x = 0; x <= 1; x += 0.05) {
        expect(arcTarget(arc, x)).toBeGreaterThanOrEqual(0);
        expect(arcTarget(arc, x)).toBeLessThanOrEqual(1.001);
      }
    }
  });
});
