import { describe, expect, it } from 'vitest';
import { camelotLabel } from '../src/lib/camelot';
import { isAppleLossless, readTags } from '../src/lib/tags';

// ── Small files, put together byte by byte ──────────────────────────────────

type Bytes = Uint8Array<ArrayBuffer>;
type Part = string | number[] | Bytes;

/** Text stands for its letters, one byte each. */
function bytes(...parts: Part[]): Bytes {
  return new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
}
const big = (n: number, length = 4): number[] => Array.from({ length }, (_, i) => Math.floor(n / 256 ** (length - 1 - i)) % 256);
const little = (n: number): number[] => big(n).reverse();
const sevenBits = (n: number): number[] => [21, 14, 7, 0].map((shift) => (n >> shift) & 127);
const utf8 = (text: string): Bytes => new Uint8Array(new TextEncoder().encode(text));
const wide = (text: string, order: 'big' | 'little'): number[] => [...text].flatMap((c) => (order === 'big' ? big(c.charCodeAt(0), 2) : big(c.charCodeAt(0), 2).reverse()));

const SOUND = bytes([0xff, 0xfb, 0x90, 0x64], new Uint8Array(400).fill(0x55));

/** One frame of an ID3 tag. Text alone is written in Latin letters. */
function frame(version: number, name: string, body: Part, { flags = 0, plainLength = false } = {}): Bytes {
  const inside = typeof body === 'string' ? bytes([0], body) : bytes(body);
  if (version === 2) return bytes(name, big(inside.length, 3), inside);
  return bytes(name, version === 4 && !plainLength ? sevenBits(inside.length) : big(inside.length), [0, flags], inside);
}
function id3(version: number, frames: Bytes[], { flags = 0, front = [] as number[] } = {}): Bytes {
  const inside = bytes(front, ...frames, new Uint8Array(20));
  return bytes('ID3', [version, 0, flags], sevenBits(inside.length), inside);
}
const mp3 = (tag: Bytes): Blob => new Blob([bytes(tag, SOUND)]);

const piece = (name: string, body: Part, count = little): Bytes => {
  const inside = bytes(body);
  return bytes(name, count(inside.length), inside, new Uint8Array(inside.length % 2));
};
const wav = (...pieces: Bytes[]): Blob => new Blob([bytes('RIFF', little(pieces.reduce((n, p) => n + p.length, 4)), 'WAVE', ...pieces)]);
const aiff = (...pieces: Bytes[]): Blob => new Blob([bytes('FORM', big(pieces.reduce((n, p) => n + p.length, 4)), 'AIFF', ...pieces)]);

const atom = (name: string, ...inside: Part[]): Bytes => {
  const body = bytes(...inside);
  return bytes(big(body.length + 8), name, body);
};
const value = (body: Part, kind = 1): Bytes => atom('data', big(kind), big(0), body);
const named = (name: string, body: Part): Bytes => atom('----', atom('mean', big(0), 'com.apple.iTunes'), atom('name', big(0), name), value(body));
const words = (...items: Bytes[]): Bytes => atom('udta', atom('meta', big(0), atom('hdlr', new Uint8Array(24)), atom('ilst', ...items)));
const m4a = (...inside: Bytes[]): Blob => new Blob([bytes(atom('ftyp', 'M4A ', big(0)), atom('mdat', SOUND), atom('moov', ...inside))]);

const lines = (...all: string[]): Bytes => bytes(little(6), 'Lavf60', little(all.length), ...all.flatMap((l) => [little(utf8(l).length), utf8(l)]));
const block = (kind: number, body: Part, last = false): Bytes => bytes([kind + (last ? 128 : 0)], big(bytes(body).length, 3), body);
const flac = (...blocks: Bytes[]): Bytes => bytes('fLaC', block(0, new Uint8Array(34)), ...blocks, SOUND);

/** The tags with the key as DJs say it. */
async function said(file: Blob) {
  const { key, ...rest } = await readTags(file);
  return key ? { ...rest, key: camelotLabel(key) } : rest;
}
const LOSING_IT = { title: 'Losing It', artist: 'FISHER', bpm: 125, key: '8A' };

// ── Tests ───────────────────────────────────────────────────────────────────

