import { SAME_SPEED } from '../lib/dsp/stretch';
import type { TransitionPlan } from '../lib/planner';
import { NoDecoder, isAppleLossless } from '../lib/tags';
import type { TrackAnalysis } from '../lib/types';
import { asWav, isAiff, readAiff } from './aiff';

/**
 * Plays a planned transition the way it would be performed: two decks, tempo
 * matched, with the fader, low-EQ and filter moves the plan calls for
 * scheduled on the Web Audio clock so they land on the bar lines.
 */

export interface PreviewRequest {
  bufferA: AudioBuffer;
  bufferB: AudioBuffer;
  /** Where in its song each buffer begins, in seconds, when it holds only a part. */
  fromA?: number;
  fromB?: number;
  a: TrackAnalysis;
  b: TrackAnalysis;
  plan: TransitionPlan;
  /** Keep the incoming track's pitch when changing its tempo. */
  keyLock: boolean;
  /**
   * Makes sound faster or slower, off the main thread: with its pitch kept and
   * the hits near these beats (in seconds) in time or, without beats, the way
   * a record does it.
   */
  stretch: (channels: Float32Array[], sampleRate: number, rate: number, beats: number[] | null) => Promise<Float32Array[]>;
  /** Bars of A alone before the overlap, and of B alone after it. */
  leadBars?: number;
  tailBars?: number;
  /** Loudness corrections in decibels, so a quiet master is not mistaken for a weak song. */
  gainA?: number;
  gainB?: number;
}

/** Where things happen in a transition being played, in seconds from its start. */
export interface MixTimeline {
  total: number;
  /** B starts. */
  inAt: number;
  /** A is gone. */
  outAt: number;
}

export interface PlaybackPosition {
  /** Seconds on each deck's own clock, or null while that deck is silent. */
  a: number | null;
  b: number | null;
}

interface Running {
  stop: () => void;
  position: () => PlaybackPosition | null;
  /** Seconds since the transition began, for a transition. */
  elapsed?: () => number;
  timeline?: MixTimeline;
}

/** The incoming track made ready to play as it is: its tempo has been changed already. */
interface PreparedB {
  buffer: AudioBuffer;
  /** Where in it the transition begins, in seconds. */
  at: number;
}

const LEAD_BARS = 4;
const TAIL_BARS = 6;
const KILL_DB = -32;
/** Stretched tracks kept ready, newest last. A ten-second stereo clip is about 4 MB. */
const PREPARED_LIMIT = 10;

/** Playback that starts or stops mid-note clicks; a ramp this short is not heard as a fade. */
const DECLICK = 0.012;
/** A song that is cut in is faded in just before its first beat, so that the beat itself is whole. */
const RUN_UP = 0.006;

/** Songs are decoded at this rate, and played at it: when the two differ, a browser joins the samples with straight lines and dulls the treble. */
const SAMPLE_RATE = 44100;

const decibels = (db: number | undefined): number => Math.pow(10, (db ?? 0) / 20);

/** How long to wait for a browser to let sound start. */
const UNLOCK_MS = 1500;

/** The browser is holding sound back until the person presses something. */
export class SoundBlocked extends Error {
  constructor() {
    super('The browser has not allowed sound yet');
    this.name = 'SoundBlocked';
  }
}

/** How long each part of a transition lasts, in seconds. Also used to draw it. */
export function timing(req: Pick<PreviewRequest, 'plan' | 'a' | 'b' | 'leadBars' | 'tailBars'>) {
  const { plan, a, b } = req;
  const barA = 240 / a.bpm;
  const leadBar = Math.max(0, plan.aStartBar - (req.leadBars ?? LEAD_BARS));
  const aOffset = a.barTimes[leadBar];
  const lead = plan.aStart - aOffset;
  const overlap = plan.aEnd - plan.aStart;
  const tail = Math.min((req.tailBars ?? TAIL_BARS) * barA, Math.max(2, (b.duration - plan.bEnd) / plan.rate));
  // How much of B is needed, on B's own clock.
  const bSpan = Math.min(b.duration - plan.bStart, (overlap + tail) * plan.rate + 0.5);
  return { aOffset, lead, overlap, tail, bFrom: Math.max(0, plan.bStart - RUN_UP), bSpan };
}

