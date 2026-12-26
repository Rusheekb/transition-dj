import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromCamelot } from '../src/lib/camelot';
import type { AuditionLength } from '../src/lib/pair';
import { addSongs, changeOvers, currentSet, notePair, pairKey, patchSong, setAuto, type NewSong } from '../src/set/model';
import type { Playing, PlayerState } from '../src/set/player';
import { Run } from '../src/set/run';
import { SetStore } from '../src/set/store';

const code = (c: string) => fromCamelot({ n: Number(c.slice(0, -1)), letter: c.at(-1) as 'A' | 'B' });

/** Songs named by letter, with numbers that make the wanted order of fit plain. */
function desk(songs: [name: string, bpm: number, key: string][], { auto = false, busy = 0, pasted = false } = {}) {
  const store = new SetStore(null);
  const paste = () => store.learn((ws) => {
    const list: NewSong[] = songs.map(([title, bpm, key]) => ({
      title,
      artist: `by ${title}`,
      audio: { kind: 'apple', id: String(title.charCodeAt(0)), country: 'us' },
      bpm: bpm || undefined,
      key: bpm ? code(key) : undefined,
      energy: 5,
      numbers: bpm ? 'measured' : undefined,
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
  let state: PlayerState = { now: null, phase: 'idle', problem: null, about: [], length: 'short' };
  const title = (id: string) => store.get().songs[id].title;
  const player = {
    onFinished: null as ((what: Playing) => void) | null,
    get: () => state,
    isOn: (from: string, to: string) => state.phase !== 'idle' && state.now?.kind === 'pair' && state.now.from === from && state.now.to === to,
    playPair: async (from: string, to: string, length: AuditionLength = 'short') => {
      lengths.push(length);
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
  };
  const finder = { subscribers: new Set<() => void>(), busy, phases: new Map<string, 'ready' | 'loading' | 'stuck'>(), certain: new Map<string, number>() };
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
      fix: (id, change) => store.learn((ws) => patchSong(ws, id, { fix: { ...ws.songs[id].fix, shift: (change.shift ?? 0) % 4 } })),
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
    press: (what: 'keep' | 'another' | 'reject' | 'skip' | 'alsoWorks') => {
      clock += 5000;
      run[what]();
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

  it('steps without answering, and only makes sound when something was playing', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.step(1);
    expect(d.at()).toBe('BC');
    expect(d.played).toEqual([]);
    d.run.play();
    d.run.step(1);
    expect(d.played).toEqual(['BC', 'CD']);
    d.run.step(-1);
    expect(d.at()).toBe('BC');
    d.run.step(-1);
    d.run.step(-1);
    expect(d.at()).toBe('AB');
  });

  it('leaves a place without an answer when it is skipped, and passes over songs without sound', () => {
    const d = desk(FIVE);
    d.finder.phases.set(d.id('C'), 'stuck');
    d.run.start();
    d.run.play();
    d.press('skip');
    expect(d.at()).toBe('DE');
    expect(d.says('AB')).toBeUndefined();
    expect(d.run.get().said.text).toBe('Skipped. Next: D into E.');
    d.run.step(-1);
    expect(d.at()).toBe('AB');
    d.press('keep');
    d.press('skip');
    expect(d.run.get().over).toBe(true);
  });

  it('goes on when a song turns out to have no sound while it is waited for', async () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.finder.phases.set(d.id('C'), 'loading');
    d.press('keep');
    expect(d.at()).toBe('BC');
    // It is asked for again later, and fails.
    d.finder.phases.set(d.id('C'), 'stuck');
    d.run.play();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.played.slice(-2)).toEqual(['BC silent', 'DE']);
    expect(d.run.get().said.text).toBe('There is no sound for C. Going on to the next.');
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

  it('ends the set where it is told to', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.endAt(d.id('C'));
    expect([d.order(), d.crate()]).toEqual(['ABC', 'DE']);
    expect(d.run.get().said.text).toBe('The set ends with C. 2 songs are set aside.');
    d.run.undo();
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
    expect(d.run.get().exhausted).toBe(true);
    expect(d.played.at(-1)).toBe('stop');
  });

  it('remembers what does not work, until it is asked for again', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('reject');
    expect(d.says('AB')).toBe('no');
    expect(d.at()).toBe('AC');
    expect(d.played).toEqual(['AB', 'AC']);
    expect(d.run.followers(d.id('A')).map((f) => d.store.get().songs[f.id].title)).toEqual(['B', 'C', 'D', 'E']);
    d.run.playAt(d.id('A'), d.id('B'));
    expect(d.says('AB')).toBeUndefined();
  });

  it('keeps a second choice without changing the set', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.play();
    d.press('another');
    d.press('alsoWorks');
    expect(d.says('AC')).toBe('works');
    expect(d.order()).toBe('ABCDE');
    expect(d.at()).toBe('AC');
    expect(d.run.get()).toMatchObject({ trying: true, said: { text: '“A” into “C” works too. The set stays as it was.' } });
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
    expect(d.run.get().exhausted).toBe(true);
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
    expect(d.run.get().exhausted).toBe(true);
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

describe('when the beats do not line up', () => {
  const shifts = (d: ReturnType<typeof desk>) => ['A', 'B', 'C'].map((n) => d.store.get().songs[d.id(n)].fix?.shift ?? 0);

  it('moves the less certain song, and goes on with the same one', () => {
    const d = desk(FIVE);
    d.finder.certain.set(d.id('A'), 0.2);
    d.run.start();
    expect(d.run.shiftBeats()).toBe(d.id('A'));
    d.finder.certain.set(d.id('A'), 0.9);
    d.run.shiftBeats();
    expect(shifts(d)).toEqual([2, 0, 0]);
    expect(d.played).toEqual(['AB', 'AB']);
    expect(d.run.get().said.text).toBe('Moved A by one beat.');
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

describe('moving songs', () => {
  it('lines up exactly the change-overs that are new, and plays them in turn', () => {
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
    vi.advanceTimersByTime(500);
    expect(d.played).toEqual(['CA', 'AD']);
    d.end();
    vi.advanceTimersByTime(5000);
    expect(d.played).toEqual(['CA', 'AD']);
    expect(d.run.get().joins).toEqual([]);
    // A move made after listening starts a new list.
    d.run.move(d.id('E'), 0);
    expect(d.run.get().joins).toHaveLength(1);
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
    expect(d.run.get().said.text).toBe('The songs below B are sorted.');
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
    expect(d.run.get().said.text).toBe('B is set aside.');
    expect(d.order()).toBe('ACDE');
  });

  it('shows the gap that is left when a song is set aside', () => {
    const d = desk(FIVE);
    d.run.start();
    d.run.aside(d.id('B'));
    expect(d.at()).toBe('AC');
    expect(d.run.get().joins).toHaveLength(1);
    expect(d.run.get().said.text).toBe('B is set aside.');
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
    d.press('reject');
    expect([d.says('AB'), d.says('BC')]).toEqual(['no', undefined]);
    expect(d.at()).toBe('AC');
    expect(d.played).toEqual(['AB', 'BC', 'AC']);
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

  it('opens what did not work again when the rest is heard once more', () => {
    const d = desk(FIVE.slice(0, 3));
    d.run.start();
    d.run.play();
    d.press('reject');
    d.press('skip');
    d.press('skip');
    expect(d.run.get().over).toBe(true);
    d.run.hearRest();
    expect(d.at()).toBe('AB');
    expect(d.says('AB')).toBeUndefined();
    d.press('keep');
    expect(d.at()).toBe('BC');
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
