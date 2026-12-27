import { useCallback, useEffect, useRef, useState } from 'react';
import { plural } from '../../lib/format';
import { ARC_NAME, type ArcId } from '../../lib/order';
import { likelyCountry } from '../../lib/sources/apple';
import { saveCopy } from '../../set/backup';
import { testClips, testText, type TestStep } from '../../set/clipTest';
import { setCsv, shareHash, stillToGet } from '../../set/exports';
import { useDesk, useHistory, usePlayerState, useWorkspace } from '../../set/hooks';
import { copySet, createSet, currentSet, deleteSet, openSet, planMinutes, renameSet, setOrder, splitPair, type DjSet } from '../../set/model';
import { pressedTwice } from '../../set/press';
import type { Switch } from '../../set/settings';
import { listeningTime, minutesWords, setLength, songName, whenWords } from '../../set/words';
import { TOUCH } from './AddBox';
import { focusSoon } from './focus';
import { Icon } from './icons';
import { Sheet } from './Sheet';
import { copySetList, copyText, saveFile } from './takeAway';
import { Steady } from './Steady';
import { useNumbers, useUi } from './ui';

/** All about the set as a whole: its name, its order, taking it elsewhere, and how the page behaves. */

const SWITCHES: { name: Exclude<Switch, 'knowsAnswers' | 'toldToSave'>; label: string; more: string }[] = [
  { name: 'goOn', label: 'Go on by itself', more: 'When a transition has ended, the next one starts. It never stops to ask.' },
  { name: 'onlyPlay', label: 'Play only when I press Play', more: 'Answers move on to the next one without playing it.' },
  { name: 'keepPitch', label: 'Keep the pitch of songs that change speed', more: 'Like key lock on a DJ player. Off, a faster song also sounds higher.' },
];

const ARCS = Object.keys(ARC_NAME) as ArcId[];
const SHAPE_OF: Record<ArcId, string> = {
  build: 'Starts calm and ends high.',
  peak: 'Highest at about four fifths, then eases off.',
  waves: 'Three swells.',
  steady: 'Small steps in energy.',
  'wind-down': 'Starts high and ends calm.',
};

/** Minutes of each song that people commonly play. */
const MINUTES = [1, 1.5, 2, 2.5, 3, 4, 5, 6];

/** A button that says for a moment that it has done its work. */
function Doing({ label, done, disabled, go }: { label: string; done: string; disabled?: boolean; go: () => Promise<boolean> }) {
  const { run } = useDesk();
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const refused = 'The browser did not allow it';
  return (
    <button
      type="button"
      className="button"
      disabled={disabled}
      onClick={() =>
        void go().then((ok) => {
          setState(ok ? 'done' : 'failed');
          run.say(ok ? `${done}.` : `${refused}.`);
          setTimeout(() => setState('idle'), 2500);
        })
      }
    >
      <Steady usual={label} now={state === 'done' ? done : state === 'failed' ? refused : null} />
    </button>
  );
}

