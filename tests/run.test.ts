import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromCamelot } from '../src/lib/camelot';
import type { AuditionLength } from '../src/lib/pair';
import { withExamples } from '../src/set/examples';
import { hear } from '../src/set/hear';
import type { Desk } from '../src/set/hooks';
import { addSongs, changeOvers, createSet, currentSet, notePair, openSet, pairKey, patchSong, removeSong, setAside, setAuto, setOrder, type NewSong } from '../src/set/model';
import type { Playing, PlayerState, Take } from '../src/set/player';
import { Run } from '../src/set/run';
import { SetStore } from '../src/set/store';

const code = (c: string) => fromCamelot({ n: Number(c.slice(0, -1)), letter: c.at(-1) as 'A' | 'B' });

/** Songs named by letter, with numbers that make the wanted order of fit plain. */
function desk(songs: [name: string, bpm: number, key: string][], { auto = false, busy = 0, pasted = false, unfound = '' } = {}) {
  const store = new SetStore(null);
  const paste = () => store.learn((ws) => {
    const list: NewSong[] = songs.map(([title, bpm, key]) => ({
      title,
      artist: `by ${title}`,
      // A song that is still being looked for may be in the table of known tempos and keys all the same.
      audio: unfound.includes(title) ? null : { kind: 'apple', id: String(title.charCodeAt(0)), country: 'us' },
      bpm: bpm || undefined,
      key: bpm ? code(key) : undefined,
      energy: 5,
      numbers: bpm ? (unfound.includes(title) ? 'published' : 'measured') : undefined,
      asked: { text: title, title, artist: `by ${title}` },
    }));
    const next = addSongs(ws, list).ws;
    return { ...next, sets: next.sets.map((s) => ({ ...s, auto })) };
  });
  // Either the songs are there from last time, or they are pasted while the page is open.
  if (!pasted) paste();
  const played: string[] = [];
  /** How long each of them was asked to be. */
  const lengths: string[] = [];
  const readied: string[] = [];
  let state: PlayerState = { now: null, phase: 'idle', problem: null, about: [], length: 'short', ended: false };
  const title = (id: string) => store.get().songs[id].title;
  const player = {
    onFinished: null as ((what: Playing) => void) | null,
    onInterrupted: null as (() => void) | null,
    get: () => state,
    isOn: (from: string, to: string) => state.phase !== 'idle' && state.now?.kind === 'pair' && state.now.from === from && state.now.to === to,
    playPair: async (from: string, to: string, length: AuditionLength = 'short') => {
      lengths.push(length);
      const short = [from, to].filter((id) => finder.short.has(id));
      if (short.length) {
        played.push(`${title(from)}${title(to)} short`);
        state = { ...state, now: { kind: 'pair', from, to }, phase: 'idle', problem: 'too-short', about: short.slice(0, 1) };
        return;
      }
      const silent = [from, to].filter((id) => finder.phases.get(id) === 'stuck');
      if (silent.length) {
        played.push(`${title(from)}${title(to)} silent`);
        state = { ...state, now: { kind: 'pair', from, to }, phase: 'idle', problem: 'no-sound', about: silent };
        return;
      }
      played.push(`${title(from)}${title(to)}${length === 'long' ? ' long' : ''}`);
      state = { ...state, now: { kind: 'pair', from, to }, phase: 'playing', problem: null, length };
      store.learn((ws) => notePair(ws, from, to, { heard: true }));
    },
    wake: async () => void played.push('wake'),
    stop: () => {
      if (state.phase !== 'idle') played.push('stop');
      state = { ...state, phase: 'idle' };
    },
    anticipate: async (pairs: [string, string][]) => {
      readied.length = 0;
      readied.push(...pairs.map(([a, b]) => title(a) + title(b)));
    },
    /** Seconds into what is playing. The second song comes in at 4. */
    elapsed: 10,
    progress: () => (state.phase === 'playing' ? { total: 12, inAt: 4, outAt: 8, elapsed: player.elapsed } : null),
    take: (from: string, to: string) => (finder.take && ![from, to].some((id) => finder.short.has(id)) ? finder.take(from, to) : null),
  };
  const finder = { subscribers: new Set<() => void>(), busy, phases: new Map<string, 'ready' | 'loading' | 'stuck'>(), certain: new Map<string, number>(), short: new Set<string>(), take: null as ((from: string, to: string) => Take) | null };
  let clock = 0;
  const run = new Run({
    store,
    player,
    finder: {
      phase: (id) => finder.phases.get(id) ?? 'ready',
      progress: () => ({ total: songs.length, ready: songs.length - finder.busy, check: 0, stuck: 0, busy: finder.busy, secondsLeft: 0 }),
      subscribe: (l) => {
        finder.subscribers.add(l);
        return () => finder.subscribers.delete(l);
      },
      ready: (id) => ({ side: { analysis: { barConfidence: finder.certain.get(id) ?? 0.5 } } }) as never,
      fix: (id, change) => store.learn((ws) => patchSong(ws, id, { fix: { ...ws.songs[id].fix, shift: (change.shift ?? 0) % 8 } })),
    },
    now: () => clock,
  });
  if (pasted) {
    run.start();
    paste();
    for (const l of finder.subscribers) l();
  }
  const id = (name: string) => Object.values(store.get().songs).find((s) => s.title === name)!.id;
  const at = () => {
    const place = run.get().at;
    return place ? title(place.from) + title(place.to) : null;
  };
  return {
    store,
    run,
    player,
    finder,
    played,
    lengths,
    readied,
    id,
    at,
    order: () => currentSet(store.get()).order.map(title).join(''),
    crate: () => currentSet(store.get()).crate.map(title).join(''),
    says: (pair: string) => store.get().pairs[pairKey(id(pair[0]), id(pair[1]))]?.verdict,
    /** The change-over plays to its end. */
    end: () => {
      const { now } = state;
      state = { ...state, phase: 'idle' };
      if (now) player.onFinished?.(now);
    },
    wait: (ms: number) => (clock += ms),
    /** An answer, after having listened for a while. */
    press: (what: 'keep' | 'another' | 'reject' | 'alsoWorks') => {
      clock += 5000;
      run[what]();
    },
    /** A song that was being looked for has been found. */
    find: (name: string) => {
      const song = Object.values(store.get().songs).find((s) => s.title === name)!;
      store.learn((ws) => patchSong(ws, song.id, { audio: { kind: 'apple', id: `found-${name}`, country: 'us' } }));
      for (const l of finder.subscribers) l();
    },
    news: () => {
      for (const l of finder.subscribers) l();
    },
  };
}

