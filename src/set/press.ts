/** A second press this soon is a slip of the finger, about something nobody has heard yet. */
export const DOUBLE_PRESS_MS = 400;
/** In this time nobody can have judged what has only just begun, or read a button that has only just appeared. Hands that shake press again this late. */
export const TOO_SOON_MS = 900;

/**
 * Buttons that both play and stop. DJ programs load a song with a double click,
 * and tired people press twice: the second half of that is not meant to undo
 * the first.
 */
export class Presses {
  private last = { button: '', at: -Infinity };

  constructor(private now: () => number = () => performance.now()) {}

  /** Whether this press of a button comes right after another one of the same. */
  twice(button: string): boolean {
    const at = this.now();
    if (button === this.last.button && at - this.last.at < DOUBLE_PRESS_MS) return true;
    this.last = { button, at };
    return false;
  }
}

const page = new Presses();

/** The same for buttons that need nothing else from here. */
export const pressedTwice = (button: string): boolean => page.twice(button);
