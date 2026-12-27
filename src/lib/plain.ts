/** Letters of their own that people without the keyboard for them write as others. */
const WRITTEN: Record<string, string> = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/**
 * Lower case and without accents, so that "MO" finds MØ and "Kolsch" finds
 * Kölsch.
 */
export function plainLetters(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[øæœßłđðþı]/g, (letter) => WRITTEN[letter]);
}