// A into B, C, D gets steadily worse; E is out of reach of all of them.
const FIVE: [string, number, string][] = [
  ['A', 124, '8A'],
  ['B', 124, '8A'],
  ['C', 126, '9A'],
  ['D', 128, '3B'],
  ['E', 90, '2B'],
];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('going through a set', () => {
  it('starts at the top, plays, and goes on to the next answer that is wanted', async () => {
    const d = desk(FIVE);
    d.run.start();
    expect(d.at()).toBe('AB');
    expect(d.played).toEqual([]);
    d.run.toggle();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.played).toEqual(['AB']);
    expect(d.readied).toEqual(['BC', 'AC']);
    d.press('keep');
    expect(d.says('AB')).toBe('works');
    expect(d.played).toEqual(['AB', 'BC']);
    expect(d.at()).toBe('BC');
    expect(d.run.get().said.text).toBe('Works. 1 of 4 works. Next: B into C.');
    d.run.toggle();
    expect(d.played).toEqual(['AB', 'BC', 'stop']);
  });

  it('stops saying what it was saying once somebody presses Play, and can say it again later', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.remark('1 set came in from the copy.');
    const { n } = d.run.get().remark!;
    d.run.toggle();
    expect(d.run.get().remark).toBeNull();
    d.run.remark('1 set came in from the copy.');
    expect(d.run.get().remark!.n).toBeGreaterThan(n);
  });

  it('takes a little longer over the very first one', () => {
    const d = desk(FIVE);
    d.run.start();
    expect(d.run.usualLength()).toBe('first');
    d.run.play();
    d.press('keep');
    d.run.play('long');
    d.run.play();
    expect(d.lengths).toEqual(['first', 'short', 'long', 'short']);
  });

  it('remembers whether an answer was given on clips', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => patchSong(ws, d.id('C'), { audio: { kind: 'file', id: 'c' } }));
    d.store.learn((ws) => patchSong(ws, d.id('D'), { audio: { kind: 'file', id: 'd' } }));
    d.store.learn((ws) => setAuto(ws, false));
    d.run.start();
    const note = (pair: string) => d.store.get().pairs[pairKey(d.id(pair[0]), d.id(pair[1]))];
    for (let i = 0; i < 3; i++) {
      d.run.play();
      d.press('keep');
    }
    expect(note('AB')).toMatchObject({ verdict: 'works', clips: true });
    expect(note('BC')).toMatchObject({ verdict: 'works', clips: true });
    expect(note('CD')).toMatchObject({ verdict: 'works' });
    expect(note('CD').clips).toBeUndefined();
    // Taking the answer back takes that with it.
    d.run.forget(d.id('A'), d.id('B'));
    expect(note('AB').verdict).toBeUndefined();
    expect(note('AB').clips).toBeUndefined();
  });

  it('skips what has been answered already', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(ws, d.id('B'), d.id('C'), { verdict: 'works' }));
    d.run.start();
    d.run.play();
    d.press('keep');
    expect(d.at()).toBe('CD');
  });

  it('ignores a second press nobody can have meant', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('keep');
    d.wait(150);
    d.run.keep();
    d.run.another();
    expect(d.at()).toBe('BC');
    expect(d.says('BC')).toBeUndefined();
  });

  it('says when the end is reached, and lets go of it when songs are added', () => {
    const d = desk(FIVE.slice(0, 3));
    d.run.start();
    d.run.play();
    d.press('keep');
    d.press('keep');
    expect(d.run.get().over).toBe(true);
    expect(d.player.get().phase).toBe('idle');
    d.press('keep');
    expect(d.played.at(-1)).toBe('stop');
    d.store.act('Added 1 song', (ws) => addSongs(ws, [{ title: 'F', artist: 'f', audio: null, asked: { text: 'F', title: 'F', artist: 'f' } }]).ws);
    expect(d.run.get().over).toBe(false);
  });

  it('steps without answering, and plays from a press of play until Stop', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.step(1);
    expect(d.at()).toBe('BC');
    expect(d.played).toEqual([]);
    d.run.play();
    d.run.step(1);
    expect(d.played).toEqual(['BC', 'CD']);
    // It has ended by itself, and the person goes on listening.
    d.end();
    d.run.step(-1);
    expect(d.played).toEqual(['BC', 'CD', 'BC']);
    d.run.stop();
    d.run.step(-1);
    d.run.step(-1);
    expect(d.at()).toBe('AB');
    expect(d.played).toEqual(['BC', 'CD', 'BC', 'stop']);
    expect(d.run.get().said.text).toBe('Back to A into B.');
  });

  it('steps exactly one on, answered or not, and to the end after the last', () => {
    const d = desk(FIVE.slice(0, 4));
    d.store.learn((ws) => notePair(ws, d.id('B'), d.id('C'), { verdict: 'works' }));
    d.run.start();
    d.run.play();
    d.run.step(1);
    expect(d.at()).toBe('BC');
    expect(d.says('AB')).toBeUndefined();
    d.run.step(1);
    expect(d.at()).toBe('CD');
    d.run.step(1);
    expect(d.run.get().over).toBe(true);
    expect(d.run.get().said.text).toBe('That was the last one. 1 of 3 works.');
    // Back from there is the last one again.
    d.run.step(-1);
    expect(d.at()).toBe('CD');
    expect(d.run.get().over).toBe(false);
  });

  it('passes over songs without sound, and says so', () => {
    const d = desk(FIVE);
    d.finder.phases.set(d.id('C'), 'stuck');
    d.run.start();
    d.run.play();
    d.run.step(1);
    expect(d.at()).toBe('DE');
    expect(d.run.get().said.text).toBe('There is no sound for C. Next: D into E.');
    d.run.step(-1);
    expect(d.at()).toBe('AB');
  });

  it('goes on to the next when two do not work together', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('reject');
    expect(d.says('AB')).toBe('no');
    expect(d.at()).toBe('BC');
    expect(d.played).toEqual(['AB', 'BC']);
    expect(d.run.get().said.text).toBe('Doesn’t work. Next: B into C.');
  });

  it('goes through all of a set with an answer each', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    for (const what of ['keep', 'reject', 'keep', 'reject'] as const) d.press(what);
    expect(['AB', 'BC', 'CD', 'DE'].map(d.says)).toEqual(['works', 'no', 'works', 'no']);
    expect(d.run.get().over).toBe(true);
    expect(d.run.get().said.text).toBe('Doesn’t work. That was the last one. 2 of 4 work.');
  });

  it('goes on when a song turns out to have no sound while it is waited for', async () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.finder.phases.set(d.id('C'), 'loading');
    d.press('keep');
    expect(d.at()).toBe('BC');
    // Listening comes to the next one, and it fails.
    d.finder.phases.set(d.id('D'), 'stuck');
    d.press('keep');
    await vi.advanceTimersByTimeAsync(0);
    expect(d.run.get().over).toBe(true);
  });

  it('goes on by itself from a song that turns out silent, but not from one that was asked for', async () => {
    const d = desk([...FIVE, ['F', 126, '9A']]);
    const { playPair } = d.player;
    d.run.start();
    d.run.play();
    // It looks as if it had a sound until it is about to be played.
    d.player.playPair = async (from, to, length) => {
      if (from === d.id('C') || to === d.id('C')) d.finder.phases.set(d.id('C'), 'stuck');
      return playPair(from, to, length);
    };
    d.press('keep');
    await vi.advanceTimersByTimeAsync(0);
    expect(d.played).toEqual(['AB', 'BC silent', 'DE']);
    expect(d.at()).toBe('DE');
    expect(d.run.get().said.text).toBe('There is no sound for C. Next: D into E.');
    d.run.playAt(d.id('B'), d.id('C'));
    await vi.advanceTimersByTimeAsync(0);
    expect(d.at()).toBe('BC');
    expect(d.played.at(-1)).toBe('BC silent');
  });

  it('stays where it is when nothing at all can be played', async () => {
    const d = desk(FIVE);
    d.run.start();
    for (const n of 'ABCDE') d.finder.phases.set(d.id(n), 'stuck');
    d.run.play();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.played).toEqual(['AB silent']);
    expect(d.at()).toBe('AB');
    expect(d.run.get().over).toBe(false);
  });

  it('starts at the first two songs that can be heard', () => {
    const d = desk(FIVE);
    d.finder.phases.set(d.id('A'), 'stuck');
    d.run.start();
    expect(d.at()).toBe('BC');
  });

  it('makes no sound of its own accord when asked not to', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setQuiet(true);
    d.run.setRolling(true);
    d.run.play();
    d.press('keep');
    expect(d.at()).toBe('BC');
    expect(d.played).toEqual(['AB', 'stop']);
    expect(d.readied).toEqual(['BC']);
    d.press('another');
    expect(d.at()).toBe('BD');
    d.run.play();
    d.end();
    vi.advanceTimersByTime(3000);
    expect(d.played).toEqual(['AB', 'stop', 'BD']);
  });

  it('comes to what was never heard further up before it says that this was all', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.playAt(d.id('C'), d.id('D'));
    d.press('keep');
    expect(d.at()).toBe('DE');
    d.press('keep');
    expect(d.at()).toBe('AB');
    expect(d.run.get().over).toBe(false);
    // One that was heard and left without an answer does not come again.
    d.run.step(1);
    expect(d.at()).toBe('BC');
    d.press('reject');
    expect(d.run.get().over).toBe(true);
    expect(d.says('AB')).toBeUndefined();
  });

  it('goes to the very end with Next, from where the rest can be heard', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.playAt(d.id('D'), d.id('E'));
    d.run.step(1);
    expect(d.run.get().over).toBe(true);
    d.run.hearUnheard();
    expect(d.at()).toBe('AB');
    d.press('keep');
    expect(d.at()).toBe('BC');
    d.press('keep');
    d.press('keep');
    // The last one was heard, though nothing was said about it.
    expect(d.run.get().over).toBe(true);
    expect(d.run.tally()).toEqual({ all: 4, works: 3, open: 1, unheard: 0 });
    expect(d.played).toEqual(['DE', 'stop', 'AB', 'BC', 'CD', 'stop']);
  });

  it('takes a double click for one press', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.press(d.id('B'), d.id('C'));
    d.wait(150);
    d.run.press(d.id('B'), d.id('C'));
    expect(d.played).toEqual(['BC']);
    d.wait(1000);
    d.run.press(d.id('B'), d.id('C'));
    expect(d.played).toEqual(['BC', 'stop']);
    d.wait(1000);
    d.run.toggle();
    d.wait(150);
    d.run.toggle();
    expect(d.played).toEqual(['BC', 'stop', 'BC']);
    // Two rows, one quickly after the other, are two presses.
    d.run.press(d.id('C'), d.id('D'));
    d.wait(150);
    d.run.press(d.id('D'), d.id('E'));
    expect(d.at()).toBe('DE');
  });

  it('asks only about what has been heard here, or is being heard', () => {
    const d = desk(FIVE);
    const asks = [d.run.asking()];
    d.run.start();
    asks.push(d.run.asking());
    d.run.toggle();
    asks.push(d.run.asking());
    d.wait(5000);
    d.run.toggle();
    asks.push(d.run.asking());
    for (let i = 0; i < 4; i++) d.press('keep');
    asks.push(d.run.asking());
    // Before anything, at the start, while it plays, once it was stopped, and at the end of the set.
    expect(asks).toEqual([false, false, true, true, false]);
  });

  it('takes no answer from a finger that was still pressing play', () => {
    const d = desk(FIVE);
    d.run.start();
    d.wait(1000);
    d.run.playJoins();
    d.run.play();
    d.wait(150);
    d.run.keep();
    expect(d.says('AB')).toBeUndefined();
    d.wait(1000);
    d.run.keep();
    expect(d.says('AB')).toBe('works');
  });

  it('ends the set where it is told to', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.endAt(d.id('C'));
    expect([d.order(), d.crate()]).toEqual(['ABC', 'DE']);
    expect(d.run.get().news).toEqual({ kind: 'aside', lines: ['The set ends with “C” now.', '2 songs are set aside.'] });
    d.run.undo();
    expect(d.run.get().news).toBeNull();
    expect([d.order(), d.crate()]).toEqual(['ABCDE', '']);
  });
});

