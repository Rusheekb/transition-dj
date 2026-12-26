import { useEffect } from 'react';
import { useDesk } from '../../set/hooks';
import { currentSet, pairKey } from '../../set/model';

/** The part of the page where the arrow keys go through the transitions instead of scrolling. */
const INSIDE = '.songs, .player, .follow';

/** Where typing goes, or where keys have a meaning of their own. */
const TYPING = 'input, textarea, select, dialog, summary, iframe, [contenteditable]';

/** Keys that are pressed to get somewhere, after which the space bar belongs to whatever has the focus. */
const WALKING = new Set(['Tab', 'Home', 'End', 'PageUp', 'PageDown']);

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
    const song = (id: string) => `[data-song="${CSS.escape(id)}"]`;

    /**
     * After a click the space bar plays and stops, whatever was clicked, as in
     * any player. For somebody who walks through the page with Tab it presses
     * the button it is on, as on any page.
     */
    let clicked = true;
    const isSpace = (e: KeyboardEvent) => e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const spaceIsPlay = (target: Element) => {
      if (target.closest(TYPING)) return false;
      const free = target === document.body || target === document.documentElement;
      return free || (clicked && target.closest(INSIDE) !== null) || target.id === 'play';
    };

    const onPointer = (e: PointerEvent) => {
      clicked = true;
      // Safari does not give the focus to a button that is clicked, and the keys start from there.
      const button = e.target instanceof Element ? e.target.closest<HTMLElement>('button, a[href]') : null;
      if (button?.closest(INSIDE) && !button.matches(':disabled')) button.focus({ preventScroll: true });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      // A button is pressed when the space bar is let go, so that has to be kept from it as well.
      if (isSpace(e) && e.target instanceof Element && spaceIsPlay(e.target)) e.preventDefault();
    };

    const onKey = (e: KeyboardEvent) => {
      if (WALKING.has(e.key)) clicked = false;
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
      if (isSpace(e)) {
        if (!spaceIsPlay(target)) return;
        e.preventDefault();
        if (!e.repeat) run.toggle();
        return;
      }
      const free = target === document.body || target === document.documentElement;
      const inside = target.closest(INSIDE) !== null;
      if (e.key === 'Escape') {
        if (session.player.get().phase === 'idle' && !run.get().starting) return;
        run.stop();
        e.preventDefault();
        return;
      }
      if (!free && !inside) return;
      const row = target.closest<HTMLElement>('[data-song]')?.dataset.song;
      const onJoin = target.closest('[data-join]') !== null;
      const { order } = currentSet(session.store.get());

      if (e.altKey) {
        if (!row || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !order.includes(row)) return;
        const up = e.key === 'ArrowUp';
        if (!e.repeat) run.move(row, e.shiftKey ? (up ? 0 : order.length - 1) : order.indexOf(row) + (up ? -1 : 1));
        follow(() => song(row));
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (!e.repeat) {
          const right = e.key === 'ArrowRight';
          if (right) e.shiftKey ? run.alsoWorks() : run.keep();
          else if (e.shiftKey) run.reject();
          else run.another();
          if (onJoin) follow(here);
        }
      } else if (e.shiftKey) return;
      else if (inside && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (!e.repeat) run.step(e.key === 'ArrowDown' ? 1 : -1);
        if (!target.closest('.player')) follow(here);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && row && order.includes(row)) {
        const after = order[order.indexOf(row) + 1] ?? order[order.indexOf(row) - 1];
        if (!e.repeat) run.aside(row);
        follow(() => (after ? song(after) : null));
      } else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('pointerdown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerdown', onPointer);
    };
  }, [off, run, session]);
}
