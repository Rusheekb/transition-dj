import { describe, expect, it } from 'vitest';
import { correct } from '../src/audio/shelf';
import { fromCamelot, toCamelot } from '../src/lib/camelot';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { orderSet } from '../src/lib/order';
import { KEY_SURE, pairFit, phraseOffset } from '../src/lib/pair';
import { DEMO_TRACKS, renderDemoTrack } from '../src/lib/synth';
import { decideKey, decideSpeed } from '../src/set/finder';
import type { SetSong } from '../src/set/model';

const code = (c: string) => fromCamelot({ n: Number(c.slice(0, -1)), letter: c.at(-1) as 'A' | 'B' });

describe('keys that may be wrong', () => {
  const a = { bpm: 124, energy: 6, key: code('8A') };
  const clashing = { bpm: 124, energy: 6, key: code('2B') };
  const matching = { bpm: 124, energy: 6, key: code('8A') };

  it('make less of a difference than keys that are certain', () => {
    const gap = (trust: number) => pairFit({ ...a, keyTrust: trust }, matching).score - pairFit({ ...a, keyTrust: trust }, clashing).score;
    expect(gap(1)).toBeGreaterThan(30);
    expect(gap(0.4)).toBeLessThan(gap(1) * 0.5);
    expect(gap(0)).toBe(0);
  });

  it('count as certain when nothing is said about them', () => {
    expect(pairFit(a, clashing).score).toBe(pairFit({ ...a, keyTrust: 1 }, { ...clashing, keyTrust: 1 }).score);
  });

  it('do not cap a pair that fits otherwise', () => {
    expect(pairFit(a, clashing).score).toBeLessThanOrEqual(62);
    expect(pairFit(a, { ...clashing, keyTrust: 0.3 }).score).toBeGreaterThan(66);
  });
});

describe('which key to believe', () => {
  const song = (change: Partial<SetSong>): SetSong => ({ id: 's', title: 'x', artist: 'y', audio: null, asked: { text: '', title: '', artist: '' }, ...change });
  const heard = (c: string, confidence: number) => ({ ...code(c), confidence });
  const said = ({ key, trust }: { key: Parameters<typeof toCamelot>[0]; trust: number }) => [`${toCamelot(key).n}${toCamelot(key).letter}`, trust];

  it('takes the person’s own word first', () => {
    expect(said(decideKey(song({ asked: { text: '', title: '', artist: '', key: code('4A') } }), heard('8A', 0.9)))).toEqual(['4A', 1]);
    expect(said(decideKey(song({ fix: { key: code('5A') }, asked: { text: '', title: '', artist: '', key: code('4A') } }), heard('8A', 0.9)))).toEqual(['5A', 1]);
  });

  it('is sure when the sound and a published table agree, and not when they differ', () => {
    expect(said(decideKey(song({ numbers: 'published', key: code('8A') }), heard('8A', 0.1)))).toEqual(['8A', 1]);
    const [weak] = said(decideKey(song({ numbers: 'published', key: code('9A') }), heard('8A', 0.1)));
    const [strong, trust] = said(decideKey(song({ numbers: 'published', key: code('9A') }), heard('8A', 0.8)));
    expect([weak, strong]).toEqual(['9A', '8A']);
    expect(trust).toBeLessThan(0.7);
  });

  it('takes a key from the sound alone for certain only when that is right four times in five', () => {
    const trust = (confidence: number) => decideKey(song({}), heard('8A', confidence)).trust;
    expect(trust(0.6)).toBeLessThan(KEY_SURE);
    expect(trust(0.66)).toBeGreaterThanOrEqual(KEY_SURE);
    expect(trust(1)).toBeLessThan(1);
  });

  it('gives the same answer on the next visit', () => {
    for (const confidence of [0.1, 0.55, 0.8]) {
      const first = decideKey(song({ numbers: 'published', key: code('9A') }), heard('8A', confidence));
      expect(decideKey(song({ numbers: 'measured', key: first.key, keyTrust: first.trust }), heard('8A', confidence))).toEqual(first);
    }
  });
});