interface DeckChain {
  input: GainNode;
  low: BiquadFilterNode;
  highpass: BiquadFilterNode;
  gain: GainNode;
}

export class MixEngine {
  private ctx: AudioContext | null = null;
  private running: Running | null = null;
  private token = 0;
  private prepared = new Map<string, Promise<PreparedB>>();
  /** Numbers for the buffers seen so far, held weakly so a dropped track can be freed. */
  private bufferIds = new WeakMap<AudioBuffer, number>();
  private nextBufferId = 1;
  onEnded: (() => void) | null = null;
  /** Something else took the sound away while it was playing: a phone call, or the screen going off. */
  onInterrupted: (() => void) | null = null;

  context(): AudioContext {
    if (this.ctx) return this.ctx;
    let ctx: AudioContext;
    try {
      ctx = new AudioContext({ latencyHint: 'playback', sampleRate: SAMPLE_RATE });
    } catch {
      ctx = new AudioContext({ latencyHint: 'playback' });
    }
    ctx.onstatechange = () => {
      if (this.ctx !== ctx || !this.running || ctx.state === 'running') return;
      this.stop();
      this.onInterrupted?.();
    };
    return (this.ctx = ctx);
  }

  get isPlaying(): boolean {
    return this.running !== null;
  }

  position(): PlaybackPosition | null {
    return this.running ? this.running.position() : null;
  }

  /** Progress through the transition being played, or null when none is. */
  progress(): (MixTimeline & { elapsed: number }) | null {
    const r = this.running;
    return r?.timeline && r.elapsed ? { ...r.timeline, elapsed: Math.max(0, Math.min(r.timeline.total, r.elapsed())) } : null;
  }

  /**
   * Get the incoming track ready ahead of time, so that playing the transition
   * starts at once. Safe to call for transitions that are never played.
   */
  prepare(req: PreviewRequest): Promise<PreparedB> {
    const { plan, b, bufferB } = req;
    const { sampleRate } = bufferB;
    const start = Math.max(0, plan.bStart - (req.fromB ?? 0));
    if (Math.abs(plan.rate - 1) < SAME_SPEED) return Promise.resolve({ buffer: bufferB, at: start });
    const { bSpan } = timing(req);
    const from = Math.max(0, Math.round((start - RUN_UP) * sampleRate));
    const to = Math.min(bufferB.length, Math.ceil((start + bSpan) * sampleRate));
    let id = this.bufferIds.get(bufferB);
    if (id === undefined) {
      id = this.nextBufferId++;
      this.bufferIds.set(bufferB, id);
    }
    const key = `${id}|${from}|${to}|${plan.rate.toFixed(6)}|${req.keyLock}`;
    const known = this.prepared.get(key);
    if (known) {
      // Move it to the back of the queue: it was wanted again.
      this.prepared.delete(key);
      this.prepared.set(key, known);
      return known;
    }
    const slices: Float32Array[] = [];
    for (let c = 0; c < bufferB.numberOfChannels; c++) slices.push(bufferB.getChannelData(c).slice(from, to));
    const origin = (req.fromB ?? 0) + from / sampleRate;
    const beats = req.keyLock ? Array.from(b.beats, (t) => t - origin).filter((t) => t > -2 && t < (to - from) / sampleRate + 2) : null;
    const ready = req.stretch(slices, sampleRate, plan.rate, beats).then((stretched) => {
      const buffer = new AudioBuffer({ numberOfChannels: stretched.length, length: stretched[0].length, sampleRate });
      stretched.forEach((channel, c) => buffer.copyToChannel(channel as Float32Array<ArrayBuffer>, c));
      return { buffer, at: (start - from / sampleRate) / plan.rate };
    });
    this.prepared.set(key, ready);
    ready.catch(() => this.prepared.delete(key));
    while (this.prepared.size > PREPARED_LIMIT) this.prepared.delete(this.prepared.keys().next().value!);
    return ready;
  }

