import type { MusicalKey } from './camelot';

/**
 * A small drum-machine-and-synth renderer for the built-in demo tracks.
 *
 * The demos exist so the app has something to analyse and mix the moment it
 * opens, with no uploads and no licensed audio. Because their tempo, key and
 * arrangement are known exactly, they also serve as ground truth for the tests.
 */

export interface Layers {
  kick?: number;
  hat?: number;
  clap?: number;
  perc?: number;
  bass?: number;
  pad?: number;
  lead?: number;
  /** Bars of noise riser at the end of the section. */
  riser?: number;
}

export interface DemoSection {
  name: 'intro' | 'build' | 'peak' | 'break' | 'outro';
  bars: number;
  layers: Layers;
}

export type DemoStyle = 'house' | 'techno' | 'disco' | 'boombap';

export interface DemoSpec {
  id: string;
  title: string;
  blurb: string;
  bpm: number;
  key: MusicalKey;
  style: DemoStyle;
  seed: number;
  /** Scale degrees (0-based) of the chord roots, one chord per bar, looping. */
  progression: number[];
  layout: DemoSection[];
}

const DRUMS_ONLY: Layers = { kick: 1, hat: 0.7 };

function clubLayout(introBars: 16 | 32, withSecondBreak: boolean): DemoSection[] {
  const intro: DemoSection[] =
    introBars === 32
      ? [
          { name: 'intro', bars: 16, layers: DRUMS_ONLY },
          { name: 'intro', bars: 16, layers: { kick: 1, hat: 1, clap: 0.8, perc: 0.7, bass: 0.35 } },
        ]
      : [
          { name: 'intro', bars: 8, layers: DRUMS_ONLY },
          { name: 'intro', bars: 8, layers: { kick: 1, hat: 1, clap: 0.8, perc: 0.6 } },
        ];
  const middle: DemoSection[] = [
    { name: 'build', bars: 16, layers: { kick: 1, hat: 1, clap: 1, perc: 0.6, bass: 0.9, pad: 0.45 } },
    { name: 'break', bars: 8, layers: { hat: 0.3, pad: 0.9, lead: 0.5, riser: 2 } },
    { name: 'peak', bars: 16, layers: { kick: 1, hat: 1, clap: 1, perc: 0.8, bass: 1, pad: 0.7, lead: 1 } },
  ];
  const second: DemoSection[] = withSecondBreak
    ? [
        { name: 'break', bars: 8, layers: { pad: 1, lead: 0.6, riser: 4 } },
        { name: 'peak', bars: 16, layers: { kick: 1, hat: 1, clap: 1, perc: 1, bass: 1, pad: 0.8, lead: 1 } },
      ]
    : [];
  const outro: DemoSection[] = [
    { name: 'outro', bars: 8, layers: { kick: 1, hat: 1, clap: 0.8, perc: 0.5, bass: 0.8 } },
    { name: 'outro', bars: 8, layers: DRUMS_ONLY },
  ];
  return [...intro, ...middle, ...second, ...outro];
}

export const DEMO_TRACKS: DemoSpec[] = [
  {
    id: 'glasshouse',
    title: 'Glasshouse',
    blurb: 'House, 16-bar drum intro and outro',
    bpm: 124,
    key: { pc: 9, mode: 'minor' },
    style: 'house',
    seed: 11,
    progression: [0, 5, 3, 4],
    layout: clubLayout(16, true),
  },
  {
    id: 'northern-line',
    title: 'Northern Line',
    blurb: 'Melodic techno, long 32-bar intro',
    bpm: 126,
    key: { pc: 4, mode: 'minor' },
    style: 'techno',
    seed: 23,
    progression: [0, 0, 5, 6],
    layout: clubLayout(32, false),
  },
  {
    id: 'paper-suns',
    title: 'Paper Suns',
    blurb: 'Disco house in a major key',
    bpm: 122,
    key: { pc: 0, mode: 'major' },
    style: 'disco',
    seed: 37,
    progression: [0, 4, 5, 3],
    layout: clubLayout(16, true),
  },
  {
    id: 'redshift',
    title: 'Redshift',
    blurb: 'Fast techno, clashing key',
    bpm: 132,
    key: { pc: 6, mode: 'minor' },
    style: 'techno',
    seed: 41,
    progression: [0, 0, 3, 5],
    layout: clubLayout(16, true),
  },
  {
    id: 'slow-lantern',
    title: 'Slow Lantern',
    blurb: 'Boom-bap at 92 BPM, short intro',
    bpm: 92,
    key: { pc: 2, mode: 'minor' },
    style: 'boombap',
    seed: 53,
    progression: [0, 3, 5, 4],
    layout: [
      { name: 'intro', bars: 4, layers: { hat: 0.8, pad: 0.5 } },
      { name: 'build', bars: 8, layers: { kick: 1, hat: 1, clap: 1, bass: 0.9, pad: 0.4 } },
      { name: 'peak', bars: 16, layers: { kick: 1, hat: 1, clap: 1, perc: 0.7, bass: 1, pad: 0.7, lead: 0.9 } },
      { name: 'break', bars: 4, layers: { hat: 0.4, pad: 0.9, lead: 0.5 } },
      { name: 'peak', bars: 16, layers: { kick: 1, hat: 1, clap: 1, perc: 0.8, bass: 1, pad: 0.8, lead: 1 } },
      { name: 'outro', bars: 8, layers: { kick: 1, hat: 0.9, clap: 0.9, bass: 0.6 } },
    ],
  },
];