describe('trying other songs in a place', () => {
  it('plays the best one that is left, without changing the set', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    expect(d.at()).toBe('AC');
    expect(d.run.get()).toMatchObject({ trying: true });
    expect(d.order()).toBe('ABCDE');
    // Listening to another says nothing about this one.
    expect(d.says('AB')).toBeUndefined();
    d.press('another');
    expect(d.at()).toBe('AD');
    d.press('another');
    d.press('another');
    expect(d.run.get().exhausted).toBe('all');
    expect(d.run.get().said.text).toBe('No other song is left to try after A.');
    expect(d.played.at(-1)).toBe('stop');
  });

  it('remembers what does not work until something else is said, and plays the next song for this place', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('reject');
    expect(d.says('AC')).toBe('no');
    expect(d.at()).toBe('AD');
    expect(d.played).toEqual(['AB', 'AC', 'AD']);
    expect(d.run.get().said.text).toMatch(/^Doesn’t work\. Trying D, number 3 of 4\. /);
    // Listening to it once more is no answer.
    d.run.playAt(d.id('A'), d.id('C'));
    expect(d.says('AC')).toBe('no');
    d.press('keep');
    expect(d.says('AC')).toBe('works');
  });

  it('keeps a second choice without changing the set, and plays the next song for this place', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    // Only a song that is being tried can be a second choice.
    d.press('alsoWorks');
    expect(d.at()).toBe('AB');
    d.press('another');
    d.press('alsoWorks');
    expect(d.says('AC')).toBe('works');
    expect(d.order()).toBe('ABCDE');
    expect(d.at()).toBe('AD');
    expect(d.run.get().trying).toBe(true);
    expect(d.run.get().said.text).toMatch(/^Also works\. Trying D/);
  });

  it('takes a late "Also works" for the song that is in this place, when that was the one that had ended', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    // In the list of what could follow A somebody presses the song that follows it already.
    d.run.press(d.id('A'), d.id('B'), true);
    d.wait(13_000);
    d.end();
    vi.advanceTimersByTime(500);
    d.player.elapsed = 1;
    expect([d.at(), d.run.get().trying]).toEqual(['AC', true]);
    d.press('alsoWorks');
    // C is on the player and is heard, as before.
    expect([d.says('AB'), d.says('AC'), d.at(), d.played]).toEqual(['works', undefined, 'AC', ['AB', 'AC']]);
    d.player.elapsed = 8;
    d.press('alsoWorks');
    expect([d.says('AC'), d.at()]).toEqual(['works', 'AD']);
  });

  it('goes back through the songs that were tried, to the one whose place it is', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('another');
    expect(d.at()).toBe('AD');
    d.run.step(-1);
    expect(d.at()).toBe('AC');
    d.run.step(-1);
    expect(d.at()).toBe('AB');
    expect(d.run.get().trying).toBe(false);
    expect(d.played).toEqual(['AB', 'AC', 'AD', 'AC', 'AB']);
    expect(d.order()).toBe('ABCDE');
    // What was tried is not offered again.
    d.press('another');
    expect(d.at()).toBe('AE');
  });

  it('passes over one that has been removed meanwhile when going back', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => setAside(ws, d.id('D')));
    d.run.start();
    d.run.play();
    for (let i = 0; i < 3; i++) d.press('another');
    expect(d.at()).toBe('AE');
    d.run.remove(d.id('D'));
    expect(d.at()).toBe('AE');
    d.run.step(-1);
    expect(d.at()).toBe('AC');
    d.press('keep');
    expect(d.order()).toBe('ACBE');
    expect(d.crate()).toBe('');
  });

  it('says where a song was kept that finds its place here', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(ws, d.id('B'), d.id('C'), { verdict: 'works' }));
    d.run.start();
    expect(d.run.keptAfter(d.id('C'), d.id('A'))).toBe(d.id('B'));
    // Kept songs are not offered one by one, but they can be asked for.
    d.run.playAt(d.id('A'), d.id('C'));
    d.press('keep');
    expect(d.order()).toBe('ACBDE');
    expect(d.run.get().said.text).toMatch(/^Works\. C comes after A now\. It was kept after B, and that place is open again\./);
    // It is there to be read as well.
    expect(d.run.get().remark?.text).toBe('“C” was kept after “B”. That place is open again.');
  });

  it('keeps the list of follow-ups still while it is used, and sorts it anew elsewhere', () => {
    const d = desk(FIVE);
    const names = () => d.run.followers(d.id('A')).map((f) => d.store.get().songs[f.id].title).join('');
    d.run.start();
    expect(names()).toBe('BCDE');
    d.run.play();
    d.press('another');
    d.press('reject');
    expect(names()).toBe('BCDE');
    d.run.stop();
    d.run.followers(d.id('B'));
    expect(names()).toBe('BDEC');
  });

  it('puts the song that was kept in that place, with what is kept behind it', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(ws, d.id('C'), d.id('D'), { verdict: 'works' }));
    d.run.start();
    d.run.play();
    d.press('another');
    expect(d.at()).toBe('AC');
    d.press('keep');
    expect(d.order()).toBe('ACDBE');
    expect(d.says('AC')).toBe('works');
    expect(d.at()).toBe('DB');
    expect(d.run.get().trying).toBe(false);
  });

  it('does not offer songs that are tied to another place', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(notePair(ws, d.id('B'), d.id('C'), { verdict: 'works' }), d.id('C'), d.id('D'), { verdict: 'works' }));
    d.run.start();
    d.run.playAt(d.id('D'), d.id('E'));
    // B, C and D belong together and lead up to D, so only A is free.
    d.press('another');
    expect(d.at()).toBe('DA');
    d.press('another');
    // It would not be true that none is left, and the list still shows them.
    expect(d.run.get().exhausted).toBe('but-kept');
    expect(d.run.get().said.text).toBe('No free song is left to try after D. The others are kept with another song.');
  });

  it('prefers a song that can be heard now, and passes over one that never will be', () => {
    const d = desk(FIVE);
    d.finder.phases.set(d.id('C'), 'loading');
    d.finder.phases.set(d.id('D'), 'stuck');
    d.run.start();
    d.run.play();
    d.press('another');
    expect(d.at()).toBe('AE');
    d.press('another');
    expect(d.at()).toBe('AC');
    d.press('another');
    expect(d.run.get().exhausted).toBe('all');
  });

  it('goes on through the songs that were tried before it leaves their place', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('another');
    d.run.step(-1);
    d.run.step(-1);
    expect(d.at()).toBe('AB');
    for (const pair of ['AC', 'AD', 'BC']) {
      d.run.step(1);
      expect(d.at()).toBe(pair);
    }
  });

  it('takes a song that was picked by hand for the last of those tried', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('another');
    d.wait(1000);
    d.run.press(d.id('A'), d.id('B'));
    expect(d.at()).toBe('AB');
    // Back is what was heard before it, and on from there leads here again.
    d.run.step(-1);
    expect(d.at()).toBe('AD');
    d.run.step(1);
    expect(d.at()).toBe('AB');
    d.run.step(1);
    expect(d.at()).toBe('BC');
  });

  it('goes back to the song whose place it is when stepping on', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.run.step(-1);
    expect(d.at()).toBe('AB');
    expect(d.run.get().trying).toBe(false);
    d.press('another');
    d.run.step(1);
    expect(d.at()).toBe('BC');
    expect(d.order()).toBe('ABCDE');
  });

  it('keeps an earlier yes when others are tried in its place', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('keep');
    d.run.playAt(d.id('A'), d.id('B'));
    expect(d.says('AB')).toBe('works');
    d.press('another');
    expect(d.says('AB')).toBe('works');
    d.press('keep');
    expect(d.order()).toBe('ACBDE');
  });

  it('can take a song from those set aside', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.aside(d.id('C'));
    expect(d.crate()).toBe('C');
    d.run.playAt(d.id('A'), d.id('C'));
    d.press('keep');
    expect(d.order()).toBe('ACBDE');
    expect(d.crate()).toBe('');
  });
});

