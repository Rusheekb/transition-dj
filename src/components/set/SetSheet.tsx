import { useState } from 'react';
import { plural } from '../../lib/format';
import { ARC_NAME, type ArcId } from '../../lib/order';
import { setCsv, shareHash } from '../../set/exports';
import { useDesk, useHistory, useWorkspace } from '../../set/hooks';
import { copySet, createSet, currentSet, deleteSet, openSet, renameSet, setOrder } from '../../set/model';
import type { Settings } from '../../set/settings';
import { listeningTime } from '../../set/words';
import { Icon } from './icons';
import { Sheet } from './Sheet';
import { copySetList, copyText, saveFile } from './takeAway';
import { useUi } from './ui';

/** All about the set as a whole: its name, its order, taking it elsewhere, and how the page behaves. */

const SWITCHES: { name: keyof Settings; label: string; more: string }[] = [
  { name: 'goOn', label: 'Go on by itself', more: 'When a transition has ended, the next one starts. It never stops to ask.' },
  { name: 'onlyPlay', label: 'Play only when I press Play', more: 'Answers move on to the next one without playing it.' },
  { name: 'numbers', label: 'Show speed and key', more: 'In beats per minute and as Camelot numbers, next to each song.' },
  { name: 'keepPitch', label: 'Keep the pitch of songs that change speed', more: 'Like key lock on a DJ player. Off, a faster song also sounds higher.' },
];

const ARCS = Object.keys(ARC_NAME) as ArcId[];

/** A button that says for a moment that it has done its work. */
function Doing({ label, done, go }: { label: string; done: string; go: () => Promise<boolean> }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  return (
    <button
      type="button"
      className="button"
      onClick={() =>
        void go().then((ok) => {
          setState(ok ? 'done' : 'failed');
          setTimeout(() => setState('idle'), 2500);
        })
      }
    >
      <span aria-live="polite">{state === 'done' ? done : state === 'failed' ? 'The browser did not allow it' : label}</span>
    </button>
  );
}

export function SetSheet() {
  const { session, run } = useDesk();
  const { close, settings, change } = useUi();
  const ws = useWorkspace();
  const { saved } = useHistory();
  const set = currentSet(ws);
  const [name, setName] = useState(set.name);
  const { store } = session;
  const songs = set.order.length;
  const act = (label: string, go: Parameters<typeof store.act>[1]) => {
    session.player.stop();
    store.act(label, go);
    session.finder.start();
  };
  const rename = () => {
    if (name.trim() && name.trim() !== set.name) store.act(`Renamed the set`, (w) => renameSet(w, name));
    else setName(set.name);
  };
  const fileName = set.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'set';

  return (
    <Sheet
      title="This set"
      onClose={() => {
        rename();
        close();
      }}
    >
      <label className="field sheet-name">
        <span>Name</span>
        <input
          type="text"
          value={name}
          maxLength={80}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </label>

      <section>
        <h3>Take it with you</h3>
        <div className="sheet-actions">
          <Doing label="Copy the set list" done="Copied" go={() => copySetList(store.get())} />
          <Doing label="Copy a link to this set" done="Link copied" go={() => copyText(`${window.location.href.split('#')[0]}${shareHash(store.get())}`)} />
          <button type="button" className="button" disabled={!songs} onClick={() => saveFile(`${fileName}.csv`, setCsv(store.get()), 'text/csv;charset=utf-8')}>
            Save as a spreadsheet
          </button>
        </div>
        <p className="fine">
          The link holds the names and the order of the songs, and which transitions work. It opens the same set on another device. No sound is in it, so your own files have to be added there again.
        </p>
      </section>

      <section>
        <h3>Its order</h3>
        <div className="sheet-actions">
          <label className="field">
            <span>Energy through the set</span>
            <select
              value={set.arc}
              onChange={(e) => {
                const arc = e.target.value as ArcId;
                if (set.auto) run.arrange(arc);
                else store.act('Changed the shape', (w) => setOrder(w, currentSet(w).order, arc));
              }}
            >
              {ARCS.map((arc) => (
                <option key={arc} value={arc}>
                  {ARC_NAME[arc]}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="button" disabled={songs < 3} onClick={() => run.arrange()}>
            Put the songs in the best order
          </button>
          <button type="button" className="button" disabled={songs < 2} onClick={() => run.usePastedOrder()}>
            Use the order I pasted
          </button>
        </div>
        <p className="fine">Transitions that you said work stay together. Hearing all {plural(Math.max(0, songs - 1), 'transition')} takes {listeningTime(Math.max(1, songs - 1))}.</p>
      </section>

      <section>
        <h3>Your sets</h3>
        {ws.sets.length > 1 && (
          <ul className="sets" role="list">
            {ws.sets.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="button"
                  aria-pressed={s.id === set.id}
                  onClick={() => {
                    if (s.id === set.id) return;
                    act(`Opened “${s.name}”`, (w) => openSet(w, s.id));
                    setName(s.name);
                  }}
                >
                  {s.id === set.id && <Icon name="check" size={14} />}
                  {s.name}
                  <span className="fine">{plural(s.order.length, 'song')}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="sheet-actions">
          <button
            type="button"
            className="button"
            onClick={() => {
              act('Started a new set', (w) => createSet(w));
              close();
            }}
          >
            Start a new set
          </button>
          <button
            type="button"
            className="button"
            disabled={!songs}
            onClick={() => {
              act('Made a copy of the set', copySet);
              setName(currentSet(store.get()).name);
            }}
          >
            Copy this set
          </button>
          <button
            type="button"
            className="button"
            onClick={() => {
              act(`Deleted “${set.name}”`, (w) => deleteSet(w, set.id));
              close();
            }}
          >
            Delete this set
          </button>
        </div>
        <p className="fine">
          {saved
            ? 'Your sets are saved in this browser only. Safari removes them after 7 days without a visit, so keep a copy of what matters.'
            : 'This browser is not letting the page keep anything, so your sets are gone when you close it. Copy a link to keep one.'}
        </p>
      </section>

      <section>
        <h3>How this page behaves</h3>
        {SWITCHES.map((s) => (
          <label key={s.name} className="check sheet-check">
            <input type="checkbox" checked={settings[s.name]} onChange={(e) => change({ [s.name]: e.target.checked })} />
            <span>
              {s.label}
              <small>{s.more}</small>
            </span>
          </label>
        ))}
      </section>

      <section className="keys">
        <h3>Keys</h3>
        <dl>
          <dt>Space</dt>
          <dd>Play or stop</dd>
          <dt>→</dt>
          <dd>Works</dd>
          <dt>←</dt>
          <dd>Try another</dd>
          <dt>↓ ↑</dt>
          <dd>Next or previous transition, once you are in the list</dd>
          <dt>Alt + ↓ ↑</dt>
          <dd>Move the song you are on</dd>
          <dt>Delete</dt>
          <dd>Set the song you are on aside</dd>
          <dt>Ctrl or ⌘ + Z</dt>
          <dd>Undo</dd>
          <dt>Ctrl or ⌘ + V</dt>
          <dd>Add what you copied, anywhere on the page</dd>
        </dl>
      </section>
    </Sheet>
  );
}
