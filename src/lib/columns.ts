import { camelotLabel, readKey } from './camelot';

/**
 * What stands in front of the names in a list.
 *
 * People number their songs in every possible way, and DJ programs put the key
 * and the tempo before the name. One line alone does not tell whether "50 Cent"
 * is the fiftieth song of somebody called Cent. The lines around it do.
 */

interface Row {
  place: string;
  rest: string;
  notes: string[];
}

interface Front {
  row: Row;
  /** The side of a record: "a" in "A1". */
  side: string;
  n: number;
  rest: string;
}

/** "01 ", "1.", "(1)", "[01]", "#1", "1 |", "A1.", "Track 1:", or a cell of its own. A time such as "1:02:10" is none. */
const PLACE = /^[\s•*·▶►>–—-]*(?:(?:track|no|nr)\b\.?\s*)?[[(#]*([a-h]?)(\d{1,3})(?!:\d\d)[\s.)\]|:/–—-]+(?=\S)/i;
/** "124 ", "[124.5]", "124 BPM - ". */
const TEMPO = /^\s*[[(]*(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:bpm\b)?[\])]*[\s|:/–—-]+(?=\S)/i;
/** "8A ", "[08A]", "8A | ", and "1m" the way other programs write it. */
const KEY = /^\s*[[(]*0?((?:1[0-2]|[1-9])[abdm])[\])]*[\s|:/–—-]+(?=\S)/i;
/** The same for a line on its own, where only "8A - Artist - Song" is clear enough. */
const KEY_ALONE = /^\s*0?((?:1[0-2]|[1-9])[ab])\s+[-–—]\s+(?=.*\s[-–—]\s)/i;

const isTempo = (n: number): boolean => n >= 60 && n <= 200;
const most = (part: number, whole: number): boolean => part >= whole * 0.7;

/** Whether one number is followed by the other: 3 by 4, A2 by A3, A3 by B1. */
const goesOn = (a: Front | undefined, b: Front | undefined): boolean => !!a && !!b && (a.side === b.side ? b.n === a.n + 1 : b.side > a.side && b.n === 1);
const goesDown = (a: Front | undefined, b: Front | undefined): boolean => !!a && !!b && a.side === b.side && b.n === a.n - 1;
/** The second part of a set, or the second disc, counts from one again. */
const startsAgain = (a: Front, b: Front): boolean => a.side === b.side && a.n > 1 && b.n === 1;

/** Take the numbers off that count the songs, and write them in the one way that every reader of a line knows. */
function takePlaces(rows: Row[]): boolean {
  const fronts = rows.flatMap((row): Front[] => {
    const tempo = TEMPO.exec(row.rest)?.[1] ?? '';
    const found = PLACE.exec(row.rest);
    if (!found || (/[.,]/.test(tempo) && isTempo(parseFloat(tempo)))) return [];
    return [{ row, side: found[1].toLowerCase(), n: Number(found[2]), rest: row.rest.slice(found[0].length) }];
  });
  if (fronts.length < 3) return false;
  const pairs = fronts.slice(1).map((b, i): [Front, Front] => [fronts[i], b]);
  const up = pairs.filter(([a, b]) => goesOn(a, b)).length;
  const back = pairs.filter(([a, b]) => goesDown(a, b)).length;
  const inStep = (next: typeof goesOn) => fronts.filter((f, i) => next(fronts[i - 1], f) || next(f, fronts[i + 1]));
  let found: Front[] = [];
  let down = false;
  const filled = rows.filter((row) => row.rest.trim()).length;
  // "2 Unlimited", "3 Of A Kind" and "4 Strings" follow each other in a list from A to Z. Numbers that count begin at one, or stand before most of the songs.
  if (fronts[0].n > 1 && !most(fronts.length, filled)) return false;
  // Some of the songs may have been taken out of the list since. Three names with numbers in them can look like that too.
  const gaps = fronts.length > 4 && pairs.every(([a, b]) => a.side === b.side && b.n > a.n) && fronts.at(-1)!.n - fronts[0].n <= fronts.length * 4 && fronts[0].n < 60;
  if (gaps && most(fronts.length, filled)) found = fronts;
  // A number in the words around the list does not stand in step with its neighbours.
  else if (up > 1 && most(up + pairs.filter(([a, b]) => startsAgain(a, b)).length, pairs.length)) found = inStep(goesOn);
  else if (back > 1 && most(back, pairs.length)) [found, down] = [inStep(goesDown), true];
  found.forEach((f, i) => {
    f.row.place = `${down ? f.n : i + 1}. `;
    f.row.rest = f.rest;
  });
  return found.length > 0;
}

/** Take a column of notes off, if most lines have it. What it says goes behind the name, where it can be read as before. */
function takeNotes(rows: Row[], front: RegExp, least: number, note: (text: string) => string | null): boolean {
  const found = rows.flatMap((row) => {
    const at = front.exec(row.rest);
    const says = at && note(at[1]);
    return at && says ? [{ row, says, rest: row.rest.slice(at[0].length) }] : [];
  });
  // The same number in front of every line may be a name: "50 Cent".
  if (found.length < least || !most(found.length, rows.filter((row) => row.rest.trim()).length) || new Set(found.map((f) => f.says)).size < 2) return false;
  for (const { row, says, rest } of found) {
    row.notes.push(says);
    row.rest = rest;
  }
  return true;
}

const camelot = (text: string): string => camelotLabel(readKey(text)!);

/** On many web pages the number stands in a box of its own. It is copied as a line of its own above the song. */
const ONLY_PLACE = /^\s*#?(\d{1,3})[.):]?\s*$/;

/** Put such numbers in front of the song below them, if they count the songs. */
function joinPlaces(lines: string[]): string[] {
  const own = lines.map((line) => ONLY_PLACE.exec(line)?.[1]);
  const n = own.flatMap((x) => (x ? [Number(x)] : []));
  if (n.length < 3 || n.some((x, i) => i > 0 && x !== n[i - 1] + 1) || lines.filter((line) => line.trim()).length < n.length * 2) return lines;
  let place = '';
  return lines.map((line, i) => {
    if (own[i]) place = `${own[i]}. `;
    if (own[i] || !line.trim()) return '';
    const joined = place + line;
    place = '';
    return joined;
  });
}

/** The lines of a list with nothing in front of the names but a number such as "3. ", and with key and tempo behind them. */
export function withoutColumns(written: string[]): string[] {
  const lines = joinPlaces(written);
  // "1️⃣" is a digit with two signs that draw the box around it.
  const rows = lines.map((line): Row => ({ place: '', rest: line.replace(/(\d)\uFE0F?\u20E3(?!\d)/g, '$1. ').replace(/(\d)\uFE0F?\u20E3/g, '$1'), notes: [] }));
  let counted = false;
  for (let i = 0; i < 4; i++) {
    if (!counted && takePlaces(rows)) counted = true;
    else if (!takeNotes(rows, KEY, 3, camelot) && !takeNotes(rows, TEMPO, 4, (text) => (isTempo(parseFloat(text)) ? `${text} BPM` : null))) break;
  }
  return rows.map(({ place, rest, notes }, i) => {
    const alone = KEY_ALONE.exec(rest);
    const name = alone ? rest.slice(alone[0].length) : rest;
    const all = alone ? [...notes, camelot(alone[1])] : notes;
    return place || all.length ? `${place}${name}${all.length ? ` (${all.join(', ')})` : ''}` : lines[i];
  });
}