describe('a song that is too short to mix', () => {
  it('is passed over in the end, and not come back to, unless somebody asks for just that', async () => {
    const d = desk(FIVE);
    d.finder.short.add(d.id('C'));
    d.run.start();
    d.run.play();
    d.press('keep');
    await vi.advanceTimersByTimeAsync(0);
    // Both transitions with it in them were gone to, and left again.
    expect(d.at()).toBe('DE');
    expect(d.played).toEqual(['AB', 'BC short', 'CD short', 'DE']);
    expect(d.run.get().said.text).toBe('C is too short to mix. Next: D into E.');
    d.press('keep');
    await vi.advanceTimersByTimeAsync(0);
    expect(d.run.get().over).toBe(true);
    expect(d.run.tally()).toEqual({ all: 4, works: 2, open: 0, unheard: 0 });
    d.run.playAt(d.id('B'), d.id('C'));
    await vi.advanceTimersByTimeAsync(0);
    expect(d.at()).toBe('BC');
    // It has a longer recording now.
    d.finder.short.clear();
    d.finder.take = () => ({}) as Take;
    expect(d.run.tally()).toMatchObject({ open: 2, unheard: 2 });
  });
});

describe('when the beats do not line up', () => {
  const shifts = (d: ReturnType<typeof desk>) => ['A', 'B', 'C'].map((n) => d.store.get().songs[d.id(n)].fix?.shift ?? 0);

  it('moves the less certain song, and goes on with the same one', () => {
    const d = desk(FIVE);
    d.finder.certain.set(d.id('A'), 0.2);
    d.run.start();
    expect(d.run.shiftBeats()).toBe(d.id('A'));
    d.finder.certain.set(d.id('A'), 0.9);
    // Whole beats first, and the halves after those.
    const tried = [shifts(d)[0]];
    for (let i = 2; i <= 7; i++) {
      d.run.shiftBeats();
      tried.push(shifts(d)[0]);
      expect(d.run.get().said.text).toBe(`Moved the beats of A, try ${i} of 7.`);
      expect(d.run.get().remark?.text).toBe(`Moved the beats of “A”, try ${i} of 7. Press again if they still clash.`);
    }
    expect(tried).toEqual([1, 3, 2, 0.5, 3.5, 1.5, 2.5]);
    d.run.shiftBeats();
    expect(shifts(d)).toEqual([0, 0, 0]);
    expect(d.run.get().remark?.text).toBe('The beats of “A” are back where they started.');
    expect(d.played).toEqual(Array(8).fill('AB'));
  });

  it('leaves a song alone that already goes well with another', () => {
    const d = desk(FIVE);
    d.finder.certain.set(d.id('B'), 0.1);
    d.run.start();
    d.run.play();
    d.press('keep');
    d.run.shiftBeats();
    expect(d.at()).toBe('BC');
    expect(shifts(d)).toEqual([0, 0, 1]);
  });
});

describe('undo', () => {
  /** Twelve songs that could stand in many orders, all of them known. */
  const dozen = (seed: number) => {
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    return Array.from('ABCDEFGHIJKL', (name): [string, number, string] => [name, 118 + Math.floor(next() * 14), `${Math.floor(next() * 12) + 1}${next() < 0.7 ? 'A' : 'B'}`]);
  };
  /** Everything that may move songs by itself has had its chance: the search has had news, and nobody has touched the page for a while. */
  const settle = (d: ReturnType<typeof desk>) => {
    for (let i = 0; i < 4; i++) {
      d.news();
      d.wait(9000);
      vi.advanceTimersByTime(9000);
    }
  };

  it.each([1, 2, 3, 4, 5, 6])('puts every song back where it was after the set was ended early (%i)', (seed) => {
    const d = desk(dozen(seed), { auto: true, busy: 1, pasted: true });
    // The search looks at every change of the set, and has news of its own then.
    d.store.subscribe(d.news);
    d.finder.busy = 0;
    settle(d);
    for (const heard of [false, true]) {
      if (heard) {
        d.run.play();
        d.press('keep');
        d.press('reject');
        settle(d);
      }
      const order = d.order();
      d.run.stir();
      d.run.endAt(d.id(order[5]));
      expect(d.order()).toBe(order.slice(0, 6));
      settle(d);
      d.run.stir();
      d.run.undo();
      expect(d.order()).toBe(order);
      settle(d);
      expect(d.order()).toBe(order);
      d.run.redo();
      settle(d);
      expect(d.order()).toBe(order.slice(0, 6));
      expect([...d.crate()].sort()).toEqual([...order.slice(6)].sort());
      d.run.undo();
      settle(d);
      expect(d.order()).toBe(order);
    }
  });

  it('still sorts songs that are new when an earlier step is taken back', () => {
    const songs = dozen(7);
    const d = desk(songs.slice(0, 6), { auto: true, busy: 1, pasted: true });
    d.store.subscribe(d.news);
    d.finder.busy = 0;
    settle(d);
    d.run.aside(d.id('C'));
    settle(d);
    // They stand at the end, as they were pasted, until the search is done with them.
    d.finder.busy = 1;
    d.store.act('Added 6 songs', (ws) => addSongs(ws, songs.slice(6).map(([title, bpm, key]) => ({ title, artist: `by ${title}`, audio: { kind: 'apple' as const, id: `9${title.charCodeAt(0)}`, country: 'us' }, bpm, key: code(key), energy: 5, numbers: 'measured' as const, asked: { text: title, title, artist: `by ${title}` } }))).ws);
    d.news();
    const pasted = d.order();
    d.run.undo();
    d.run.redo();
    expect(d.order()).toBe(pasted);
    d.finder.busy = 0;
    settle(d);
    expect(d.order()).not.toBe(pasted);
    expect(d.order().split('').sort().join('')).toBe('ABDEFGHIJKL');
  });

  it('brings back the set and the place it happened in, silently', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('keep');
    expect(d.order()).toBe('ACBDE');
    const sounds = d.played.length;
    d.run.undo();
    expect(d.order()).toBe('ABCDE');
    expect(d.at()).toBe('AC');
    expect(d.run.get().trying).toBe(true);
    expect(d.says('AC')).toBeUndefined();
    expect(d.run.get().said.text).toBe('Undone: “A” into “C” works.');
    expect(d.played.slice(sounds)).toEqual(['stop']);
    d.run.redo();
    expect(d.order()).toBe('ACBDE');
    expect(d.says('AC')).toBe('works');
  });
});

describe('undo while songs are still coming in', () => {
  it('arranges the rest once more when the order that comes back was not a finished one', () => {
    const d = desk([...FIVE, ['F', 125, '8A'], ['G', 91, '2B']], { auto: true, busy: 3 });
    d.run.start();
    d.finder.busy = 3;
    d.news();
    vi.advanceTimersByTime(3000);
    d.run.play();
    d.press('keep');
    // Undone only after everything has been found and put in its best order.
    d.finder.busy = 0;
    d.wait(6000);
    d.news();
    vi.advanceTimersByTime(6000);
    const best = d.order();
    d.wait(6000);
    d.run.undo();
    vi.advanceTimersByTime(20_000);
    const back = d.order();
    // The same songs end up beside each other, not whatever was there while half of them were missing.
    const fit = (order: string) => [...order].slice(1).filter((x, i) => best.includes(order[i] + x) || best.includes(x + order[i])).length;
    expect(fit(back)).toBeGreaterThanOrEqual(best.length - 3);
  });

  it('leaves a finished order alone', () => {
    const d = desk(FIVE, { auto: true });
    d.run.start();
    const before = d.order();
    d.run.endAt(d.id(before[1]));
    expect(d.order()).toHaveLength(2);
    d.wait(60_000);
    d.run.undo();
    vi.advanceTimersByTime(60_000);
    expect(d.order()).toBe(before);
  });
});

