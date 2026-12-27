import { describe, expect, it } from 'vitest';
import { extractFeatures } from '../src/lib/dsp/features';
import { trackBeats, type BeatGrid } from '../src/lib/dsp/rhythm';

const RATE = 22050;
/** Where the first beat of every piece begins. */
const LEAD = 0.137;

type Sound = (t: number) => number;
let seed = 1;
const noise = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed / 2147483647) * 2 - 1;
};
const fade = (t: number, rise: number, fall: number) => Math.min(1, t / rise) * Math.exp(-t / fall);
/** A bass drum: `rise` is how slowly it gets loud, `click` how sharp its beater is. */
const kick = (rise = 0.002, click = 0.3): Sound => (t) =>
  0.9 * fade(t, rise, 0.09) * Math.sin(2 * Math.PI * (48 * t + 2.2 * (1 - Math.exp(-t / 0.03)))) + (t < 0.012 ? click * noise() * Math.exp(-t / 0.003) : 0);
const hat = (level = 0.35, fall = 0.03): Sound => {
  let last = 0;
  return (t) => {
    const n = noise();
    const high = n - last;
    last = n;
    return level * high * fade(t, 0.0005, fall);
  };
};
const clap = (level = 0.4): Sound => (t) => level * noise() * fade(t, 0.001, 0.06);
const note = (hz: number, level = 0.25, fall = 0.15, rise = 0.003): Sound => (t) => {
  let s = 0;
  for (let k = 1; k <= 6; k++) s += Math.sin(2 * Math.PI * hz * k * t) / k;
  return level * s * fade(t, rise, fall);
};
const bass = (hz: number, level: number, seconds: number): Sound => (t) =>
  t > seconds ? 0 : level * Math.min(1, t / 0.004, (seconds - t) / 0.01) * (Math.sin(2 * Math.PI * hz * t) + 0.5 * Math.sin(4 * Math.PI * hz * t) + 0.3 * Math.sin(6 * Math.PI * hz * t));

/** Thirty seconds in which `play` puts sounds at beats. `timeOf` turns beats into seconds. */
function piece(beats: number, timeOf: (beat: number) => number, play: (put: (beat: number, sound: Sound, late?: number) => void) => void): Heard {
  seed = 7;
  const out = new Float32Array(30 * RATE);
  const put = (beat: number, sound: Sound, late = 0) => {
    if (beat < 0 || beat >= beats) return;
    const start = LEAD + timeOf(beat) + late;
    const first = Math.ceil(start * RATE);
    for (let i = Math.max(0, first); i < Math.min(out.length, first + RATE * 0.6); i++) out[i] += sound(i / RATE - start);
  };
  play(put);
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]) + 0.0005 * noise();
  const f = extractFeatures(out, RATE);
  return { f, timeOf: (b) => LEAD + timeOf(b), heard: trackBeats(f), beats };
}
interface Heard {
  f: ReturnType<typeof extractFeatures>;
  timeOf: (beat: number) => number;
  heard: BeatGrid;
  beats: number;
}
/** How many milliseconds after the nearest beat of the piece every heard beat lies. */
function lateness({ timeOf, heard, beats }: Heard): number[] {
  const real = Array.from({ length: beats }, (_, b) => timeOf(b));
  return Array.from(heard.beats)
    .filter((t) => t > real[0] - 0.05 && t < real[beats - 1] + 0.05)
    .map((t) => 1000 * real.reduce((near, r) => (Math.abs(t - r) < Math.abs(near) ? t - r : near), 9));
}
const middle = (x: number[]) => x.slice().sort((a, b) => a - b)[x.length >> 1];
const at = (bpm: number) => (beat: number) => (beat * 60) / bpm;
const each = (n: number, step: number, from = 0) => Array.from({ length: Math.ceil((n - from) / step) }, (_, i) => from + i * step);

