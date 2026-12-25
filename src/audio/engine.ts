import type { TransitionPlan } from '../lib/planner';
import type { TrackAnalysis } from '../lib/types';

/**
 * Plays a planned transition the way it would be performed: two decks, tempo
 * matched, with the fader, low-EQ and filter moves the plan calls for
 * scheduled on the Web Audio clock so they land on the bar lines.
 */

export interface PreviewRequest {
  bufferA: AudioBuffer;
  bufferB: AudioBuffer;
  a: TrackAnalysis;
  b: TrackAnalysis;
  plan: TransitionPlan;
  /** Keep the incoming track's pitch when changing its tempo. */
  keyLock: boolean;
  /** Time-stretcher, run off the main thread. */
  stretch: (channels: Float32Array[], sampleRate: number, rate: number) => Promise<Float32Array[]>;
}

export interface PlaybackPosition {
  /** Seconds on each deck's own clock, or null while that deck is silent. */
  a: number | null;
  b: number | null;
}

interface Running {
  stop: () => void;
  position: () => PlaybackPosition | null;
}

const LEAD_BARS = 4;
const TAIL_BARS = 6;
const KILL_DB = -32;

interface DeckChain {
  input: BiquadFilterNode;
  low: BiquadFilterNode;
  highpass: BiquadFilterNode;
  gain: GainNode;
}

export class MixEngine {
  private ctx: AudioContext | null = null;
  private running: Running | null = null;
  private token = 0;
  onEnded: (() => void) | null = null;

