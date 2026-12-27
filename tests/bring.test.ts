import { describe, expect, it } from 'vitest';
import type { FoundSong } from '../src/lib/sources/apple';
import { SourceError } from '../src/lib/sources/apple';
import { bring, combine, onlyExamples, putIn, readPaste, sortFiles, type BringDeps } from '../src/set/bring';
import { createSet, currentSet, deleteSet, openSet, setAside } from '../src/set/model';
import { SetStore } from '../src/set/store';
import { reportLines } from '../src/set/words';

const found = (id: string, title: string, playable = true): FoundSong => ({
  id, title, artist: 'Someone', album: 'An album', artwork: null, preview: playable ? `https://audio-ssl.itunes.apple.com/${id}.m4a` : null, playable, page: `https://music.apple.com/us/song/${id}`, explicit: false, country: 'us',
});

function desk(album: BringDeps['apple']['album'] = async () => ({ songs: [], total: 0 })) {
  const store = new SetStore(null);
  const known: string[] = [];
  let starts = 0;
  const deps: BringDeps = { store, apple: { album }, finder: { start: () => void starts++, know: (songs) => known.push(...songs.map((s) => s.id)) } };
  const titles = () => currentSet(store.get()).order.map((id) => store.get().songs[id].title);
  return { store, deps, known, titles, starts: () => starts };
}

const example = (id: string) => ({ title: id, artist: 'Demo', audio: { kind: 'demo' as const, id }, asked: { text: id, title: id, artist: 'Demo' } });

describe('bringing songs in', () => {
  it('adds what it can read, once, and says what it left out', () => {
    const d = desk();
    const r = bring(d.deps, readPaste('Fisher - Losing It\nBicep - Glue\nhttps://example.com/x\nfisher - losing it'));
    expect(d.titles()).toEqual(['Losing It', 'Glue']);
    expect(r).toMatchObject({ repeats: 0, over: 0, ordered: false, failed: null, opening: null });
    expect(r.skipped.map((s) => s.raw)).toEqual(['https://example.com/x']);
    expect(d.starts()).toBe(1);
    const again = bring(d.deps, readPaste('Bicep - Glue\nEric Prydz - Opus'));
    expect(again).toMatchObject({ repeats: 1 });
    expect(d.titles()).toEqual(['Losing It', 'Glue', 'Opus']);
    expect(d.store.undoLabel).toBe('Added 2 songs');
    d.store.undo();
    expect(d.titles()).toEqual(['Losing It', 'Glue']);
  });

  it('reports how many were past the limit', () => {
    const d = desk();
    const r = bring(d.deps, readPaste(Array.from({ length: 230 }, (_, i) => `Artist ${i} - Song ${i}`).join('\n')));
    expect(r.added).toHaveLength(200);
    expect(r.over).toBe(30);
    expect(r.skipped).toEqual([]);
  });

  it('leaves nothing to undo when there was nothing new', () => {
    const d = desk();
    bring(d.deps, readPaste('Bicep - Glue'));
    const label = d.store.undoLabel;
    expect(bring(d.deps, readPaste('Bicep - Glue'))).toMatchObject({ added: [], repeats: 1 });
    expect(d.store.undoLabel).toBe(label);
    expect(d.starts()).toBe(1);
  });

  it('clears the example songs away for the first real ones, and undo brings them back', () => {
    const d = desk();
    putIn(d.deps, [example('one'), example('two')]);
    d.store.act('Set aside', (ws) => setAside(ws, currentSet(ws).order[1]));
    expect(onlyExamples(d.store.get())).toBe(true);
    bring(d.deps, readPaste('Bicep - Glue'));
    expect(d.titles()).toEqual(['Glue']);
    expect(currentSet(d.store.get()).crate).toEqual([]);
    expect(onlyExamples(d.store.get())).toBe(false);
    d.store.undo();
    expect(d.titles()).toEqual(['one']);
    // Once someone has mixed the two, the examples are part of their set.
    putIn(d.deps, [{ ...example('three'), audio: null }]);
    bring(d.deps, readPaste('Eric Prydz - Opus'));
    expect(d.titles()).toEqual(['three', 'Opus']);
  });

  it('asks which playlist when a file holds a whole collection, and takes it when there is only one', () => {
    const xml = (lists: string) =>
      `<DJ_PLAYLISTS><COLLECTION><TRACK TrackID="1" Name="Glue" Artist="Bicep"/><TRACK TrackID="2" Name="Opus" Artist="Eric Prydz"/></COLLECTION><PLAYLISTS><NODE Name="ROOT">${lists}</NODE></PLAYLISTS></DJ_PLAYLISTS>`;
    const d = desk();
    const both = bring(d.deps, readPaste(xml('<NODE Name="A"><TRACK Key="2"/><TRACK Key="1"/></NODE><NODE Name="B"><TRACK Key="1"/></NODE>')));
    expect(both.playlists.map((p) => p.name)).toEqual(['A', 'B']);
    expect(d.titles()).toEqual([]);
    const one = bring(d.deps, readPaste(xml('<NODE Name="A"><TRACK Key="2"/><TRACK Key="1"/></NODE>')));
    expect(one).toMatchObject({ playlists: [], ordered: true });
    expect(d.titles()).toEqual(['Opus', 'Glue']);
  });

  it('opens Apple albums, and says which lists it cannot open', async () => {
    const d = desk(async (id) => ({ songs: id === '55' ? [found('1', 'First'), found('2', 'Second', false)] : [], total: 2 }));
    const r = bring(d.deps, readPaste('https://music.apple.com/gb/album/something/55\nhttps://open.spotify.com/playlist/37i9dQZF1DX4dyzvuaRJ0n'));
    expect(r.closed.map((l) => `${l.service} ${l.kind}`)).toEqual(['spotify playlist']);
    expect(d.titles()).toEqual([]);
    const later = await r.opening!;
    expect(later.added).toHaveLength(2);
    expect(d.titles()).toEqual(['First', 'Second']);
    expect(d.known).toEqual(['1', '2']);
    expect(d.store.get().songs[later.added[1]]).toMatchObject({ audio: null, problem: 'no-clip' });

    const failing = desk(async () => {
      throw new SourceError('busy', 'slow down');
    });
    expect(await bring(failing.deps, readPaste('https://music.apple.com/gb/album/something/55')).opening).toMatchObject({ failed: 'busy', added: [] });
  });

  it('puts an album into the set it was pasted into, whichever is open when Apple answers', async () => {
    const link = 'https://music.apple.com/gb/album/something/55';
    let answer = () => {};
    const d = desk(() => new Promise((resolve) => (answer = () => resolve({ songs: [found('1', 'First'), found('2', 'Second')], total: 2 }))));
    bring(d.deps, readPaste('Bicep - Glue'));
    const [mine] = d.store.get().sets;
    const before = bring(d.deps, readPaste(link));
    d.store.act('Started a new set', (ws) => createSet(ws));
    bring(d.deps, readPaste('Robyn - Honey'));
    const open = d.store.get().current;
    answer();
    const later = await before.opening!;
    expect(later).toMatchObject({ elsewhere: mine.name });
    expect(later.added).toHaveLength(2);
    expect([d.store.get().current, d.titles()]).toEqual([open, ['Honey']]);
    d.store.act('Opened', (ws) => openSet(ws, mine.id));
    expect(d.titles()).toEqual(['Glue', 'First', 'Second']);
    expect(reportLines({ ...later, added: [], repeats: 2, there: later.added }, d.store.get())).toEqual([`Those songs are in “${mine.name}” already.`]);

    // The same set is still open, or it is gone.
    const same = bring(d.deps, readPaste(link));
    answer();
    expect(await same.opening).toMatchObject({ elsewhere: null, repeats: 2 });
    const gone = bring(d.deps, readPaste(link.replace('55', '56')));
    d.store.act('Deleted', (ws) => deleteSet(ws, mine.id));
    const left = d.store.get();
    answer();
    expect(await gone.opening).toMatchObject({ added: [], elsewhere: null });
    expect(d.store.get()).toBe(left);
  });
});

