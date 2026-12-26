import { describe, expect, it, vi } from 'vitest';
import { readIntake } from '../src/lib/intake';
import type { Resolution } from '../src/lib/resolve';
import type { FoundSong } from '../src/lib/sources/apple';
import {
  addSongs,
  attachFile,
  changeRecording,
  copySet,
  createSet,
  currentSet,
  deleteSet,
  emptyWorkspace,
  fromIntake,
  keptPairs,
  notePair,
  openSet,
  pairKey,
  pin,
  placeSong,
  readWorkspace,
  removeSong,
  setAside,
  setOrder,
  settleSong,
  tidy,
  type Workspace,
} from '../src/set/model';
import { SetStore, type Storage } from '../src/set/store';

const paste = (text: string) => readIntake(text).songs.map(fromIntake);
const names = (ws: Workspace) => currentSet(ws).order.map((id) => ws.songs[id].title || ws.songs[id].asked.text);
const idOf = (ws: Workspace, title: string) => Object.values(ws.songs).find((s) => s.title === title)!.id;

function start(text = 'Fisher - Losing It\nBicep - Glue\nEric Prydz - Opus\nCamelPhat - Cola') {
  return addSongs(emptyWorkspace(), paste(text)).ws;
}

function apple(id: string, title: string, artist: string, more: Partial<FoundSong> = {}): FoundSong {
  return { id, title, artist, album: 'Album', artwork: `https://is1-ssl.mzstatic.com/${id}.jpg`, preview: `https://audio-ssl.itunes.apple.com/${id}.m4a`, page: `https://music.apple.com/us/song/${id}`, explicit: false, country: 'us', playable: true, seconds: 240, ...more };
}
const found = (song: FoundSong, more: Partial<Resolution> = {}): Resolution => ({ title: song.title, artist: song.artist, match: song, confidence: 0.95, check: false, others: [], problem: null, ...more });

function memory(): Storage & { data: Map<string, string>; writes: number } {
  const data = new Map<string, string>();
  const store = {
    data,
    writes: 0,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.writes++;
      data.set(k, v);
    },
    removeItem: (k: string) => void data.delete(k),
  };
  return store;
}

describe('building a set', () => {
  it('adds songs in the order they were pasted, and leaves out repeats', () => {
    const first = addSongs(emptyWorkspace(), paste('Fisher - Losing It\nBicep - Glue\nfisher – losing it'));
    expect(names(first.ws)).toEqual(['Losing It', 'Glue']);
    const again = addSongs(first.ws, paste('Glue by Bicep\nEric Prydz - Opus'));
    expect(again.repeats).toBe(1);
    expect(names(again.ws)).toEqual(['Losing It', 'Glue', 'Opus']);
  });

  it('does not treat two different songs with the same title as one', () => {
    const { ws, repeats } = addSongs(emptyWorkspace(), paste('Adele - Hello\nMartin Solveig - Hello\nHello'));
    expect(repeats).toBe(0);
    expect(currentSet(ws).order).toHaveLength(3);
  });

  it('can put new songs after a given place, or in the crate', () => {
    const ws = start('Fisher - Losing It\nBicep - Glue');
    expect(names(addSongs(ws, paste('Eric Prydz - Opus'), 'order', 1).ws)).toEqual(['Losing It', 'Opus', 'Glue']);
    const crated = addSongs(ws, paste('Eric Prydz - Opus'), 'crate').ws;
    expect(names(crated)).toEqual(['Losing It', 'Glue']);
    expect(currentSet(crated).crate).toHaveLength(1);
  });

  it('moves a song to any place, from the order or the crate, without losing one', () => {
    let ws = start();
    ws = placeSong(ws, idOf(ws, 'Cola'), 0);
    expect(names(ws)).toEqual(['Cola', 'Losing It', 'Glue', 'Opus']);
    ws = setAside(ws, idOf(ws, 'Glue'));
    expect(names(ws)).toEqual(['Cola', 'Losing It', 'Opus']);
    ws = placeSong(ws, idOf(ws, 'Glue'), 99);
    expect(names(ws)).toEqual(['Cola', 'Losing It', 'Opus', 'Glue']);
    expect(currentSet(ws).crate).toEqual([]);
    // Dropping a song where it already is changes nothing, so there is nothing to undo.
    expect(placeSong(ws, idOf(ws, 'Glue'), 3)).toBe(ws);
  });

  it('keeps songs that a new order forgot', () => {
    const ws = start();
    const [a, b, c, d] = currentSet(ws).order;
    const next = setOrder(ws, [c, a, 'nobody', a]);
    expect(currentSet(next).order).toEqual([c, a]);
    expect(currentSet(next).crate).toEqual([b, d]);
  });

  it('lets go of an opener that is no longer first', () => {
    let ws = start();
    ws = pin(ws, idOf(ws, 'Opus'), 'opener', true);
    expect(names(ws)[0]).toBe('Opus');
    expect(currentSet(ws).opener).toBe(idOf(ws, 'Opus'));
    // Moving something that does not pass it changes nothing about the pin.
    expect(currentSet(placeSong(ws, idOf(ws, 'Cola'), 1)).opener).toBe(idOf(ws, 'Opus'));
    expect(currentSet(placeSong(ws, idOf(ws, 'Cola'), 0)).opener).toBeUndefined();
    ws = pin(ws, idOf(ws, 'Opus'), 'closer', true);
    expect(names(ws).at(-1)).toBe('Opus');
    expect(currentSet(ws).opener).toBeUndefined();
  });
});