describe('speeds that may be wrong', () => {
  const a = { bpm: 124, energy: 6, key: code('8A') };

  it('neither make nor break a pair', () => {
    const vague = (bpm: number) => pairFit(a, { ...a, bpm, beatTrust: 0.1 });
    expect(vague(124).score).toBe(vague(171).score);
    expect(vague(124)).toMatchObject({ beatMatch: false, speedKnown: false, rate: 1 });
    expect(pairFit(a, { ...a, bpm: 171 }).score).toBeLessThan(vague(171).score);
    expect(vague(124).score).toBeLessThan(pairFit(a, a).score);
  });

  it('give way to a published one, and stay the same on the next visit', () => {
    const song = (change: Partial<SetSong>): SetSong => ({ id: 's', title: 'x', artist: 'y', audio: null, asked: { text: '', title: '', artist: '' }, ...change });
    const vague = { bpm: 171.1, tempoConfidence: 0.06 };
    expect(decideSpeed(song({ numbers: 'published', bpm: 126 }), vague)).toBe(126);
    expect(decideSpeed(song({ numbers: 'measured', bpm: 126, beatTrust: 0.06 }), vague)).toBe(126);
    expect(decideSpeed(song({ numbers: 'measured', bpm: 63, beatTrust: 0.06, fix: { count: 0.5 } }), vague)).toBe(126);
    expect(decideSpeed(song({}), vague)).toBe(171.1);
    expect(decideSpeed(song({ numbers: 'published', bpm: 126 }), { bpm: 125.1, tempoConfidence: 0.9 })).toBe(125.1);
  });
});

describe('putting a clip right by hand', () => {
  const RATE = 22050;
  const spec = DEMO_TRACKS.find((t) => t.id === 'glasshouse')!;
  const audio = renderDemoTrack(spec, RATE).slice(30 * RATE, 60 * RATE);
  const features = extractFeatures(audio, RATE);
  const analysis = analyzeFeatures(features);
  const ready = { side: { analysis, phrase: phraseOffset(features, analysis), clip: true }, features, waveform: { n: 0, low: new Uint8Array(), mid: new Uint8Array(), high: new Uint8Array() }, gain: 0 };

  it('moves the bar lines by whole beats and changes nothing else', () => {
    const beat = 60 / analysis.bpm;
    const moved = correct(ready, { shift: 1 }).side.analysis;
    expect(moved.bpm).toBe(analysis.bpm);
    const off = (((moved.barTimes[1] - analysis.barTimes[1]) / beat) % 4 + 4) % 4;
    expect(off).toBeCloseTo(1, 1);
    expect(ready.side.analysis).toBe(analysis);
    // Whoever has moved them has heard where they belong.
    const vague = { ...ready, side: { ...ready.side, analysis: { ...analysis, tempoConfidence: 0.1 } } };
    expect([correct(vague, { shift: 1 }), correct(vague, { count: 2 }), correct(vague, { key: code('2B') })].map((s) => s.side.analysis.tempoConfidence)).toEqual([1, 1, 0.1]);
  });

  it('counts at double speed', () => {
    const twice = correct(ready, { count: 2 }).side.analysis;
    expect(twice.bpm).toBeCloseTo(analysis.bpm * 2, 1);
    expect(twice.barTimes.length).toBeGreaterThan(analysis.barTimes.length * 1.7);
  });

  it('uses another key, and keeps it when the count changes too', () => {
    const { key, bpm } = correct(ready, { count: 0.5, key: code('2B') }).side.analysis;
    expect(key).toMatchObject({ ...code('2B'), confidence: 1 });
    expect(bpm).toBeCloseTo(analysis.bpm / 2, 1);
  });
});

describe('a level set', () => {
  it('takes small steps in energy where the songs fit equally well', () => {
    const energy = [3, 9, 4, 8, 5, 7, 6, 3, 9];
    const steps = (order: number[]) => order.slice(1).reduce((s, x, i) => s + Math.max(0, Math.abs(energy[x] - energy[order[i]]) - 1), 0);
    const { order } = orderSet({ n: energy.length, fit: () => 0.8, energy, arc: 'steady' });
    expect(steps(order)).toBe(0);
  });
});
