/**
 * Reads AIFF files, which only Apple's browser can play.
 *
 * Shops sell them and many DJs prefer them, because they lose nothing and can
 * hold a name. There is little to them: a description of the sound, and then
 * every sample just as it is.
 */

/** Whether a file is AIFF, whatever it is called. Its first letters say so. */
export async function isAiff(file: Blob): Promise<boolean> {
  return /^FORM[^]{1,4}AIF[FC]$/.test(await file.slice(0, 12).text());
}

interface Form {
  channels: number;
  /** Samples for each channel. */
  length: number;
  bits: number;
  rate: number;
  /** How the samples are written: as whole numbers, unless this says something else. */
  packing: string;
}

/** The sound of an AIFF file, at its own sample rate. Throws when the file is packed in a way that is not read here. */
export function readAiff(bytes: ArrayBuffer): AudioBuffer {
  const view = new DataView(bytes);
  const { form, from, end } = findSound(view);
  const { channels, length, bits, rate, packing } = form;
  // Samples of 20 bits have zeros behind them to fill the third byte, so whole bytes are what counts.
  const width = Math.ceil(bits / 8);
  const read = reader(view, packing, width);
  const step = width * channels;
  const room = Math.max(0, Math.floor((end - from) / step));
  // A recorder that was switched off too early never came to write the length.
  const buffer = new AudioBuffer({ length: length ? Math.min(length, room) : room, numberOfChannels: channels, sampleRate: rate });
  for (let c = 0; c < channels; c++) {
    const out = buffer.getChannelData(c);
    for (let i = 0, at = from + c * width; i < out.length; i++, at += step) out[i] = read(at);
  }
  return buffer;
}

/** AIFF files are a row of pieces: four letters, a length, and what is inside. One describes the sound and another holds it. */
function findSound(view: DataView): { form: Form; from: number; end: number } {
  const letters = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
  let form: Form | null = null;
  let sound: { from: number; end: number } | null = null;
  for (let at = 12; at + 8 <= view.byteLength; ) {
    const [name, size, from] = [letters(at), view.getUint32(at + 4), at + 8];
    if (name === 'COMM') {
      form = {
        channels: view.getUint16(from),
        length: view.getUint32(from + 2),
        bits: view.getUint16(from + 6),
        rate: longFloat(view, from + 8),
        packing: letters(8) === 'AIFC' ? letters(from + 18) : 'NONE',
      };
    }
    // Here too the length may never have been written, or the file be cut off.
    if (name === 'SSND') sound = { from: from + 8 + view.getUint32(from), end: Math.min(view.byteLength, from + (size || view.byteLength)) };
    if (form && sound) break;
    at = from + size;
    // The next one begins at an even place, unless the program that wrote the file forgot about that.
    if (size % 2 && at < view.byteLength && view.getUint8(at) === 0) at++;
  }
  if (!form?.channels || !form.bits || !sound) throw new Error('There is no sound in this AIFF file.');
  return { form, ...sound };
}

/** AIFF gives its sample rate as a number of ten bytes, which JavaScript cannot read by itself. */
function longFloat(view: DataView, at: number): number {
  return (view.getUint32(at + 2) * 2 ** 32 + view.getUint32(at + 6)) * 2 ** ((view.getUint16(at) & 0x7fff) - 16383 - 63);
}

/** How to read one sample, as a number from −1 to 1. */
function reader(view: DataView, packing: string, width: number): (at: number) => number {
  if (/^fl32$/i.test(packing) && width === 4) return (at) => view.getFloat32(at);
  // "sowt" is "twos" from the other end, and that is how it is written.
  const small = packing === 'sowt';
  if (small || /^(NONE|twos|in24|in32)$/.test(packing)) {
    if (width === 1) return (at) => view.getInt8(at) / 0x80;
    if (width === 2) return (at) => view.getInt16(at, small) / 0x8000;
    if (width === 3) return small ? (at) => (view.getInt8(at + 2) * 0x10000 + view.getUint16(at, true)) / 0x800000 : (at) => (view.getInt16(at) * 0x100 + view.getUint8(at + 2)) / 0x800000;
    if (width === 4) return (at) => view.getInt32(at, small) / 0x80000000;
  }
  throw new Error(`An AIFF file packed as “${packing}” with ${width * 8} bits is not read here.`);
}

const word = (letters: string): number => [...letters].reduceRight((n, letter) => n * 256 + letter.charCodeAt(0), 0);

/** The same sound as a WAV file, which every browser can read. */
export function asWav(sound: AudioBuffer): ArrayBuffer {
  const { numberOfChannels: channels, length, sampleRate } = sound;
  const step = channels * 4;
  const size = length * step;
  const bytes = new ArrayBuffer(44 + size);
  // The 3 says that samples are fractions, and the 32 how many bits each of them has.
  new Uint32Array(bytes, 0, 11).set([word('RIFF'), 36 + size, word('WAVE'), word('fmt '), 16, 3 + channels * 0x10000, sampleRate, sampleRate * step, step + 32 * 0x10000, word('data'), size]);
  const samples = new Float32Array(bytes, 44);
  for (let c = 0; c < channels; c++) {
    const from = sound.getChannelData(c);
    for (let i = 0, at = c; i < length; i++, at += channels) samples[at] = from[i];
  }
  return bytes;
}
