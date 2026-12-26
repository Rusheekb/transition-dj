import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAiff, readAiff } from '../src/audio/aiff';
import { decodeFile } from '../src/audio/engine';

/** Like the browser's own, which makes no buffer without any sound in it. */
class FakeBuffer {
  readonly length: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  private channels: Float32Array[];
  constructor(o: { length: number; numberOfChannels: number; sampleRate: number }) {
    if (!(o.length > 0) || !(o.sampleRate >= 3000)) throw new DOMException('Not a sound.', 'NotSupportedError');
    [this.length, this.numberOfChannels, this.sampleRate] = [o.length, o.numberOfChannels, o.sampleRate];
    this.channels = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
  }
  getChannelData = (c: number): Float32Array => this.channels[c];
}

beforeEach(() => void vi.stubGlobal('AudioBuffer', FakeBuffer));
afterEach(() => vi.unstubAllGlobals());

// ── Small files, put together byte by byte ──────────────────────────────────

const text = (letters: string): number[] => [...letters].map((c) => c.charCodeAt(0));
const big = (n: number, length: number): number[] => Array.from({ length }, (_, i) => Math.floor(n / 256 ** (length - 1 - i)) & 255);
const piece = (name: string, body: number[], size = body.length): number[] => [...text(name), ...big(size, 4), ...body, ...(body.length % 2 ? [0] : [])];
/** 44100 as AIFF writes it: ten bytes, a power of two and then the number itself. */
function tenBytes(rate: number): number[] {
  const power = Math.floor(Math.log2(rate));
  return [...big(16383 + power, 2), ...big(rate * 2 ** (31 - power), 4), 0, 0, 0, 0];
}

interface Made {
  channels?: number;
  bits?: number;
  rate?: number;
  /** Samples for each channel, as the file says. */
  length?: number;
  packing?: string;
  sound: number[];
  before?: number[];
  size?: number;
  /** Bytes between the head of the sound and the sound. */
  gap?: number;
}
function made({ channels = 2, bits = 16, rate = 44100, packing, sound, length = sound.length / channels / (bits / 8), before = [], size, gap = 0 }: Made): ArrayBuffer {
  const form = [...big(channels, 2), ...big(length, 4), ...big(bits, 2), ...tenBytes(rate), ...(packing ? [...text(packing), 0, 0] : [])];
  const pieces = [...before, ...piece('COMM', form), ...piece('SSND', [...big(gap, 4), ...big(0, 4 + gap), ...sound], size)];
  return new Uint8Array([...text('FORM'), ...big(pieces.length + 4, 4), ...text(packing ? 'AIFC' : 'AIFF'), ...pieces]).buffer;
}
const heard = (bytes: ArrayBuffer): number[][] => {
  const buffer = readAiff(bytes);
  return Array.from({ length: buffer.numberOfChannels }, (_, c) => [...buffer.getChannelData(c)].map((v) => Math.round(v * 1e6) / 1e6));
};

// ── Tests ───────────────────────────────────────────────────────────────────