  stop(): void {
    this.token++;
    this.running?.stop();
    this.running = null;
  }

  /** Stop, and give back what the browser keeps ready for sound. Playing again asks for it anew. */
  close(): void {
    this.stop();
    const { ctx } = this;
    this.ctx = null;
    void ctx?.close().catch(() => undefined);
  }

  /**
   * Get the browser's permission for sound now, inside a click, for something
   * that will only be ready to play a moment later.
   */
  async wake(): Promise<void> {
    await this.unlock();
  }

  /**
   * Ask the browser for sound. Has to be called straight from a click or key press.
   *
   * A browser that says no does not say so: the request just never finishes. So
   * this gives up after a moment, and throws the context away, because after an
   * iPhone has been locked or taken a call the old one can stay silent for good.
   */
  private async unlock(): Promise<AudioContext> {
    // Without this an iPhone with its silent switch on plays nothing at all.
    const session = (globalThis.navigator as (Navigator & { audioSession?: { type: string } }) | undefined)?.audioSession;
    if (session && session.type !== 'playback') session.type = 'playback';
    const ctx = this.context();
    if (ctx.state === 'running') return ctx;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), UNLOCK_MS)));
    const outcome = await Promise.race([ctx.resume().catch(() => 'late' as const), late]);
    clearTimeout(timer);
    if (outcome === 'late') {
      if (this.ctx === ctx) this.ctx = null;
      void ctx.close().catch(() => undefined);
      throw new SoundBlocked();
    }
    return ctx;
  }

  private deck(ctx: AudioContext, destination: AudioNode, trimDb = 0): DeckChain {
    const trim = ctx.createGain();
    trim.gain.value = decibels(trimDb);
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 220;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 20;
    highpass.Q.value = 0.9;
    const gain = ctx.createGain();
    trim.connect(low).connect(highpass).connect(gain).connect(destination);
    return { input: trim, low, highpass, gain };
  }

  /** Where both decks go. `out` is for the fades of what is played; `close` ends it at any moment without touching those. */
  private master(ctx: AudioContext): { input: GainNode; out: GainNode; close: () => void } {
    const input = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;
    const out = ctx.createGain();
    out.gain.value = 0.9;
    const end = ctx.createGain();
    input.connect(limiter).connect(out).connect(end).connect(ctx.destination);
    return {
      input,
      out,
      close: () => {
        // On a clock that stands still a fade would only be heard once the sound comes back.
        if (ctx.state === 'running') end.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
        else end.disconnect();
      },
    };
  }

  /** Play one deck from a position, for auditioning a cue point. */
  async playDeck(buffer: AudioBuffer, offset: number, which: 'a' | 'b', trimDb = 0): Promise<void> {
    this.stop();
    const token = this.token;
    const ctx = await this.unlock();
    // Stopped, or something else started, while the browser was making up its mind.
    if (this.token !== token) return;
    const { input, out, close } = this.master(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const trim = ctx.createGain();
    trim.gain.value = decibels(trimDb);
    src.connect(trim).connect(input);
    const t0 = ctx.currentTime + 0.06;
    const from = Math.max(0, Math.min(buffer.duration - 0.05, offset));
    const end = t0 + buffer.duration - from;
    out.gain.setValueAtTime(0, t0);
    out.gain.linearRampToValueAtTime(0.9, t0 + DECLICK);
    out.gain.setValueAtTime(0.9, Math.max(t0 + DECLICK, end - 0.03));
    out.gain.linearRampToValueAtTime(0, Math.max(t0 + 2 * DECLICK, end));
    src.start(t0, from);
    src.onended = () => {
      if (this.token === token) {
        this.running = null;
        this.onEnded?.();
      }
    };
    this.running = {
      stop: () => {
        src.onended = null;
        close();
        src.stop(ctx.currentTime + 0.12);
      },
      position: () => {
        const t = from + Math.max(0, ctx.currentTime - t0);
        return which === 'a' ? { a: t, b: null } : { a: null, b: t };
      },
    };
  }

  async playTransition(req: PreviewRequest): Promise<void> {
    this.stop();
    const token = this.token;
    // Unlock inside the click that asked for playback; the stretch below is asynchronous.
    const ctx = await this.unlock();
    if (this.token !== token) return;
    const { plan, a, bufferA } = req;
    const isBlend = plan.bars > 0;
    const { aOffset, lead, overlap, tail } = timing(req);

    const { buffer: bufferB, at: bAt } = await this.prepare(req);
    if (this.token !== token) return;

    const { input: bus, out, close } = this.master(ctx);
    const deckA = this.deck(ctx, bus, req.gainA);
    const deckB = this.deck(ctx, bus, req.gainB);
    const srcA = ctx.createBufferSource();
    srcA.buffer = bufferA;
    srcA.connect(deckA.input);
    const srcB = ctx.createBufferSource();
    srcB.buffer = bufferB;
    srcB.connect(deckB.input);

    // Just enough time to hand everything to the audio thread. Starting late would put the two songs out of step.
    const t0 = ctx.currentTime + 0.08;
    const tIn = t0 + lead;
    const tOut = tIn + overlap;
    const tEnd = tOut + tail;
    // B runs a moment before it is heard.
    const runUp = Math.min(RUN_UP, bAt);
    const tMid = plan.swapTime !== undefined ? tIn + (plan.swapTime - plan.aStart) : tIn + overlap / 2;
    const beat = 60 / a.bpm;

    const gA = deckA.gain.gain;
    const gB = deckB.gain.gain;
    gA.setValueAtTime(0, t0);
    gA.linearRampToValueAtTime(1, t0 + DECLICK);

    if (isBlend) {
      gB.setValueAtTime(0, t0);
      if (plan.technique !== 'fade') gB.setValueAtTime(0.0001, tIn);
      if (plan.technique === 'bass-swap') {
        // B comes up underneath with no low end; at the phrase line the bass changes hands; then A leaves.
        deckB.low.gain.setValueAtTime(KILL_DB, t0);
        gB.linearRampToValueAtTime(1, tMid - beat);
        deckB.low.gain.setValueAtTime(KILL_DB, tMid - beat / 2);
        deckB.low.gain.linearRampToValueAtTime(0, tMid);
        deckA.low.gain.setValueAtTime(0, tMid - beat / 2);
        deckA.low.gain.linearRampToValueAtTime(KILL_DB, tMid);
        gA.setValueAtTime(1, tMid);
        gA.linearRampToValueAtTime(0, tOut);
      } else if (plan.technique === 'filter') {
        // A is thinned from the bottom up while B rises; B's lows open once A's are gone.
        deckB.low.gain.setValueAtTime(KILL_DB, t0);
        gB.linearRampToValueAtTime(1, tMid);
        deckA.highpass.frequency.setValueAtTime(20, tIn);
        deckA.highpass.frequency.exponentialRampToValueAtTime(350, tMid);
        deckA.highpass.frequency.exponentialRampToValueAtTime(3200, tOut);
        deckB.low.gain.setValueAtTime(KILL_DB, tMid - beat / 2);
        deckB.low.gain.linearRampToValueAtTime(0, tMid);
        gA.setValueAtTime(1, tMid);
        gA.linearRampToValueAtTime(0, tOut);
      } else {
        // Equal-power crossfade.
        const steps = 64;
        const up = new Float32Array(steps);
        const down = new Float32Array(steps);
        for (let i = 0; i < steps; i++) {
          const x = i / (steps - 1);
          up[i] = Math.sin((x * Math.PI) / 2);
          down[i] = Math.cos((x * Math.PI) / 2);
        }
        gB.setValueCurveAtTime(up, tIn, overlap);
        gA.setValueCurveAtTime(down, tIn, overlap);
      }
    } else {
      gB.setValueAtTime(0, t0);
      gB.setValueAtTime(0, tIn - runUp);
      gB.linearRampToValueAtTime(1, tIn - runUp + Math.max(runUp, 0.002));
      if (plan.technique === 'echo-out') {
        // Feed the last beat of A into a feedback delay, then close the fader and let the echo ring.
        const delay = ctx.createDelay(2);
        delay.delayTime.value = beat * 0.75;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.58;
        const send = ctx.createGain();
        send.gain.setValueAtTime(0, t0);
        send.gain.setValueAtTime(0, tOut - beat - RUN_UP);
        send.gain.linearRampToValueAtTime(0.9, tOut - beat);
        send.gain.setValueAtTime(0.9, tOut - RUN_UP);
        send.gain.linearRampToValueAtTime(0, tOut);
        const wet = ctx.createGain();
        wet.gain.value = 0.8;
        const wetCut = ctx.createBiquadFilter();
        wetCut.type = 'highpass';
        wetCut.frequency.value = 300;
        deckA.highpass.connect(send).connect(delay);
        delay.connect(feedback).connect(delay);
        delay.connect(wetCut).connect(wet).connect(bus);
      }
      gA.setValueAtTime(1, tOut - RUN_UP);
      gA.linearRampToValueAtTime(0, tOut);
    }

    // A short audition has only a bar or two of B on its own, so it cannot spend all of that fading out.
    const fade = Math.min(1.5, tail / 6);
    out.gain.setValueAtTime(0.9, tEnd - fade);
    out.gain.linearRampToValueAtTime(0, tEnd);

    srcA.start(t0, Math.max(0, aOffset - (req.fromA ?? 0)));
    srcA.stop(tOut + 0.1);
    srcB.start(tIn - runUp, bAt - runUp);
    srcB.stop(tEnd + 0.05);
    srcB.onended = () => {
      if (this.token === token) {
        this.running = null;
        this.onEnded?.();
      }
    };

    this.running = {
      timeline: { total: tEnd - t0, inAt: lead, outAt: lead + overlap },
      elapsed: () => ctx.currentTime - t0,
      stop: () => {
        srcB.onended = null;
        const now = ctx.currentTime;
        close();
        try {
          srcA.stop(now + 0.12);
          srcB.stop(now + 0.12);
        } catch {
          /* already stopped */
        }
      },
      position: () => {
        const t = ctx.currentTime;
        if (t < t0) return { a: aOffset, b: null };
        return {
          a: t <= tOut ? aOffset + (t - t0) : null,
          b: t >= tIn ? plan.bStart + (t - tIn) * plan.rate : null,
        };
      },
    };
  }
}

