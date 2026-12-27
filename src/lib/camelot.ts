/**
 * Harmonic mixing on the Camelot wheel.
 *
 * The wheel lays the 24 keys out as a circle of fifths: one step clockwise is a
 * perfect fifth up, and each number holds a minor key (A ring) and its relative
 * major (B ring), which share all seven notes. Neighbouring slots differ by a
 * single note, which is why DJs treat them as safe blends.
 */

export type Mode = 'major' | 'minor';

export interface MusicalKey {
  /** Pitch class of the tonic, 0 = C … 11 = B. */
  pc: number;
  mode: Mode;
}

export interface CamelotCode {
  /** 1–12 around the wheel. */
  n: number;
  /** A = minor ring, B = major ring. */
  letter: 'A' | 'B';
}

const NOTE_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function keyName(key: MusicalKey): string {
  return `${NOTE_NAMES[((key.pc % 12) + 12) % 12]} ${key.mode}`;
}

export function shortKeyName(key: MusicalKey): string {
  return `${NOTE_NAMES[((key.pc % 12) + 12) % 12]}${key.mode === 'minor' ? 'm' : ''}`;
}

export function toCamelot(key: MusicalKey): CamelotCode {
  const majorPc = key.mode === 'major' ? key.pc : (key.pc + 3) % 12;
  const n = ((majorPc * 7 + 7) % 12) + 1;
  return { n, letter: key.mode === 'major' ? 'B' : 'A' };
}

export function fromCamelot(code: CamelotCode): MusicalKey {
  // Inverse of n = ((pc * 7 + 7) mod 12) + 1; 7 is its own inverse mod 12.
  const majorPc = (((code.n - 1 - 7) * 7) % 12 + 144) % 12;
  return code.letter === 'B'
    ? { pc: majorPc, mode: 'major' }
    : { pc: (majorPc + 9) % 12, mode: 'minor' };
}

export function camelotLabel(key: MusicalKey): string {
  const c = toCamelot(key);
  return `${c.n}${c.letter}`;
}

export function parseCamelot(text: string): CamelotCode | null {
  const m = /^\s*(1[0-2]|[1-9])\s*([abAB])\s*$/.exec(text);
  if (!m) return null;
  return { n: Number(m[1]), letter: m[2].toUpperCase() as 'A' | 'B' };
}

const NOTE_PC: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** Read a key as a Camelot code ("8A"), Open Key ("1m") or a name ("Am", "F# minor", "Db"). */
export function readKey(text: string): MusicalKey | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const camelot = parseCamelot(t);
  if (camelot) return fromCamelot(camelot);
  const open = /^(1[0-2]|[1-9])\s*([dm])$/i.exec(t);
  // Open Key numbers run seven behind Camelot: 1m is 8A.
  if (open) return fromCamelot({ n: ((Number(open[1]) + 6) % 12) + 1, letter: open[2].toLowerCase() === 'm' ? 'A' : 'B' });
  const name = /^([a-g])\s*(♯|#|♭|b)?\s*(m(?:in(?:or)?)?|maj(?:or)?)?$/i.exec(t);
  if (!name) return undefined;
  const accidental = name[2] === '#' || name[2] === '♯' ? 1 : name[2] ? -1 : 0;
  const suffix = name[3] ?? '';
  const minor = suffix === 'm' || /^min/i.test(suffix);
  return { pc: (NOTE_PC[name[1].toLowerCase()] + accidental + 12) % 12, mode: minor ? 'minor' : 'major' };
}

/** Hue for a wheel slot, so the same key always has the same colour across the app. */
export function camelotHue(code: CamelotCode): number {
  // 12 slots spread around the hue circle; the offset puts 8A/8B (A minor / C major) on a calm teal.
  return (((code.n - 8) * 30 + 172) % 360 + 360) % 360;
}

export type RelationId =
  | 'same'
  | 'up-fifth'
  | 'down-fifth'
  | 'relative'
  | 'diagonal'
  | 'energy-boost'
  | 'energy-drop'
  | 'semitone-up'
  | 'semitone-down'
  | 'parallel'
  | 'clash';

export interface KeyRelation {
  id: RelationId;
  /** 0–1: how safely the two keys layer in a long blend. */
  score: number;
  label: string;
  /** What the move does to the room. */
  effect: string;
}

