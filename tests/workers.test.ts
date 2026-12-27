import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Job {
  type: string;
  job: number;
}
/** A worker that says and does nothing of itself. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  jobs: Job[] = [];
  gone = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(job: Job): void {
    this.jobs.push(job);
  }
  terminate(): void {
    this.gone = true;
  }
  ready(): void {
    this.onmessage!({ data: { type: 'ready' } });
  }
  answer(more: object = {}): void {
    this.onmessage!({ data: { type: 'clip-analysed', job: this.jobs.shift()!.job, ...more } });
  }
}

/** As it is when the page has just been opened. */
async function client() {
  vi.resetModules();
  return await import('../src/audio/analysisClient');
}
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
/** The workers that have been given clips, or would be. The one that stretches is started beside them. */
const living = () => FakeWorker.all.filter((w) => !w.gone);

beforeEach(() => {
  vi.useFakeTimers();
  FakeWorker.all = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the workers', () => {
  it('are handed nothing before they have said that they are there', async () => {
    const { analysisClient } = await client();
    const got = analysisClient.demoClip('glasshouse', 44100);
    await pass(0);
    const [w] = FakeWorker.all;
    expect(w.jobs).toEqual([]);
    w.ready();
    await pass(0);
    expect(w.jobs).toMatchObject([{ type: 'demo-clip', id: 'glasshouse' }]);
    w.answer({ phrase: 2 });
    expect(await got).toMatchObject({ phrase: 2 });
  });

  it('are started twice more when their part of the page does not load, and it is said when it never does', async () => {
    const { analysisClient, PartMissing } = await client();
    const got = expect(analysisClient.demoClip('glasshouse', 44100)).rejects.toBeInstanceOf(PartMissing);
    const fails = async () => {
      FakeWorker.all.at(-1)!.onerror!({});
      await pass(0);
    };
    await fails();
    await pass(0.9);
    expect(FakeWorker.all).toHaveLength(1);
    await pass(0.2);
    expect(FakeWorker.all).toHaveLength(2);
    await fails();
    await pass(4);
    expect(FakeWorker.all).toHaveLength(3);
    await fails();
    await got;
    expect(living()).toEqual([]);
    // The connection is back: the next song is not told what the last one was.
    const next = analysisClient.demoClip('glasshouse', 44100);
    await pass(0);
    FakeWorker.all[3].ready();
    await pass(0);
    FakeWorker.all[3].answer({ phrase: 1 });
    expect(await next).toMatchObject({ phrase: 1 });
  });

  it('take only their own work with them when they break down, and are replaced', async () => {
    const { analysisClient } = await client();
    const [a, b] = [analysisClient.demoClip('glasshouse', 44100), analysisClient.demoClip('redshift', 44100)];
    await pass(0);
    // Each song has gone to the one with least to do.
    const [first, second] = FakeWorker.all;
    for (const w of [first, second]) w.ready();
    await pass(0);
    expect([first.jobs.length, second.jobs.length]).toEqual([1, 1]);
    first.onerror!({ message: 'out of memory' });
    await expect(a).rejects.toThrow('out of memory');
    second.answer({ phrase: 3 });
    expect(await b).toMatchObject({ phrase: 3 });
    const again = analysisClient.demoClip('glasshouse', 44100);
    await pass(0);
    const third = FakeWorker.all[2];
    third.ready();
    await pass(0);
    third.answer({ phrase: 0 });
    expect(await again).toMatchObject({ phrase: 0 });
    expect([first.gone, second.gone, third.gone]).toEqual([true, false, false]);
  });
});
