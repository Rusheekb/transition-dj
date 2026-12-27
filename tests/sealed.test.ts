import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

/** The page as it starts in a place that reports these stopped requests. */
async function shownWhere(...stopped: { blockedURI: string; disposition?: string }[]) {
  const document = new EventTarget();
  vi.stubGlobal('document', document);
  vi.resetModules();
  const { problemWords } = await import('../src/set/words');
  for (const s of stopped) document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { disposition: 'enforce', ...s }));
  return problemWords({ id: 's', title: 'Glue', artist: 'Bicep', audio: null, asked: { text: '', title: 'Glue', artist: 'Bicep' }, problem: 'offline' });
}

describe('a page shown where nothing may be fetched', () => {
  it('says that, and not that the connection is to be checked', async () => {
    const sealed = 'This page is shown in a place that lets nothing in from Apple. Your own files still play.';
    expect(await shownWhere({ blockedURI: 'https://itunes.apple.com/search?term=glue' })).toBe(sealed);
    // Some browsers give no more than the host.
    expect(await shownWhere({ blockedURI: 'https://audio-ssl.itunes.apple.com' })).toBe(sealed);
  });

  it('does not take anything else for that', async () => {
    const reached = 'Apple’s song search cannot be reached from here. Your own files still work.';
    expect(await shownWhere()).toBe(reached);
    expect(await shownWhere({ blockedURI: 'inline' }, { blockedURI: 'https://apple.com.example.org/' }, { blockedURI: 'https://itunes.apple.com/', disposition: 'report' })).toBe(reached);
  });
});
