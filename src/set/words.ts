import type { PairFit } from '../lib/pair';
import type { RelationId } from '../lib/camelot';

/** What the numbers say about a pair, in words that need no knowledge of music theory. */

const KEYS: Record<RelationId, string> = {
  same: 'same key',
  'up-fifth': 'keys go together',
  'down-fifth': 'keys go together',
  relative: 'keys go together',
  diagonal: 'keys go together',
  'energy-boost': 'keys a little apart',
  'energy-drop': 'keys a little apart',
  'semitone-up': 'keys a little apart',
  parallel: 'keys a little apart',
  'semitone-down': 'keys clash',
  clash: 'keys clash',
};

export function keyWords(fit: PairFit): string {
  return KEYS[fit.relation.id];
}

/** How the incoming song's speed has to change. */
export function speedWords(fit: PairFit): string {
  if (!fit.beatMatch) return 'speeds too far apart to blend';
  const by = Math.round(Math.abs(fit.tempoPercent));
  const change = by === 0 ? '' : `${by}% ${fit.tempoPercent > 0 ? 'faster' : 'slower'}`;
  if (fit.metric !== 'same') return [`counted at ${fit.metric} speed`, change].filter(Boolean).join(', ');
  return change || 'same speed';
}

/** Only worth a mention when people would notice. */
export function energyWords(fit: PairFit): string | null {
  return Math.abs(fit.energyDelta) < 2 ? null : fit.energyDelta > 0 ? 'more energy' : 'less energy';
}

/** "same key · 2% faster · more energy" */
export function reasons(fit: PairFit): string {
  return [keyWords(fit), speedWords(fit), energyWords(fit)].filter(Boolean).join(' · ');
}

/** 1–4, for four dots or bars beside the word. */
export function strength(fit: PairFit): 1 | 2 | 3 | 4 {
  return ({ hard: 1, tricky: 2, good: 3, great: 4 } as const)[fit.grade];
}
