import { createContext, useContext, useSyncExternalStore } from 'react';
import type { Finder } from './finder';
import type { Workspace } from './model';
import type { PlayerState } from './player';
import type { Run, RunState } from './run';
import type { Session } from './session';
import type { SetStore } from './store';

/** How the parts of the set page get at the set, the search and the sound. */

export interface Desk {
  session: Session;
  run: Run;
}

export const DeskContext = createContext<Desk | null>(null);

export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error('This part of the page needs a DeskContext around it.');
  return desk;
}

export function useWorkspace(): Workspace {
  const { store } = useDesk().session;
  return useSyncExternalStore(store.subscribe, store.get);
}

/** What Undo and Redo would do, and whether this browser keeps the set. */
export function useHistory(): { undo: string | null; redo: string | null } & Pick<SetStore, 'saved' | 'trouble'> {
  const { store } = useDesk().session;
  const undo = useSyncExternalStore(store.subscribe, () => store.undoLabel);
  const redo = useSyncExternalStore(store.subscribe, () => store.redoLabel);
  const saved = useSyncExternalStore(store.subscribe, () => store.saved);
  const trouble = useSyncExternalStore(store.subscribe, () => store.trouble);
  return { undo, redo, saved, trouble };
}

export function useRunState(): RunState {
  const { run } = useDesk();
  return useSyncExternalStore(run.subscribe, run.get);
}

export function usePlayerState(): PlayerState {
  const { player } = useDesk().session;
  return useSyncExternalStore(player.subscribe, player.get);
}

/** The search, looked at again whenever it has found something out. */
export function useFinder(): Finder {
  const { finder } = useDesk().session;
  useSyncExternalStore(finder.subscribe, finder.version);
  return finder;
}

/** The session, looked at again whenever a file has been read. */
export function useSessionNews(): Session {
  const { session } = useDesk();
  useSyncExternalStore(session.subscribe, session.version);
  return session;
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => window.matchMedia(query).matches,
  );
}