  context(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'playback' });
    return this.ctx;
  }

  get isPlaying(): boolean {
    return this.running !== null;
  }

  position(): PlaybackPosition | null {
    return this.running ? this.running.position() : null;
  }

  stop(): void {
    this.token++;
    this.running?.stop();
    this.running = null;
  }

  private deck(ctx: AudioContext, destination: AudioNode): DeckChain {
    const low = ctx.createBiquadFilter();
    low.type = 'lowshelf';
    low.frequency.value = 220;
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 20;
    highpass.Q.value = 0.9;
    const gain = ctx.createGain();
    low.connect(highpass).connect(gain).connect(destination);
    return { input: low, low, highpass, gain };
  }

  private master(ctx: AudioContext): { input: GainNode; out: GainNode } {
    const input = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;
    const out = ctx.createGain();
    out.gain.value = 0.9;
    input.connect(limiter).connect(out).connect(ctx.destination);
    return { input, out };
  }

  /** Play one deck from a position, for auditioning a cue point. */
  async playDeck(buffer: AudioBuffer, offset: number, which: 'a' | 'b'): Promise<void> {
    this.stop();
    const ctx = this.context();
    await ctx.resume();
    const token = ++this.token;
    const { input, out } = this.master(ctx);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(input);
    const t0 = ctx.currentTime + 0.06;
    const from = Math.max(0, Math.min(buffer.duration - 0.05, offset));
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
        out.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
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
    const ctx = this.context();
    // Resume inside the click that asked for playback; the stretch below is asynchronous.
    await ctx.resume();
    const token = ++this.token;
    const { plan, a, b, bufferA, bufferB } = req;
    const isBlend = plan.bars > 0;

    const barA = 240 / a.bpm;
    const leadBar = Math.max(0, plan.aStartBar - LEAD_BARS);
    const aOffset = a.barTimes[leadBar];
    const lead = plan.aStart - aOffset;
    const overlap = plan.aEnd - plan.aStart;
    const tail = Math.min(TAIL_BARS * barA, Math.max(2, (b.duration - plan.bEnd) / plan.rate));
    // How much of B is needed, on B's own clock.
    const bSpan = Math.min(b.duration - plan.bStart, (overlap + tail) * plan.rate + 0.5);

    // Deck B: either stretched in advance (pitch kept) or simply played faster or slower.
    let sourceBuffer = bufferB;
    let bOffset = plan.bStart;
    let playbackRate = plan.rate;
    if (req.keyLock && Math.abs(plan.rate - 1) > 0.002) {
      const from = Math.floor(plan.bStart * bufferB.sampleRate);
      const to = Math.min(bufferB.length, Math.ceil((plan.bStart + bSpan) * bufferB.sampleRate));
      const slices: Float32Array[] = [];
      for (let c = 0; c < bufferB.numberOfChannels; c++) slices.push(bufferB.getChannelData(c).slice(from, to));
      const stretched = await req.stretch(slices, bufferB.sampleRate, plan.rate);
      if (this.token !== token) return;
      sourceBuffer = ctx.createBuffer(stretched.length, stretched[0].length, bufferB.sampleRate);
      stretched.forEach((channel, c) => sourceBuffer.copyToChannel(channel as Float32Array<ArrayBuffer>, c));
      bOffset = 0;
      playbackRate = 1;
    }

    const { input: bus, out } = this.master(ctx);
    const deckA = this.deck(ctx, bus);
    const deckB = this.deck(ctx, bus);
    const srcA = ctx.createBufferSource();
    srcA.buffer = bufferA;
    srcA.connect(deckA.input);
    const srcB = ctx.createBufferSource();
    srcB.buffer = sourceBuffer;
    srcB.playbackRate.value = playbackRate;
    srcB.connect(deckB.input);

    const t0 = ctx.currentTime + 0.12;
    const tIn = t0 + lead;
    const tOut = tIn + overlap;
    const tEnd = tOut + tail;
    const tMid = plan.swapTime !== undefined ? tIn + (plan.swapTime - plan.aStart) : tIn + overlap / 2;
    const beat = 60 / a.bpm;

    const gA = deckA.gain.gain;
    const gB = deckB.gain.gain;
    gA.setValueAtTime(1, t0);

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
      gB.setValueAtTime(1, t0);
      if (plan.technique === 'echo-out') {
        // Feed the last beat of A into a feedback delay, then close the fader and let the echo ring.
        const delay = ctx.createDelay(2);
        delay.delayTime.value = beat * 0.75;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.58;
        const send = ctx.createGain();
        send.gain.setValueAtTime(0, t0);
        send.gain.setValueAtTime(0.9, tOut - beat);
        send.gain.setValueAtTime(0, tOut);
        const wet = ctx.createGain();
        wet.gain.value = 0.8;
        const wetCut = ctx.createBiquadFilter();
        wetCut.type = 'highpass';
        wetCut.frequency.value = 300;
        deckA.highpass.connect(send).connect(delay);
        delay.connect(feedback).connect(delay);
        delay.connect(wetCut).connect(wet).connect(bus);
      }
      gA.setValueAtTime(1, tOut - 0.006);
      gA.linearRampToValueAtTime(0, tOut);
    }

    out.gain.setValueAtTime(0.9, tEnd - 1.5);
    out.gain.linearRampToValueAtTime(0, tEnd);

    srcA.start(t0, aOffset);
    srcA.stop(tOut + 0.1);
    srcB.start(tIn, bOffset);
    srcB.stop(tEnd + 0.05);
    srcB.onended = () => {
      if (this.token === token) {
        this.running = null;
        this.onEnded?.();
      }
    };

    this.running = {
      stop: () => {
        srcB.onended = null;
        const now = ctx.currentTime;
        out.gain.cancelScheduledValues(now);
        out.gain.setTargetAtTime(0, now, 0.02);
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

/** Decode an audio file. Uses an offline context so no user gesture is needed. */
export async function decodeFile(file: Blob): Promise<AudioBuffer> {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(2, 1, 44100);
  return await ctx.decodeAudioData(bytes);
}

export function monoMix(buffer: AudioBuffer): Float32Array {
  const n = buffer.length;
  const out = new Float32Array(n);
  const channels = buffer.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += data[i];
  }
  if (channels > 1) for (let i = 0; i < n; i++) out[i] /= channels;
  return out;
}

export function bufferFromMono(samples: Float32Array, sampleRate: number): AudioBuffer {
  // AudioBuffer can be constructed without an AudioContext.
  const buffer = new AudioBuffer({ length: samples.length, numberOfChannels: 1, sampleRate });
  buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
  return buffer;
}
