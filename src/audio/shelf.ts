import type { MusicalKey } from '../lib/camelot';
import { analyzeFeatures } from '../lib/dsp/analyze';
import type { TrackPayload } from '../lib/library';
import { phraseOffset, type PairSide } from '../lib/pair';
import { fetchPreview } from '../lib/sources/apple';
import type { AnalysisOptions, FrameFeatures, TrackAnalysis, WaveformData } from '../lib/types';
import { analysisClient } from './analysisClient';
import { AudioCache } from './audioCache';
import { bufferFromMono, decodeFile, monoMix } from './engine';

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
}

export interface ShelfDeps {
  /** A saved library file with its analysis. Null when it is gone. */
  openFile: (id: string) => Promise<{ audio: Blob; payload: TrackPayload; options: AnalysisOptions } | null>;
}

const DEMO_RATE = 44100;
/** Loudness everything is brought to, in dBFS measured over the loud parts. */
const TARGET_DB = -13;
/** Songs being downloaded or decoded at the same time. */
const AT_ONCE = 4;
const MB = 1024 * 1024;
/** Phones have less to spare, and a tab that uses too much is closed without warning. */
const smallDevice = ((globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory ?? 8) <= 4 || !!globalThis.matchMedia?.('(pointer: coarse)').matches;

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

/** Every song in use: its measurements, and its sound when wanted. */
export class Shelf {
  private measured = new Map<string, Promise<ReadySong>>();
  private decoded = new AudioCache((smallDevice ? 110 : 320) * MB);
  /** Undecoded clips, about 1 MB each, so a song dropped from `decoded` need not be downloaded again. */
  private bytes = new Map<string, ArrayBuffer>();
  private bytesHeld = 0;
  private busy = 0;
  private line: (() => void)[] = [];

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

  /** Forget a song, for example when its preview address has stopped working. */
  drop(ref: AudioRef): void {
    const key = refKey(ref);
    this.measured.delete(key);
    this.decoded.drop(key);
    const held = this.bytes.get(key);
    if (held) this.bytesHeld -= held.byteLength;
    this.bytes.delete(key);
  }

  private async measureNow(ref: AudioRef, bpmHint?: number): Promise<ReadySong> {
    if (ref.kind === 'file') {
      const file = await this.deps.openFile(ref.id);
      if (!file) throw new Error('That file is no longer in your library.');
      const { features, waveform } = file.payload;
      return { side: { analysis: analyzeFeatures(features, file.options), phrase: 0, clip: false }, features, waveform, gain: trimFor(features.loudnessDb) };
    }
    if (ref.kind === 'demo') {
      const { audio, features, waveform, analysis, phrase } = await analysisClient.demoClip(ref.id, DEMO_RATE);
      if (!audio) throw new Error('The demo track could not be built.');
      void this.decoded.get(refKey(ref), async () => bufferFromMono(audio, DEMO_RATE));
      return { side: { analysis, phrase, clip: true }, features, waveform, gain: trimFor(features.loudnessDb, peakOf(audio)) };
    }
    const buffer = await this.sound(ref);
    const mono = monoMix(buffer);
    const peak = peakOf(mono); // before the samples are handed to the worker
    const { features, waveform, analysis, phrase } = await analysisClient.clip(mono, buffer.sampleRate, bpmHint);
    return { side: { analysis, phrase, clip: true }, features, waveform, gain: trimFor(features.loudnessDb, peak) };
  }

  private async decode(ref: AudioRef): Promise<AudioBuffer> {
    if (ref.kind === 'demo') {
      const { audio } = await analysisClient.demoClip(ref.id, DEMO_RATE);
      if (!audio) throw new Error('The demo track could not be built.');
      return bufferFromMono(audio, DEMO_RATE);
    }
    return this.inTurn(async () => {
      if (ref.kind === 'file') {
        const file = await this.deps.openFile(ref.id);
        if (!file) throw new Error('That file is no longer in your library.');
        return decodeFile(file.audio);
      }
      const key = refKey(ref);
      let clip = this.bytes.get(key);
      if (!clip) {
        clip = await fetchPreview(ref.url);
        this.hold(key, clip);
      }
      return decodeFile(new Blob([clip]));
    });
  }

  private hold(key: string, clip: ArrayBuffer): void {
    this.bytes.set(key, clip);
    this.bytesHeld += clip.byteLength;
    const budget = (smallDevice ? 48 : 160) * MB;
    for (const [oldest, held] of this.bytes) {
      if (this.bytesHeld <= budget || oldest === key) break;
      this.bytes.delete(oldest);
      this.bytesHeld -= held.byteLength;
    }
  }

  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.line.push(go));
    this.busy++;
    try {
      return await work();
    } finally {
      this.busy--;
      this.line.shift()?.();
    }
  }
}

/** Read a song's measurements again with other options. The key stays what it was decided to be. */
function reread(song: ReadySong, options: AnalysisOptions): ReadySong {
  const analysis: TrackAnalysis = { ...analyzeFeatures(song.features, options), key: song.side.analysis.key };
  return { ...song, side: { ...song.side, analysis, phrase: song.side.clip ? phraseOffset(song.features, analysis) : 0 } };
}

/** Count a clip at half or double time, for a partner whose tempo is an octave away. */
export function recount(song: ReadySong, multiplier: 0.5 | 1 | 2): ReadySong {
  const current = song.side.analysis.options;
  const combined = current.tempoMultiplier * multiplier;
  if (multiplier === 1 || (combined !== 0.5 && combined !== 1 && combined !== 2)) return song;
  return reread(song, { ...current, tempoMultiplier: combined });
}

export interface Correction {
  /** Count it at half or double speed. */
  count?: 0.5 | 2;
  /** Move the bar lines later by this many beats. */
  shift?: number;
  key?: MusicalKey;
}

/** A song with what a person knows better put right. The song handed in is left as it was. */
export function correct(song: ReadySong, { count, shift = 0, key }: Correction): ReadySong {
  let out = song;
  if (count || shift % 4) {
    const { options } = song.side.analysis;
    const tempoMultiplier = ([0.5, 1, 2] as const).find((m) => m === options.tempoMultiplier * (count ?? 1)) ?? options.tempoMultiplier;
    out = reread(song, { ...options, tempoMultiplier, downbeatShift: options.downbeatShift + shift });
  }
  if (key && (key.pc !== out.side.analysis.key.pc || key.mode !== out.side.analysis.key.mode)) {
    const { analysis } = out.side;
    out = { ...out, side: { ...out.side, analysis: { ...analysis, key: { ...key, confidence: 1, alternative: { pc: analysis.key.pc, mode: analysis.key.mode } } } } };
  }
  return out;
}