export function SetSheet() {
  const { session, run } = useDesk();
  const { close, settings, change, tell, bringFiles } = useUi();
  const ws = useWorkspace();
  const { saved } = useHistory();
  const numbers = useNumbers();
  const set = currentSet(ws);
  const [name, setName] = useState(set.name);
  const copyRef = useRef<HTMLInputElement>(null);
  const { store } = session;
  const songs = set.order.length;
  const length = setLength(ws);
  const missing = stillToGet(ws);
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
  const keep = () => {
    const { name: called, text } = saveCopy(store.get());
    saveFile(called, text, 'application/json');
  };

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

      {songs > 2 && (
        <div className="sheet-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              rename();
              close();
              run.hearAll();
              focusSoon('#play');
            }}
          >
            <Icon name="play" size={14} /> Hear it all from the top
          </button>
          <p className="fine">
            All {songs - 1} transitions, one after the other. It takes {listeningTime(songs - 1)}.
          </p>
        </div>
      )}

      <section>
        <h3>Take it with you</h3>
        <div className="sheet-actions">
          <Doing label="Copy the set list" done="Copied" disabled={!songs} go={() => copySetList(session)} />
          <Doing label="Copy a link to this set" done="Link copied" disabled={!songs} go={() => copyText(`${window.location.href.split('#')[0]}${shareHash(store.get())}`)} />
          <button type="button" className="button" disabled={!songs} onClick={() => saveFile(`${fileName}.csv`, setCsv(store.get()), 'text/csv;charset=utf-8')}>
            Save as a spreadsheet
          </button>
          {missing && <Doing label="Copy the songs I still need" done="Copied" go={() => copyText(missing)} />}
        </div>
        <p className="fine">
          The link holds the names and the order of the songs, and which transitions work. It opens the same set on another device. No sound is in it, so your own files have to be added there again.
        </p>
      </section>

      <section>
        <h3>Its length</h3>
        <div className="sheet-actions">
          <label className="field">
            <span>How much of each song you play</span>
            <select value={set.perSong ?? ''} onChange={(e) => store.act('Changed the time per song', (w) => planMinutes(w, Number(e.target.value) || undefined))}>
              <option value="">The whole song</option>
              {[...new Set([...MINUTES, ...(set.perSong ? [set.perSong] : [])])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {minutesWords(m)}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <p>
          {plural(songs, 'song')}
          {length ? `, ${length}` : ''}.
        </p>
      </section>

      <section>
        <h3>Its order</h3>
        <div className="sheet-actions">
          <label className="field">
            <span>Energy through the set</span>
            <select
              value={set.arc}
              aria-describedby="shape-words"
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
            Arrange them for me
          </button>
          <button type="button" className="button" disabled={songs < 2} onClick={() => run.usePastedOrder()}>
            Use the order they came in
          </button>
        </div>
        <p id="shape-words">
          {SHAPE_OF[set.arc]}
          {!set.auto && songs > 2 && ' Press “Arrange them for me” to use it.'}
        </p>
        <p className="fine">Transitions that you said work stay together.</p>
      </section>

      <Working />

      <section>
        <h3>Your sets</h3>
        {ws.sets.length > 1 && <Sets sets={ws.sets} onOpen={(s) => setName(s.name)} />}
        <div className="sheet-actions">
          <button
            type="button"
            className="button"
            onClick={() => {
              act('Started a new set', (w) => createSet(w));
              close();
              run.say('This is a new set. Add songs to it.');
              // The page is another one now. On a phone the keyboard would cover it, so there it begins at the top.
              focusSoon(TOUCH ? '.welcome h1' : '#add textarea');
              window.scrollTo(0, 0);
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
              tell({ lines: [`“${set.name}” is deleted.`], undo: true });
              run.say(`${set.name} is deleted.`);
              close();
            }}
          >
            Delete this set
          </button>
        </div>
      </section>

      <section>
        <h3>Everything</h3>
        <div className="sheet-actions">
          <button type="button" className="button" onClick={keep}>
            Save a copy of everything
          </button>
          <button type="button" className="button" onClick={() => copyRef.current?.click()}>
            Open a copy
          </button>
          <input
            ref={copyRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              bringFiles([file]);
              close();
            }}
          />
        </div>
        <p className="fine">
          {saved
            ? 'Your sets are saved in this browser only. Safari removes them after 7 days without a visit, so keep a copy of what matters. A copy holds all your sets and answers, and no sound. Opened again, here or on another device, it adds its sets beside those that are there.'
            : 'This browser is not letting the page keep anything, so your sets are gone when you close it. Save a copy to open again next time.'}
        </p>
      </section>

      <section>
        <h3>How this page behaves</h3>
        <label className="check sheet-check">
          <input type="checkbox" checked={numbers} onChange={(e) => change({ numbers: e.target.checked ? 'on' : 'off' })} />
          <span>
            BPM and key
            <small>Beside every song in the list.</small>
          </span>
        </label>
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

      <ClipTest />

      <section className="keys">
        <h3>Keys</h3>
        <dl>
          <dt>Space</dt>
          <dd>Play or stop</dd>
          <dt>→</dt>
          <dd>Works</dd>
          <dt>←</dt>
          <dd>Try another song</dd>
          <dt>Shift + ←</dt>
          <dd>Doesn’t work</dd>
          <dt>Shift + →</dt>
          <dd>Also works, while trying another song</dd>
          <dt>↓ ↑</dt>
          <dd>Next or previous transition, once you are in the list or the player</dd>
          <dt>Alt + ↓ ↑</dt>
          <dd>Move the song you are on. With Shift: to the end or the top</dd>
          <dt>Delete</dt>
          <dd>Set the song you are on aside</dd>
          <dt>Esc</dt>
          <dd>Close what is open, or stop</dd>
          <dt>Ctrl or ⌘ + Z</dt>
          <dd>Undo. With Shift: do it again</dd>
          <dt>Ctrl or ⌘ + V</dt>
          <dd>Add what you copied, anywhere on the page</dd>
        </dl>
      </section>
    </Sheet>
  );
}

