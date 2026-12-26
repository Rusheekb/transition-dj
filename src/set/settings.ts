/** Choices about how the set page looks and plays, kept in this browser. */

export interface Settings {
  /** Show tempo and key next to each song. 'fits': where there is room for them. */
  numbers: 'fits' | 'on' | 'off';
  /** Keep a song's pitch when its speed changes. */
  keepPitch: boolean;
  /** Go on to the next change-over without being asked. */
  goOn: boolean;
  /** Sound only ever starts at a press of play. */
  onlyPlay: boolean;
  /** Both answers have been used, so they need no explaining any more. */
  knowsAnswers: boolean;
  /** The advice to keep a copy has been given. */
  toldToSave: boolean;
}

const KEY = 'transition-dj:set-settings';

export const DEFAULTS: Settings = { numbers: 'fits', keepPitch: true, goOn: false, onlyPlay: false, knowsAnswers: false, toldToSave: false };

export function readSettings(): Settings {
  const settings = { ...DEFAULTS };
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    if (saved && typeof saved === 'object') {
      const { numbers, ...switches } = saved as Partial<Settings>;
      if (numbers === 'on' || numbers === 'off') settings.numbers = numbers;
      for (const name of Object.keys(DEFAULTS) as (keyof Settings)[]) {
        const value = name === 'numbers' ? undefined : switches[name];
        if (name !== 'numbers' && typeof value === 'boolean') settings[name] = value;
      }
    }
  } catch {
    // Nothing saved, or no storage: start with the usual choices.
  }
  return settings;
}

export function saveSettings(settings: Settings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // They hold for this visit all the same.
  }
}
