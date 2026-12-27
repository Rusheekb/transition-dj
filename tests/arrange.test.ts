import { describe, expect, it } from 'vitest';
import { analyzeFeatures } from '../src/lib/dsp/analyze';
import { extractFeatures } from '../src/lib/dsp/features';
import { readIntake } from '../src/lib/intake';
import { matchTempo, pairFit, phraseOffset, planPair } from '../src/lib/pair';
import { DEMO_TRACKS, demoBars, demoClip, renderDemoTrack } from '../src/lib/synth';
import { bestOrder, followUps, growOrder, pull } from '../src/set/arrange';
import { exampleSongs } from '../src/set/examples';
import { addSongs, currentSet, emptyWorkspace, fromIntake, notePair, patchSong, pin, setOrder, type Workspace } from '../src/set/model';
import { keyWords, reasons, speedWords, strength } from '../src/set/words';
import { TEST_RATE } from './helpers';

/** Songs named by a letter, with tempo and key written the way a DJ program would export them. */
function songs(lines: [string, string][]): Workspace {
  const text = lines.map(([name, numbers]) => `Artist ${name} - Song ${name}${numbers ? ` (${numbers})` : ''}`).join('\n');
  return addSongs(emptyWorkspace(), readIntake(text).songs.map(fromIntake)).ws;
}
const id = (ws: Workspace, name: string) => Object.values(ws.songs).find((s) => s.title === `Song ${name}`)!.id;
const letters = (ws: Workspace, order: string[]) => order.map((x) => ws.songs[x].title.slice(-1)).join('');
const mean = (ws: Workspace, order: string[]) => order.slice(1).reduce((s, x, i) => s + pull(ws, order[i], x), 0) / (order.length - 1);

const mixed = () =>
  songs([
    ['A', '128 BPM, 8A'],
    ['B', '92 BPM, 3B'],
    ['C', '127 BPM, 9A'],
    ['D', '95 BPM, 4B'],
    ['E', '126 BPM, 8A'],
    ['F', '90 BPM, 3B'],
    ['G', '129 BPM, 9A'],
    ['H', '93 BPM, 4A'],
  ]);

