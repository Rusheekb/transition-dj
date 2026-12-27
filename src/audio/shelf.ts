import { smallDevice } from '../lib/device';
import type { MusicalKey } from '../lib/camelot';
import { analyzeFeatures } from '../lib/dsp/analyze';
import { countedAt, moveBars } from '../lib/dsp/bars';
import type { TrackPayload } from '../lib/library';
import { phraseOffset, type PairSide } from '../lib/pair';
import { Unreadable, fetchPreview } from '../lib/sources/apple';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis, WaveformData } from '../lib/types';
import { LIBRARY_WORKER, analysisClient } from './analysisClient';
import { AudioCache } from './audioCache';
import { bufferFromMono, decodeBytes, decodeFile, monoMix } from './engine';

/** Where a song's sound comes from. */
export type AudioRef =
  /** A short clip from a service: held in memory while the page is open, never saved. */
  | { kind: 'preview'; url: string }
  /** A file in the saved library. */
  | { kind: 'file'; id: string }
  /** Half a minute of one of the built-in demo tracks. */
  | { kind: 'demo'; id: string };

export const refKey = (ref: AudioRef): string => `${ref.kind}:${ref.kind === 'preview' ? ref.url : ref.id}`;

/** A song measured and ready to plan with. */
export interface ReadySong {
  side: PairSide;
  features: FrameFeatures;
  waveform: WaveformData;
  /** Decibels to add so that songs play at about the same loudness. */
  gain: number;
  /** Set once a person has moved the bar lines: where they were, and how many beats later they are now. */
  moved?: { from: TrackAnalysis; by: number };
}

/** Part of a song's sound. */
export interface SoundPart {
  buffer: AudioBuffer;
  /** Where in the song it begins, in seconds. */
  from: number;
}

export interface ShelfDeps {
  /** A saved library file with its analysis, which an older version of this page may have made. Null when it is gone. */
  openFile: (id: string) => Promise<{ audio: Blob; payload: TrackPayload; options: AnalysisOptions; outdated: boolean } | null>;
  /** To save a file that has been measured again. Returns what to go by. */
  remeasured: (id: string, payload: TrackPayload) => AnalysisOptions;
}

const DEMO_RATE = 44100;
/** A file from this length on is taken for a whole song. */
const WHOLE_SECONDS = 60;
/** Loudness everything is brought to, in dBFS measured over the loud parts. */
const TARGET_DB = -13;
/** Clips being downloaded or decoded at the same time. */
const AT_ONCE = 4;
const MB = 1024 * 1024;

/**
 * How much to turn a song up or down. The limiter can take a few decibels of
 * overshoot; past that a quiet recording has to stay a little quiet.
 */
export function trimFor(loudnessDb: number, peak = 1): number {
  const room = -20 * Math.log10(Math.max(peak, 0.01)) + 4;
  return Math.min(room, 15, Math.max(-14, TARGET_DB - loudnessDb));
}

function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] < 0 ? -samples[i] : samples[i];
    if (v > peak) peak = v;
  }
  return peak;
}

/** Of either channel, because the mix of both can hide what one of them does. */
const peakIn = (buffer: AudioBuffer): number => Math.max(...Array.from({ length: buffer.numberOfChannels }, (_, c) => peakOf(buffer.getChannelData(c))));

/** The level of the loud half, in dBFS: what measuring a song finds as well, without the rest of it. */
function loudnessOf(samples: Float32Array, sampleRate: number): number {
  const size = Math.max(1, Math.round(sampleRate * 0.046));
  const power: number[] = [];
  for (let from = 0; from + size <= samples.length; from += size) {
    let sum = 0;
    for (let i = from; i < from + size; i++) sum += samples[i] * samples[i];
    power.push(sum / size);
  }
  const loud = power.sort((a, b) => a - b).slice(power.length >> 1);
  return 10 * Math.log10(loud.reduce((sum, v) => sum + v, 0) / Math.max(1, loud.length) + 1e-12);
}

/** Every song in use: its measurements, and its sound when wanted. */
export class Shelf {
  private measured = new Map<string, Promise<ReadySong>>();
  /**
   * About ten clips on a phone and thirty on a computer. Clips may be streamed
   * but not kept, so one that is dropped from here is simply fetched again.
   */
  private decoded = new AudioCache((smallDevice ? 110 : 320) * MB);
  private clips = new Turns(AT_ONCE);
  /** A whole song takes about 100 MB while it is being decoded, so these go one at a time where memory is short. */
  private files = new Turns(smallDevice ? 1 : 2);