/** Sets by name, to turn to one of them. */
export function Sets({ sets, onOpen }: { sets: DjSet[]; onOpen: (set: DjSet) => void }) {
  const { session } = useDesk();
  const { current } = useWorkspace();
  return (
    <ul className="sets" role="list">
      {sets.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            className="button"
            aria-pressed={sets.some((other) => other.id === current) ? s.id === current : undefined}
            onClick={() => {
              if (s.id === current) return;
              session.player.stop();
              session.store.act(`Opened “${s.name}”`, (ws) => openSet(ws, s.id));
              session.finder.start();
              onOpen(s);
            }}
          >
            {s.id === current && <Icon name="check" size={14} />}
            {s.name}
            <span className="fine">
              {plural(s.order.length, 'song')}
              {s.changedAt ? `, ${whenWords(s.changedAt)}` : ''}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** So many are shown at first. */
const SHOWN = 20;

/** Every two songs that were said to go together, from all sets: what a DJ knows by heart. */
function Working() {
  const { session, run } = useDesk();
  const ws = useWorkspace();
  usePlayerState();
  const [all, setAll] = useState(false);
  const mine = useRef<[string, string] | null>(null);
  const stop = useCallback(() => {
    if (mine.current && session.player.isOn(...mine.current)) session.player.stop();
  }, [session]);
  // What was started here goes with it.
  useEffect(() => stop, [stop]);
  const { order } = currentSet(ws);
  const pairs = Object.entries(ws.pairs)
    .filter(([, note]) => note.verdict === 'works')
    .map(([key]) => splitPair(key))
    .filter((pair) => pair.every((id) => ws.songs[id] && ws.songs[id].audio?.kind !== 'demo'));
  if (!pairs.length) return null;
  const playing = pairs.find(([a, b]) => session.player.isOn(a, b));
  return (
    <details onToggle={(e) => !e.currentTarget.open && stop()}>
      <summary>
        <Icon name="open" size={14} /> Transitions that work ({pairs.length})
      </summary>
      <p className="fine">From all your sets.</p>
      <ul className="versions-list" role="list">
        {(all ? pairs : pairs.slice(0, SHOWN)).map(([a, b]) => {
          const names = [songName(ws.songs[a]), songName(ws.songs[b])];
          const on = playing?.[0] === a && playing[1] === b;
          const [i, j] = [order.indexOf(a), order.indexOf(b)];
          return (
            <li key={`${a}>${b}`}>
              <button
                type="button"
                className="join-play"
                aria-pressed={on}
                aria-label={on ? 'Stop' : `Hear “${names[0]}” go into “${names[1]}”`}
                onClick={() => {
                  if (pressedTwice(`${a}>${b}`)) return;
                  if (on) return session.player.stop();
                  run.stop();
                  mine.current = [a, b];
                  void session.player.playPair(a, b);
                }}
              >
                <Icon name={on ? 'stop' : 'play'} size={14} />
              </button>
              <span className="song-name">
                <strong>{names[0]}</strong>
                <span>into {names[1]}</span>
              </span>
              {i >= 0 && j >= 0 ? (
                <span className="fine">{j === i + 1 ? `Numbers ${i + 1} and ${j + 1}` : 'In this set'}</span>
              ) : (
                <button type="button" className="button" onClick={() => run.addPair(a, b)} aria-label={`Add both: “${names[0]}” and “${names[1]}”, one after the other`}>
                  Add both
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!all && pairs.length > SHOWN && (
        <button type="button" className="link-button" onClick={() => setAll(true)}>
          Show all {pairs.length}
        </button>
      )}
    </details>
  );
}

function ClipTest() {
  const { session, run } = useDesk();
  const [steps, setSteps] = useState<TestStep[] | null>(null);
  const [busy, setBusy] = useState(false);
  const test = () => {
    setBusy(true);
    setSteps([]);
    void testClips(session.apple, likelyCountry(), setSteps).then((done) => {
      setBusy(false);
      const wrong = done.find((s) => !s.ok);
      run.say(wrong ? `${wrong.what} does not work. ${wrong.detail}` : 'The clip search works.');
    });
  };
  return (
    <section>
      <h3>Clips not playing?</h3>
      {steps && steps.length > 0 && (
        <ul className="clip-test" role="list">
          {steps.map((s) => (
            <li key={s.what}>
              <Icon name={s.ok ? 'check' : 'cross'} size={14} />
              <span>
                <strong>
                  {s.what} {s.ok ? 'works' : 'does not work'}.
                </strong>{' '}
                {s.detail}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="sheet-actions">
        <button type="button" className="button" disabled={busy} onClick={test}>
          {busy ? 'Testing…' : steps ? 'Test again' : 'Test the clip search'}
        </button>
        {!busy && steps && steps.length > 0 && <Doing label="Copy the result" done="Copied" go={() => copyText(testText(steps))} />}
      </div>
      <p className="fine">It looks for one well-known song, loads its clip and reads it, without playing it.</p>
    </section>
  );
}
