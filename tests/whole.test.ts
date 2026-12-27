import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWhole } from '../src/lib/sources/whole';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A server that sends a part each time it is told to, and hears when nobody listens any more. */
function server(status = 200) {
  let line!: ReadableStreamDefaultController<Uint8Array>;
  const heard = { given: undefined as RequestInit | undefined, left: false };
  const get = (async (_url: string, how: RequestInit) => {
    heard.given = how;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (line = controller) });
    how.signal!.addEventListener('abort', () => {
      heard.left = true;
      line.error(new DOMException('The user aborted a request.', 'AbortError'));
    });
    return new Response(body, { status });
  }) as typeof fetch;
  return { get, heard, send: (text: string) => line.enqueue(new TextEncoder().encode(text)), end: () => line.close() };
}
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
/** What becomes of a request, without waiting for it. */
function follow(work: Promise<{ bytes: Uint8Array }>) {
  const now = { text: '', error: null as Error | null, over: false };
  work.then(
    ({ bytes }) => Object.assign(now, { text: new TextDecoder().decode(bytes), over: true }),
    (error: Error) => Object.assign(now, { error, over: true }),
  );
  return now;
}

describe('fetching something whole', () => {
  it('puts the parts together, and leaves a slow connection alone for as long as it brings something', async () => {
    const s = server();
    const got = follow(fetchWhole(s.get, 'https://a.example/x', { cache: 'no-store' }));
    for (const part of ['One ', 'more ', 'time']) {
      await pass(15);
      s.send(part);
    }
    await pass(15);
    expect(got.over).toBe(false);
    s.end();
    await pass(0);
    expect(got).toMatchObject({ text: 'One more time', error: null });
    expect(s.heard).toMatchObject({ given: { cache: 'no-store' }, left: false });
  });

  it('lets go of one that says nothing for twenty seconds, before the first word or in the middle', async () => {
    const never = follow(fetchWhole((_url, how) => new Promise((_, no) => how!.signal!.addEventListener('abort', () => no(how!.signal!.reason))), 'https://a.example/x'));
    const s = server();
    const half = follow(fetchWhole(s.get, 'https://a.example/x'));
    await pass(10);
    s.send('One ');
    await pass(9);
    expect([never.over, half.over]).toEqual([false, false]);
    await pass(2);
    expect([never.error?.name, half.over]).toEqual(['TimeoutError', false]);
    await pass(10);
    expect([half.error?.name, s.heard.left]).toEqual(['TimeoutError', true]);
  });

  it('says that somebody left, not that nothing was heard, when that is what happened', async () => {
    const s = server();
    const stop = new AbortController();
    const got = follow(fetchWhole(s.get, 'https://a.example/x', { signal: stop.signal }));
    await pass(1);
    stop.abort();
    await pass(0);
    expect([got.error?.name, s.heard.left]).toEqual(['AbortError', true]);
  });
});