  constructor(private deps: ShelfDeps) {}

  /** Measure a song: tempo, key, bars and energy. The result is kept. */
  measure(ref: AudioRef, bpmHint?: number): Promise<ReadySong> {
    const key = refKey(ref);
    let known = this.measured.get(key);
    if (!known) {
      known = this.measureNow(ref, bpmHint);
      this.measured.set(key, known);
      known.catch(() => this.measured.delete(key));
    }
    return known;
  }

  /** The sound itself, decoded. */
  sound(ref: AudioRef): Promise<AudioBuffer> {
    return this.decoded.get(refKey(ref), () => this.decode(ref));
  }

  /**
   * The sound from one moment of a song to another. A clip comes whole; of a
   * file only that part is kept, because three whole songs are more than a phone
   * has to spare.
   */
  async part(ref: AudioRef, from: number, to: number): Promise<SoundPart> {
    if (ref.kind !== 'file') return { buffer: await this.sound(ref), from: 0 };
    const start = Math.max(0, Math.floor(from * 10) / 10);
    const end = Math.ceil(to * 10) / 10;
    const buffer = await this.decoded.get(`${refKey(ref)}@${start}-${end}`, async () => cut(await this.decode(ref), start, end));
    return { buffer, from: start };
  }

  /** A clip that belongs to no song yet, and how much to turn it up or down to compare it with the others. */
  async recording(url: string): Promise<{ buffer: AudioBuffer; gain: number }> {
    const buffer = await this.sound({ kind: 'preview', url });
    return { buffer, gain: trimFor(loudnessOf(monoMix(buffer), buffer.sampleRate), peakIn(buffer)) };
  }

  /** Forget a song, for example when its preview address has stopped working. */
  drop(ref: AudioRef): void {
    const key = refKey(ref);
    this.measured.delete(key);
    this.decoded.drop(key);
  }

  private async measureNow(ref: AudioRef, bpmHint?: number): Promise<ReadySong> {
    if (ref.kind === 'file') {
      const file = await this.deps.openFile(ref.id);
      if (!file) throw new Error('That file is no longer in your library.');
      const { payload, options } = file.outdated ? await this.measureAgain(ref.id, file.audio) : file;
      const { features, waveform } = payload;
      const analysis = analyzeFeatures(features, options);
      // Too short to have an ending of its own, so it is mixed from wherever it goes, like a clip.
      const clip = features.duration < WHOLE_SECONDS;
      return { side: { analysis, phrase: clip ? phraseOffset(features, analysis) : 0, clip }, features, waveform, gain: trimFor(features.loudnessDb) };
    }
    if (ref.kind === 'demo') {
      const { audio, features, waveform, analysis, phrase } = await analysisClient.demoClip(ref.id, DEMO_RATE);
      if (!audio) throw new Error('The demo track could not be built.');
      void this.decoded.get(refKey(ref), async () => bufferFromMono(audio, DEMO_RATE));
      return { side: { analysis, phrase, clip: true }, features, waveform, gain: trimFor(features.loudnessDb, peakOf(audio)) };
    }
    const buffer = await this.sound(ref);
    const { features, waveform, analysis, phrase } = await analysisClient.clip(monoMix(buffer), buffer.sampleRate, bpmHint);
    return { side: { analysis, phrase, clip: true }, features, waveform, gain: trimFor(features.loudnessDb, peakIn(buffer)) };
  }

  /** An older version of this page has heard less in this file. */
  private async measureAgain(id: string, audio: Blob): Promise<{ payload: TrackPayload; options: AnalysisOptions }> {
    const { features, waveform } = await this.files.take(async () => {
      const whole = await decodeFile(audio);
      return analysisClient.file(LIBRARY_WORKER, monoMix(whole), whole.sampleRate);
    });
    const payload = { features, waveform };
    return { payload, options: this.deps.remeasured(id, payload) };
  }

