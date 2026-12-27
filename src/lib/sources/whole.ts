/** With no sign of life for this long, there will be none. */
const SILENCE_MS = 20_000;

/** A connection that stays open but brings nothing any more. */
export class Silence extends Error {
  constructor() {
    super('No answer in time');
    this.name = 'TimeoutError';
  }
}

export interface Whole {
  ok: boolean;
  status: number;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * Fetch something and all that is in it. A connection may go silent without
 * ever closing, and then whoever waits for it would wait for ever. One that is
 * only slow keeps bringing something, and is left alone however long it takes.
 */
export async function fetchWhole(get: typeof fetch, url: string, { signal, ...how }: RequestInit = {}, silence = SILENCE_MS): Promise<Whole> {
  const own = new AbortController();
  const stop = () => own.abort(signal?.reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => own.abort(), silence);
  };
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop);
  try {
    heard();
    const { ok, status, body } = await get(url, { ...how, signal: own.signal });
    const parts: Uint8Array[] = [];
    for (const reader = body?.getReader(); reader; ) {
      heard();
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return { ok, status, bytes };
  } catch (err) {
    throw own.signal.aborted && !signal?.aborted ? new Silence() : err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