describe('moving songs', () => {
  it('says no longer what was moved once something else was done, but keeps what is new to hear', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.remove(d.id('C'));
    expect(d.run.get().news).toMatchObject({ lines: ['“C” is removed.', '1 new transition.'] });
    expect(d.run.get().news?.passed).toBeUndefined();
    d.store.act('Added 1 song', (ws) => addSongs(ws, [{ title: 'F', artist: 'f', audio: null, asked: { text: 'F', title: 'F', artist: 'f' } }]).ws);
    expect([d.run.get().news, d.run.get().joinCount]).toEqual([{ kind: 'aside', lines: ['1 new transition.'], passed: true }, 1]);
    d.run.toggle();
    expect(d.played.at(-1)).toBe('BD');
    // With nothing new to hear, nothing is left to say. What was only found out about a song changes nothing.
    const e = desk(FIVE);
    e.run.start();
    e.run.aside(e.id('E'));
    e.store.learn((ws) => patchSong(ws, e.id('B'), { bpm: 125 }));
    expect(e.run.get().news?.lines).toEqual(['“E” is set aside.']);
    e.store.act('Renamed the set', (ws) => ({ ...ws, sets: ws.sets.map((set) => ({ ...set, name: 'Friday' })) }));
    expect(e.run.get().news).toBeNull();
  });

  it('counts the new transitions of this set only, and only since it was last put in order', () => {
    const d = desk(FIVE);
    d.run.start();
    const [{ id: first, order }] = d.store.get().sets;
    d.store.act('Started a new set', (ws) => {
      const next = createSet(ws);
      return { ...next, sets: next.sets.map((s) => (s.id === next.current ? { ...s, order: [...order].reverse() } : s)) };
    });
    const second = d.store.get().current;
    const moved = (title: string, to: number) => {
      d.run.move(d.id(title), to);
      return d.run.get().joinCount;
    };
    const fresh = moved('C', 0);
    d.run.undo();
    d.store.act('Opened', (ws) => openSet(ws, first));
    moved('B', 3);
    d.store.act('Opened', (ws) => openSet(ws, second));
    expect([d.order(), moved('C', 0)]).toEqual(['EDCBA', fresh]);
    d.run.arrange();
    const sorted = d.order();
    const last = moved(sorted[0], 4);
    expect(last).toBe(1);
  });

  it('forgets a new transition that another change has done away with', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.move(d.id('A'), 1);
    d.run.move(d.id('A'), 2);
    const lined = () => d.run.get().joins.map(([a, b]) => d.store.get().songs[a].title + d.store.get().songs[b].title);
    expect(lined()).toEqual(['CA', 'AD']);
    d.store.act('Another change', (ws) => setOrder(ws, ['B', 'C', 'A', 'E', 'D'].map(d.id)));
    expect(lined()).toEqual(['CA']);
    expect(d.run.get().joinCount).toBe(1);
  });

  it('lines up exactly the change-overs that are new, and plays the next one after an answer', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.move(d.id('A'), 1);
    d.run.move(d.id('A'), 2);
    expect(d.order()).toBe('BCADE');
    expect(d.run.get().joins.map(([a, b]) => d.store.get().songs[a].title + d.store.get().songs[b].title)).toEqual(['CA', 'AD']);
    expect(d.at()).toBe('CA');
    expect(d.played).toEqual([]);
    expect(currentSet(d.store.get()).auto).toBe(false);
    d.run.playJoins();
    d.end();
    vi.advanceTimersByTime(5000);
    // Nobody has asked for the next one yet.
    expect(d.played).toEqual(['CA']);
    d.press('keep');
    expect(d.played).toEqual(['CA', 'AD']);
    d.end();
    vi.advanceTimersByTime(5000);
    expect(d.played).toEqual(['CA', 'AD']);
    expect(d.run.get().joins).toEqual([]);
    // A move made after listening starts a new list.
    d.run.move(d.id('E'), 0);
    expect(d.run.get().joins).toHaveLength(1);
  });

  it('plays the new ones one after another when asked to go on by itself', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.move(d.id('A'), 1);
    d.run.move(d.id('A'), 2);
    d.run.playJoins();
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['CA', 'AD']);
  });

  it('has nothing to play when a song goes back where it was', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.move(d.id('A'), 1);
    d.run.move(d.id('A'), 0);
    expect(d.run.get().joins).toEqual([]);
  });

  it('answers go through the new ones first', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.move(d.id('D'), 1);
    d.run.playJoins();
    expect(d.at()).toBe('AD');
    d.press('keep');
    expect(d.at()).toBe('DB');
    d.press('keep');
    expect(d.at()).toBe('CE');
  });

  it('sorts what lies below a moved song, and nothing above it', () => {
    const d = desk([['A', 124, '8A'], ['D', 128, '3B'], ['E', 90, '2B'], ['B', 124, '8A'], ['F', 128, '3B'], ['G', 90, '2B'], ['C', 126, '9A']]);
    d.run.start();
    expect(d.run.get().moved).toBeNull();
    d.run.move(d.id('B'), 1);
    expect(d.order()).toBe('ABDEFGC');
    expect(d.run.get().moved).toBe(d.id('B'));
    d.run.arrangeBelow(d.id('B'));
    // C goes with B; D and F go together, and so do E and G.
    expect(d.order()).toMatch(/^ABC(DF|FD|EG|GE)(DF|FD|EG|GE)$/);
    expect(d.run.get().moved).toBeNull();
    expect(d.run.get().said.text).toBe('The songs below “B” are arranged. What works stayed together.');
    expect(d.played).toEqual([]);
    // It is still the person's order, so songs that come later do not shuffle it.
    expect(currentSet(d.store.get()).auto).toBe(false);
    d.run.undo();
    expect(d.order()).toBe('ABDEFGC');
  });

  it('does not offer to sort when there is nothing below to sort', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.move(d.id('A'), 3);
    expect(d.order()).toBe('BCDAE');
    expect(d.run.get().moved).toBeNull();
    d.run.move(d.id('A'), 2);
    expect(d.run.get().moved).toBe(d.id('A'));
    // A new order for everything settles it as well.
    d.run.arrange();
    expect(d.run.get().moved).toBeNull();
  });

  it('sets several aside in one step', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.asideAll([d.id('B'), d.id('E'), d.id('D')]);
    expect(d.order()).toBe('AC');
    expect([...d.crate()].sort().join('')).toBe('BDE');
    expect(d.run.get().said.text).toBe('3 songs are set aside. 2 are left in the set.');
    expect(d.at()).toBe('AC');
    d.run.undo();
    expect(d.order()).toBe('ABCDE');
    d.run.asideAll([d.id('B')]);
    expect(d.run.get().said.text).toBe('“B” is set aside. 1 new transition.');
    expect(d.order()).toBe('ACDE');
  });

  it('takes out everything that is set aside in one step, and brings it back in one', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.asideAll([d.id('B'), d.id('D')]);
    // One of them is on the player, being tried out.
    d.run.tryOut(d.id('B'), d.id('A'));
    expect(d.at()).toBe('AB');
    d.run.clearAside();
    expect([d.order(), d.crate()]).toEqual(['ACE', '']);
    expect(d.run.get().said.text).toBe('The 2 songs you had set aside are removed.');
    expect(d.at()).toBe('AC');
    d.run.undo();
    expect([...d.crate()].sort().join('')).toBe('BD');
    d.run.remove(d.id('B'));
    d.run.clearAside();
    expect(d.run.get().said.text).toBe('“D” is removed.');
    expect([d.order(), d.crate()]).toEqual(['ACE', '']);
  });

  it('goes on playing while songs elsewhere are set aside, taken back and removed', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.run.aside(d.id('D'));
    expect(d.order()).toBe('ABCE');
    expect(d.played).toEqual(['AB']);
    expect(d.at()).toBe('AB');
    expect(d.run.get()).toMatchObject({ news: null, joins: [], listening: true });
    expect(d.run.get().remark?.text).toBe('“D” is set aside. 1 new transition.');
    expect(d.run.get().said.text).toBe('“D” is set aside. 1 new transition.');
    d.run.undo();
    expect(d.order()).toBe('ABCDE');
    expect(d.played).toEqual(['AB']);
    d.run.remove(d.id('E'));
    d.run.aside(d.id('D'));
    d.run.move(d.id('D'), 2);
    expect(d.order()).toBe('ABDC');
    expect(d.played).toEqual(['AB']);
    // The new ones are come to in their turn.
    d.press('keep');
    expect(d.at()).toBe('BD');
  });

  it('plays what closes the gap when a song on the player is set aside while listening', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.run.aside(d.id('B'));
    expect(d.at()).toBe('AC');
    expect(d.played).toEqual(['AB', 'stop', 'AC']);
    expect(d.run.get()).toMatchObject({ news: null, listening: true });
    // Those who press play themselves are shown it.
    d.run.setQuiet(true);
    d.run.aside(d.id('C'));
    expect(d.at()).toBe('AD');
    expect(d.played).toEqual(['AB', 'stop', 'AC', 'stop']);
    expect(d.run.get().news?.lines).toEqual(['“C” is set aside.', '1 new transition.']);
  });

  it('shows the gap that is left when a song is set aside', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.aside(d.id('B'));
    expect(d.at()).toBe('AC');
    expect(d.run.get().joins).toHaveLength(1);
    expect(d.run.get().said.text).toBe('“B” is set aside. 1 new transition.');
  });

  it('says what has changed until something is played', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.run.move(d.id('E'), 1);
    expect(d.run.get().listening).toBe(false);
    expect(d.run.get().news).toEqual({ kind: 'moved', lines: ['“E” is number 2 now.', '2 new transitions.'] });
    expect(d.run.get().said.text).toBe('E is now number 2 of 5. 2 new transitions.');
    // Play is about what is new.
    d.run.toggle();
    expect(d.at()).toBe('AE');
    expect(d.run.get().news).toBeNull();
    expect(d.run.get().joinCount).toBe(2);
    d.run.step(1);
    expect(d.at()).toBe('EB');
    d.run.move(d.id('E'), 4);
    expect(d.run.get().news?.lines[0]).toBe('“E” is number 5 now.');
  });

  it('says when two songs that work together are parted by a move', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(ws, d.id('A'), d.id('B'), { verdict: 'works' }));
    d.run.start();
    d.run.move(d.id('E'), 1);
    expect(d.run.get().news?.lines).toEqual(['“E” is number 2 now.', '2 new transitions.', '“A” and “B” worked together. They are apart now.']);
    // Putting them together again is no news about them.
    d.run.move(d.id('E'), 4);
    expect(d.run.get().news?.lines).toEqual(['“E” is number 5 now.']);
  });

  it('shows the transition with a song whose recording was changed', () => {
    const d = desk(FIVE);
    d.run.start();
    const news = { kind: 'recording' as const, lines: ['Now “D” by someone else.'] };
    d.run.tellOf(d.id('D'), news);
    expect(d.at()).toBe('CD');
    expect(d.run.get().news).toEqual(news);
    expect(d.readied).toEqual(['CD']);
    // The one it was on stays, when that song is part of it.
    d.run.playAt(d.id('D'), d.id('E'));
    d.run.tellOf(d.id('D'), news);
    expect(d.at()).toBe('DE');
    d.run.tellOf(d.id('A'), news);
    expect(d.at()).toBe('AB');
    expect(d.played).toEqual(['DE', 'stop']);
  });
});

