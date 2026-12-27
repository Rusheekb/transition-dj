import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceError, type FoundSong } from '../src/lib/sources/apple';
import { testClips, testText, type TestStep } from '../src/set/clipTest';

const song = (more: Partial<FoundSong> = {}): FoundSong => ({ id: '1', title: 'One More Time', artist: 'Daft Punk', album: '', artwork: null, preview: 'https://audio-ssl.itunes.apple.com/1.m4a', page: 'https://music.apple.com/us/song/1', explicit: false, country: 'us', playable: true, ...more });
const searching = (answer: () => Promise<FoundSong[]>, known: FoundSong[] = []) => ({ search: vi.fn(answer), byIds: vi.fn(async () => new Map(known.map((s) => [s.id, s]))) });
const asked = () => vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(1_040_000))));
const decoding = (work: () => Promise<Partial<AudioBuffer>>) => vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = work; });

afterEach(() => vi.unstubAllGlobals());

describe('the test of the clip search', () => {
  it('goes from a search to the sound, and tells after every step', async () => {
    asked();
    decoding(async () => ({ duration: 29.98, numberOfChannels: 2, sampleRate: 44100 }));
    const apple = searching(async () => [song({ preview: null, playable: false }), song({ id: '2' })]);
    const told: number[] = [];
    const steps = await testClips(apple, 'gb', (s) => told.push(s.length));
    expect(apple.search.mock.calls[0].slice(0, 2)).toEqual(['Daft Punk One More Time', 'gb']);
    expect(told).toEqual([1, 2, 3]);
    expect(steps.map((s) => [s.what, s.ok])).toEqual([['Search', true], ['Clip', true], ['Sound', true]]);
    expect(steps[0].detail).toMatch(/^2 songs from the store in GB in \d+\.\d s$/);
    expect(steps[1].detail).toMatch(/^1\.0 MB in/);
    expect(steps[2].detail).toMatch(/^30\.0 seconds, stereo, 44100 Hz, read in/);
  });

  it('stops where it goes wrong, and hands on what the browser said', async () => {
    const failed = await testClips(searching(async () => Promise.reject(new SourceError('offline', 'Apple’s song search could not be reached', new TypeError('Failed to fetch')))), 'us', () => undefined);
    expect(failed).toEqual([{ what: 'Search', ok: false, detail: 'Apple’s song search could not be reached (TypeError: Failed to fetch)' }]);

    const silent = await testClips(searching(async () => [song({ preview: null })]), 'us', () => undefined);
    expect(silent[0]).toMatchObject({ ok: false, detail: 'Songs were found, but none with a clip (1).' });

    const late = await testClips(searching(async () => Promise.reject(new DOMException('signal timed out', 'TimeoutError'))), 'us', () => undefined);
    expect(late[0].detail).toMatch(/^No answer within 15 seconds/);

    asked();
    decoding(async () => Promise.reject(new DOMException('Unable to decode audio data', 'EncodingError')));
    const unread = await testClips(searching(async () => [song()]), 'us', () => undefined);
    expect(unread.map((s) => s.ok)).toEqual([true, true, false]);
    expect(unread[2].detail).toBe('EncodingError: Unable to decode audio data');
  });

  it('goes on to the sound when only the search is turned away', async () => {
    asked();
    decoding(async () => ({ duration: 30, numberOfChannels: 2, sampleRate: 44100 }));
    const apple = searching(async () => Promise.reject(new SourceError('busy', 'Apple is limiting searches from this connection right now')), [song()]);
    const steps = await testClips(apple, 'us', () => undefined);
    expect(steps.map((s) => [s.what, s.ok])).toEqual([['Search', false], ['Clip', true], ['Sound', true]]);
    expect(steps[0].detail).toBe('Apple is limiting searches from this connection right now');
  });

  it('can be sent on as text', () => {
    const steps: TestStep[] = [
      { what: 'Search', ok: true, detail: '5 songs from the store in US in 0.4 s' },
      { what: 'Clip', ok: false, detail: 'The preview answered 403' },
    ];
    const lines = testText(steps, new Date('2026-12-26T21:40:00Z')).split('\n');
    expect(lines.slice(1, 4)).toEqual(['2026-12-26T21:40:00.000Z', 'Search: works. 5 songs from the store in US in 0.4 s', 'Clip: does not work. The preview answered 403']);
    expect(lines[4]).toMatch(/^Browser: /);
  });
});
