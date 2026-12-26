import { describe, expect, it } from 'vitest';
import { readIntake } from '../src/lib/intake';
import { applyShared, readShareHash, setCsv, setListText, shareHash } from '../src/set/exports';
import { addSongs, createSet, currentSet, emptyWorkspace, fromIntake, keptPairs, notePair, patchSong, setAside, type Workspace } from '../src/set/model';

function set(text: string): Workspace {
  return addSongs(emptyWorkspace(), readIntake(text).songs.map(fromIntake)).ws;
}
const names = (ws: Workspace) => currentSet(ws).order.map((id) => [ws.songs[id].artist, ws.songs[id].title, ws.songs[id].bpm, ws.songs[id].key]);

const AWKWARD = [
  'FISHER - Losing It (125 BPM, 8A)',
  'Fred again.. - Marea (we’ve lost dancing) (123 BPM, 9A)',
  'Eric Prydz - Opus - Four Tet Remix (126 BPM, 4A)',
  'Ed Sheeran - = (Deluxe)',
  'RÜFÜS DU SOL - Innerbloom, "live" (122 BPM, 9B)',
  '50 Cent - In Da Club (90 BPM)',
  'blink-182 - What’s My Age Again?',
].join('\n');

describe('a set list as text', () => {
  it('reads back as the same songs, in the same order, with their numbers', () => {
    const ws = set(AWKWARD);
    const text = setListText(ws);
    expect(text.split('\n')[0]).toBe('01. FISHER - Losing It (125 BPM, 8A)');
    const back = readIntake(text);
    expect(back.ordered).toBe(true);
    expect(names(set(text))).toEqual(names(ws));
    expect(setListText(ws, { numbers: false }).split('\n')[0]).toBe('01. FISHER - Losing It');
  });
});

describe('a set as a spreadsheet', () => {
  it('reads back as the same songs in the same order', () => {
    const ws = set(AWKWARD);
    const csv = setCsv(ws);
    const back = readIntake(csv);
    expect(back.ordered).toBe(true);
    expect(back.songs.map((s) => [s.artist, s.title, s.bpm, s.key])).toEqual(names(ws));
  });

  it('cannot run anything when it is opened', () => {
    const ws = patchSong(set('A - B\nC - D'), currentSet(set('A - B')).order[0], {});
    const [first] = currentSet(ws).order;
    const nasty = patchSong(ws, first, { title: '=HYPERLINK("http://x.example","click")', artist: '@SUM(1)' });
    const line = setCsv(nasty).split('\r\n')[1];
    for (const c of line.split(',')) expect(c.replace(/^"/, '')).not.toMatch(/^[=+@-]/);
  });

  it('says what was thought of each change-over', () => {
    let ws = set('A - One\nB - Two\nC - Three');
    const [a, b, c] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works', note: 'wait for the vocal, then go' });
    ws = notePair(ws, b, c, { heard: true });
    const rows = setCsv(ws).split('\r\n');
    expect(rows[1]).toContain('works,"wait for the vocal, then go"');
    expect(rows[2]).toContain(',heard,');
  });
});

describe('a set in a link', () => {
  const found = (ws: Workspace, i: number, appleId: string) => patchSong(ws, currentSet(ws).order[i], { audio: { kind: 'apple', id: appleId, country: 'gb' } });

  it('carries songs, order, what was set aside and which pairs work', () => {
    let ws = set(AWKWARD);
    ws = found(ws, 0, '1440857781');
    ws = found(ws, 1, '1612345678901');
    ws = found(ws, 6, '7');
    const [a, b, c, d] = currentSet(ws).order;
    ws = notePair(ws, a, b, { verdict: 'works' });
    ws = notePair(ws, b, c, { verdict: 'no', note: 'private' });
    ws = notePair(ws, c, d, { verdict: 'works' });
    ws = setAside(ws, currentSet(ws).order[5]);
    const hash = shareHash(ws);
    expect(hash).toMatch(/^#set=1\.gb\.My%20set\.[A-Za-z0-9%_-]+\.[A-Za-z0-9%-]+$/);
    expect(hash).not.toContain('private');

    const shared = readShareHash(hash)!;
    expect(shared.name).toBe('My set');
    const back = applyShared(addSongs(addSongs(createSet(emptyWorkspace(), shared.name), shared.order).ws, shared.crate, 'crate').ws, shared);
    const songs = currentSet(back).order.map((id) => back.songs[id]);
    expect(songs.map((s) => s.asked.link?.id ?? s.asked.text)).toEqual([
      '1440857781',
      '1612345678901',
      'Eric Prydz - Opus - Four Tet Remix',
      'Ed Sheeran - = (Deluxe)',
      'RÜFÜS DU SOL - Innerbloom, "live"',
      '7',
    ]);
    expect(songs[0].asked.link).toMatchObject({ service: 'apple', country: 'gb' });
    expect(songs[2]).toMatchObject({ artist: 'Eric Prydz', title: 'Opus - Four Tet Remix' });
    expect(currentSet(back).crate.map((id) => back.songs[id].title)).toEqual(['In Da Club']);
    const order = currentSet(back).order;
    expect(keptPairs(back)).toEqual([
      [order[0], order[1]],
      [order[2], order[3]],
    ]);
  });

  it('stays short enough to send', () => {
    let ws = set(Array.from({ length: 60 }, (_, i) => `Artist ${i} - Song number ${i}`).join('\n'));
    for (let i = 0; i < 60; i++) ws = found(ws, i, String(1440000000 + i * 977));
    expect(shareHash(ws).length).toBeLessThan(500);
  });

  it('is not fooled by other addresses or broken ones', () => {
    for (const hash of ['', '#library', '#set=', '#set=2.us.x.abc', '#set=1.us.x.', '#set=1.USA.x.abc', '#set=1.us.x.%%%-_-_']) expect(readShareHash(hash)).toBeNull();
    const odd = readShareHash('#set=1.us.%E0%A4%A.abc_ABC-N%20-Ngood_def')!;
    expect(odd.name).toBe('Shared set');
    expect(odd.order.map((s) => s.asked.link?.id ?? s.title)).toEqual(['13368', 'good', '17367']);
    // The song between "abc" and "good" could not be read, so nothing is claimed about its neighbours.
    expect(odd.works).toEqual([1]);
  });
});
