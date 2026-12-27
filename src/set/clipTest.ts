import { decodeBytes } from '../audio/engine';
import { KNOWN_SONGS, fetchPreview, type AppleSource } from '../lib/sources/apple';

/**
 * Finds out why no clips are heard on somebody's device: one search, one clip,
 * one decoding, each with how it went or with the browser's own words. A clip
 * that plays here plays in the set as well.
 */

export interface TestStep {
  what: 'Search' | 'Clip' | 'Sound';
  ok: boolean;
  detail: string;
}

/** A song that every store has. */
const KNOWN = 'Daft Punk One More Time';
const PATIENCE_MS = 15_000;

/** What went wrong, in words, and then in the browser's. */
function wordsOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return `No answer within ${PATIENCE_MS / 1000} seconds. Apple may have asked this page to slow down.`;
  const { cause } = error;
  return cause instanceof Error ? `${error.message} (${cause.name}: ${cause.message})` : `${error.name === 'Error' || error.name === 'SourceError' ? '' : `${error.name}: `}${error.message}`;
}

const patience = (): AbortSignal | undefined => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(PATIENCE_MS) : undefined);

/** `tell` is called after every step with all there are so far. The clip is thrown away again. */
export async function testClips(apple: Pick<AppleSource, 'search' | 'byIds'>, country: string, tell: (steps: TestStep[]) => void): Promise<TestStep[]> {
  const steps: TestStep[] = [];
  const attempt = async <T>(what: TestStep['what'], work: () => Promise<{ value: T; detail: string }>): Promise<T | null> => {
    const began = performance.now();
    try {
      const { value, detail } = await work();
      steps.push({ what, ok: true, detail: `${detail} in ${((performance.now() - began) / 1000).toFixed(1)} s` });
      return value;
    } catch (error) {
      steps.push({ what, ok: false, detail: wordsOf(error) });
      return null;
    } finally {
      tell([...steps]);
    }
  };

  const searched = await attempt('Search', async () => {
    const found = await apple.search(KNOWN, country, { urgent: () => true, limit: 5, signal: patience() });
    const preview = found.find((s) => s.preview)?.preview;
    if (!found.length) throw new Error(`Apple’s store in ${country.toUpperCase()} answered, but with no songs.`);
    if (!preview) throw new Error(`Songs were found, but none with a clip (${found.length}).`);
    return { value: preview, detail: `${found.length} songs from the store in ${country.toUpperCase()}` };
  });
  // Apple turns searches away much sooner than anything else, and most songs play without one.
  const known = searched ? null : await apple.byIds(KNOWN_SONGS, country, patience()).then((songs) => [...songs.values()].find((s) => s.preview)?.preview ?? null, () => null);
  const address = searched ?? known;
  const bytes = address && (await attempt('Clip', async () => {
    const value = await fetchPreview(address, patience());
    return { value, detail: `${(value.byteLength / 1e6).toFixed(1)} MB` };
  }));
  if (bytes) {
    await attempt('Sound', async () => {
      const { duration, numberOfChannels, sampleRate } = await decodeBytes(bytes.buffer);
      return { value: true, detail: `${duration.toFixed(1)} seconds, ${numberOfChannels === 1 ? 'mono' : 'stereo'}, ${sampleRate} Hz, read` };
    });
  }
  return steps;
}

/** The same as text, to send to somebody who can make sense of it. */
export function testText(steps: TestStep[], now = new Date()): string {
  return ['Transition DJ, test of the clip search', now.toISOString(), ...steps.map((s) => `${s.what}: ${s.ok ? 'works' : 'does not work'}. ${s.detail}`), `Browser: ${globalThis.navigator?.userAgent ?? 'unknown'}`].join('\n');
}
