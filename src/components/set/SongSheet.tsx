import { useEffect, useRef, useState } from 'react';
import { camelotLabel, shortKeyName, wheelSlots } from '../../lib/camelot';
import { formatBpm, formatTime } from '../../lib/format';
import { SERVICE_NAME } from '../../lib/intake';
import type { FoundSong } from '../../lib/sources/apple';
import { useDesk, useFinder, usePlayerState, useSessionNews, useWorkspace } from '../../set/hooks';
import { currentSet, patchSong, pin, removeSong } from '../../set/model';
import { doubtWords, problemWords, songName, songTag } from '../../set/words';
import { Icon } from './icons';
import { Credits } from './PlayerBar';
import { Sheet } from './Sheet';
import { Cover, Numbers } from './SongList';
import { useUi } from './ui';

/** All about one song: hear it, put it right, move it. */

const KEYS = wheelSlots()
  .map(({ code, key }) => ({ value: camelotLabel(key), key, sort: code.n * 2 + (code.letter === 'B' ? 1 : 0) }))
  .sort((x, y) => x.sort - y.sort);

export function SongSheet({ id }: { id: string }) {
  const { session, run } = useDesk();
  const { open, close, bringFiles } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const news = useSessionNews();
  usePlayerState();
  const filesRef = useRef<HTMLInputElement>(null);
  const song = ws.songs[id];
  const set = currentSet(ws);
  const ids = [...set.order, ...set.crate];
  const here = ids.includes(id);

  // A song that was removed, or turned out to be one that was there already, has no page any more.
  useEffect(() => {
    if (!song || !here) close();
  }, [song, here, close]);
  // What this page was playing goes with it. A transition that was playing before carries on.
  useEffect(
    () => () => {
      const { now, phase } = session.player.get();
      if (phase !== 'idle' && now?.kind !== 'pair') session.player.stop();
    },
    [session, id],
  );
  if (!song || !here) return null;

  const index = set.order.indexOf(id);
  const phase = finder.phase(id);
  const tag = songTag(song, phase, news.isReading(id));
  const alone = session.player.isOnSong(id);
  const askedText = song.asked.text || song.asked.link?.url || '';
  const stuck = phase === 'stuck';
  const next = ids.find((x) => x !== id && ws.songs[x].check);
  const left = ids.filter((x) => x !== id && ws.songs[x].check).length;
  const settle = () => {
    session.player.stop();
    if (next) open({ kind: 'song', id: next });
    else close();
  };

  return (
    <Sheet
      title={songName(song)}
      onClose={close}
      foot={
        <>
          <button type="button" className="button" onClick={close}>
            Done
          </button>
          {next && song.check !== true && (
            <button type="button" className="button" onClick={() => open({ kind: 'song', id: next })}>
              Next to check ({left})
            </button>
          )}
        </>
      }
    >
      <div className="sheet-song">
        <Cover song={song} />
        <p>
          {song.artist && <strong>{song.artist}</strong>}
          <span>
            {[index >= 0 ? `Song ${index + 1} of ${set.order.length}` : 'Set aside', song.album, song.seconds && formatTime(song.seconds), song.audio?.kind === 'apple' ? '30-second clip' : tag.text].filter(Boolean).join(' · ')}
          </span>
          <Numbers song={song} />
        </p>
      </div>
      {!stuck && (
        <button type="button" className="button sheet-wide" onClick={() => (alone ? session.player.stop() : void session.player.playSong(id))}>
          <Icon name={alone ? 'stop' : 'play'} size={14} /> {alone ? 'Stop' : 'Hear this song on its own'}
        </button>
      )}

      {stuck && (
        <div className="sheet-trouble">
          <p>{problemWords(song)}</p>
          {(song.problem === 'offline' || song.problem === 'busy' || song.audio) && (
            <button type="button" className="button" onClick={() => finder.retry(id)}>
              Try again
            </button>
          )}
        </div>
      )}
      {askedText && askedText.toLowerCase() !== `${song.artist} ${song.title}`.toLowerCase().trim() && (
        <p className="fine">
          You pasted: {song.asked.text || SERVICE_NAME[song.asked.link!.service]}
          {song.asked.link && (
            <>
              {' '}
              <a href={song.asked.link.url} target="_blank" rel="noreferrer">
                Open that link
              </a>
            </>
          )}
        </p>
      )}

      {(song.audio?.kind !== 'file' || stuck) && song.audio?.kind !== 'demo' && <Versions key={id} id={id} onSettled={settle} />}

      <div className="sheet-actions">
        <button type="button" className="button" onClick={() => filesRef.current?.click()}>
          {song.audio?.kind === 'file' ? 'Use another file' : 'Use my own file'}
        </button>
        <input
          ref={filesRef}
          type="file"
          accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) bringFiles([file], id);
          }}
        />
        {index >= 0 && index < set.order.length - 1 && (
          <button
            type="button"
            className="button"
            onClick={() => {
              close();
              run.look(id, set.order[index + 1]);
              open({ kind: 'follow' });
            }}
          >
            What could follow it?
          </button>
        )}
      </div>

      <Place id={id} index={index} />
      {song.audio && !stuck && <Corrections id={id} />}
      <WholeSong key={`whole ${id}`} id={id} />
      <Credits songs={[song]} />
    </Sheet>
  );
}

