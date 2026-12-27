import { useEffect, useRef } from 'react';
import { useDesk } from '../../set/hooks';
import { currentSet, pairKey } from '../../set/model';
import { TOO_SOON_MS } from '../../set/press';
import { focusSoon, giveFocus, movedByPage } from './focus';

/** The part of the page where the arrow keys go through the transitions instead of scrolling. */
const FOLLOW = '.set-follow, .follow-in-place';
const INSIDE = `.songs, .player, ${FOLLOW}`;

/** Where typing goes, or where keys have a meaning of their own. */
const TYPING = 'input, textarea, select, dialog, summary, iframe, [contenteditable]';

/** Keys that are pressed to get somewhere, after which the space bar belongs to whatever has the focus. */
const WALKING = new Set(['Tab', 'Home', 'End', 'PageUp', 'PageDown']);

/** A button that is clicked gets the focus within this time. */
const CLICK_MS = 500;
/** As far as a finger strays between two taps on the same place. */
const SAME_PLACE_PX = 24;

/**
 * Working through a set without letting go of the keyboard. No letters or
 * digits, which people who speak to their computer would set off by accident.
 */
export function useKeys(off: boolean): void {
  const { run, session } = useDesk();
  // How somebody got to where they are counts in a dialog too, and after it is closed.
  const silent = useRef(off);
  silent.current = off;
  useEffect(() => {
    // Changing the set replaces what had the focus, so it is given to what took its place.
    const song = (id: string) => `[data-song="${CSS.escape(id)}"]`;
    /** To the transition that is on the player now. In a narrow window the list of what could follow may stand in the place of the set. */
    const toHere = () => {
      const { at, over } = run.get();
      if (at && !over) focusSoon(`[data-join="${CSS.escape(pairKey(at.from, at.to))}"]`, '#follow-title');
    };

    /**
     * After a click the space bar plays and stops, whatever was clicked, as in
     * any player, and so it does after a key that has moved a song. For somebody
     * who walks through the page with Tab, or with the keys of a screen reader,
     * it presses the button it is on, as on any page.
     */
    let clicked = false;
    let clickedAt = -Infinity;
    const isSpace = (e: KeyboardEvent) => e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const spaceIsPlay = (target: Element) => {
      if (target.closest(TYPING)) return false;
      const free = target === document.body || target === document.documentElement;
      return free || (clicked && target.closest(INSIDE) !== null) || target.id === 'play';
    };

    /**
     * A second tap on the same place can hit a button that was not there at the
     * first one, because the player has changed in between. It was meant for the
     * button that has gone.
     */
    let pressed: { button: Element | null; x: number; y: number; at: number } = { button: null, x: 0, y: 0, at: -Infinity };
    const onClick = (e: MouseEvent) => {
      // Safari does not give the focus to a button that is clicked, and the keys start from there.
      const any = e.target instanceof Element ? e.target.closest('button, a[href]') : null;
      if (e.detail > 0 && any?.closest(INSIDE) && any !== document.activeElement) giveFocus(any);
      const button = any?.closest('.player') ? any : null;
      if (!button) return;
      const at = performance.now();
      // A key has no place, but it presses whatever took the focus over from the button that has gone.
      const again = e.detail === 0 ? pressed.button?.isConnected === false : Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < SAME_PLACE_PX;
      if (button !== pressed.button && again && at - pressed.at < TOO_SOON_MS) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      pressed = { button, x: e.clientX, y: e.clientY, at };
    };

    const onFocus = () => {
      if (movedByPage() || performance.now() - clickedAt < CLICK_MS) return;
      // Whoever goes to another button by themselves means that one.
      clicked = false;
      pressed.at = -Infinity;
    };

    const onPointer = () => {
      clicked = true;
      clickedAt = performance.now();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      // A button is pressed when the space bar is let go, so that has to be kept from it as well.
      if (!silent.current && isSpace(e) && e.target instanceof Element && spaceIsPlay(e.target)) e.preventDefault();
    };

    const onKey = (e: KeyboardEvent) => {
      if (WALKING.has(e.key)) clicked = false;
      const target = e.target instanceof Element ? e.target : document.body;
      if (silent.current || e.defaultPrevented || e.isComposing) return;
      // Music can be stopped from anywhere, also in the middle of typing.
      if (e.key === 'Escape' && !target.closest('dialog, select, iframe')) {
        if (session.player.get().phase === 'idle' && !run.get().starting) return;
        run.stop();
        e.preventDefault();
        return;
      }
      if (target.closest(TYPING)) return;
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
      // A browser presses a button again and again for as long as the key is held, and what comes next has not been heard yet.
      if (e.key === 'Enter' && e.repeat) return e.preventDefault();
      const free = target === document.body || target === document.documentElement;
      const inside = target.closest(INSIDE) !== null;
      if (!free && !inside) return;
      const row = target.closest<HTMLElement>('[data-song]')?.dataset.song;
      // What answers change is the lists. In the player, buttons stay where they are.
      const inList = target.closest(`[data-join], ${FOLLOW}`) !== null;
      const { order } = currentSet(session.store.get());

      if (e.altKey) {
        if (!row || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !order.includes(row)) return;
        const up = e.key === 'ArrowUp';
        if (!e.repeat) run.move(row, e.shiftKey ? (up ? 0 : order.length - 1) : order.indexOf(row) + (up ? -1 : 1));
        clicked = true;
        focusSoon(song(row));
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        if (!run.asking()) return;
        if (!e.repeat) {
          const right = e.key === 'ArrowRight';
          if (right) e.shiftKey ? run.alsoWorks() : run.keep();
          else if (e.shiftKey) run.reject();
          else run.another();
          if (inList) toHere();
        }
      } else if (e.shiftKey) return;
      else if (inside && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (!e.repeat) run.step(e.key === 'ArrowDown' ? 1 : -1);
        if (!target.closest('.player')) toHere();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && row && order.includes(row)) {
        const after = order[order.indexOf(row) + 1] ?? order[order.indexOf(row) - 1];
        if (!e.repeat) run.aside(row);
        clicked = true;
        if (after) focusSoon(song(after));
      } else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('click', onClick, { capture: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('click', onClick, { capture: true });
    };
  }, [run, session]);
}
