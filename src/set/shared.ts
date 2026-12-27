import { withoutExamples } from './bring';
import { applyShared, type SharedSet } from './exports';
import { addSongs, createSet, currentSet, openSet, renameSet, type DjSet, type Workspace } from './model';

const isEmpty = (set: DjSet): boolean => set.order.length + set.crate.length === 0;

/**
 * Open a set that came in a link: beside the sets that are here already, or in
 * the place of the example songs. `known`: it had been opened before.
 */
export function openShared(ws: Workspace, shared: SharedSet): { ws: Workspace; known: boolean } {
  const before = withoutExamples(ws);
  let next = isEmpty(currentSet(before)) ? renameSet(before, shared.name) : createSet(before, shared.name);
  // In the order it was sent in, which somebody has thought about.
  next = addSongs(next, shared.order, 'order').ws;
  next = addSongs(next, shared.crate, 'crate').ws;
  // Songs that are known keep their numbers, so a link that is opened once more makes a set that is here already.
  const songs = (s: DjSet) => [...s.order, '|', ...[...s.crate].sort()].join(' ');
  const same = ws.sets.find((s) => songs(s) === songs(currentSet(next)));
  // A later link to it may tell of more transitions that work.
  if (same) return { ws: applyShared(openSet(ws, same.id), shared), known: true };
  next = { ...next, sets: next.sets.map((s) => (s.id === next.current ? { ...s, auto: false } : s)) };
  return { ws: applyShared(next, shared), known: false };
}

/** What is said about it above the list. */
export function sharedWords(ws: Workspace, known: boolean): string {
  const { id, name } = currentSet(ws);
  if (known) return `The set in that link is here already. This is “${name}”.`;
  const others = ws.sets.some((s) => s.id !== id && !isEmpty(s));
  return `This is “${name}”, a set somebody sent you as a link.${others ? ' It is kept beside your own sets.' : ''}`;
}