describe('going on by itself', () => {
  it('stops after one unless asked to go on', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.end();
    vi.advanceTimersByTime(3000);
    expect(d.played).toEqual(['AB']);
    expect(d.at()).toBe('AB');
  });

  it('plays through the set, and stops at once when told to', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.play();
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['AB', 'BC']);
    d.end();
    vi.advanceTimersByTime(100);
    d.run.toggle();
    vi.advanceTimersByTime(3000);
    expect(d.played).toEqual(['AB', 'BC']);
  });

  it('goes on through the alternatives after "another"', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.play();
    d.press('another');
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['AB', 'AC', 'AD']);
    // Going on by itself is no answer.
    expect([d.says('AB'), d.says('AC')]).toEqual([undefined, undefined]);
    d.press('keep');
    expect(d.says('AD')).toBe('works');
  });

  it('takes an answer that comes a moment late for the one that has just ended', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.play();
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.at()).toBe('BC');
    // The new one is still at its first song, so nobody can have an opinion about it.
    d.player.elapsed = 1.2;
    d.press('keep');
    expect([d.says('AB'), d.says('BC')]).toEqual(['works', undefined]);
    expect(d.run.get().said.text).toBe('Works. 1 of 4 works. Next: B into C.');
    // It is playing already, and goes on.
    expect(d.at()).toBe('BC');
    expect(d.played).toEqual(['AB', 'BC']);
    d.player.elapsed = 6;
    d.press('keep');
    expect(d.says('BC')).toBe('works');
  });

  it('takes a late "another" for the one that has just ended, too', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.play();
    d.end();
    vi.advanceTimersByTime(500);
    d.player.elapsed = 1.2;
    d.press('another');
    expect(d.at()).toBe('AC');
    expect(d.played).toEqual(['AB', 'BC', 'AC']);
    expect(d.run.get().remark?.text).toBe('That was about “A” into “B”.');
  });

  it('takes it for the new one where the songs of the other have been taken apart since', () => {
    for (const apart of ['aside', 'remove'] as const) {
      const d = desk(FIVE);
      d.run.start();
      d.run.setRolling(true);
      d.run.play();
      d.end();
      vi.advanceTimersByTime(500);
      d.player.elapsed = 1.2;
      d.run[apart](d.id('A'));
      expect(d.at()).toBe('BC');
      vi.advanceTimersByTime(1000);
      d.press('keep');
      expect([d.says('AB'), d.says('BC'), d.at()], apart).toEqual([undefined, 'works', 'CD']);
    }
  });

  it('takes a late answer for the first of several new ones, and goes on with the second', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.move(d.id('E'), 2);
    d.run.playJoins();
    expect(d.at()).toBe('BE');
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.at()).toBe('EC');
    d.player.elapsed = 1.2;
    d.press('reject');
    expect([d.says('BE'), d.says('EC')]).toEqual(['no', undefined]);
    expect(d.at()).toBe('EC');
    expect(d.run.get().joins).toHaveLength(1);
    // It is playing already, and goes on.
    expect(d.played).toEqual(['BE', 'EC']);
  });

  it('takes an answer after Stop for what is shown', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.setRolling(true);
    d.run.play();
    d.end();
    vi.advanceTimersByTime(500);
    d.run.stop();
    d.press('keep');
    expect([d.says('AB'), d.says('BC')]).toEqual([undefined, 'works']);
  });

  it('goes once more through what does not work, and keeps what was said until it is said anew', () => {
    const d = desk(FIVE.slice(0, 4));
    d.run.start();
    d.run.play();
    d.press('reject');
    d.press('keep');
    d.run.step(1);
    expect(d.run.get().over).toBe(true);
    d.run.hearRest();
    expect(d.at()).toBe('AB');
    expect(d.says('AB')).toBe('no');
    d.press('keep');
    expect(d.says('AB')).toBe('works');
    // The one that works is not part of it.
    expect(d.at()).toBe('CD');
    d.press('reject');
    expect(d.run.get().over).toBe(true);
    // Only one round.
    d.run.playAt(d.id('A'), d.id('B'));
    d.press('keep');
    expect(d.run.get().over).toBe(true);
  });

  it('plays all of it from the top, whatever is set or tried meanwhile, until Stop', () => {
    const d = desk(FIVE);
    d.store.learn((ws) => notePair(ws, d.id('A'), d.id('B'), { verdict: 'works' }));
    d.run.start();
    d.run.setQuiet(true);
    d.run.hearAll();
    // Nothing about how things go on otherwise is changed by it.
    expect(d.run.get()).toMatchObject({ rolling: false, quiet: true });
    d.run.setRolling(true);
    d.run.setRolling(false);
    d.run.setQuiet(false);
    d.run.setQuiet(true);
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['AB', 'BC']);
    // While another song is tried in a place, it waits for an answer.
    d.press('another');
    expect(d.at()).toBe('BD');
    d.end();
    vi.advanceTimersByTime(5000);
    expect(d.at()).toBe('BD');
    d.press('keep');
    expect(d.order()).toBe('ABDCE');
    expect(d.at()).toBe('DC');
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.at()).toBe('CE');
    d.wait(1000);
    d.run.toggle();
    vi.advanceTimersByTime(5000);
    d.wait(5000);
    d.run.toggle();
    d.end();
    vi.advanceTimersByTime(5000);
    expect(d.played.slice(-2)).toEqual(['stop', 'CE']);
    expect(d.run.get().over).toBe(false);
  });

  it('offers the whole of it to somebody who comes back to a set with an answer everywhere', () => {
    const d = desk(FIVE.slice(0, 3));
    expect(d.run.allSaid()).toBe(false);
    d.store.learn((ws) => notePair(ws, d.id('A'), d.id('B'), { verdict: 'works' }));
    const half = new Run({ store: d.store, player: d.player, finder: { phase: () => 'ready', progress: () => ({ total: 3, ready: 3, check: 0, stuck: 0, busy: 0, secondsLeft: 0, aside: 0 }), subscribe: () => () => undefined, ready: () => null, fix: () => undefined } });
    expect(half.get().news?.kind).toBe('back');
    expect(half.allSaid()).toBe(false);
    d.store.learn((ws) => notePair(ws, d.id('B'), d.id('C'), { verdict: 'no' }));
    const back = new Run({ store: d.store, player: d.player, finder: { phase: () => 'ready', progress: () => ({ total: 3, ready: 3, check: 0, stuck: 0, busy: 0, secondsLeft: 0, aside: 0 }), subscribe: () => () => undefined, ready: () => null, fix: () => undefined } });
    back.start();
    expect(back.allSaid()).toBe(true);
    back.toggle();
    expect(d.played).toEqual(['AB']);
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['AB', 'BC']);
    expect(back.allSaid()).toBe(false);
  });

  it('greets nobody with numbers about a set that has changed since', () => {
    const d = desk(FIVE.slice(0, 3));
    d.store.learn((ws) => notePair(ws, d.id('A'), d.id('B'), { verdict: 'works' }));
    const back = new Run({ store: d.store, player: d.player, finder: { phase: () => 'ready', progress: () => ({ total: 3, ready: 3, check: 0, stuck: 0, busy: 0, secondsLeft: 0, aside: 0 }), subscribe: () => () => undefined, ready: () => null, fix: () => undefined } });
    back.start();
    expect(back.get().news?.lines.at(-1)).toBe('1 of 2 transitions has an answer.');
    // A new tempo or name changes nothing about that.
    d.store.learn((ws) => patchSong(ws, d.id('C'), { bpm: 126 }));
    expect(back.get().news?.kind).toBe('back');
    d.store.act('Added', (ws) => addSongs(ws, [{ title: 'Z', artist: 'z', audio: null, asked: { text: 'Z', title: 'Z', artist: 'z' } }]).ws);
    expect([back.get().news, back.get().fresh]).toEqual([null, true]);
  });

  it('plays all of it from the top, answered or not', () => {
    const d = desk(FIVE.slice(0, 3));
    for (const pair of ['AB', 'BC']) d.store.learn((ws) => notePair(ws, d.id(pair[0]), d.id(pair[1]), { verdict: 'works' }));
    d.run.start();
    d.run.hearAll();
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['AB', 'BC']);
    d.end();
    vi.advanceTimersByTime(500);
    expect(d.run.get().over).toBe(true);
  });
});