describe('what an MP3 file says', () => {
  it('is read in all three versions of ID3', async () => {
    expect(await said(mp3(id3(2, [frame(2, 'TT2', 'Losing It'), frame(2, 'TP1', 'FISHER'), frame(2, 'TBP', '125'), frame(2, 'TKE', 'Am')])))).toEqual(LOSING_IT);
    for (const version of [3, 4]) {
      const tag = id3(version, [frame(version, 'TIT2', 'Losing It'), frame(version, 'TPE1', 'FISHER'), frame(version, 'TBPM', '125.00'), frame(version, 'TKEY', '8A')]);
      expect(await said(mp3(tag))).toEqual(LOSING_IT);
    }
  });

  it('is read in every alphabet', async () => {
    const title = (body: Part) => said(mp3(id3(4, [frame(4, 'TIT2', body)])));
    expect(await title('D\xe9j\xe0 vu')).toEqual({ title: 'Déjà vu' });
    expect(await title(bytes([1], [0xff, 0xfe], wide('Судно', 'little'), [0, 0]))).toEqual({ title: 'Судно' });
    expect(await title(bytes([1], [0xfe, 0xff], wide('春雷', 'big')))).toEqual({ title: '春雷' });
    expect(await title(bytes([2], wide('Losing It', 'big')))).toEqual({ title: 'Losing It' });
    expect(await title(bytes([3], utf8('Für Elise')))).toEqual({ title: 'Für Elise' });
    // Neither of these says how it is really written.
    expect(await title(bytes([1], wide('Losing It', 'little')))).toEqual({ title: 'Losing It' });
    expect(await title(bytes([0], utf8('Beyoncé')))).toEqual({ title: 'Beyoncé' });
  });

  it('is left alone when it is in an alphabet nobody can tell', async () => {
    // "Группа крови", the way an old Russian program writes it.
    const russian = [0xc3, 0xf0, 0xf3, 0xef, 0xef, 0xe0, 0x20, 0xea, 0xf0, 0xee, 0xe2, 0xe8];
    expect(await said(mp3(id3(3, [frame(3, 'TIT2', bytes([0], russian)), frame(3, 'TBPM', '96')])))).toEqual({ bpm: 96 });
    // "ドラマ" and "가가", the way old Japanese and Korean programs write them: signs, and hardly a letter with an accent.
    for (const eastern of [[0x83, 0x68, 0x83, 0x89, 0x83, 0x7d], [0xb0, 0xa1, 0xb0, 0xa1]]) expect(await said(mp3(id3(3, [frame(3, 'TIT2', bytes([0], eastern)), frame(3, 'TBPM', '96')])))).toEqual({ bpm: 96 });
  });

  it('is found behind a cover picture, without reading the picture', async () => {
    const picture = new Uint8Array(3_000_000).fill(7);
    const inside = bytes(frame(3, 'TIT2', 'Losing It'), 'APIC', big(picture.length), [0, 0]);
    const after = bytes(frame(3, 'TPE1', 'FISHER'), new Uint8Array(20));
    const file = new Counted([bytes('ID3', [3, 0, 0], sevenBits(inside.length + picture.length + after.length)), inside, picture, after, new Uint8Array(9_000_000)]);
    expect(await said(file)).toEqual({ title: 'Losing It', artist: 'FISHER' });
    expect(file.taken).toBeLessThan(100_000);
  });

  it('is read when zeros were put in to keep it from sounding', async () => {
    // Every 255 gets a zero behind it, which the byte-order mark in front of the text has as well.
    const text = bytes([1], [0xff, 0xfe], wide('Losing Itÿ', 'little'));
    const padded = (from: Bytes) => bytes(...[...from].map((b) => (b === 0xff ? [0xff, 0] : [b])));
    const whole = padded(bytes(frame(3, 'TIT2', text), frame(3, 'TPE1', 'FISHER')));
    expect(await said(mp3(id3(3, [whole], { flags: 0x80 })))).toEqual({ title: 'Losing Itÿ', artist: 'FISHER' });
    const single = frame(4, 'TIT2', padded(text), { flags: 0x02 });
    expect(await said(mp3(id3(4, [single, frame(4, 'TPE1', 'FISHER')])))).toEqual({ title: 'Losing Itÿ', artist: 'FISHER' });
    // Announced for the whole tag, and not done.
    expect(await said(mp3(id3(4, [frame(4, 'TIT2', text)], { flags: 0x80 })))).toEqual({ title: 'Losing Itÿ' });
  });

  it('is read behind a note that the tag makes about itself', async () => {
    const title = (version: number) => [frame(version, 'TIT2', 'Losing It')];
    expect(await said(mp3(id3(3, title(3), { flags: 0x40, front: [...big(6), 0, 0, 0, 0, 0, 0] })))).toEqual({ title: 'Losing It' });
    expect(await said(mp3(id3(4, title(4), { flags: 0x40, front: [...sevenBits(6), 1, 0] })))).toEqual({ title: 'Losing It' });
    // Announced and left out.
    expect(await said(mp3(id3(3, title(3), { flags: 0x40 })))).toEqual({ title: 'Losing It' });
  });

  it('is read from programs that count the length of a frame the old way', async () => {
    const picture = frame(4, 'APIC', new Uint8Array(300), { plainLength: true });
    expect(await said(mp3(id3(4, [picture, frame(4, 'TIT2', 'Losing It')])))).toEqual({ title: 'Losing It' });
    expect(await said(mp3(id3(4, [frame(4, 'APIC', new Uint8Array(300)), frame(4, 'TIT2', 'Losing It')])))).toEqual({ title: 'Losing It' });
    // Three letters where there is room for four, as iTunes wrote it for a while.
    expect(await said(mp3(id3(3, [frame(3, 'TT2\0', 'Losing It')])))).toEqual({ title: 'Losing It' });
  });

  it('can name several artists', async () => {
    expect(await said(mp3(id3(4, [frame(4, 'TPE1', 'FISHER\0Chris Lake')])))).toEqual({ artist: 'FISHER, Chris Lake' });
  });

  it('can have the key in a field that a program has made up', async () => {
    expect(await said(mp3(id3(3, [frame(3, 'TXXX', 'INITIALKEY\x0012A')])))).toEqual({ key: '12A' });
    expect(await said(mp3(id3(3, [frame(3, 'TXXX', bytes([1], [0xff, 0xfe], wide('Initial key\0', 'little'), [0xff, 0xfe], wide('4B', 'little')))])))).toEqual({ key: '4B' });
  });
});

