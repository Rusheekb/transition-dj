/** Phones have less memory to spare, and a tab that uses too much is closed without warning. */
export const smallDevice: boolean =
  ((globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory ?? 8) <= 4 || !!globalThis.matchMedia?.('(pointer: coarse)').matches;

/** The longest file that is read as one song. A minute of sound takes 20 MB once it is decoded, and more than twice that while it is measured. */
export const MAX_TRACK_MINUTES = smallDevice ? 10 : 20;
export const MIN_TRACK_SECONDS = 20;

/** Longer than this for certain. How long an MP3 plays is sometimes only an estimate until it has been decoded. */
const MARGIN = 1.1;
const PATIENCE_MS = 3000;

/**
 * Whether a file is too long to be read as one song, found out without decoding
 * it: a mix of two hours would take more memory than most browsers allow.
 */
export async function isTooLong(file: Blob): Promise<boolean> {
  if (typeof Audio === 'undefined') return false;
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  const seconds = await new Promise<number>((resolve) => {
    const timer = setTimeout(() => resolve(0), PATIENCE_MS);
    const done = (length: number) => {
      clearTimeout(timer);
      resolve(length);
    };
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => done(audio.duration);
    audio.onerror = () => done(0);
    audio.src = url;
  });
  audio.removeAttribute('src');
  URL.revokeObjectURL(url);
  return seconds !== Infinity && seconds > MAX_TRACK_MINUTES * 60 * MARGIN;
}
