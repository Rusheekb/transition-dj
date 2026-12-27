import { putIn } from './bring';
import type { Desk } from './hooks';
import { currentSet, placeSong, songInSet, type NewSong } from './model';

/**
 * Hear one song go into another, from anywhere on the page. Call it from a press.
 *
 * Whichever of the two is not in the set yet is put there: the first at the end,
 * the second with the songs set aside, where it stays until somebody says that it
 * works. Returns false when there is nothing to hear.
 */
export function hear({ session, run }: Desk, first: string | NewSong, second: NewSong): boolean {
  const { store } = session;
  const idOf = (song: NewSong, where: 'order' | 'crate') => putIn(session, [song], where).added[0] ?? songInSet(store.get(), song);
  const from = typeof first === 'string' ? first : idOf(first, 'order');
  const to = idOf(second, 'crate');
  const { order, crate } = currentSet(store.get());
  // The example songs leave when the first song of the person's own comes in.
  if (!from || !to || from === to || ![...order, ...crate].includes(from)) return false;
  // One that was set aside takes a place in the set again: something is to come after it.
  if (!order.includes(from)) store.act(`Added “${store.get().songs[from].title}”`, (ws) => placeSong(ws, from, order.length));
  if (order[order.indexOf(from) + 1] === to) run.playAt(from, to);
  else run.tryOut(to, from);
  return true;
}
