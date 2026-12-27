import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readIntake } from '../src/lib/intake';
import type { Resolution } from '../src/lib/resolve';
import type { FoundSong } from '../src/lib/sources/apple';
import {
  addPair,
  addSongs,
  attachFile,
  backToClip,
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
  patchSong,
  pin,
  placeSong,
  readWorkspace,
  removeSong,
  renameSet,
  setAside,
  setOrder,
  settleSong,
  splitPair,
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

const raise = (message: string): never => {
  throw new Error(message);
};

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

describe('what is remembered about songs that were taken out', () => {
  const answered = () => {
    let ws = start();
    const [a, b, c, d] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', heard: true });
    ws = notePair(ws, b, c, { verdict: 'no', heard: true });
    ws = notePair(ws, c, d, { heard: true });
    return { ws, a, b, c, d };
  };

  it('is there again when the same song is pasted again, also after a reload', () => {
    const { ws, a, b, c, d } = answered();
    const left = [a, b, d].reduce(removeSong, ws);
    const kept = readWorkspace(JSON.parse(JSON.stringify(tidy(left))))!;
    expect(currentSet(kept).order).toEqual([c]);
    // Nothing but having been heard is known about this one.
    expect(kept.songs[d]).toBeUndefined();
    const again = addSongs(kept, paste('Bicep - Glue\nFisher - Losing It')).ws;
    expect(currentSet(again).order).toEqual([c, b, a]);
    expect(again.pairs[pairKey(a, b)]?.verdict).toBe('works');
    expect(again.pairs[pairKey(b, c)]?.verdict).toBe('no');
  });

  it('goes when there is too much of it, the oldest first', () => {
    let ws = addSongs(emptyWorkspace(), paste('Bicep - Glue')).ws;
    const [glue] = currentSet(ws).order;
    const songs = { ...ws.songs };
    const pairs = { ...ws.pairs };
    for (let i = 0; i < 1003; i++) {
      songs[`old${i}`] = { ...songs[glue], id: `old${i}`, title: `Song ${i}` };
      pairs[pairKey(glue, `old${i}`)] = { verdict: 'works' };
    }
    ws = tidy({ ...ws, songs, pairs });
    expect(Object.keys(ws.songs)).toHaveLength(1001);
    expect([ws.songs.old0, ws.songs.old2, ws.songs.old3?.title, ws.songs[glue]?.title]).toEqual([undefined, undefined, 'Song 3', 'Glue']);
    expect(Object.keys(ws.pairs)).toHaveLength(1000);
  });

  it('leaves out the example songs', () => {
    let ws = addSongs(emptyWorkspace(), [
      { title: 'One', artist: 'Page', audio: { kind: 'demo', id: 'one' }, asked: { text: '', title: 'One', artist: 'Page' } },
      { title: 'Two', artist: 'Page', audio: { kind: 'demo', id: 'two' }, asked: { text: '', title: 'Two', artist: 'Page' } },
    ]).ws;
    const [one, two] = currentSet(ws).order;
    ws = notePair(ws, one, two, { verdict: 'works' });
    expect(Object.keys(tidy(ws).pairs)).toHaveLength(1);
    ws = [one, two].reduce(removeSong, ws);
    expect(tidy(ws)).toMatchObject({ songs: {}, pairs: {} });
  });
});

describe('bringing in two songs that go together', () => {
  it('puts the missing one next to the one that is there, or both at the end', () => {
    let ws = start('Fisher - Losing It\nBicep - Glue\nEric Prydz - Opus\nCamelPhat - Cola\nMoby - Go');
    const [a, b, c, d, e] = currentSet(ws).order;
    ws = [b, d, e].reduce(setAside, ws);
    expect(currentSet(addPair(ws, a, b)).order).toEqual([a, b, c]);
    expect(currentSet(addPair(ws, b, c)).order).toEqual([a, b, c]);
    const both = currentSet(addPair(ws, d, e));
    expect(both.order).toEqual([a, c, d, e]);
    expect(both.crate).toEqual([b]);
    expect(addPair(ws, a, c)).toBe(ws);
    expect(addPair(ws, a, a)).toBe(ws);
    // One that comes from another set was never pasted into this one, and going back to that order must not lose it.
    const other = addPair(createSet(ws), a, b);
    expect(currentSet(other).pasted).toEqual([a, b]);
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

  it('can go back from a file to the clip there was before', () => {
    let ws = start('Bicep - Glue\nEric Prydz - Opus');
    const [glue, opus] = currentSet(ws).order;
    ws = settleSong(ws, glue, found(apple('9', 'Glue', 'Bicep'))).ws;
    ws = notePair(ws, glue, opus, { verdict: 'works', clips: true });
    ws = attachFile(ws, glue, { id: 'f1', title: 'Glue', artist: 'Bicep', bpm: 130, key: { pc: 0, mode: 'minor' }, energy: 7, duration: 270 });
    expect(ws.songs[glue].audio).toEqual({ kind: 'file', id: 'f1' });
    // The clip is still known after the page was closed.
    ws = readWorkspace(JSON.parse(JSON.stringify(ws)))!;
    ws = backToClip(ws, glue);
    // Its numbers were those of the file, and the page is not to give it that file again by itself.
    expect(ws.songs[glue]).toMatchObject({ audio: { kind: 'apple', id: '9', country: 'us' }, bpm: undefined, numbers: undefined, byHand: true });
    expect(ws.songs[glue].clip).toBeUndefined();
    expect(ws.pairs[pairKey(glue, opus)]?.verdict).toBe('works');
    expect(backToClip(ws, opus)).toBe(ws);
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

  it('leaves no blank sets behind, but keeps one that has got a name', () => {
    let ws = start('Fisher - Losing It\nBicep - Glue');
    const first = ws.current;
    ws = openSet(createSet(ws), first);
    expect(ws.sets.map((s) => s.name)).toEqual(['My set']);
    ws = openSet(renameSet(createSet(ws), 'Friday, late'), first);
    expect(ws.sets.map((s) => s.name)).toEqual(['My set', 'Friday, late']);
    // Nothing is lost by turning to the set one is in, or to one that is not there.
    ws = createSet(ws);
    expect(openSet(ws, ws.current)).toBe(ws);
    expect(openSet(ws, 'nowhere')).toBe(ws);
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

  it('counts an answer as work on the set, but not a play or a look at another set', () => {
    vi.useFakeTimers({ now: 1_000 });
    try {
      const store = new SetStore(memory());
      store.act('Added 2 songs', (ws) => addSongs(ws, paste('Fisher - Losing It\nBicep - Glue')).ws);
      const [a, b] = currentSet(store.get()).order;
      vi.setSystemTime(2_000);
      store.learn((ws) => notePair(ws, a, b, { heard: true }));
      expect(currentSet(store.get()).changedAt).toBe(1_000);
      vi.setSystemTime(3_000);
      store.act('Works', (ws) => notePair(ws, a, b, { verdict: 'works' }));
      expect(currentSet(store.get()).changedAt).toBe(3_000);
      const first = store.get().current;
      vi.setSystemTime(4_000);
      store.act('Started a new set', (ws) => createSet(ws));
      vi.setSystemTime(5_000);
      store.act('Opened the first', (ws) => openSet(ws, first));
      expect(currentSet(store.get()).changedAt).toBe(3_000);
    } finally {
      vi.useRealTimers();
    }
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

  it('forgets what was said about the two that became one, also in what Undo and Redo bring back', () => {
    const store = new SetStore(memory());
    store.act('Added songs', (ws) => addSongs(ws, paste('Fisher - Losing It\nhttps://open.spotify.com/track/6ho0GyrWZN3mhi9zVRW7xi\nBicep - Glue')).ws);
    const [a, link, b] = currentSet(store.get()).order;
    store.learn((ws) => settleSong(ws, a, found(apple('1', 'Losing It', 'FISHER'))).ws);
    store.act('First', (ws) => notePair(ws, a, link, { verdict: 'works' }));
    store.act('Second', (ws) => notePair(ws, a, b, { verdict: 'works' }));
    store.act('Third', (ws) => notePair(ws, link, b, { verdict: 'no' }));
    store.undo();
    const joined = settleSong(store.get(), link, found(apple('1', 'Losing It', 'FISHER')));
    store.learn(() => joined.ws);
    store.renamed(link, joined.id);
    const works = () => Object.entries(store.get().pairs).map(([key, note]) => [...splitPair(key), note.verdict]);
    expect(works()).toEqual([[a, b, 'works']]);
    store.undo();
    expect(works()).toEqual([]);
    store.redo();
    // The older of two answers about the same two songs stays.
    store.redo();
    expect(works()).toEqual([[a, b, 'works']]);
    // One that an earlier version of the page has saved goes when it is read.
    const saved = JSON.parse(JSON.stringify(store.get()));
    saved.pairs[`${a}>${a}`] = { verdict: 'works' };
    expect(Object.keys(readWorkspace(saved)!.pairs)).toEqual([`${a}>${b}`]);
  });

  it('comes back after a reload, without songs nobody uses', () => {
    vi.useFakeTimers();
    try {
      const disk = memory();
      const store = new SetStore(disk);
      store.act('Added songs', (ws) => addSongs(ws, paste('Fisher - Losing It (125 BPM, 8A)\nBicep - Glue')).ws);
      const [a, b] = currentSet(store.get()).order;
      store.act('Changed the transition', (ws) => notePair(ws, a, b, { style: 'echo', spot: 2, heard: true }));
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

  it('puts aside what it cannot read, and says so', () => {
    const disk = memory();
    disk.setItem('transition-dj:sets', '{"v":1,"songs":{"a":{"title":"Glu');
    const store = new SetStore(disk);
    expect([store.isNew, store.trouble]).toEqual([true, 'damaged']);
    store.learn((ws) => addSongs(ws, paste('Bicep - Glue')).ws);
    store.save();
    expect(disk.data.get('transition-dj:sets:damaged')).toBe('{"v":1,"songs":{"a":{"title":"Glu');
    expect([new SetStore(disk).trouble, names(new SetStore(disk).get())]).toEqual([null, ['Glue']]);
  });

  it('leaves what it cannot read where it is when there is no room for a copy', () => {
    const disk = memory();
    disk.setItem('transition-dj:sets', 'half a text');
    const store = new SetStore({ ...disk, setItem: (key, text) => (key.endsWith('damaged') ? raise('full') : disk.setItem(key, text)) });
    store.learn((ws) => addSongs(ws, paste('Bicep - Glue')).ws);
    store.save();
    expect([store.saved, disk.data.get('transition-dj:sets')]).toEqual([false, 'half a text']);
  });

  it('never writes over what a later version of this page has saved', () => {
    const later = JSON.stringify({ v: 2, everything: 'is different' });
    // There when the page is opened, saved by another tab meanwhile, or saved while this tab was asleep and heard of nothing.
    for (const when of ['before', 'meanwhile', 'asleep']) {
      const disk = memory();
      if (when === 'before') disk.setItem('transition-dj:sets', later);
      const store = new SetStore(disk);
      disk.setItem('transition-dj:sets', later);
      store.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue')).ws);
      if (when === 'meanwhile') store.adopt(later);
      store.save();
      expect([when, store.trouble, store.saved, disk.data.get('transition-dj:sets')]).toEqual([when, 'later', false, later]);
      expect(names(store.get())).toEqual(['Glue']);
    }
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

  it('never lets what one tab has found out undo what somebody did in another', () => {
    vi.useFakeTimers();
    try {
      const disk = memory();
      const tabs: SetStore[] = [];
      // What one tab saves, the others hear of a moment later.
      const open = () => {
        const tab: SetStore = new SetStore({
          ...disk,
          setItem: (key, text) => {
            disk.setItem(key, text);
            for (const other of tabs) if (other !== tab) setTimeout(() => other.adopt(disk.getItem(key)), 2);
          },
        });
        tabs.push(tab);
        return tab;
      };
      const one = open();
      one.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue\nEric Prydz - Opus\nFisher - Losing It')).ws);
      vi.advanceTimersByTime(1000);
      const two = open();
      const { id: first, order } = currentSet(two.get());
      const [x, y, z] = order;
      // The first tab still looks for songs, while somebody works in the second.
      for (const [wait, own] of [[200, false], [0, false], [299, false], [5, true], [200, true]] as const) {
        two.act('Works', (ws) => createSet(notePair(ws, x, y, { verdict: 'works', note: `waited ${wait}` })));
        const sets = two.get().sets.length;
        vi.advanceTimersByTime(wait);
        one.learn((ws) => patchSong(ws, z, { bpm: 120 + wait / 100 }), own);
        vi.advanceTimersByTime(2000);
        const kept = [one, two].map((tab) => [tab.get().sets.length, tab.get().pairs[pairKey(x, y)]?.note]);
        // Also when both did something in quick succession: files that are being read there, and answers given here.
        expect(kept).toEqual(Array(2).fill([sets, `waited ${wait}`]));
        expect(two.undoLabel).toBe('Works');
        // Neither of them has anything left to tell the other.
        expect(vi.getTimerCount()).toBe(0);
      }
      // What one tab finds out does not take away the way back in the other either.
      two.act('Opened', (ws) => openSet(ws, first));
      two.act('Removed', (ws) => removeSong(ws, z));
      vi.advanceTimersByTime(1000);
      one.learn((ws) => patchSong(ws, x, { bpm: 128 }));
      vi.advanceTimersByTime(1000);
      expect([two.get().songs[x].bpm, two.undoLabel]).toEqual([128, 'Removed']);
      two.undo();
      expect([currentSet(two.get()).order.includes(z), two.get().songs[z]?.title, two.get().songs[x].bpm]).toEqual([true, 'Losing It', 128]);
      // Something that somebody did there does.
      vi.advanceTimersByTime(1000);
      one.act('Added', (ws) => addSongs(ws, paste('Robyn - Honey')).ws);
      vi.advanceTimersByTime(1000);
      expect([names(two.get()).at(-1), two.undoLabel, two.redoLabel]).toEqual(['Honey', null, null]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('two tabs at the same time', () => {
  /** A browser tells each tab a little later what the others have saved. Until then they read what was there before. */
  const browser = () => {
    let disk: string | null = null;
    const tabs: { store: SetStore; sees: string | null; writing: number }[] = [];
    const open = () => {
      const tab = { sees: disk, writing: 0 } as (typeof tabs)[number];
      tab.store = new SetStore({
        getItem: (key) => (key.endsWith(':sets') ? tab.sees : null),
        removeItem: () => undefined,
        setItem: (key, text) => {
          if (!key.endsWith(':sets') || text === tab.sees) return;
          tab.sees = text;
          tab.writing++;
          setTimeout(() => {
            disk = text;
            tab.writing--;
            for (const other of tabs) {
              if (other === tab) continue;
              // What a tab has just written itself comes after this.
              if (!other.writing) other.sees = text;
              setTimeout(() => other.store.adopt(other.sees), 1);
            }
          }, 4);
        },
      });
      tabs.push(tab);
      return tab.store;
    };
    return { open, saved: () => readWorkspace(JSON.parse(disk!))! };
  };
  const answersIn = (ws: Workspace) => Object.values(ws.pairs).filter((p) => p.verdict).length;

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('keeps every answer while another tab finds songs and saves them all the time', () => {
    const { open, saved } = browser();
    const [one, two] = [open(), open()];
    one.act('Added', (ws) => addSongs(ws, paste(Array.from({ length: 40 }, (_, i) => `Artist ${i} - Song ${i}`).join('\n'))).ws);
    vi.advanceTimersByTime(1000);
    const { order } = currentSet(two.get());
    // The first tab saves what it has found out from 4 ms before to 8 ms after each answer in the second.
    for (let i = 0; i < 39; i++) {
      one.learn((ws) => patchSong(ws, order[i], { bpm: 100 + i }));
      vi.advanceTimersByTime(304 - (i % 13));
      two.act(`Answer ${i}`, (ws) => notePair(ws, order[i], order[i + 1], { verdict: 'works' }));
      vi.advanceTimersByTime(40);
      expect([answersIn(two.get()), two.undoLabel, answersIn(one.get())], `${i % 13}`).toEqual([i + 1, `Answer ${i}`, i + 1]);
    }
    vi.advanceTimersByTime(2000);
    expect([one.get(), two.get(), saved()].map(answersIn)).toEqual([39, 39, 39]);
    // Undo leads back all the way, and the other tab follows.
    while (/^Answer/.test(two.undoLabel ?? '')) two.undo();
    vi.advanceTimersByTime(2000);
    expect([one.get(), two.get(), saved()].map(answersIn)).toEqual([0, 0, 0]);
    expect(two.redoLabel).toBe('Answer 0');
  });

  it('comes to rest when both do something at the same moment', () => {
    for (const lead of [0, 1, 3, 4, 5, 6, 9]) {
      const { open, saved } = browser();
      const [one, two] = [open(), open()];
      one.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue\nEric Prydz - Opus\nFisher - Losing It')).ws);
      vi.advanceTimersByTime(1000);
      const [x, y, z] = currentSet(one.get()).order;
      one.act('Works', (ws) => notePair(ws, x, y, { verdict: 'works' }));
      vi.advanceTimersByTime(lead);
      two.act('No', (ws) => notePair(ws, y, z, { verdict: 'no' }));
      vi.advanceTimersByTime(5000);
      expect(vi.getTimerCount()).toBe(0);
      const all = [one.get(), two.get(), saved()].map((ws) => JSON.stringify(Object.entries(ws.pairs)));
      expect(new Set(all).size, `${lead} ms: ${all.join(' ')}`).toBe(1);
      // The later one counts, and from when the other tab can know, both do.
      expect(answersIn(saved())).toBe(lead >= 5 ? 2 : 1);
      expect(two.get().pairs[pairKey(y, z)]?.verdict).toBe('no');
    }
  });

  it('looks at what was saved when a page that was left is gone back to', () => {
    const disk = memory();
    const one = new SetStore(disk);
    const page = Object.assign(new EventTarget(), { document: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
    const leave = one.connect(page as unknown as Window);
    one.act('Added', (ws) => addSongs(ws, paste('Bicep - Glue')).ws);
    vi.advanceTimersByTime(1000);
    const two = new SetStore(disk);
    for (const [title, target, event] of [['Opus', page, 'pageshow'], ['Honey', page.document, 'visibilitychange']] as const) {
      two.act('Added', (ws) => addSongs(ws, paste(`Somebody - ${title}`)).ws);
      vi.advanceTimersByTime(1000);
      expect(names(one.get())).not.toContain(title);
      target.dispatchEvent(new Event(event));
      expect(names(one.get())).toContain(title);
      two.adopt([...disk.data.values()][0]);
    }
    leave();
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
    messy.sets[0].order = [a, 'missing', 'constructor', b, a];
    messy.sets[0].crate = ['toString', '__proto__'];
    messy.sets[0].arc = 'sideways';
    messy.sets.push(null, { id: 5 });
    messy.current = 'gone';
    messy.pairs = { [pairKey(a, b)]: { verdict: 'great', spot: 1 }, 'x>y': { verdict: 'works' }, [pairKey(b, a)]: 7, [pairKey(a, 'constructor')]: { verdict: 'works' } };
    const back = readWorkspace(messy)!;
    expect(currentSet(back).order).toEqual([a, b]);
    expect(currentSet(back).crate).toEqual([]);
    expect(back.songs[a].page).toBeUndefined();
    expect(back.songs[a].artwork).toBeUndefined();
    expect(back.songs[a].bpm).toBeUndefined();
    expect(back.songs[b].audio).toBeNull();
    expect(currentSet(back).arc).toBe('peak');
    expect(back.pairs).toEqual({ [pairKey(a, b)]: { spot: 1 } });
    for (const nonsense of [null, 3, 'x', [], {}, { v: 2, songs: {}, sets: [] }]) expect(readWorkspace(nonsense)).toBeNull();
  });
});
