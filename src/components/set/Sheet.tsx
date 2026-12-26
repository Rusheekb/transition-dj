import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useRunState } from '../../set/hooks';
import { Icon } from './icons';

interface Props {
  title: string;
  /** Something short beside the title. */
  note?: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons that stay in view at the bottom. */
  foot?: ReactNode;
}

/** Something opened on top of the page: from the bottom on a phone, in the middle on a computer. */
export function Sheet({ title, note, onClose, children, foot }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // Before it is taken off the page, because closing is what puts the focus back where it was.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => {
        // A press on the dimmed page around it.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="sheet-inner">
        <header className="sheet-head">
          <h2 id={titleId}>{title}</h2>
          {note && <span className="sheet-note">{note}</span>}
          <button type="button" className="square-button" onClick={onClose} aria-label="Close">
            <Icon name="cross" />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {foot && <footer className="sheet-foot">{foot}</footer>}
        <Said />
      </div>
    </dialog>
  );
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
