import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS, readSettings, saveSettings } from '../src/set/settings';

const storage = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};

describe('choices about how the page looks and plays', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps them from one visit to the next', () => {
    vi.stubGlobal('window', { localStorage: storage() });
    expect(readSettings()).toEqual(DEFAULTS);
    const mine = { ...DEFAULTS, numbers: 'on' as const, goOn: true, keepPitch: false, style: 'rap' };
    saveSettings(mine);
    expect(readSettings()).toEqual(mine);
  });

  it('starts with the usual ones when what is kept makes no sense, or nothing can be kept', () => {
    vi.stubGlobal('window', { localStorage: storage() });
    window.localStorage.setItem('transition-dj:set-settings', JSON.stringify({ numbers: 7, goOn: 'yes', style: null, onlyPlay: true, other: 1 }));
    expect(readSettings()).toEqual({ ...DEFAULTS, onlyPlay: true });
    window.localStorage.setItem('transition-dj:set-settings', '{');
    expect(readSettings()).toEqual(DEFAULTS);
    vi.stubGlobal('window', {});
    saveSettings(DEFAULTS);
    expect(readSettings()).toEqual(DEFAULTS);
  });
});