describe('copied web pages', () => {
  const row = (n: number) => `<a href="https://open.spotify.com/track/${String(n).padStart(22, 'a')}">Song ${n} - Extended Mix</a> <a href="https://open.spotify.com/artist/x${n}">Artist ${n}</a>`;
  it('trusts the links on a playlist page', () => {
    const html = [1, 2, 3].map(row).join('');
    const text = [1, 2, 3].map((n) => `${n}\nSong ${n} - Extended Mix\nArtist ${n}\n4:08`).join('\n');
    expect(readPaste(text, html).songs.map((s) => [s.artist, s.title])).toEqual([1, 2, 3].map((n) => [`Artist ${n}`, `Song ${n} - Extended Mix`]));
  });
  it('trusts the words of an article with a few links in it', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `Artist ${i} - Song ${i}`);
    expect(readPaste(lines.join('\n'), `<p>${lines.join('<br>')}</p>${row(1)}${row(2)}`).songs).toHaveLength(12);
  });
});

describe('sorting files', () => {
  const file = (name: string, type = '') => new File(['x'], name, { type });
  it('tells music from lists from everything else', () => {
    const s = sortFiles([file('a.mp3', 'audio/mpeg'), file('set.m3u8', 'audio/x-mpegurl'), file('list.csv', 'text/csv'), file('export.xml', 'text/xml'), file('notes', 'text/plain'), file('cover.jpg', 'image/jpeg'), file('.DS_Store'), file('Thumbs.db')]);
    expect(s.audio.map((f) => f.name)).toEqual(['a.mp3']);
    expect(s.lists.map((f) => f.name)).toEqual(['set.m3u8', 'list.csv', 'export.xml', 'notes']);
    expect(s.other).toEqual(['cover.jpg']);
    expect(s.copies).toEqual([]);
  });
  it('keeps copies of the sets apart, whatever the computer takes them for', () => {
    const s = sortFiles([file('transition-dj-sets-2026-12-26.json', 'application/json'), file('Copy (1).JSON'), file('sets.json', 'text/plain'), file('sets.json.mp3', 'audio/mpeg'), file('sets.json.txt', 'text/plain'), file('.hidden.json'), file('json')]);
    expect(s.copies.map((f) => f.name)).toEqual(['transition-dj-sets-2026-12-26.json', 'Copy (1).JSON', 'sets.json']);
    expect(s.audio.map((f) => f.name)).toEqual(['sets.json.mp3']);
    expect(s.lists.map((f) => f.name)).toEqual(['sets.json.txt']);
    expect(s.other).toEqual(['json']);
  });
  it('does not open one that is far too large to be a copy', () => {
    const large = Object.defineProperty(file('everything.json', 'application/json'), 'size', { value: 500 * 1024 * 1024 });
    expect(sortFiles([large])).toEqual({ audio: [], lists: [], copies: [], other: ['everything.json'] });
  });
  it('tells several reports as one', () => {
    const d = desk();
    const all = combine([bring(d.deps, readPaste('1. A - One\n2. B - Two\n3. C - Three')), bring(d.deps, readPaste('A - One\nD - Four'))]);
    expect(all).toMatchObject({ repeats: 1, ordered: false });
    expect(all.added).toHaveLength(4);
  });
});
