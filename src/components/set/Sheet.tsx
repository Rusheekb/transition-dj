import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { usePlayerState, useRunState, useWorkspace } from '../../set/hooks';
import { fromFoundSong } from '../../set/bring';
import type { SetSong } from '../../set/model';
import { byPage, focusSoon, giveFocus } from './focus';
import { Icon } from './icons';
import { Credits } from './PlayerBar';

interface Props {
  title: string;
  /** What a question in the title is about, for those who hear it read out. */
  about?: string;
  /** Something short beside the title. */
  note?: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons that stay in view at the bottom. */
  foot?: ReactNode;
  /** The song this is about. */
  song?: SetSong;
}

/** Something opened on top of the page: from the bottom on a phone, in the middle on a computer. */
export function Sheet({ title, about, note, onClose, children, foot, song }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const outside = useRef(false);

  // Before it is taken off the page, because closing is what puts the focus back where it was.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) byPage(() => dialog.showModal());
    return () => {
      byPage(() => dialog.close());
      // The button that opened it may have gone meanwhile.
      requestAnimationFrame(() => document.activeElement === document.body && focusSoon('#play', '.the-end .button', '.set-name'));
    };
  }, []);

  // The question is about another song now, and the button that was pressed has gone with the one before.
  const asked = useRef(about);
  useEffect(() => {
    if (asked.current !== about) giveFocus(heading.current);
    asked.current = about;
  }, [about]);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A press on the dimmed page around it. Not before the finger is lifted: that would press whatever lies behind.
      onPointerDown={(e) => {
        outside.current = e.target === ref.current;
      }}
      onClick={(e) => {
        if (outside.current && e.target === ref.current) onClose();
      }}
    >
      <div className="sheet-inner">
        <header className="sheet-head">
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {title}
            {about && <span className="visually-hidden"> {about}</span>}
          </h2>
          {note && <span className="sheet-note">{note}</span>}
          <button type="button" className="square-button" onClick={onClose} aria-label="Close">
            <Icon name="cross" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        <Sources song={song} />
        {foot && <footer className="sheet-foot">{foot}</footer>}
        <Said />
      </div>
    </dialog>
  );
}

/**
 * Where what is playing comes from. The player is covered now, and Apple wants
 * this in view for as long as there is sound, so it does not scroll away. While
 * nothing plays it is about the song that is looked at.
 */
function Sources({ song }: { song: SetSong | undefined }) {
  const { now, phase } = usePlayerState();
  const { songs } = useWorkspace();
  if (!now || phase === 'idle') return <Credits songs={[song]} short />;
  if (now.kind === 'recording') return <Credits songs={[{ id: now.id, ...fromFoundSong(now.recording) }]} short />;
  return <Credits songs={now.kind === 'pair' ? [songs[now.from], songs[now.to]] : [songs[now.id]]} short />;
}

/** While this is open, the rest of the page is out of reach for a screen reader, the line where things are said included. */
function Said() {
  const { said } = useRunState();
  const [before] = useState(said.n);
  return (
    <p className="visually-hidden" role="status">
      {said.n > before ? said.text : ''}
      {said.n % 2 ? '\u00a0' : ''}
    </p>
  );
}