describe('putting songs in order', () => {
  it('beats the pasted order by a wide margin, both quickly and thoroughly', () => {
    const ws = mixed();
    const pasted = mean(ws, currentSet(ws).order);
    const quick = growOrder(ws);
    const best = bestOrder(ws);
    for (const order of [quick, best]) expect([...order].sort()).toEqual([...currentSet(ws).order].sort());
    expect(mean(ws, quick)).toBeGreaterThan(pasted + 0.25);
    expect(mean(ws, best)).toBeGreaterThan(pasted + 0.25);
    // The two speeds end up as two runs with one change between them, not mixed up.
    const fast = [...best].map((x) => ws.songs[x].bpm! > 110);
    expect(fast.filter((f, i) => i && f !== fast[i - 1]).length).toBe(1);
  });

  it('starts with the best pair while songs are still arriving', () => {
    const ws = mixed();
    const [first, second] = growOrder(ws);
    const all = currentSet(ws).order.flatMap((a) => currentSet(ws).order.filter((b) => b !== a).map((b) => pull(ws, a, b)));
    expect(pull(ws, first, second)).toBe(Math.max(...all));
  });

  it('never moves what has been heard', () => {
    const ws = mixed();
    for (const arrange of [growOrder, bestOrder]) {
      const order = arrange(ws, { settled: 3 });
      expect(letters(ws, order).slice(0, 3)).toBe('ABC');
      expect(order).toHaveLength(8);
    }
  });

  it('keeps pairs that work together, wherever they end up', () => {
    let ws = mixed();
    // B into C is a bad pair by the numbers. Someone listened and liked it.
    ws = notePair(ws, id(ws, 'B'), id(ws, 'C'), { verdict: 'works' });
    ws = notePair(ws, id(ws, 'C'), id(ws, 'D'), { verdict: 'works' });
    for (const arrange of [growOrder, bestOrder]) expect(letters(ws, arrange(ws))).toContain('BCD');
  });

  it('does not put two songs together again that did not work', () => {
    let ws = mixed();
    const [first, second] = growOrder(ws);
    ws = notePair(ws, first, second, { verdict: 'no' });
    for (const arrange of [growOrder, bestOrder]) {
      const order = arrange(ws);
      expect(order[order.indexOf(first) + 1]).not.toBe(second);
    }
  });

  it('leaves songs that nothing is known about at the end, in the order they came', () => {
    let ws = songs([
      ['A', ''],
      ['B', '128 BPM, 8A'],
      ['C', ''],
      ['D', '127 BPM, 8A'],
      ['E', '128 BPM, 9A'],
    ]);
    ws = patchSong(ws, id(ws, 'E'), { problem: 'no-clip' });
    for (const arrange of [growOrder, bestOrder]) expect(letters(ws, arrange(ws))).toMatch(/^(BD|DB)ACE$/);
  });

  it('opens and closes with the songs chosen for that', () => {
    let ws = mixed();
    ws = pin(ws, id(ws, 'F'), 'opener', true);
    ws = pin(ws, id(ws, 'A'), 'closer', true);
    const order = letters(ws, bestOrder(ws));
    expect(order[0]).toBe('F');
    expect(order.at(-1)).toBe('A');
    expect(letters(ws, growOrder(ws))[0]).toBe('F');
    // Applying it keeps both pins.
    const applied = currentSet(setOrder(ws, bestOrder(ws)));
    expect([applied.opener, applied.closer]).toEqual([id(ws, 'F'), id(ws, 'A')]);
  });

  it('keeps the chosen first and last song at their ends, whatever is known about them and the others', () => {
    // E has no numbers yet, and neither has F.
    const ws = songs([
      ['A', '128 BPM, 8A'],
      ['B', '92 BPM, 3B'],
      ['C', '127 BPM, 9A'],
      ['D', '95 BPM, 4B'],
      ['E', ''],
      ['F', ''],
    ]);
    for (const arrange of [growOrder, bestOrder]) {
      const last = letters(ws, arrange(pin(ws, id(ws, 'C'), 'closer', true)));
      expect(last.slice(-1)).toBe('C');
      expect(last.slice(-3, -1)).toBe('EF');
      expect(letters(ws, arrange(pin(ws, id(ws, 'F'), 'closer', true))).slice(-1)).toBe('F');
      expect(letters(ws, arrange(pin(ws, id(ws, 'E'), 'opener', true)))[0]).toBe('E');
      // It is not pulled out from under what is playing.
      expect(letters(ws, arrange(pin(ws, id(ws, 'E'), 'opener', true), { settled: 2 }))[0]).toBe('E');
    }
  });

  it('takes what works with the last song along to the end', () => {
    let ws = mixed();
    ws = pin(ws, id(ws, 'H'), 'closer', true);
    const rest = currentSet(ws).order.filter((x) => !['F', 'H'].includes(ws.songs[x].title.slice(-1)));
    ws = setOrder(ws, [...rest, id(ws, 'F'), id(ws, 'H')]);
    ws = notePair(ws, id(ws, 'F'), id(ws, 'H'), { verdict: 'works' });
    for (const arrange of [growOrder, bestOrder]) expect(letters(ws, arrange(ws)).slice(-2)).toBe('FH');
  });

  it('copes with nothing, one song and two', () => {
    expect(growOrder(emptyWorkspace())).toEqual([]);
    expect(bestOrder(emptyWorkspace())).toEqual([]);
    const one = songs([['A', '120 BPM, 8A']]);
    expect(letters(one, growOrder(one))).toBe('A');
    const two = songs([
      ['A', '120 BPM, 8A'],
      ['B', '121 BPM, 8A'],
    ]);
    expect(letters(two, growOrder(two))).toHaveLength(2);
    expect(letters(two, bestOrder(two))).toHaveLength(2);
  });
});

