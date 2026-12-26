import { useEffect } from 'react';
import { useDesk } from '../../set/hooks';
import { currentSet, pairKey } from '../../set/model';

/** The part of the page where up and down go through the transitions instead of scrolling. */
const INSIDE = '.songs, .player, .follow';

/** Where typing goes, or where keys have a meaning of their own. */
const TYPING = 'input, textarea, select, dialog, summary, iframe, [contenteditable]';

/**
 * Working through a set without letting go of the keyboard. No letters or
 * digits, which people who speak to their computer would set off by accident.
 */
export function useKeys(off: boolean): void {
  const { run, session } = useDesk();
  useEffect(() => {
    if (off) return;
    /** Changing the set replaces what had the focus, so it is given to what took its place. */
    const follow = (selector: () => string | null) =>
      requestAnimationFrame(() => {
        const wanted = selector();
        const target = wanted && document.querySelector<HTMLElement>(wanted);
        if (target && target !== document.activeElement) target.focus({ preventScroll: true });
      });
    const here = () => {
      const { at, over } = run.get();
      return at && !over ? `[data-join="${CSS.escape(pairKey(at.from, at.to))}"]` : null;
    };

    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : document.body;
      if (e.defaultPrevented || e.isComposing || target.closest(TYPING)) return;
      const command = e.ctrlKey || e.metaKey;
      if (command) {
        if (e.altKey) return;
        const letter = e.key.toLowerCase();
        if (letter === 'z' && !e.shiftKey) run.undo();
        else if ((letter === 'z' && e.shiftKey) || letter === 'y') run.redo();
        else return;
        e.preventDefault();
        return;
      }
      const free = target === document.body || target === document.documentElement;
      const inside = target.closest(INSIDE) !== null;
      if (!free && !inside) return;
      const row = target.closest<HTMLElement>('[data-song]')?.dataset.song;
      const onJoin = target.closest('[data-join]') !== null;
      const { order } = currentSet(session.store.get());

      if (e.altKey) {
        if (!row || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !order.includes(row)) return;
        run.move(row, order.indexOf(row) + (e.key === 'ArrowUp' ? -1 : 1));
        follow(() => `[data-song="${CSS.escape(row)}"]`);
      } else if (e.shiftKey) return;
      else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (e.repeat) return;
        if (e.key === 'ArrowRight') run.keep();
        else run.another();
        if (onJoin) follow(here);
      } else if (inside && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        run.step(e.key === 'ArrowDown' ? 1 : -1);
        if (!target.closest('.player')) follow(here);
      } else if (e.key === ' ' && free) {
        if (e.repeat) return;
        run.toggle();
      } else if (e.key === 'Escape') {
        if (session.player.get().phase === 'idle' && !run.get().starting) return;
        run.stop();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && row && order.includes(row)) {
        const after = order[order.indexOf(row) + 1] ?? order[order.indexOf(row) - 1];
        run.aside(row);
        follow(() => (after ? `[data-song="${CSS.escape(after)}"]` : null));
      } else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [off, run, session]);
}