describe('an AIFF file', () => {
  it('is played with 8, 16, 24 and 32 bits', () => {
    // Left: silence, then half way up. Right: as low as it goes, then a quarter down.
    expect(heard(made({ bits: 8, sound: [0, 0x80, 0x40, 0xe0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
    expect(heard(made({ bits: 16, sound: [0, 0, 0x80, 0, 0x40, 0, 0xe0, 0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
    expect(heard(made({ bits: 24, sound: [0, 0, 0, 0x80, 0, 0, 0x40, 0, 0, 0xe0, 0, 0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
    expect(heard(made({ bits: 32, sound: [0, 0, 0, 0, 0x80, 0, 0, 0, 0x40, 0, 0, 0, 0xe0, 0, 0, 0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
  });

  it('keeps the smallest steps of 24 bits', () => {
    const out = readAiff(made({ channels: 1, bits: 24, sound: [0, 0, 1, 0xff, 0xff, 0xff, 0x12, 0x34, 0x56] })).getChannelData(0);
    expect([...out].map((v) => v * 0x800000)).toEqual([1, -1, 0x123456]);
    // Twenty bits are kept in three bytes, too.
    expect(heard(made({ channels: 1, bits: 20, length: 2, sound: [0x40, 0, 0, 0xe0, 0, 0] }))).toEqual([[0.5, -0.25]]);
  });

  it('can be of the kind that also holds other ways of writing', () => {
    expect(heard(made({ packing: 'NONE', sound: [0, 0, 0x80, 0, 0x40, 0, 0xe0, 0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
    // The same from the other end, as a Mac writes it.
    expect(heard(made({ packing: 'sowt', sound: [0, 0, 0, 0x80, 0, 0x40, 0, 0xe0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
    expect(heard(made({ packing: 'sowt', bits: 24, sound: [0, 0, 0, 0, 0, 0x80, 0, 0, 0x40, 1, 0, 0xe0] }))[0]).toEqual([0, 0.5]);
    for (const packing of ['fl32', 'FL32']) expect(heard(made({ packing, bits: 32, sound: [0, 0, 0, 0, 0xbf, 0x80, 0, 0, 0x3f, 0, 0, 0, 0xbe, 0x80, 0, 0] }))).toEqual([[0, 0.5], [-1, -0.25]]);
  });

  it('plays at its own speed', () => {
    for (const rate of [11025, 44100, 48000, 88200, 96000, 192000]) expect(readAiff(made({ rate, sound: [0, 0, 0, 0] })).sampleRate).toBe(rate);
  });

  it('is found behind whatever else is in the file', () => {
    const before = [...piece('NAME', text('Losing It')), ...piece('ID3 ', text('ID3 and a cover picture'))];
    expect(heard(made({ before, sound: [0x40, 0, 0x80, 0] }))).toEqual([[0.5], [-1]]);
    // An odd length should be followed by a zero, which is easily forgotten.
    expect(heard(made({ before: [...text('NAME'), ...big(9, 4), ...text('Losing It')], sound: [0x40, 0, 0x80, 0] }))).toEqual([[0.5], [-1]]);
    // Some programs leave a gap, so that the sound begins at a round place on the disk.
    expect(heard(made({ gap: 6, sound: [0x40, 0, 0x80, 0] }))).toEqual([[0.5], [-1]]);
    // The sound may also come first, and be described after it.
    const [form, sound] = [made({ sound: [0x40, 0, 0x80, 0] }), piece('SSND', [...big(0, 8), 0x20, 0, 0xc0, 0])];
    const all = [...new Uint8Array(form)];
    expect(heard(new Uint8Array([...all.slice(0, 12), ...sound, ...all.slice(12, 38)]).buffer)).toEqual([[0.25], [-0.5]]);
  });

  it('plays as far as it goes when it was cut off, or never finished', () => {
    const sound = [0x40, 0, 0x80, 0, 0x20, 0, 0x40, 0];
    expect(heard(made({ sound, length: 1000, size: 4008 }))).toEqual([[0.5, 0.25], [-1, 0.5]]);
    expect(heard(made({ sound, length: 0, size: 0 }))).toEqual([[0.5, 0.25], [-1, 0.5]]);
    // Half a sample at the end is no sample.
    expect(heard(made({ sound: [...sound, 0x40], length: 3 }))).toEqual([[0.5, 0.25], [-1, 0.5]]);
  });

  it('is refused when it is packed, or has nothing in it', () => {
    expect(() => readAiff(made({ packing: 'ima4', sound: [1, 2, 3, 4] }))).toThrow('ima4');
    expect(() => readAiff(made({ sound: [] }))).toThrow();
    const whole = new Uint8Array(made({ sound: [0x40, 0, 0x80, 0] }));
    for (let length = 0; length < whole.length - 3; length++) expect(() => readAiff(whole.slice(0, length).buffer)).toThrow();
  });

  it('is known by its first letters', async () => {
    expect(await isAiff(new Blob([made({ sound: [0, 0, 0, 0] })]))).toBe(true);
    expect(await isAiff(new Blob([made({ packing: 'sowt', sound: [0, 0, 0, 0] })]))).toBe(true);
    // The length in between can look like letters of two bytes.
    expect(await isAiff(new Blob([new Uint8Array([...text('FORM'), 0xc3, 0xa9, 0xc3, 0xa9, ...text('AIFF')])]))).toBe(true);
    for (const other of ['', 'RIFF1234WAVE', 'FORM1234ILBM', 'ID3']) expect(await isAiff(new Blob([other]))).toBe(false);
  });
});

describe('decoding a file', () => {
  /** A browser that can read WAV and nothing else, and like every other keeps the bytes that it is given. */
  class OnlyWav {
    constructor(_channels: number, _length: number, private rate: number) {}
    async decodeAudioData(given: ArrayBuffer): Promise<object> {
      const bytes = structuredClone(given, { transfer: [given] });
      if (letters(bytes, 0, 4) !== 'RIFF') throw new DOMException('Unable to decode audio data', 'EncodingError');
      const view = new DataView(bytes);
      return {
        sampleRate: this.rate,
        names: [letters(bytes, 0, 4), letters(bytes, 8, 16), letters(bytes, 36, 40)],
        sizes: [view.getUint32(4, true) + 8, view.getUint32(16, true) + 20, view.getUint32(40, true) + 44, bytes.byteLength],
        fractions: view.getUint16(20, true) === 3,
        channels: view.getUint16(22, true),
        written: [view.getUint32(24, true), view.getUint32(28, true), view.getUint16(32, true), view.getUint16(34, true)],
        samples: [...new Float32Array(bytes, 44)],
      };
    }
  }
  const letters = (bytes: ArrayBuffer, from: number, to: number): string => String.fromCharCode(...new Uint8Array(bytes, from, to - from));
  const atom = (name: string, body: number[]): number[] => [...big(body.length + 8, 4), ...text(name), ...body];
  const inside = (names: string[], body: number[]): number[] => names.reduceRight((all, name) => atom(name, all), body);
  const m4a = (format: string) => new Blob([new Uint8Array([...atom('ftyp', text('M4A ')), ...inside(['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd'], [...big(1, 8), ...atom(format, big(0, 28))])])]);

  it('leaves it to the browser when it can', async () => {
    const sound = { duration: 3 };
    vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = async () => sound; });
    expect(await decodeFile(new Blob([made({ sound: [0, 0, 0, 0] })]))).toBe(sound);
  });

  it('reads AIFF by itself when the browser refuses it', async () => {
    vi.stubGlobal('OfflineAudioContext', OnlyWav);
    const buffer = await decodeFile(new Blob([made({ sound: [0x40, 0, 0x80, 0] })]));
    expect([buffer.sampleRate, buffer.getChannelData(0)[0], buffer.getChannelData(1)[0]]).toEqual([44100, 0.5, -1]);
  });

  it('brings AIFF to the rate at which everything is played, so that it keeps its treble', async () => {
    vi.stubGlobal('OfflineAudioContext', OnlyWav);
    expect(await decodeFile(new Blob([made({ sound: [0x40, 0, 0x80, 0, 0xe0, 0, 0x20, 0], rate: 48000 })]))).toEqual({
      sampleRate: 44100,
      names: ['RIFF', 'WAVEfmt ', 'data'],
      sizes: [60, 36, 60, 60],
      fractions: true,
      channels: 2,
      written: [48000, 384000, 8, 32],
      samples: [0.5, -1, -0.25, 0.25],
    });
  });

  it('says what is wrong with Apple Lossless, and what would work', async () => {
    vi.stubGlobal('OfflineAudioContext', OnlyWav);
    await expect(decodeFile(m4a('alac'))).rejects.toThrow('This is Apple Lossless, which this browser cannot play. A FLAC, WAV or MP3 copy will work.');
    await expect(decodeFile(m4a('mp4a'))).rejects.toThrow('Unable to decode audio data');
    await expect(decodeFile(new Blob(['not music']))).rejects.toThrow('Unable to decode audio data');
  });
});
