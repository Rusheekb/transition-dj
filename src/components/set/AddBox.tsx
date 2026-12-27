import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useMedia } from '../../set/hooks';
import { Icon } from './icons';
import { useUi } from './ui';

const FILES = 'audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif,.txt,.csv,.tsv,.m3u,.m3u8,.xml,.nml,.json';

/** Something that is plainly more than one song name being typed. */
const isWhole = (text: string): boolean => /\n/.test(text.trim()) || /^https?:\/\/\S+$/i.test(text.trim());

const canReadClipboard = typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function';
/** No keyboard and no hovering: a phone or a tablet. */
export const TOUCH = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const PASTE_KEYS = mac ? '⌘V' : 'Ctrl+V';

/** Where songs come in: paste, type or choose files. Large on an empty page, one line once there is a set. */
export function AddBox({ large }: { large: boolean }) {
  const { bringText, bringFiles, tell } = useUi();
  const [text, setText] = useState('');
  const [trouble, setTrouble] = useState<string | null>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const narrow = useMedia('(max-width: 720px)');

  const add = (wanted: string, html = '') => {
    setTrouble(null);
    if (!wanted.trim() && !html) return;
    if (bringText(wanted, html)) setText('');
    // What could not be read goes back into the box, to be put right.
    else setText(wanted);
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    const plain = e.clipboardData.getData('text/plain');
    if (files.length && !plain) {
      e.preventDefault();
      bringFiles(files);
    } else if (!text.trim() && isWhole(plain)) {
      e.preventDefault();
      add(plain, e.clipboardData.getData('text/html'));
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    add(text);
  };

  const pasteNow = async () => {
    setTrouble(null);
    tell(null);
    try {
      const read = await navigator.clipboard.readText();
      if (read.trim()) return add(read);
      setTrouble('There is no text to paste. Copy your list of songs first.');
    } catch {
      setTrouble(TOUCH ? 'The browser did not hand over what you copied. Press and hold in the box, then choose Paste.' : `The browser did not hand over what you copied. Press ${PASTE_KEYS} here instead.`);
    }
    boxRef.current?.focus();
  };

  return (
    <form
      className={`add ${large ? 'add-large' : ''}`}
      id="add"
      onSubmit={(e) => {
        e.preventDefault();
        add(text);
      }}
    >
      <label htmlFor={id}>{large ? 'Your songs, one per line' : 'Add songs'}</label>
      <textarea
        id={id}
        ref={boxRef}
        value={text}
        rows={large ? 3 : 1}
        placeholder={large ? 'Fisher - Losing It\nBicep - Glue\nhttps://music.apple.com/…' : narrow ? 'Add songs' : 'Paste a list or links, or type one and press Enter'}
        autoComplete="off"
        autoCapitalize="words"
        spellCheck={false}
        aria-describedby={trouble ? `${id}-trouble` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setTrouble(null);
        }}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
      />
      <div className="add-buttons">
        {text.trim() ? (
          <button type="submit" className="button button-primary">
            {large ? 'Find these songs' : 'Add'}
          </button>
        ) : (
          canReadClipboard && (
            <button type="button" className={`button ${large ? 'button-primary' : ''}`} onClick={() => void pasteNow()}>
              Paste
            </button>
          )
        )}
        <button type="button" className="button" onClick={() => filesRef.current?.click()}>
          {large ? 'Choose files' : 'Files'}
          {!large && <span className="visually-hidden">: choose music or a playlist file</span>}
        </button>
        <input
          ref={filesRef}
          type="file"
          multiple
          accept={FILES}
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) bringFiles(files);
          }}
        />
      </div>
      {trouble && (
        <p className="add-trouble" id={`${id}-trouble`} role="alert">
          {trouble}
        </p>
      )}
    </form>
  );
}

/** What can be pasted, and how to get a playlist out of an app that does not hand it over. */
export function HowToBring() {
  return (
    <details className="how">
      <summary>
        <Icon name="open" size={14} /> How to bring a whole playlist
      </summary>
      <dl>
        <dt>Spotify</dt>
        <dd>
          Export the playlist at{' '}
          <a href="https://exportify.app/" target="_blank" rel="noreferrer">
            exportify.app
          </a>{' '}
          and choose the file here. Or, in the desktop app, click one song, press {mac ? '⌘A and ⌘C' : 'Ctrl+A and Ctrl+C'}, and paste here.
        </dd>
        <dt>Apple Music</dt>
        <dd>On a Mac, select the songs in Music, choose Edit, then Copy, and paste here. Links to songs and albums can be pasted as they are.</dd>
        <dt>rekordbox, Traktor, Serato</dt>
        <dd>Export the playlist as text, CSV, M3U or XML and choose the file here.</dd>
        <dt>YouTube, SoundCloud, Beatport and others</dt>
        <dd>Paste the links to the songs, or a tracklist as text. Numbers and times in front of the names do no harm.</dd>
        <dt>Shazam</dt>
        <dd>Share a song from the app and paste it here. Your library as a CSV file works too.</dd>
        <dt>Your own music files</dt>
        <dd>Drop them anywhere on this page, or choose them with the button for files. They are mixed near their real beginning and end, and they stay on this device.</dd>
      </dl>
    </details>
  );
}