describe('putting songs in order while they are being found', () => {
  // Pasted in an order in which nothing fits.
  const PILE: [string, number, string][] = [
    ['A', 124, '8A'],
    ['X', 172, '2B'],
    ['B', 124, '8A'],
    ['Y', 172, '2B'],
    ['C', 125, '9A'],
    ['Z', 174, '3B'],
  ];

  it('brings a pair that fits to the top before anything is played', () => {
    const d = desk(PILE, { auto: true, busy: 1, pasted: true });
    expect(d.order()).toMatch(/^(AB|BA|XY|YX)/);
    expect(d.at()).toBe(d.order().slice(0, 2));
    expect(d.store.undoLabel).toBeNull();
  });

  it('starts as soon as nothing is left to decide, because songs were taken out after the press', () => {
    for (const how of ['aside', 'remove'] as const) {
      const d = desk([['A', 0, ''], ['B', 0, ''], ['C', 0, '']], { auto: true, busy: 3, pasted: true, unfound: 'ABC' });
      d.run.toggle();
      expect(d.run.get().starting).toBe(true);
      d.run[how](d.id('C'));
      d.find('A');
      d.find('B');
      d.finder.busy = 0;
      d.news();
      expect([d.run.get().starting, d.played.at(-1), d.at()]).toEqual([false, 'AB', 'AB']);
    }
    // Nothing more is found out after that, or nothing at all is left.
    const d = desk([['A', 0, ''], ['B', 0, ''], ['C', 0, '']], { auto: true, busy: 3, pasted: true, unfound: 'ABC' });
    d.run.toggle();
    d.store.act('Removed', (ws) => removeSong(ws, d.id('C')));
    expect([d.run.get().starting, d.played.at(-1)]).toEqual([false, 'AB']);
    const e = desk([['A', 0, ''], ['B', 0, ''], ['C', 0, '']], { auto: true, busy: 3, pasted: true, unfound: 'ABC' });
    e.run.toggle();
    e.store.act('Removed', (ws) => removeSong(removeSong(ws, e.id('C')), e.id('B')));
    expect([e.run.get().starting, e.run.get().listening, e.run.get().at]).toEqual([false, false, null]);
  });

  it('has nothing on the player that is not there, also when it went while another page was open', () => {
    const d = desk(FIVE);
    const stop = d.run.start();
    d.run.playAt(d.id('A'), d.id('B'));
    stop();
    const [a] = d.store.get().sets[0].order;
    // It turned out to be the same song as another one, or was taken out in another window.
    d.store.learn((ws) => ({ ...removeSong(ws, a), songs: Object.fromEntries(Object.entries(ws.songs).filter(([id]) => id !== a)) }));
    const { at } = d.run.get();
    expect([at?.from, at?.to].map((id) => d.store.get().songs[id!]?.title)).toEqual(['B', 'C']);
  });

  it('waits a moment for more songs when only a few are known', () => {
    const few = PILE.map(([n, bpm, key], i): [string, number, string] => [n, i < 3 ? bpm : 0, key]);
    const d = desk(few, { auto: true, busy: 3, pasted: true });
    expect(d.order()).toBe('AXBYCZ');
    d.wait(2600);
    vi.advanceTimersByTime(2600);
    expect(d.order()).toBe('ABXYCZ');
  });

  it('remembers a press that comes before it is known what is first', () => {
    const few = PILE.map(([n, bpm, key], i): [string, number, string] => [n, i < 3 ? bpm : 0, key]);
    const d = desk(few, { auto: true, busy: 3, pasted: true });
    d.run.toggle();
    expect(d.run.get().starting).toBe(true);
    expect(d.played).toEqual(['wake']);
    d.wait(2600);
    vi.advanceTimersByTime(2600);
    expect(d.played).toEqual(['wake', 'AB']);
    expect(d.run.get().starting).toBe(false);
  });

  it('lets such a press be taken back', () => {
    const few = PILE.map(([n, bpm, key], i): [string, number, string] => [n, i < 3 ? bpm : 0, key]);
    const d = desk(few, { auto: true, busy: 3, pasted: true });
    d.run.toggle();
    d.wait(800);
    d.run.toggle();
    d.wait(2600);
    vi.advanceTimersByTime(2600);
    expect(d.played).toEqual(['wake']);
    expect(d.order()).toBe('ABXYCZ');
  });

  it('never moves what has been played or comes next, and puts the rest in its best order once all are in', async () => {
    const d = desk(PILE, { auto: true, busy: 2, pasted: true });
    d.run.play();
    d.press('keep');
    const top = d.order().slice(0, 4);
    d.finder.busy = 0;
    d.news();
    expect(d.order().slice(0, 4)).toBe(top);
    const settled = d.order();
    d.news();
    expect(d.order()).toBe(settled);
  });

  it('opens with songs that have been found, however well others would fit', () => {
    // A and B fit best by their published numbers, but nobody has looked for them yet.
    const d = desk([['A', 124, '8A'], ['B', 124, '8A'], ['C', 126, '9A'], ['D', 128, '3B'], ['E', 127, '10A']], { auto: true, busy: 2, pasted: true, unfound: 'AB' });
    d.run.toggle();
    d.wait(2600);
    vi.advanceTimersByTime(2600);
    expect(d.order().slice(0, 2)).toMatch(/^(CE|EC)$/);
    expect(d.played).toEqual(['wake', d.order().slice(0, 2)]);
  });

  it('starts as soon as two songs can be heard when the first moments brought none', () => {
    const d = desk(PILE, { auto: true, busy: 6, pasted: true, unfound: 'AXBYCZ' });
    d.run.toggle();
    d.wait(4000);
    vi.advanceTimersByTime(4000);
    d.find('X');
    expect(d.played).toEqual(['wake']);
    d.find('B');
    expect(d.played).toHaveLength(2);
    expect(d.order().slice(0, 2)).toMatch(/^(XB|BX)$/);
  });

  it('says what is wrong instead of waiting forever when no song has a sound', async () => {
    const d = desk(PILE, { auto: true, busy: 6, pasted: true, unfound: 'AXBYCZ' });
    d.run.toggle();
    for (const n of 'AXBYCZ') d.finder.phases.set(d.id(n), 'stuck');
    d.finder.busy = 0;
    d.news();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.run.get().starting).toBe(false);
    expect(d.player.get().problem).toBe('no-sound');
  });

  it('puts the songs in their final order only when nobody is busy with the page', () => {
    // All of them fit by the numbers in the order they are in, except that the last belongs further up.
    const d = desk(PILE, { auto: true, busy: 1, pasted: true });
    const quick = d.order();
    // Something that the quick way of ordering does not see.
    d.store.learn((ws) => ({ ...ws, sets: ws.sets.map((s) => ({ ...s, order: [...'AXBYCZ'].map(d.id) })) }));
    const before = d.order();
    expect(before).not.toBe(quick);
    d.run.stir();
    d.finder.busy = 0;
    d.news();
    expect(d.order()).toBe(before);
    d.wait(4000);
    vi.advanceTimersByTime(4000);
    // The pointer has moved again.
    d.run.stir();
    d.wait(2000);
    vi.advanceTimersByTime(2000);
    expect(d.order()).toBe(before);
    d.run.occupy('dialog', true);
    d.wait(20000);
    vi.advanceTimersByTime(20000);
    expect(d.order()).toBe(before);
    d.run.occupy('dialog', false);
    d.wait(5100);
    vi.advanceTimersByTime(5100);
    expect(d.order()).not.toBe(before);
    expect(d.run.get().said.text).toBe('The songs below are arranged now.');
  });

  it('takes the next answer as the moment for the final order', () => {
    const d = desk(PILE, { auto: true, busy: 1, pasted: true });
    d.run.play();
    d.store.learn((ws) => ({ ...ws, sets: ws.sets.map((s) => ({ ...s, order: [...s.order.slice(0, 2), ...s.order.slice(2).sort()] })) }));
    d.run.stir();
    d.finder.busy = 0;
    d.news();
    const before = d.order();
    d.press('reject');
    const [from, to] = d.at()!;
    vi.advanceTimersByTime(300);
    // What is playing now and what follows it stay.
    expect(d.order().slice(0, 3)).toBe(before.slice(0, 3));
    expect(d.at()).toBe(from + to);
    d.run.stir();
    const settled = d.order();
    d.wait(9000);
    vi.advanceTimersByTime(9000);
    expect(d.order()).toBe(settled);
  });

  it('leaves an order alone that is the person’s own', () => {
    const d = desk(PILE, { auto: false, pasted: true });
    d.news();
    expect(d.order()).toBe('AXBYCZ');
  });

  it('does not reshuffle a set from last time', () => {
    const d = desk(PILE, { auto: true });
    d.store.learn((ws) => notePair(ws, d.id('A'), d.id('X'), { verdict: 'works' }));
    d.run.start();
    d.news();
    expect(d.order()).toBe('AXBYCZ');
    expect(d.at()).toBe('XB');
  });

  it('leaves a set that was in order when it was last here the way it was, answered or not', () => {
    const d = desk(PILE, { auto: true });
    d.run.start();
    d.news();
    expect(d.order()).toBe('AXBYCZ');
    // Another set, and back again.
    const first = d.store.get().current;
    d.store.act('New set', (ws) => createSet(ws));
    d.news();
    d.store.act('Back', (ws) => ({ ...ws, current: first }));
    d.news();
    expect(d.order()).toBe('AXBYCZ');
  });

  it('gives the songs that were not kept new neighbours at the end, and keeps the rest together', () => {
    const d = desk(PILE, { auto: true });
    d.run.start();
    d.run.usePastedOrder();
    expect(d.order()).toBe('AXBYCZ');
    for (const [a, b] of changeOvers(currentSet(d.store.get()))) d.store.learn((ws) => notePair(ws, a, b, { heard: true }));
    d.store.learn((ws) => notePair(ws, d.id('C'), d.id('Z'), { verdict: 'works' }));
    d.run.rearrangeRest();
    expect(d.order()).toContain('CZ');
    const [first, second] = d.at()!;
    expect(d.says(first + second)).toBeUndefined();
    expect(d.played.at(-1)).toBe(d.at());
    expect(currentSet(d.store.get()).auto).toBe(true);
    d.run.undo();
    expect(d.order()).toBe('AXBYCZ');
    expect(currentSet(d.store.get()).auto).toBe(false);
  });

  it('puts a shape on the whole set when asked', () => {
    const d = desk(PILE, { auto: false });
    [...'AXBYCZ'].forEach((n, i) => d.store.learn((ws) => patchSong(ws, d.id(n), { energy: i + 2, bpm: 124, key: code('8A') })));
    d.run.start();
    d.run.arrange('build');
    expect(d.order()).toBe('AXBYCZ');
    d.run.arrange('wind-down');
    expect(d.order()).toBe('ZCYBXA');
    expect(currentSet(d.store.get()).arc).toBe('wind-down');
  });
});