describe('what was decided about a pair', () => {
  it('stays with the two songs wherever they go', () => {
    let ws = start();
    const [losing, glue, opus] = currentSet(ws).order;
    ws = notePair(ws, losing, glue, { verdict: 'works', note: 'lovely' });
    ws = placeSong(ws, opus, 1);
    expect(keptPairs(ws)).toEqual([]);
    ws = placeSong(ws, opus, 3);
    expect(keptPairs(ws)).toEqual([[losing, glue]]);
    // The other way round is another change-over.
    expect(ws.pairs[pairKey(glue, losing)]).toBeUndefined();
    ws = notePair(ws, losing, glue, { verdict: undefined, note: '' });
    expect(ws.pairs).toEqual({});
  });

  it('carries over to another set with the same songs', () => {
    let ws = start('Fisher - Losing It\nBicep - Glue');
    const [a, b] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works' });
    ws = addSongs(createSet(ws), paste('Bicep - Glue\nFisher - Losing It\nBicep - Glue')).ws;
    expect(currentSet(ws).order).toEqual([b, a]);
    ws = placeSong(ws, a, 0);
    expect(keptPairs(ws)).toEqual([[a, b]]);
  });
});

describe('finding out what a song is', () => {
  it('fills in the song and keeps its place', () => {
    const ws = start();
    const glue = idOf(ws, 'Glue');
    const next = settleSong(ws, glue, found(apple('77', 'Glue', 'Bicep')));
    expect(next.id).toBe(glue);
    expect(next.ws.songs[glue]).toMatchObject({ audio: { kind: 'apple', id: '77', country: 'us' }, page: 'https://music.apple.com/us/song/77', seconds: 240 });
    expect(next.ws.sets).toBe(ws.sets);
  });

  it('joins two entries that turn out to be the same recording', () => {
    let ws = start('Fisher - Losing It\nhttps://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi\nBicep - Glue');
    const [losing, link, glue] = currentSet(ws).order;
    ws = settleSong(ws, losing, found(apple('1', 'Losing It', 'FISHER'))).ws;
    ws = notePair(ws, link, glue, { verdict: 'works' });
    const joined = settleSong(ws, link, found(apple('1', 'Losing It', 'FISHER')));
    expect(joined.id).toBe(losing);
    expect(currentSet(joined.ws).order).toEqual([losing, glue]);
    expect(joined.ws.pairs).toEqual({ [pairKey(losing, glue)]: { verdict: 'works' } });
    expect(joined.ws.songs[link]).toBeUndefined();
  });

  it('keeps the place when a recording is swapped by hand, and everything when it is replaced by a file', () => {
    let ws = start('Fisher - Losing It\nBicep - Glue');
    const [a, b] = currentSet(ws).order;
    ws = settleSong(ws, a, found(apple('1', 'Losing It (Karaoke)', 'Nobody'), { check: true })).ws;
    ws = notePair(ws, a, b, { verdict: 'maybe', spot: 2, note: 'after the vocal' });
    expect(ws.songs[a].check).toBe(true);
    ws = changeRecording(ws, a, apple('2', 'Losing It (Extended Mix)', 'FISHER'));
    expect(ws.songs[a]).toMatchObject({ title: 'Losing It (Extended Mix)', audio: { id: '2' } });
    expect(ws.songs[a].check).toBeUndefined();
    // It was the karaoke version that was judged, not this one.
    expect(ws.pairs[pairKey(a, b)]).toEqual({ note: 'after the vocal' });
    ws = notePair(ws, a, b, { verdict: 'maybe' });
    ws = attachFile(ws, a, { id: 'a-1', title: 'losing it', artist: '', bpm: 125, key: { pc: 0, mode: 'minor' }, energy: 7, duration: 368 });
    expect(ws.songs[a]).toMatchObject({ title: 'Losing It (Extended Mix)', artist: 'FISHER', audio: { kind: 'file', id: 'a-1' }, bpm: 125, seconds: 368 });
    expect(currentSet(ws).order).toEqual([a, b]);
    expect(ws.pairs[pairKey(a, b)].verdict).toBe('maybe');
  });
});

