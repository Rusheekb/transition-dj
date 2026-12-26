import { createContext, useContext } from 'react';
import type { IntakeSong } from '../../lib/intake';
import type { Settings } from '../../set/settings';

/** What is open on the set page, and what it has to say. Not part of the set, so not saved. */

export type Panel =
  | { kind: 'song'; id: string }
  | { kind: 'set' }
  | { kind: 'follow' }
  | { kind: 'playlists'; playlists: { name: string; songs: IntakeSong[] }[] };

export interface Notice {
  lines: string[];
  /** The last step can be taken back from here. */
  undo?: boolean;
  tone?: 'plain' | 'bad';
  /** Something else that can be done about it. */
  offer?: { label: string; go: () => void };
}

export interface Ui {
  panel: Panel | null;
  open: (panel: Panel) => void;
  close: () => void;
  notice: Notice | null;
  tell: (notice: Notice | null) => void;
  settings: Settings;
  change: (change: Partial<Settings>) => void;
  /** Bring in whatever was pasted or typed. Returns false when there was nothing in it. */
  bringText: (text: string, html?: string) => boolean;
  bringFiles: (files: File[], onto?: string) => void;
  /** Look at two songs on the page with the two decks. */
  onDecks: (from: string, to: string) => void;
}

export const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('This part of the page needs a UiContext around it.');
  return ui;
}