describe('what could follow a song', () => {
  it('ranks by fit, puts what worked first and what did not last', () => {
    let ws = mixed();
    const from = id(ws, 'A');
    expect(letters(ws, followUps(ws, from).map((f) => f.id)).slice(0, 3)).toMatch(/^[CEG]{3}$/);
    ws = notePair(ws, from, id(ws, 'B'), { verdict: 'works' });
    ws = notePair(ws, from, id(ws, 'E'), { verdict: 'no' });
    const after = letters(ws, followUps(ws, from).map((f) => f.id));
    expect(after[0]).toBe('B');
    expect(after.at(-1)).toBe('E');
    expect(after).not.toContain('A');
  });

  it('looks at the song after the gap as well', () => {
    const ws = songs([
      ['A', '128 BPM, 8A'],
      ['B', '128 BPM, 8A'],
      ['C', '118 BPM, 8A'],
      ['X', '128 BPM, 8A'],
      ['Y', '123 BPM, 8A'],
    ]);
    // From A alone X is perfect, but on into C the tempo between the two does better.
    expect(letters(ws, followUps(ws, id(ws, 'A')).map((f) => f.id))[0]).toMatch(/[BX]/);
    const between = followUps(ws, id(ws, 'A'), { into: id(ws, 'C') });
    expect(between.map((f) => f.id)).not.toContain(id(ws, 'C'));
    expect(letters(ws, [between[0].id])).toBe('Y');
    expect(between[0].onward).not.toBeNull();
  });
});

describe('saying why in plain words', () => {
  const fit = (a: [number, number], b: [number, number], ea = 5, eb = 5) => pairFit({ bpm: a[0], key: { pc: a[1], mode: 'minor' }, energy: ea }, { bpm: b[0], key: { pc: b[1], mode: 'minor' }, energy: eb });
  it('names the key, the speed and a jump in energy', () => {
    expect(reasons(fit([124, 9], [124, 9]))).toBe('same key · same speed');
    expect(reasons(fit([128, 9], [124, 4], 5, 8))).toBe('keys go together · 3% faster · more energy');
    expect(speedWords(fit([120, 9], [123, 9]))).toBe('2% slower');
    expect(speedWords(fit([87, 9], [174, 9]))).toBe('counted at half speed');
    expect(speedWords(fit([90, 9], [174, 9]))).toBe('counted at half speed, 3% faster');
    expect(speedWords(fit([100, 9], [130, 9]))).toBe('speeds too far apart to blend');
    expect(keyWords(fit([124, 9], [124, 3]))).toBe('keys clash');
    expect(strength(fit([124, 9], [124, 9]))).toBe(4);
    expect(strength(fit([100, 9], [130, 3]))).toBe(1);
  });
});

describe('the example songs', () => {
  it('are half a minute long, read correctly, and mix with each other', () => {
    const clips = DEMO_TRACKS.map((spec) => {
      const cut = demoClip(spec);
      const audio = renderDemoTrack(cut, TEST_RATE);
      expect(demoBars(cut) % 4).toBe(0);
      expect(audio.length / TEST_RATE).toBeGreaterThan(28);
      expect(audio.length / TEST_RATE).toBeLessThan(35);
      const features = extractFeatures(audio, TEST_RATE);
      const analysis = analyzeFeatures(features);
      expect(Math.abs(analysis.bpm - spec.bpm), spec.title).toBeLessThan(0.15);
      // Half a minute does not always settle the key. What matters is that a wrong one is not claimed with confidence.
      if (analysis.key.pc !== spec.key.pc || analysis.key.mode !== spec.key.mode) expect(analysis.key.confidence, spec.title).toBeLessThan(0.3);
      return { analysis, phrase: phraseOffset(features, analysis), clip: true };
    });
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        if (i === j || matchTempo(clips[i].analysis.bpm, clips[j].analysis.bpm).metric !== 'same') continue;
        const planned = planPair(clips[i], clips[j], { keyLock: true, style: 'auto', length: 'short' })!;
        expect(planned.plan.bars).toBeGreaterThan(0);
        expect(planned.spots).toBeGreaterThan(1);
      }
    }
  });
});

describe('the example set', () => {
  it('holds every example once and knows its tempo and key', () => {
    const songs = exampleSongs();
    expect(songs.map((s) => s.audio?.id).sort()).toEqual(DEMO_TRACKS.map((t) => t.id).sort());
    for (const s of songs) {
      const spec = DEMO_TRACKS.find((t) => t.id === s.audio?.id)!;
      expect([s.asked.bpm, s.asked.key]).toEqual([spec.bpm, spec.key]);
    }
  });

  it('shows one change-over that fits, one that hardly can, and something in between', () => {
    const songs = exampleSongs().map((s) => ({ bpm: s.asked.bpm!, key: s.asked.key!, energy: 6 }));
    const grades = songs.slice(1).map((s, i) => pairFit(songs[i], s).grade);
    expect(grades[0]).toBe('great');
    expect(grades.at(-1)).toBe('hard');
    expect(new Set(grades).size).toBeGreaterThan(2);
  });
});
