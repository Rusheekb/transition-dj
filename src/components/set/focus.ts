/**
 * The page gives the focus to something by itself: to what has taken the place of
 * a button that has gone, or to where the next press belongs. When it moves in any
 * other way, somebody is walking through the page, which changes what the space
 * bar does.
 */
let moving = false;

/** For what moves it on the way, such as closing a dialog, which gives it back to where it was. */
export function byPage(go: () => void): void {
  moving = true;
  try {
    go();
  } finally {
    moving = false;
  }
}

/** Give it to this element. False when that is not there, or cannot take it. */
export function giveFocus(target: string | Element | null | undefined): boolean {
  const element = typeof target === 'string' ? document.querySelector(target) : target;
  if (!(element instanceof HTMLElement)) return false;
  byPage(() => element.focus({ preventScroll: true }));
  return document.activeElement === element;
}

/** Give it to the first of these that is there once the page has been drawn again. */
export const focusSoon = (...targets: string[]): void => void requestAnimationFrame(() => targets.some(giveFocus));

/** Whether it is the page that is moving it at this moment. */
export const movedByPage = (): boolean => moving;

/**
 * For a button that has nothing left to do after a press, such as Undo at the
 * first step. If it were disabled, the focus would be gone, and with it the place
 * of somebody who works with the keyboard.
 */
export const idleWhen = (idle: boolean, go: () => void) => ({ 'aria-disabled': idle || undefined, onClick: () => void (idle || go()) });
