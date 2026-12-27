import { createContext, useContext } from 'react';
import type { IntakeSong } from '../../lib/intake';
import { onlyExamples } from '../../set/bring';
import { useMedia, useWorkspace } from '../../set/hooks';
import type { Settings } from '../../set/settings';

/** What is open on the set page, and what it has to say. Not part of the set, so not saved. */

export type Panel =
  /** `versions`: opened from the player, most likely because it is the wrong song. */
  | { kind: 'song'; id: string; versions?: boolean }
  | { kind: 'set' }
  | { kind: 'playlists'; playlists: { name: string; songs: IntakeSong[] }[] };

export interface Notice {
  lines: string[];
  /** The last step can be taken back from here. */
  undo?: boolean;
  tone?: 'plain' | 'bad';
  /** Something else that can be done about it. `instead`: it takes back the last step first. */
  offer?: { label: string; go: () => void; instead?: boolean };
}

/** A notice is about the set it was told in, and what it can take back is the step before it. */
export interface Told extends Notice {
  set: string;
  step: string | null;
}

export interface Ui {
  panel: Panel | null;
  open: (panel: Panel) => void;
  close: () => void;
  notice: Told | null;
  tell: (notice: Notice | null) => void;
  settings: Settings;
  change: (change: Partial<Settings>) => void;
  /** Bring in whatever was pasted or typed. Returns false when there was nothing in it. */
  bringText: (text: string, html?: string) => boolean;
  bringFiles: (files: File[], onto?: string) => void;
  /** In a narrow window: everything that could follow a song stands in the place of the running order. */
  following: boolean;
  /** Go there, or back. In a wide window it is beside the running order anyway, and only gets the focus. */
  follow: (open: boolean) => void;
  /** Look at two songs on the page with the two decks. */
  onDecks: (from: string, to: string) => void;
}

/** How much of the window something lies over: at the top the bar of an app that shows the page, at the bottom the player. */
export const covered = (): { top: number; bottom: number } => ({
  top: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar')) || 0,
  bottom: document.getElementById('player')?.offsetHeight ?? 0,
});

/** Whether every song shows its speed and key: as chosen, or where there is room, and on paper. The examples are for people who have never seen such numbers. */
export function useNumbers(): boolean {
  const { numbers } = useUi().settings;
  const roomy = useMedia('(min-width: 720px), print');
  return !onlyExamples(useWorkspace()) && (numbers === 'on' || (numbers === 'fits' && roomy));
}

export const UiContext = createContext<Ui | null>(null);

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error('This part of the page needs a UiContext around it.');
  return ui;
}