describe('several sets', () => {
  it('copies, renames apart and deletes', () => {
    let ws = start('Fisher - Losing It\nBicep - Glue');
    const first = ws.current;
    ws = copySet(ws);
    expect(ws.sets.map((s) => s.name)).toEqual(['My set', 'My set copy']);
    ws = removeSong(ws, currentSet(ws).order[0]);
    expect(currentSet(ws).order).toHaveLength(1);
    expect(currentSet(openSet(ws, first)).order).toHaveLength(2);
    ws = deleteSet(ws, ws.current);
    expect(ws.current).toBe(first);
    // There is always one to work on.
    ws = deleteSet(ws, first);
    expect(ws.sets).toHaveLength(1);
    expect(currentSet(ws).order).toEqual([]);
    expect(Object.keys(tidy(ws).songs)).toEqual([]);
  });
});

describe('the store', () => {
  it('undoes and redoes decisions, and keeps what was found out meanwhile', () => {
    const store = new SetStore(memory());
    store.act('Added 3 songs', (ws) => addSongs(ws, paste('Fisher - Losing It\nBicep - Glue\nEric Prydz - Opus')).ws);
    const [a, b, c] = currentSet(store.get()).order;
    store.act('Moved Opus to 1', (ws) => placeSong(ws, c, 0));
    store.learn((ws) => settleSong(ws, a, found(apple('1', 'Losing It', 'FISHER'))).ws);
    store.act('Marked a pair', (ws) => notePair(ws, a, b, { verdict: 'works' }));
    expect(store.undoLabel).toBe('Marked a pair');
    expect(store.undo()).toBe('Marked a pair');
    expect(store.undo()).toBe('Moved Opus to 1');
    expect(currentSet(store.get()).order).toEqual([a, b, c]);
    expect(store.get().pairs).toEqual({});
    expect(store.get().songs[a].audio).toEqual({ kind: 'apple', id: '1', country: 'us' });
    expect(store.redo()).toBe('Moved Opus to 1');
    expect(store.redo()).toBe('Marked a pair');
    expect(store.redo()).toBeNull();
    expect(keptPairs(store.get())).toEqual([[a, b]]);
    // Doing something new after an undo drops the steps that were undone.
    store.undo();
    store.act('Removed Glue', (ws) => removeSong(ws, b));
    expect(store.redoLabel).toBeNull();
  });

  it('ignores an action that changes nothing', () => {
    const store = new SetStore(memory());
    const told = vi.fn();
    store.subscribe(told);
    expect(store.act('Moved nothing', (ws) => placeSong(ws, 'nobody-here', 0))).toBe(false);
    expect(store.act('Opened the same set', (ws) => openSet(ws, ws.current))).toBe(false);
    expect(told).not.toHaveBeenCalled();
    expect(store.undoLabel).toBeNull();
  });

  it('can still undo past the moment two entries became one', () => {
    const store = new SetStore(memory());
    store.act('Added songs', (ws) => addSongs(ws, paste('Fisher - Losing It\nhttps://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi\nBicep - Glue')).ws);
    const [a, link, b] = currentSet(store.get()).order;
    store.learn((ws) => settleSong(ws, a, found(apple('1', 'Losing It', 'FISHER'))).ws);
    store.act('Marked a pair', (ws) => notePair(ws, link, b, { verdict: 'works' }));
    store.act('Moved Glue', (ws) => placeSong(ws, b, 0));
    const joined = settleSong(store.get(), link, found(apple('1', 'Losing It', 'FISHER')));
    store.learn(() => joined.ws);
    store.renamed(link, joined.id);
    store.undo();
    expect(currentSet(store.get()).order).toEqual([a, b]);
    expect(keptPairs(store.get())).toEqual([[a, b]]);
    store.undo();
    store.undo();
    store.redo();
    expect(currentSet(store.get()).order).toEqual([a, b]);
    for (const id of currentSet(store.get()).order) expect(store.get().songs[id]).toBeDefined();
  });

  it('comes back after a reload, without songs nobody uses', () => {
    vi.useFakeTimers();
    try {
      const disk = memory();
      const store = new SetStore(disk);
      store.act('Added songs', (ws) => addSongs(ws, paste('Fisher - Losing It (125 BPM, 8A)\nBicep - Glue')).ws);
      const [a, b] = currentSet(store.get()).order;
      store.act('Marked', (ws) => notePair(ws, a, b, { verdict: 'no', style: 'echo', spot: 2, note: 'too busy', heard: true }));
      expect(disk.writes).toBe(0);
      vi.advanceTimersByTime(400);
      expect(disk.writes).toBe(1);
      const back = new SetStore(disk);
      expect(tidy(back.get())).toEqual(JSON.parse(JSON.stringify(tidy(store.get()))));
      expect(back.get().songs[a]).toMatchObject({ bpm: 125, key: { pc: 9, mode: 'minor' } });
      store.act('Removed', (ws) => removeSong(ws, b));
      vi.advanceTimersByTime(400);
      const later = new SetStore(disk).get();
      expect(Object.keys(later.songs)).toEqual([a]);
      expect(later.pairs).toEqual({});
      // Undo still has it, because this tab never forgot.
      store.undo();
      expect(store.get().songs[b]).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the browser will not keep the set', () => {
    const full: Storage = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    const store = new SetStore(full);
    store.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue')).ws);
    store.save();
    expect(store.saved).toBe(false);
    expect(currentSet(store.get()).order).toHaveLength(1);
  });

  it('follows another tab, but never over something unsaved here', () => {
    const disk = memory();
    const one = new SetStore(disk);
    one.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue')).ws);
    one.save();
    const two = new SetStore(disk);
    two.act('Added', (ws) => addSongs(ws, paste('Eric Prydz - Opus')).ws);
    two.save();
    const written = [...disk.data.values()][0];
    one.adopt(written);
    expect(names(one.get())).toEqual(['Glue', 'Opus']);
    one.act('Removed', (ws) => removeSong(ws, idOf(ws, 'Opus')));
    one.adopt(written);
    expect(names(one.get())).toEqual(['Glue']);
  });
});

describe('reading saved data', () => {
  it('keeps what is sound and drops the rest', () => {
    const ws = start('Fisher - Losing It\nBicep - Glue');
    const [a, b] = currentSet(ws).order;
    const messy = JSON.parse(JSON.stringify(ws));
    messy.songs.bad = 'text';
    messy.songs[a].page = 'javascript:alert(1)';
    messy.songs[a].artwork = 'http://plain.example/x.jpg';
    messy.songs[a].bpm = -4;
    messy.songs[b].audio = { kind: 'apple', id: '12abc', country: 'us' };
    messy.sets[0].order = [a, 'missing', b, a];
    messy.sets[0].arc = 'sideways';
    messy.sets.push(null, { id: 5 });
    messy.current = 'gone';
    messy.pairs = { [pairKey(a, b)]: { verdict: 'great', spot: 1 }, 'x>y': { verdict: 'works' }, [pairKey(b, a)]: 7 };
    const back = readWorkspace(messy)!;
    expect(currentSet(back).order).toEqual([a, b]);
    expect(back.songs[a].page).toBeUndefined();
    expect(back.songs[a].artwork).toBeUndefined();
    expect(back.songs[a].bpm).toBeUndefined();
    expect(back.songs[b].audio).toBeNull();
    expect(currentSet(back).arc).toBe('peak');
    expect(back.pairs).toEqual({ [pairKey(a, b)]: { spot: 1 } });
    for (const nonsense of [null, 3, 'x', [], {}, { v: 2, songs: {}, sets: [] }]) expect(readWorkspace(nonsense)).toBeNull();
  });
});