describe('hearing one song go into another from elsewhere on the page', () => {
  const song = (title: string, bpm = 124, key = '8A'): NewSong => ({ title, artist: `by ${title}`, audio: null, bpm, key: code(key), energy: 5, numbers: 'published', asked: { text: title, title, artist: `by ${title}` } });
  const page = (d: ReturnType<typeof desk>): Desk => ({ run: d.run, session: { store: d.store, finder: { start: () => undefined, know: () => undefined } } }) as unknown as Desk;
  const three = () => desk([['A', 124, '8A'], ['B', 124, '8A'], ['C', 124, '8A']]);

  it('tries a song from outside after one of the set, wherever the player was', () => {
    const d = three();
    d.run.start();
    expect(hear(page(d), d.id('B'), song('N'))).toBe(true);
    expect(d.at()).toBe('BN');
    expect(d.run.get()).toMatchObject({ trying: true, listening: true });
    expect(d.played.at(-1)).toBe('BN');
    expect([d.order(), d.crate()]).toEqual(['ABC', 'N']);
    d.press('keep');
    expect(d.order()).toContain('BN');
    expect(d.says('BN')).toBe('works');
  });

  it('puts both in when neither is in the set', () => {
    const d = three();
    d.run.start();
    expect(hear(page(d), song('M'), song('N'))).toBe(true);
    expect([d.order(), d.crate(), d.at()]).toEqual(['ABCM', 'N', 'MN']);
    // Once more, from the same page: nothing is there twice.
    expect(hear(page(d), song('M'), song('N'))).toBe(true);
    expect([d.order(), d.crate()]).toEqual(['ABCM', 'N']);
  });

  it('simply plays the two that follow each other, and gives a song that was set aside a place', () => {
    const d = three();
    d.run.start();
    hear(page(d), d.id('A'), song('B'));
    expect(d.at()).toBe('AB');
    expect(d.run.get().trying).toBe(false);
    d.run.aside(d.id('C'));
    hear(page(d), song('C'), song('A'));
    expect([d.order(), d.crate(), d.at()]).toEqual(['ABC', '', 'CA']);
    expect(hear(page(d), song('A'), song('A'))).toBe(false);
  });

  it('lets the examples go when a song of the person’s own comes in', () => {
    const d = desk([]);
    d.store.learn(withExamples);
    const example = currentSet(d.store.get()).order[0];
    d.run.start();
    expect(hear(page(d), example, song('N'))).toBe(false);
    expect(hear(page(d), song('M'), song('N'))).toBe(true);
    expect([d.order(), d.crate(), d.at()]).toEqual(['M', 'N', 'MN']);
  });
});