describe('where the beat begins', () => {
  for (const [name, late] of [['before', -0.04], ['after', 0.04]] as const) {
    it(`stays on a bass drum with a slow attack when a sharp hat comes just ${name} it`, () => {
      const p = piece(60, at(124), (put) => {
        for (const b of each(60, 1)) {
          put(b, kick(0.012, 0));
          put(b, hat(0.7), late);
          put(b + 0.5, hat(0.3), late);
          if (b % 2) put(b, clap(0.12), late);
        }
      });
      expect(p.heard.bpm).toBeCloseTo(124, 1);
      expect(Math.abs(middle(lateness(p)))).toBeLessThan(10);
    });
  }

  it('is at the click of a drum whose low end takes its time to come', () => {
    const p = piece(66, at(138), (put) => {
      for (const b of each(66, 1)) {
        put(b, kick(0.004, 0), 0.036);
        put(b, (t) => (t < 0.012 ? 0.6 * noise() * Math.exp(-t / 0.003) : 0));
        put(b + 0.5, hat(0.2));
      }
    });
    expect(p.heard.bpm).toBeCloseTo(138, 1);
    expect(Math.abs(middle(lateness(p)))).toBeLessThan(5);
  });

  it('is not drawn to a loud bass between the beats', () => {
    const p = piece(62, at(128), (put) => {
      for (const b of each(62, 1)) {
        put(b, kick(0.004, 0.1));
        put(b + 0.5, bass(b % 8 < 4 ? 55 : 49, 0.7, 0.22));
        put(b + 0.5, hat(0.4, 0.07));
        if (b % 2) put(b, clap(0.2));
      }
    });
    expect(p.heard.bpm).toBeCloseTo(128, 1);
    expect(Math.abs(middle(lateness(p)))).toBeLessThan(5);
  });

  it('stays on the drum when every sixteenth is played and the last of them loudest', () => {
    const p = piece(62, at(126), (put) => {
      for (const b of each(62, 1)) {
        put(b, kick(0.005, 0.25));
        for (const [s, level] of [0, 0.35, 0.16, 0.8].entries()) if (level) put(b + s / 4, hat(level, 0.04));
        put(b + 0.25, bass(100, 0.12, 0.165));
        put(b + 0.75, bass(100, 0.45, 0.165));
        put(b + 0.75, note(196, 0.33, 0.05, 0.001));
        if (b % 2) put(b, clap(0.25));
      }
    });
    expect(p.heard.bpm).toBeCloseTo(126, 1);
    expect(Math.abs(middle(lateness(p)))).toBeLessThan(5);
  });

  it('keeps to the grid for thirty seconds, through a booming drum and a change of sounds', () => {
    const p = piece(62, at(125.3), (put) => {
      for (const b of each(62, 1)) {
        put(b, (t) => 1.1 * fade(t, 0.004, 0.22) * Math.sin(2 * Math.PI * (b < 30 ? 45 : 52) * t + (b < 30 ? 0 : 1.4)) + (t < 0.01 ? 0.12 * noise() * Math.exp(-t / 0.003) : 0));
        put(b + 0.5, hat(0.12));
        if (b % 2 && b >= 16) put(b, clap(0.15));
      }
    });
    const off = lateness(p);
    expect(p.heard.steady).toBe(true);
    expect(Math.max(...off) - Math.min(...off)).toBeLessThan(5);
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(8);
  });
});

describe('the tempo', () => {
  for (const bpm of [94, 102, 119]) {
    it(`is not taken for four thirds of itself when the drums go in threes (${bpm})`, () => {
      const n = Math.floor(bpm / 2);
      const p = piece(n, at(bpm), (put) => {
        // Every three sixteenths, from the start of each bar; only a soft clap on two and four tells the beat.
        for (const bar of each(n, 4)) for (const s of [0, 3, 6, 9, 12]) put(bar + s / 4, kick(0.003, 0.2));
        for (const b of each(n, 2, 1)) put(b, clap(0.1));
        for (const b of each(n, 0.5)) put(b, hat(0.06));
      });
      expect(p.heard.bpm).toBeCloseTo(bpm, 1);
      expect(Math.abs(middle(lateness(p)))).toBeLessThan(5);
    });
  }

  it('is said not to be steady, and not to be sure, where an arpeggio speeds up', () => {
    // From 118 to 142 BPM, with nothing but the notes to tell the beat by.
    const from = 118 / 60;
    const more = 24 / 60 / 30;
    const timeOf = (beat: number) => (Math.sqrt(from * from + 2 * more * beat) - from) / more;
    const p = piece(64, timeOf, (put) => {
      for (const b of each(64, 0.25)) put(b, note(220 * 2 ** ([0, 3, 7, 12][(b * 4) % 4] / 12), b % 1 ? 0.2 : 0.4, 0.08));
    });
    expect(p.heard.steady).toBe(false);
    expect(p.heard.confidence).toBeLessThan(0.55);
    // The beats go along with it all the same.
    expect(middle(lateness(p).map(Math.abs))).toBeLessThan(15);
  });

  it('is not made up where there is nothing to hear', () => {
    for (const seconds of [0, 0.05, 1, 12]) {
      const f = extractFeatures(new Float32Array(Math.round(seconds * RATE)), RATE);
      const heard = trackBeats(f);
      expect(heard.steady).toBe(false);
      expect(heard.confidence).toBe(0);
      expect(trackBeats(f, 1, 128).confidence).toBe(0);
      // A number that is no tempo is not taken at its word.
      for (const absurd of [1e-9, -3, 5000, NaN]) expect(trackBeats(f, 1, absurd).bpm).toBe(120);
      expect(heard.bpm).toBeGreaterThan(0);
      expect(heard.beats.every((b, i) => b >= 0 && (i === 0 || b > heard.beats[i - 1]))).toBe(true);
    }
  });

  it('listens to a published tempo only where the music leaves a doubt', () => {
    const p = piece(60, at(120), (put) => {
      for (const b of each(60, 1)) {
        put(b, kick());
        put(b + 0.5, hat());
        if (b % 2) put(b, clap());
      }
    });
    for (const wrong of [90, 126, 160]) expect(trackBeats(p.f, 1, wrong).bpm).toBeCloseTo(120, 1);
    expect(trackBeats(p.f, 1, 120.02).confidence).toBeGreaterThanOrEqual(p.heard.confidence);
  });
});