/** Other recordings to choose from, and a search for when none of them is right. */
function Versions({ id, onSettled }: { id: string; onSettled: () => void }) {
  const { session, run } = useDesk();
  const finder = useFinder();
  const ws = useWorkspace();
  const song = ws.songs[id];
  const [words, setWords] = useState([song.asked.artist, song.asked.title || song.title].filter(Boolean).join(' ') || (song.asked.link ? '' : song.asked.text));
  const [results, setResults] = useState<FoundSong[] | null>(null);
  const [state, setState] = useState<'idle' | 'searching' | 'failed'>('idle');
  const [open, setOpen] = useState(!!song.check || finder.phase(id) === 'stuck');
  const current = song.audio?.kind === 'apple' ? song.audio.id : null;
  const list = (results ?? finder.others(id)).filter((s) => s.id !== current);

  const search = () => {
    if (!words.trim()) return;
    setState('searching');
    finder
      .search(words.trim())
      .then((found) => {
        setResults(found);
        setState('idle');
      })
      .catch(() => setState('failed'));
  };

  // After a reload the other recordings are not known any more, so they are looked for when this is opened.
  useEffect(() => {
    if (open && !finder.others(id).length && results === null && state === 'idle') search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const choose = (recording: FoundSong) => {
    const before = songName(song);
    finder.choose(id, recording, `Changed the recording of “${before}”`);
    run.say(`${before} is now ${recording.title} by ${recording.artist}.`);
    if (song.check) onSettled();
  };

  return (
    <section className={`versions ${song.check ? 'versions-ask' : ''}`}>
      {song.check && (
        <>
          <h3>Is this the right song?</h3>
          <p>{doubtWords(song)}</p>
          <button
            type="button"
            className="button button-primary"
            onClick={() => {
              session.store.act(`“${songName(song)}” is right`, (w) => patchSong(w, id, { check: undefined }));
              onSettled();
            }}
          >
            <Icon name="check" size={14} /> Yes, it is
          </button>
        </>
      )}
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <Icon name="open" size={14} /> {song.check ? 'No, show me others' : finder.phase(id) === 'stuck' ? 'Find it under another name' : 'Wrong song? Pick another version'}
        </summary>
        <form
          className="versions-search"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <input type="search" value={words} aria-label="Artist and title" placeholder="Artist and title" onChange={(e) => setWords(e.target.value)} />
          <button type="submit" className="button" disabled={state === 'searching' || !words.trim()}>
            {state === 'searching' ? 'Looking…' : 'Search'}
          </button>
        </form>
        {state === 'failed' && <p role="alert">Apple’s song search cannot be reached right now. Try again in a moment.</p>}
        <ul className="versions-list">
          {list.slice(0, 12).map((s) => {
            const on = session.player.isOnSong(s.id);
            return (
              <li key={s.id}>
                <button type="button" className="join-play" disabled={!s.preview} aria-label={on ? `Stop ${s.title}` : `Hear ${s.title} by ${s.artist}`} onClick={() => (on ? session.player.stop() : void session.player.playRecording(s))}>
                  <Icon name={on ? 'stop' : 'play'} size={14} />
                </button>
                <span className="song-name">
                  <strong>{s.title}</strong>
                  <span>{[s.artist, s.album, s.seconds && formatTime(s.seconds)].filter(Boolean).join(' · ')}</span>
                </span>
                <button type="button" className="button" onClick={() => choose(s)} disabled={!s.playable} aria-label={`Use ${s.title} by ${s.artist}`}>
                  {s.playable ? 'Use this' : 'No clip'}
                </button>
              </li>
            );
          })}
        </ul>
        {results !== null && !list.length && state === 'idle' && <p>Nothing found. Try fewer words, or use your own file.</p>}
      </details>
    </section>
  );
}

function Place({ id, index }: { id: string; index: number }) {
  const { run, session } = useDesk();
  const { close } = useUi();
  const ws = useWorkspace();
  const set = currentSet(ws);
  const total = set.order.length;
  const inOrder = index >= 0;
  return (
    <section className="place">
      <h3>Its place</h3>
      <div className="sheet-actions">
        {inOrder ? (
          <>
            <button type="button" className="button" disabled={index === 0} onClick={() => run.move(id, index - 1)}>
              <Icon name="up" size={14} /> Up
            </button>
            <button type="button" className="button" disabled={index === total - 1} onClick={() => run.move(id, index + 1)}>
              <Icon name="down" size={14} /> Down
            </button>
            <label className="field place-number">
              <span>Number</span>
              <select value={index} onChange={(e) => run.move(id, Number(e.target.value))}>
                {set.order.map((_, i) => (
                  <option key={i} value={i}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="button" aria-pressed={set.opener === id} onClick={() => session.store.act(set.opener === id ? 'Let go of the opener' : 'Chose the opener', (w) => pin(w, id, 'opener', set.opener !== id))}>
              Always first
            </button>
            <button type="button" className="button" aria-pressed={set.closer === id} onClick={() => session.store.act(set.closer === id ? 'Let go of the closer' : 'Chose the closer', (w) => pin(w, id, 'closer', set.closer !== id))}>
              Always last
            </button>
            {index > 0 && index < total - 1 && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  run.endAt(id);
                  close();
                }}
              >
                End the set here
              </button>
            )}
            <button
              type="button"
              className="button"
              onClick={() => {
                run.aside(id);
                close();
              }}
            >
              Set aside
            </button>
          </>
        ) : (
          <button type="button" className="button" onClick={() => run.move(id, total)}>
            Put back at the end
          </button>
        )}
        <button
          type="button"
          className="button"
          onClick={() => {
            session.store.act(`Removed “${songName(ws.songs[id])}”`, (w) => removeSong(w, id));
            close();
          }}
        >
          Remove
        </button>
      </div>
    </section>
  );
}

/** Speed, key and bars are worked out from the sound, and half a minute of it is not always enough. */
function Corrections({ id }: { id: string }) {
  const finder = useFinder();
  const ws = useWorkspace();
  const song = ws.songs[id];
  const fix = song.fix ?? {};
  if (!finder.ready(id) || song.bpm === undefined || !song.key) return null;
  const count = fix.count ?? 1;
  const doubt = song.audio?.kind === 'apple' && (song.keyTrust ?? 1) < 0.5;
  return (
    <section className="corrections">
      <h3>Put the numbers right</h3>
      <div className="sheet-actions">
        <div className="field">
          <span>Speed</span>
          <span className="segmented" role="group" aria-label="Speed">
            {([0.5, 1, 2] as const).map((c) => (
              <button key={c} type="button" className={count === c ? 'on' : ''} aria-pressed={count === c} onClick={() => finder.fix(id, { count: c === 1 ? undefined : c })}>
                {formatBpm((song.bpm! / count) * c)}
              </button>
            ))}
          </span>
        </div>
        <label className="field">
          <span>Key{doubt ? ' (a guess)' : ''}</span>
          <select value={camelotLabel(song.key)} onChange={(e) => finder.fix(id, { key: KEYS.find((k) => k.value === e.target.value)?.key })}>
            {KEYS.map((k) => (
              <option key={k.value} value={k.value}>
                {k.value} · {shortKeyName(k.key)}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>Beats don’t line up?</span>
          <button type="button" className="button" onClick={() => finder.fix(id, { shift: (fix.shift ?? 0) + 1 })}>
            Move its bars by one beat{fix.shift ? ` (${fix.shift})` : ''}
          </button>
        </div>
      </div>
    </section>
  );
}

/** Apple's own player: the whole song for people who are signed in there, half a minute for everyone else. */
function WholeSong({ id }: { id: string }) {
  const { session } = useDesk();
  const ws = useWorkspace();
  const [shown, setShown] = useState(false);
  const song = ws.songs[id];
  if (song.audio?.kind !== 'apple' || !song.page) return null;
  const page = new URL(song.page);
  if (page.hostname !== 'music.apple.com') return null;
  return (
    <section className="whole">
      {shown ? (
        <iframe title={`Apple Music: ${songName(song)}`} src={`https://embed.music.apple.com${page.pathname}${page.search}`} height={175} allow="autoplay *; encrypted-media *" loading="lazy" sandbox="allow-forms allow-popups allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation-by-user-activation" />
      ) : (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            session.player.stop();
            setShown(true);
          }}
        >
          Hear the whole song in Apple’s own player
        </button>
      )}
      {shown && <p className="fine">Apple plays the whole song to people who have Apple Music and are signed in, and 30 seconds of it to everyone else.</p>}
    </section>
  );
}