/**
 * Classify the move from one key to the next.
 *
 * Scores are a judgement call, ordered the way DJ guides order them: same key,
 * neighbours and the relative key are safe; the +2 "energy boost" and the
 * semitone lift work as deliberate, short moves; everything else is a clash
 * that needs a percussive or very short transition.
 */
export function keyRelation(from: MusicalKey, to: MusicalKey): KeyRelation {
  const a = toCamelot(from);
  const b = toCamelot(to);
  const d = (b.n - a.n + 12) % 12;
  const same = a.letter === b.letter;

  if (same && d === 0) {
    return { id: 'same', score: 1, label: 'Same key', effect: 'Seamless. Melodies and basslines sit in the same scale.' };
  }
  if (same && d === 1) {
    return { id: 'up-fifth', score: 0.9, label: 'One step up', effect: 'Up a fifth. Six of seven notes shared, with a gentle lift.' };
  }
  if (same && d === 11) {
    return { id: 'down-fifth', score: 0.9, label: 'One step down', effect: 'Down a fifth. Six of seven notes shared, slightly more relaxed.' };
  }
  if (!same && d === 0) {
    return {
      id: 'relative',
      score: 0.86,
      label: a.letter === 'A' ? 'Relative major' : 'Relative minor',
      effect: a.letter === 'A' ? 'Same notes, brighter mood.' : 'Same notes, darker mood.',
    };
  }
  if (!same && (d === 1 || d === 11)) {
    // Minor → major one step down, or major → minor one step up, is the diagonal most guides teach.
    const textbook = (a.letter === 'A' && d === 11) || (a.letter === 'B' && d === 1);
    return {
      id: 'diagonal',
      score: textbook ? 0.66 : 0.58,
      label: 'Diagonal',
      effect: 'One note apart with a mode change. Works, but keep the overlap short.',
    };
  }
  if (same && d === 2) {
    return { id: 'energy-boost', score: 0.6, label: 'Energy boost (+2)', effect: 'A whole step up. A deliberate jolt of energy; use sparingly.' };
  }
  if (same && d === 10) {
    return { id: 'energy-drop', score: 0.45, label: 'Whole step down (−2)', effect: 'Drops the tension. Blend briefly or over drums only.' };
  }
  if (same && d === 7) {
    return { id: 'semitone-up', score: 0.5, label: 'Semitone lift (+7)', effect: 'The pop key-change. Strong lift if you swap quickly, sour if you linger.' };
  }
  if (same && d === 5) {
    return { id: 'semitone-down', score: 0.3, label: 'Semitone down (−7)', effect: 'Sinks the mood. Avoid layering melodies.' };
  }
  if ((a.letter === 'A' && !same && d === 3) || (a.letter === 'B' && !same && d === 9)) {
    return { id: 'parallel', score: 0.5, label: 'Same root, mode flip', effect: 'Same tonic, major ↔ minor. A dramatic mood change on a shared bass note.' };
  }
  return {
    id: 'clash',
    score: d === 6 ? 0.05 : 0.14,
    label: 'Key clash',
    effect: 'Few shared notes. Mix over drums only, or cut instead of blending.',
  };
}

/** Transpose a key by whole semitones. */
export function transpose(key: MusicalKey, semitones: number): MusicalKey {
  return { pc: (((key.pc + semitones) % 12) + 12) % 12, mode: key.mode };
}

/**
 * What the incoming track's key becomes once its tempo is changed.
 *
 * With key lock the pitch is untouched. Without it (plain varispeed, like
 * vinyl) the pitch moves by 12·log2(rate) semitones: roughly a semitone for
 * every 6% of tempo. A shift that lands between semitones leaves the two
 * tracks out of tune with each other no matter what their keys are.
 */
export function effectiveKey(
  key: MusicalKey,
  rate: number,
  keyLock: boolean,
): { key: MusicalKey; detune: number; semitones: number } {
  if (keyLock || rate === 1) return { key, detune: 0, semitones: 0 };
  const semis = 12 * Math.log2(rate);
  const whole = Math.round(semis);
  return { key: transpose(key, whole), detune: semis - whole, semitones: semis };
}

/** All 24 keys in wheel order, for drawing the wheel. */
export function wheelSlots(): { code: CamelotCode; key: MusicalKey }[] {
  const out: { code: CamelotCode; key: MusicalKey }[] = [];
  for (const letter of ['B', 'A'] as const) {
    for (let n = 1; n <= 12; n++) out.push({ code: { n, letter }, key: fromCamelot({ n, letter }) });
  }
  return out;
}