  private async decode(ref: AudioRef): Promise<AudioBuffer> {
    if (ref.kind === 'demo') {
      const { audio } = await analysisClient.demoClip(ref.id, DEMO_RATE);
      if (!audio) throw new Error('The demo track could not be built.');
      return bufferFromMono(audio, DEMO_RATE);
    }
    if (ref.kind === 'file') {
      return this.files.take(async () => {
        const file = await this.deps.openFile(ref.id);
        if (!file) throw new Error('That file is no longer in your library.');
        return decodeFile(file.audio);
      });
    }
    return this.clips.take(async () => {
      const clip = await fetchPreview(ref.url);
      return decodeBytes(clip.buffer).catch((refused: unknown) => {
        throw new Unreadable('That is no sound this browser can play', refused);
      });
    });
  }
}

/** Lets so many jobs run at a time; the others wait in line. */
class Turns {
  private free: number;
  private line: (() => void)[] = [];

  constructor(atOnce: number) {
    this.free = atOnce;
  }

  async take<T>(work: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((go) => this.line.push(go));
    try {
      return await work();
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.free++;
    }
  }
}

function cut(whole: AudioBuffer, from: number, to: number): AudioBuffer {
  const start = Math.min(whole.length - 1, Math.round(from * whole.sampleRate));
  const end = Math.max(start + 1, Math.min(whole.length, Math.round(to * whole.sampleRate)));
  const out = new AudioBuffer({ length: end - start, numberOfChannels: whole.numberOfChannels, sampleRate: whole.sampleRate });
  for (let c = 0; c < whole.numberOfChannels; c++) out.copyToChannel(whole.getChannelData(c).subarray(start, end), c);
  return out;
}

/** The same song with its bars drawn differently. */
const withBars = (song: ReadySong, analysis: TrackAnalysis): ReadySong => ({
  ...song,
  side: { ...song.side, analysis, phrase: song.side.clip ? phraseOffset(song.features, analysis) : 0 },
});

type Multiplier = 0.5 | 1 | 2;

/** Null when the song would be counted at a quarter, or four times as fast. */
const combined = (song: ReadySong, multiplier: Multiplier): Multiplier | null =>
  ([0.5, 1, 2] as const).find((m) => m === song.side.analysis.options.tempoMultiplier * multiplier) ?? null;

/** Count a song at half or double time, for a partner whose tempo is an octave away. Its bar lines stay where they are in the music. */
export function recount(song: ReadySong, multiplier: Multiplier): ReadySong {
  const tempoMultiplier = combined(song, multiplier);
  if (multiplier === 1 || tempoMultiplier === null) return song;
  const { features, moved, side } = song;
  // From where they were before they were moved by hand: then every move by hand is one here too.
  const from = moved?.from ?? side.analysis;
  const counted = { ...countedAt(features, from, multiplier), options: { ...from.options, tempoMultiplier } };
  return withBars(song, moved ? moveBars(features, counted, moved.by * multiplier) : counted);
}

export interface Correction {
  /** Count it at half or double speed. */
  count?: 0.5 | 2;
  /**
   * Move the bar lines later by this many beats, parts of a beat included. From
   * four on they are where they were, but where two bars are counted as one, it
   * begins with the other of them.
   */
  shift?: number;
  key?: MusicalKey;
}

/** A song with what a person knows better put right. The song handed in is left as it was. */
export function correct(song: ReadySong, { count, shift = 0, key }: Correction): ReadySong {
  let out = song;
  const { analysis } = song.side;
  if (key && (key.pc !== analysis.key.pc || key.mode !== analysis.key.mode)) {
    out = { ...out, side: { ...out.side, analysis: { ...analysis, key: { ...key, confidence: 1, alternative: { pc: analysis.key.pc, mode: analysis.key.mode } } } } };
  }
  const tempoMultiplier = count && combined(song, count);
  if (tempoMultiplier) {
    // Whoever says that the speed is wrong does not vouch for the bars, so they are looked for again. The key stays what it was decided to be.
    out = withBars(out, { ...analyzeFeatures(song.features, { ...analysis.options, tempoMultiplier }), key: out.side.analysis.key, tempoConfidence: 1 });
  }
  if (shift) {
    // By ear, so the beat is certain now.
    const from = { ...out.side.analysis, tempoConfidence: 1 };
    out = { ...withBars(out, moveBars(song.features, from, shift)), moved: { from, by: shift } };
  }
  return out;
}
