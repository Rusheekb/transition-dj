import { describe, expect, it } from 'vitest';
import { extractFeatures } from '../src/lib/dsp/features';
import { estimateKey } from '../src/lib/dsp/key';
import { findDownbeat } from '../src/lib/dsp/structure';
import type { FrameFeatures } from '../src/lib/types';

const RATE = 22050;
/** Two beats a second: 120 a minute. */
const BEAT = 0.5;

interface Song {
  /** One chord per bar, as pitch classes. They start over when they are through. */
  chords: number[][];
  /** What the bass plays in each bar, on every beat. */
  bass?: number[];
  chordLevel?: number;
  bassLevel?: number;
  /** How far the instruments are above concert pitch, in semitones. */
  tuning?: number;
  kick?: number;
  clap?: number;
  /** A melody that takes some note of the scale of C on every beat. */
  melody?: number;
  /** Which beat of the bar comes first. */
  startsOn?: number;
  seed?: number;
}

const major = (root: number) => [root, root + 4, root + 7];
const minor = (root: number) => [root, root + 3, root + 7];

/** Numbers from 0 to 1 that look random and are the same every time. */
function dice(seed: number): () => number {
  let state = seed * 7919 + 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** Play a song from scratch, so that its key and its bars are known for certain. */
function play(song: Song, seconds: number): Float32Array {
  const { chords, bass, chordLevel = 0.1, bassLevel = 0.1, tuning = 0, kick = 0, clap = 0, melody = 0, startsOn = 0, seed = 1 } = song;
  const x = new Float32Array(seconds * RATE);
  const random = dice(seed);
  /** One note with its overtones. The higher `fall`, the duller it sounds. */
  const note = (at: number, length: number, midi: number, level: number, fall: number) => {
    const from = Math.round(at * RATE);
    const count = Math.min(x.length, Math.round((at + length) * RATE)) - from;
    const turn = (2 * Math.PI * 440 * 2 ** ((midi - 69 + tuning) / 12)) / RATE;
    for (let part = 1; part <= 5; part++)
      for (let i = 0; i < count; i++)
        x[from + i] += (level / part ** fall) * Math.min(1, i / 200, (count - i) / 400) * Math.sin(turn * part * i);
  };

  for (let beat = 0; beat * BEAT < seconds; beat++) {
    const at = beat * BEAT;
    const place = (beat + startsOn) % 4;
    const bar = Math.floor((beat + startsOn) / 4);
    // A chord sounds from the one to the end of its bar.
    if (place === 0 || beat === 0)
      for (const pc of chords[bar % chords.length]) note(at, (4 - place) * BEAT, 60 + (pc % 12), chordLevel, 1.2);
    if (bass) note(at, 0.9 * BEAT, 36 + (bass[bar % bass.length] % 12), bassLevel, 2);
    if (melody) note(at, 0.9 * BEAT, 72 + [0, 2, 4, 5, 7, 9, 11][Math.floor(random() * 7)], melody, 1.2);
    const from = Math.round(at * RATE);
    let phase = 0;
    for (let i = 0; i < 0.45 * RATE && from + i < x.length; i++) {
      const t = i / RATE;
      // The kick falls to 65 Hz and rings there. That is a C.
      phase += (2 * Math.PI * (65.4 + 110 * Math.exp(-t / 0.03))) / RATE;
      x[from + i] += kick * Math.exp(-t / 0.18) * Math.sin(phase);
      if (place % 2) x[from + i] += clap * Math.exp(-t / 0.06) * (2 * random() - 1);
    }
  }
  return x;
}

/** In how many of the twelve keys the song is heard right. */
function heardRight(mode: 'major' | 'minor', song: (tonic: number) => Song): number {
  let right = 0;
  for (let tonic = 0; tonic < 12; tonic++) {
    const key = estimateKey(extractFeatures(play(song(tonic), 8), RATE));
    if (key.pc === tonic && key.mode === mode) right++;
  }
  return right;
}

/** Features that say nothing but how strong the twelve notes are, from C up. */
const onlyNotes = (notes: number[]) => ({ chroma: Float32Array.from(notes), chromaHop: 0.1 }) as FrameFeatures;

describe('the key', () => {
  /** One, four, five, one. The bass keeps to the fifth of each chord, much louder than the chords. */
  const bassOnTheFifth = (chord: typeof major, tuning = 0) => (tonic: number) => ({
    chords: [chord(tonic), chord(tonic + 5), chord(tonic + 7), chord(tonic)],
    bass: [tonic + 7, tonic, tonic + 2, tonic + 7],
    chordLevel: 0.05,
    bassLevel: 0.3,
    tuning,
  });

  it('is not simply the note that a loud bass plays most', () => {
    expect(heardRight('major', bassOnTheFifth(major))).toBe(12);
    expect(heardRight('minor', bassOnTheFifth(minor))).toBe(12);
  });

  it('is found in a song tuned a third of a semitone too high or too low', () => {
    expect(heardRight('major', bassOnTheFifth(major, 1 / 3))).toBe(12);
    expect(heardRight('minor', bassOnTheFifth(minor, -1 / 3))).toBe(12);
  });

  it('is found from one quiet chord under loud drums', () => {
    const drums = { chordLevel: 0.006, kick: 0.8, clap: 0.5 };
    expect(heardRight('minor', (tonic) => ({ chords: [minor(tonic)], ...drums }))).toBe(12);
    expect(heardRight('minor', (tonic) => ({ chords: [minor(tonic)], ...drums, tuning: 1 / 3 }))).toBe(12);
  });

  it('comes from which notes there are, not from the loudest one, in features saved earlier as well', () => {
    //                                  C    C#   D    D#   E    F    F#  G   G#   A    A#   B
    const key = estimateKey(onlyNotes([1, 0.05, 0.5, 0.05, 0.8, 0.5, 0.05, 4, 0.05, 0.5, 0.05, 0.6]));
    expect(key).toMatchObject({ pc: 0, mode: 'major' });
  });

  it('is not known for noise, in which no note stands out', () => {
    for (let seed = 1; seed <= 6; seed++) {
      const roll = dice(seed);
      let slow = 0;
      const rain = Float32Array.from({ length: 12 * RATE }, () => (slow = 0.96 * slow + 0.1 * (roll() - 0.5)) + 0.1 * (roll() - 0.5));
      expect(estimateKey(extractFeatures(rain, RATE)).confidence).toBeLessThan(0.55);
    }
  });

  it('says how likely it is to be right', () => {
    // C major and nothing else; as much C major as A minor; every note alike.
    const clear = estimateKey(onlyNotes([1, 0.05, 0.5, 0.05, 0.8, 0.5, 0.05, 0.9, 0.05, 0.5, 0.05, 0.4]));
    const between = estimateKey(onlyNotes([1, 0.05, 0.5, 0.05, 1, 0.3, 0.05, 0.7, 0.05, 1, 0.05, 0.4]));
    const none = estimateKey(onlyNotes(new Array(12).fill(1)));
    expect(clear.confidence).toBeGreaterThan(0.75);
    expect(between.confidence).toBeGreaterThan(0.35);
    expect(between.confidence).toBeLessThan(0.65);
    expect(new Set([between, between.alternative].map((k) => `${k.pc} ${k.mode}`))).toEqual(new Set(['0 major', '9 minor']));
    expect(none.confidence).toBeLessThan(0.1);
  });
});

describe('the bar line', () => {
  const beats = Float32Array.from({ length: 33 }, (_, i) => i * BEAT);
  const listen = (song: Song) => findDownbeat(extractFeatures(play(song, 16.5), RATE), beats);

  it('has the clap on two and four where no chord changes, whatever the melody does', () => {
    let right = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const { phase } = listen({ chords: [[0, 7]], chordLevel: 0.03, melody: 0.1, kick: 0.5, clap: 0.2, startsOn: seed % 4, seed });
      if ((phase + seed) % 2 === 0) right++;
    }
    expect(right).toBe(8);
  });

  it('is where the chords change', () => {
    const chords = [major(0), minor(9), major(5), major(7)];
    for (let startsOn = 0; startsOn < 4; startsOn++) {
      const { phase, confidence } = listen({ chords, bass: [0, 9, 5, 7], kick: 0.5, clap: 0.2, melody: 0.05, startsOn });
      expect((phase + startsOn) % 4).toBe(0);
      expect(confidence).toBeGreaterThan(0.6);
    }
  });
});