describe('what DJ programs add', () => {
  const comment = (text: string, about = '') => frame(3, 'COMM', bytes([0], 'eng', about, [0], text));
  const tagged = (...frames: Bytes[]) => said(mp3(id3(3, frames)));

  it('is read from the comment, where it begins or ends with a key', async () => {
    expect(await tagged(comment('8A - 126'))).toEqual({ key: '8A', bpm: 126 });
    expect(await tagged(comment('126.00 - 8A'))).toEqual({ key: '8A', bpm: 126 });
    expect(await tagged(comment('8A - Energy 7 - Purchased at Beatport.com'))).toEqual({ key: '8A' });
    expect(await tagged(comment('Bought at the shop - 5m / 122'))).toEqual({ key: '12A', bpm: 122 });
    expect(await tagged(comment('Bought at the shop\r\n8A - 126'))).toEqual({ key: '8A', bpm: 126 });
    expect(await tagged(comment('Abm 126'))).toEqual({ key: '1A', bpm: 126 });
    expect(await tagged(comment('126 BPM'))).toEqual({ bpm: 126 });
  });

  it('is not seen where there is none', async () => {
    for (const text of ['Made in Studio 2B', '3D sound', '126', 'A', 'A - Team', 'Ripped by me in 1999', '00000AB1 00000B12']) expect(await tagged(comment(text))).toEqual({});
    expect(await tagged(comment(' 00000126 8A', 'iTunNORM'))).toEqual({});
  });

  it('is taken off the name', async () => {
    const title = (text: string) => tagged(frame(3, 'TIT2', text));
    expect(await title('8A - 126 - Losing It')).toEqual({ title: 'Losing It', key: '8A', bpm: 126 });
    expect(await title('126 - 08A - Losing It')).toEqual({ title: 'Losing It', key: '8A', bpm: 126 });
    expect(await title('12B - 99 Problems')).toEqual({ title: '99 Problems', key: '12B' });
    expect(await title('Losing It - 8A - 126')).toEqual({ title: 'Losing It', key: '8A', bpm: 126 });
    expect(await tagged(frame(3, 'TPE1', '8A - 126 - FISHER'))).toEqual({ artist: 'FISHER', key: '8A', bpm: 126 });
    // Numbers and letters that belong to the name.
    for (const text of ['112 - Cupid', '1999', 'A - Punk', '24K Magic', 'Freestyler - 126 Remix', '7 Rings']) expect(await title(text)).toEqual({ title: text });
  });

  it('does not keep anybody waiting when a comment is one long row of numbers', async () => {
    const row = Array.from({ length: 40 }, (_, i) => i + 10).join(',');
    const start = performance.now();
    expect(await tagged(comment(`${row} x`), comment(`x ${row}?`), frame(3, 'TIT2', 'Losing It'))).toEqual({ title: 'Losing It' });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('counts for less than a field of its own', async () => {
    expect(await tagged(comment('8A - 126'), frame(3, 'TIT2', '9A - 127 - Losing It'), frame(3, 'TKEY', 'Gm'), frame(3, 'TBPM', '125'))).toEqual({ title: 'Losing It', key: '6A', bpm: 125 });
    expect(await tagged(comment('8A - 126'), frame(3, 'TKEY', 'o'), frame(3, 'TBPM', '0'))).toEqual({ key: '8A', bpm: 126 });
  });

  it('is understood in every spelling of a key', async () => {
    const spellings: [string, string][] = [
      ['8A', '8A'],
      ['08A', '8A'],
      ['Am', '8A'],
      ['A min', '8A'],
      ['Amin', '8A'],
      ['A minor', '8A'],
      ['Abm', '1A'],
      ['A♭ min', '1A'],
      ['G#m', '1A'],
      ['F# maj', '2B'],
      ['C', '8B'],
      ['5m', '12A'],
      ['12d', '7B'],
      ['01m', '8A'],
      ['C#/Db minor', '12A'],
      ['8A (Am)', '8A'],
      ['Am/Em', '8A'],
    ];
    for (const [text, key] of spellings) expect([text, await tagged(frame(3, 'TKEY', bytes([3], utf8(text))))]).toEqual([text, { key }]);
  });

  it('leaves out names and tempos that mean nothing', async () => {
    expect(await tagged(frame(3, 'TIT2', 'Track 03'), frame(3, 'TPE1', 'Unknown Artist'), frame(3, 'TBPM', '0'))).toEqual({});
    expect(await tagged(frame(3, 'TIT2', '<unknown>'), frame(3, 'TPE1', 'Various Artists'), frame(3, 'TBPM', '999'))).toEqual({});
  });
});

describe('what other files say', () => {
  const info = (...all: [string, string][]) => piece('LIST', bytes('INFO', ...all.map(([name, text]) => piece(name, `${text}\0`))));
  const tag = id3(3, [frame(3, 'TIT2', bytes([1], [0xff, 0xfe], wide('Судно', 'little'))), frame(3, 'TKEY', '8A')]);

  it('is read from WAV files', async () => {
    const sound = piece('data', new Uint8Array(301));
    expect(await said(wav(piece('fmt ', new Uint8Array(16)), info(['INAM', 'Losing It'], ['IART', 'FISHER'], ['ICMT', '8A - 125']), sound))).toEqual(LOSING_IT);
    expect(await said(wav(piece('fmt ', new Uint8Array(16)), sound, piece('id3 ', tag)))).toEqual({ title: 'Судно', key: '8A' });
    // An odd length should be followed by a zero, which is easily forgotten.
    const odd = bytes('data', little(301), new Uint8Array(301).fill(9));
    expect(await said(wav(odd, piece('id3 ', tag)))).toEqual({ title: 'Судно', key: '8A' });
    // The plain fields have no room for such letters, so the tag goes first.
    expect(await said(wav(info(['INAM', '?????'], ['IART', 'Molchat Doma']), sound, piece('ID3 ', tag)))).toEqual({ title: 'Судно', artist: 'Molchat Doma', key: '8A' });
  });

  it('is read from AIFF files', async () => {
    const [form, sound] = [piece('COMM', new Uint8Array(18), big), piece('SSND', new Uint8Array(301), big)];
    expect(await said(aiff(form, sound, piece('ID3 ', tag, big)))).toEqual({ title: 'Судно', key: '8A' });
    expect(await said(aiff(form, piece('NAME', 'Losing It', big), piece('AUTH', 'FISHER', big), sound, piece('ANNO', '8A 125', big)))).toEqual(LOSING_IT);
  });

  it('is read from M4A files', async () => {
    const all = words(atom('©nam', value('Losing It')), atom('©ART', value(utf8('FISHER'))), atom('covr', value(new Uint8Array(5000), 13)), atom('tmpo', value(big(125, 2), 21)), named('initialkey', '8A'));
    expect(await said(m4a(atom('mvhd', new Uint8Array(100)), all))).toEqual(LOSING_IT);
    expect(await said(m4a(words(named('ITUNNORM', ' 00000A12'), atom('©cmt', value('5m - 126')))))).toEqual({ key: '12A', bpm: 126 });
    // QuickTime leaves out a version number, and a very long piece has its length behind its name.
    const quick = atom('udta', atom('meta', atom('hdlr', new Uint8Array(24)), atom('ilst', atom('©nam', value('Losing It')))));
    const long = bytes(big(1), 'mdat', big(0), big(SOUND.length + 16), SOUND);
    expect(await said(new Blob([bytes(atom('ftyp', 'M4A '), long, atom('moov', quick))]))).toEqual({ title: 'Losing It' });
  });

  it('is read from FLAC files', async () => {
    const all = lines('TITLE=Losing It', 'artist=FISHER', 'BPM=125', 'INITIALKEY=Am', 'constructor=nobody');
    expect(await said(new Blob([flac(block(6, new Uint8Array(4000)), block(4, all, true))]))).toEqual(LOSING_IT);
    expect(await said(new Blob([flac(block(4, lines('ARTIST=FISHER', 'ARTIST=Chris Lake', 'TITLE=1 + 1 = 11')))]))).toEqual({ artist: 'FISHER, Chris Lake', title: '1 + 1 = 11' });
    // Some programs put an MP3 tag in front of it.
    expect(await said(new Blob([bytes(id3(3, [frame(3, 'TCON', 'House')]), flac(block(4, all, true)))]))).toEqual(LOSING_IT);
  });

  it('is found without reading the sound', async () => {
    const sound = new Uint8Array(40_000_000);
    const tail = bytes(atom('moov', words(atom('©nam', value('Losing It')))));
    for (const file of [
      new Counted([bytes(atom('ftyp', 'M4A '), big(sound.length + 8), 'mdat'), sound, tail]),
      new Counted([bytes('RIFF', little(sound.length + 100), 'WAVE', 'data', little(sound.length)), sound, info(['INAM', 'Losing It'])]),
      new Counted([bytes('FORM', big(sound.length + 100), 'AIFF', 'SSND', big(sound.length)), sound, piece('NAME', 'Losing It', big)]),
      new Counted([flac(block(4, lines('TITLE=Losing It'), true)), sound]),
    ]) {
      expect(await said(file)).toEqual({ title: 'Losing It' });
      expect(file.taken).toBeLessThan(100_000);
    }
  });
});

describe('a file that is damaged', () => {
  const whole: Record<string, Blob> = {
    'MP3, version 2': mp3(id3(2, [frame(2, 'TT2', 'Losing It'), frame(2, 'TP1', 'FISHER')])),
    'MP3, version 3': mp3(id3(3, [frame(3, 'TIT2', 'Losing It'), frame(3, 'TPE1', 'FISHER')], { flags: 0x80 })),
    'MP3, version 4': mp3(id3(4, [frame(4, 'TIT2', 'Losing It'), frame(4, 'TPE1', 'FISHER')], { flags: 0x40, front: [...sevenBits(6), 1, 0] })),
    WAV: wav(piece('data', new Uint8Array(20)), piece('id3 ', id3(3, [frame(3, 'TIT2', 'Losing It'), frame(3, 'TPE1', 'FISHER')]))),
    AIFF: aiff(piece('NAME', 'Losing It', big), piece('AUTH', 'FISHER', big)),
    M4A: m4a(atom('trak', atom('mdia', new Uint8Array(20))), words(atom('©nam', value('Losing It')), atom('©ART', value('FISHER')))),
    FLAC: new Blob([flac(block(4, lines('TITLE=Losing It', 'ARTIST=FISHER')))]),
  };

  it('says nothing when it makes no sense at all', async () => {
    for (const nonsense of [[], [0], [...bytes('ID3')], [...bytes('RIFF')], [...bytes('fLaC')], Array.from({ length: 5000 }, (_, i) => (i * 7919 + (i >> 3) * 31) % 256)]) {
      expect(await readTags(new Blob([bytes(nonsense)]))).toEqual({});
      expect(await isAppleLossless(new Blob([bytes(nonsense)]))).toBe(false);
    }
  });

  it('never gives half a name, wherever it is cut off', async () => {
    for (const [kind, file] of Object.entries(whole)) {
      expect([kind, await readTags(file)]).toEqual([kind, { title: 'Losing It', artist: 'FISHER' }]);
      for (let length = 0; length < file.size; length++) {
        const { title, artist, ...rest } = await readTags(file.slice(0, length));
        expect([kind, length, [undefined, 'Losing It'].includes(title), [undefined, 'FISHER'].includes(artist), rest]).toEqual([kind, length, true, true, {}]);
      }
    }
  });

  it('is never a reason to fail, whichever byte is wrong', async () => {
    for (const file of Object.values(whole)) {
      const right = new Uint8Array(await file.arrayBuffer());
      for (let i = 0; i < Math.min(right.length, 700); i++) {
        for (const wrong of [0, 1, 0x7f, 0xff]) {
          const bad = right.slice();
          bad[i] = wrong;
          expect(typeof (await readTags(new Blob([bad])))).toBe('object');
          expect(typeof (await isAppleLossless(new Blob([bad])))).toBe('boolean');
        }
      }
    }
  });

  it('is given up soon when it leads nowhere', async () => {
    const nothing = new Uint8Array(60_000_000);
    // Ever another piece, a little further on each time.
    const [steps, tiny] = [atom('free', new Uint8Array(39_992)), piece('junk', '')];
    for (const file of [
      new Counted([bytes('RIFF', little(0), 'WAVE'), nothing]),
      new Counted([bytes('fLaC'), nothing]),
      new Counted([bytes(atom('ftyp', 'M4A ')), ...Array.from({ length: 1500 }, () => steps)]),
      new Counted([bytes('RIFF', little(0), 'WAVE'), ...Array.from({ length: 20_000 }, () => tiny)]),
    ]) {
      const started = performance.now();
      expect(await readTags(file)).toEqual({});
      expect(file.taken).toBeLessThan(4_000_000);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  it('says nothing when it can no longer be read', async () => {
    const gone = new Blob([bytes('ID3', [3, 0, 0], sevenBits(100))]);
    gone.slice = () => {
      throw new DOMException('The file has been moved.', 'NotReadableError');
    };
    expect(await readTags(gone)).toEqual({});
  });
});

describe('Apple Lossless', () => {
  const track = (format: string) => atom('trak', atom('mdia', atom('minf', atom('stbl', atom('stsd', big(0), big(1), atom(format, new Uint8Array(28)))))));

  it('is told from ordinary M4A files', async () => {
    expect(await isAppleLossless(m4a(track('alac')))).toBe(true);
    expect(await isAppleLossless(m4a(track('jpeg'), track('alac')))).toBe(true);
    expect(await isAppleLossless(m4a(track('mp4a')))).toBe(false);
    expect(await isAppleLossless(mp3(id3(3, [frame(3, 'TIT2', 'alac')])))).toBe(false);
  });
});

/** A file that counts how much of it is read, and cannot be read whole. */
class Counted extends Blob {
  taken = 0;
  override slice(from = 0, to = this.size): Blob {
    const part = super.slice(from, to);
    this.taken += part.size;
    return part;
  }
  override arrayBuffer(): Promise<ArrayBuffer> {
    throw new Error('The whole file was read.');
  }
}