/**
 * Half a minute from the busiest part of a demo, the way a preview clip is cut
 * from a song. It is made in a fraction of the time the whole track takes.
 */
export function demoClip(spec: DemoSpec): DemoSpec {
  const bars = Math.max(8, Math.round((30 * spec.bpm) / 240 / 4) * 4);
  const layers = (name: DemoSection['name']) => spec.layout.find((s) => s.name === name)!.layers;
  return {
    ...spec,
    layout: [
      { name: 'build', bars: 4, layers: layers('build') },
      { name: 'peak', bars: bars - 4, layers: layers('peak') },
    ],
  };
}

export function demoBars(spec: DemoSpec): number {
  return spec.layout.reduce((n, s) => n + s.bars, 0);
}

/** Silence before the first downbeat, so the grid is not trivially anchored at zero. */
export const DEMO_LEAD_IN = 0.12;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];

function midiToHz(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export function renderDemoTrack(spec: DemoSpec, sampleRate = 44100): Float32Array {
  const sr = sampleRate;
  const beat = 60 / spec.bpm;
  const step = beat / 4;
  const bar = beat * 4;
  const bars = demoBars(spec);
  const n = Math.ceil((DEMO_LEAD_IN + bars * bar + 1.2) * sr);
  const drums = new Float32Array(n);
  const music = new Float32Array(n);
  const fx = new Float32Array(n);
  const rand = mulberry32(spec.seed);
  const scale = spec.key.mode === 'minor' ? MINOR_SCALE : MAJOR_SCALE;
  const swing = spec.style === 'boombap' ? 0.3 : spec.style === 'disco' ? 0.1 : 0;

  /** MIDI note for a scale degree (may exceed 6) above the tonic in the given octave. */
  const note = (degree: number, octave: number): number => {
    const d = ((degree % 7) + 7) % 7;
    const up = Math.floor(degree / 7);
    return 12 * (octave + 1 + up) + spec.key.pc + scale[d];
  };

  // ── Voices ────────────────────────────────────────────────────────────────
  const kick = (t: number, vel: number) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(0.32 * sr));
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const s = i / sr;
      const freq = 46 + 130 * Math.exp(-s / 0.028);
      phase += (2 * Math.PI * freq) / sr;
      const amp = Math.exp(-s / 0.11) * Math.min(1, i / 8);
      drums[start + i] += vel * 0.95 * Math.sin(phase) * amp;
    }
  };
  const noiseHit = (t: number, vel: number, decay: number, highpass: boolean, into: Float32Array) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(decay * 6 * sr));
    let prev = 0;
    let prev2 = 0;
    let lp = 0;
    let slow = 0;
    const cHi = 1 - Math.exp((-2 * Math.PI * 3200) / sr);
    const cLo = 1 - Math.exp((-2 * Math.PI * 320) / sr);
    for (let i = 0; i < len; i++) {
      const white = rand() * 2 - 1;
      let v: number;
      if (highpass) {
        // Differencing twice leaves only the top of the spectrum: hi-hats.
        const d1 = white - prev;
        v = (d1 - prev2) * 0.5;
        prev2 = d1;
        prev = white;
      } else {
        // Band-limited noise, roughly 300 Hz–3 kHz: claps and snares.
        lp += cHi * (white - lp);
        slow += cLo * (lp - slow);
        v = (lp - slow) * 1.6;
      }
      into[start + i] += vel * v * Math.exp(-i / sr / decay);
    }
  };
  const hat = (t: number, vel: number, open: boolean) => noiseHit(t, vel * 0.22, open ? 0.07 : 0.018, true, drums);
  const clap = (t: number, vel: number) => {
    noiseHit(t, vel * 0.5, 0.008, false, drums);
    noiseHit(t + 0.011, vel * 0.5, 0.008, false, drums);
    noiseHit(t + 0.022, vel * 0.6, 0.06, false, drums);
  };
  const snare = (t: number, vel: number) => {
    noiseHit(t, vel * 0.7, 0.07, false, drums);
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(0.12 * sr));
    for (let i = 0; i < len; i++) {
      const s = i / sr;
      drums[start + i] += vel * 0.35 * Math.sin(2 * Math.PI * (185 + 60 * Math.exp(-s / 0.02)) * s) * Math.exp(-s / 0.05);
    }
  };
  const perc = (t: number, vel: number, pitch: number) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(0.09 * sr));
    for (let i = 0; i < len; i++) {
      const s = i / sr;
      drums[start + i] += vel * 0.16 * Math.sin(2 * Math.PI * pitch * s) * Math.exp(-s / 0.025);
    }
  };
  /** Saw through two one-pole low-passes. */
  const saw = (t: number, dur: number, freq: number, vel: number, cutoff: number, attack: number, release: number, into: Float32Array, detune = 0) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round((dur + release) * sr));
    const coef = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
    const inc1 = freq / sr;
    const inc2 = (freq * (1 + detune)) / sr;
    let p1 = rand();
    let p2 = rand();
    let a = 0;
    let b = 0;
    for (let i = 0; i < len; i++) {
      const s = i / sr;
      p1 += inc1;
      if (p1 >= 1) p1 -= 1;
      p2 += inc2;
      if (p2 >= 1) p2 -= 1;
      const raw = detune ? p1 + p2 - 1 : 2 * p1 - 1;
      a += coef * (raw - a);
      b += coef * (a - b);
      let env = s < attack ? s / attack : 1;
      if (s > dur) env *= Math.max(0, 1 - (s - dur) / release);
      into[start + i] += vel * b * env;
    }
  };
  const pluck = (t: number, freq: number, vel: number) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(0.4 * sr));
    const inc = freq / sr;
    let p = 0;
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const s = i / sr;
      p += inc;
      if (p >= 1) p -= 1;
      const square = p < 0.5 ? 1 : -1;
      const tri = 4 * Math.abs(p - 0.5) - 1;
      const coef = 0.06 + 0.5 * Math.exp(-s / 0.05);
      lp += coef * (0.5 * square + 0.5 * tri - lp);
      const v = vel * 0.17 * lp * Math.exp(-s / 0.11) * Math.min(1, i / 30);
      music[start + i] += v;
      fx[start + i] += v * 0.5;
    }
  };
  const riser = (t: number, dur: number) => {
    const start = Math.round(t * sr);
    const len = Math.min(n - start, Math.round(dur * sr));
    let lp = 0;
    let hp = 0;
    for (let i = 0; i < len; i++) {
      const x = i / len;
      const white = rand() * 2 - 1;
      const coef = 0.02 + 0.5 * x * x;
      lp += coef * (white - lp);
      hp += 0.02 * (lp - hp);
      music[start + i] += 0.22 * x * x * (lp - hp);
    }
  };

  // ── Patterns ──────────────────────────────────────────────────────────────
  const fourFloor = spec.style !== 'boombap';
  const kickSteps = fourFloor ? [0, 4, 8, 12] : [0, 7, 10];
  const snareSteps = [4, 12];
  const bassSteps =
    spec.style === 'house' ? [2, 6, 10, 14] : spec.style === 'techno' ? [2, 3, 6, 7, 10, 11, 14, 15] : spec.style === 'disco' ? [0, 2, 6, 8, 10, 14] : [0, 7, 10, 11];
  // A fixed arpeggio shape per track: chord-tone index and octave for each of the 16 steps.
  const arp: (number | null)[] = [];
  for (let s = 0; s < 16; s++) {
    const density = spec.style === 'boombap' ? 0.4 : 0.62;
    arp.push(rand() < density || s === 0 ? Math.floor(rand() * 5) : null);
  }
  const percPattern: number[] = [];
  for (let s = 0; s < 16; s++) if (s % 4 !== 0 && rand() < 0.3) percPattern.push(s);

  const kickTimes: number[] = [];
  let barIndex = 0;
  for (const section of spec.layout) {
    const L = section.layers;
    for (let b = 0; b < section.bars; b++, barIndex++) {
      const t0 = DEMO_LEAD_IN + barIndex * bar;
      const degree = spec.progression[barIndex % spec.progression.length];
      const lastBar = b === section.bars - 1;
      const stepTime = (s: number) => t0 + s * step + (s % 2 === 1 ? swing * step : 0);

      if (L.kick) {
        for (const s of kickSteps) {
          kick(stepTime(s), L.kick);
          kickTimes.push(stepTime(s));
        }
        // A little push into the next phrase.
        if (lastBar && fourFloor && L.clap) {
          kick(stepTime(14), 0.7);
          kickTimes.push(stepTime(14));
        }
      }
      if (L.hat) {
        for (let s = 0; s < 16; s++) {
          if (fourFloor) {
            if (s % 4 === 2) hat(stepTime(s), L.hat, spec.style !== 'techno');
            else if (spec.style === 'techno' || L.hat >= 1) hat(stepTime(s), L.hat * (s % 2 ? 0.35 : 0.5), false);
          } else if (s % 2 === 0) {
            hat(stepTime(s), L.hat * (s % 4 === 0 ? 0.9 : 0.6), false);
          } else if (s === 15 || s === 7) {
            hat(stepTime(s), L.hat * 0.4, false);
          }
        }
      }
      if (L.clap) {
        for (const s of snareSteps) (fourFloor ? clap : snare)(stepTime(s), L.clap);
      }
      if (L.perc) {
        for (const s of percPattern) perc(stepTime(s), L.perc, 420 + 180 * (s % 3));
      }
      if (L.bass) {
        const root = midiToHz(note(degree, 1));
        const cutoff = 140 + 520 * L.bass;
        for (const s of bassSteps) {
          const len = spec.style === 'techno' ? step * 0.8 : step * 1.6;
          saw(stepTime(s), len, root, 0.42 * L.bass, cutoff, 0.004, 0.03, music);
        }
      }
      if (L.pad) {
        for (const d of [0, 2, 4]) {
          saw(t0, bar * 0.97, midiToHz(note(degree + d, 3)), 0.075 * L.pad, 900 + 900 * L.pad, 0.12, 0.25, music, 0.006);
        }
      }
      if (L.lead) {
        for (let s = 0; s < 16; s++) {
          const tone = arp[s];
          if (tone === null) continue;
          const chordTone = [0, 2, 4, 7, 9][tone];
          pluck(stepTime(s), midiToHz(note(degree + chordTone, 4)), L.lead);
        }
      }
      if (L.riser && b === section.bars - L.riser) riser(t0, bar * L.riser);
    }
  }

  // Dotted-eighth feedback echo on the lead.
  const delay = Math.round(beat * 0.75 * sr);
  for (let i = 0; i + delay < n; i++) fx[i + delay] += fx[i] * 0.42;

  // Side-chain: duck everything melodic under each kick.
  const duck = new Float32Array(n).fill(1);
  const duckLen = Math.round(0.22 * sr);
  for (const t of kickTimes) {
    const start = Math.round(t * sr);
    for (let i = 0; i < duckLen && start + i < n; i++) {
      const g = 1 - 0.55 * Math.exp(-i / sr / 0.07);
      if (g < duck[start + i]) duck[start + i] = g;
    }
  }

  const out = new Float32Array(n);
  let peak = 1e-9;
  for (let i = 0; i < n; i++) {
    const v = Math.tanh(1.4 * (drums[i] + (music[i] + fx[i] * 0.6) * duck[i]));
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  const norm = 0.92 / peak;
  for (let i = 0; i < n; i++) out[i] *= norm;
  return out;
}