/** Decode sound that is in memory already. Uses an offline context so no user gesture is needed. The bytes are used up by it. */
export async function decodeBytes(bytes: ArrayBuffer): Promise<AudioBuffer> {
  return new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(bytes);
}

/** Decode an audio file. */
export async function decodeFile(file: Blob): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, 1, SAMPLE_RATE);
  try {
    return await ctx.decodeAudioData(await file.arrayBuffer());
  } catch (refused) {
    // The browser keeps the bytes it was given, so the file is read once more.
    if (await isAiff(file)) {
      const sound = readAiff(await file.arrayBuffer());
      // Bringing it to the rate at which it is played is something the browser does well while it reads a file, and badly while it plays one.
      return sound.sampleRate === SAMPLE_RATE ? sound : await ctx.decodeAudioData(asWav(sound));
    }
    if (await isAppleLossless(file)) throw new NoDecoder('is Apple Lossless, which this browser cannot play. A FLAC, WAV or MP3 copy will work');
    throw refused;
  }
}

/** All channels as one, in memory of its own that can be handed to a worker. */
export function monoMix(buffer: AudioBuffer): Float32Array {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const out = channels[0].slice();
  if (channels.length === 2) {
    // Nearly always. In one go it takes a phone half as long.
    const right = channels[1];
    for (let i = 0; i < out.length; i++) out[i] = (out[i] + right[i]) * 0.5;
  } else if (channels.length > 2) {
    for (const channel of channels.slice(1)) for (let i = 0; i < out.length; i++) out[i] += channel[i];
    for (let i = 0; i < out.length; i++) out[i] /= channels.length;
  }
  return out;
}

export function bufferFromMono(samples: Float32Array, sampleRate: number): AudioBuffer {
  // AudioBuffer can be constructed without an AudioContext.
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate });
  buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
  return buffer;
}
