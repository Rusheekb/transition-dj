import { useEffect, useRef, useState } from 'react';
import { camelotLabel, shortKeyName, wheelSlots } from '../../lib/camelot';
import { formatBpm, formatTime } from '../../lib/format';
import { SERVICE_NAME } from '../../lib/intake';
import { KEY_SURE } from '../../lib/pair';
import type { FoundSong } from '../../lib/sources/apple';
import { useDesk, useFinder, usePlayerState, useRunState, useSessionNews, useWorkspace } from '../../set/hooks';
import { currentSet, isTempo, patchSong, pin, splitPair, type SetSong } from '../../set/model';
import { pressedTwice } from '../../set/press';
import { NOT_FOUND_YET, doubtWords, problemWords, songName, songTag, speedSure } from '../../set/words';
import { focusSoon, idleWhen } from './focus';
import { Icon } from './icons';
import { Sheet } from './Sheet';
import { Cover, Numbers } from './SongList';
import { useUi } from './ui';

/** All about one song: hear it, put it right, move it. */

const KEYS = wheelSlots()
  .map(({ code, key }) => ({ value: camelotLabel(key), key, sort: code.n * 2 + (code.letter === 'B' ? 1 : 0) }))
  .sort((x, y) => x.sort - y.sort);

/** Problems that another recording, or another name, does away with. */
const FINDABLE = new Set<SetSong['problem']>(['no-name', 'bad-link', 'not-found', 'no-clip']);

/** The wide button of the player, for after something was changed here. */
const toPlayer = () => focusSoon('#play');

export function SongSheet({ id, versions = false }: { id: string; versions?: boolean }) {
  const { session, run } = useDesk();
  const { open, close } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const state = useRunState();
  usePlayerState();
  const [newsBefore] = useState(state.news);
  const song = ws.songs[id];
  const { order, crate } = currentSet(ws);
  const here = order.includes(id) || crate.includes(id);

  const leave = () => {
    close();
    // Whatever was changed is waiting on the player to be heard.
    if (run.get().news !== newsBefore) toPlayer();
  };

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

  const phase = finder.phase(id);
  const stuck = phase === 'stuck';
  const lost = phase === 'again' || (stuck && FINDABLE.has(song.problem));
  const asking = !!song.check || lost;
  const others = finder.toCheck().filter((x) => x !== id);
  const next = others.find((x) => [...order, ...crate].indexOf(x) > [...order, ...crate].indexOf(id)) ?? others[0];
  const goOn = () => {
    session.player.stop();
    if (asking && next) open({ kind: 'song', id: next });
    else leave();
  };
  const all = <About id={id} asking={asking} versions={versions} onLeave={leave} />;

  return (
    <Sheet title={song.check ? 'Is this the right song?' : lost ? 'Find this song' : songName(song)} about={asking ? songName(song) : undefined} note={asking && others.length ? `${others.length} more to check` : undefined} song={song} onClose={leave}>
      {asking ? (
        <>
          <Question key={id} id={id} lost={lost} others={others} onSettled={goOn} onSkip={next ? () => open({ kind: 'song', id: next }) : undefined} />
          <details>
            <summary>
              <Icon name="open" size={14} /> More about this song
            </summary>
            <div className="sheet-body-inner">{all}</div>
          </details>
        </>
      ) : (
        all
      )}
    </Sheet>
  );
}

// ── Which recording ─────────────────────────────────────────────────────────

/** Use another recording from now on. The player says what that has changed and is ready to play it. */
function useChoose(id: string): (recording: FoundSong) => void {
  const { session, run } = useDesk();
  const finder = useFinder();
  return (recording) => {
    const answers = () => Object.entries(session.store.get().pairs).filter(([key, note]) => note.verdict && splitPair(key).includes(id)).length;
    const had = answers();
    finder.choose(id, recording, `Changed the recording of “${songName(session.store.get().songs[id])}”`);
    const cleared = had - answers();
    const lines = [`Now “${recording.title}” by ${recording.artist}.`];
    if (cleared) lines.push(cleared === 1 ? '1 answer about the old recording was cleared.' : `${cleared} answers about the old recording were cleared.`);
    run.tellOf(id, { kind: 'recording', song: id, lines });
  };
}

/** One recording to listen to and to decide about. */
function Recording({ playing, title, more, onPlay, use }: { playing: boolean; title: string; more: string; onPlay: (() => unknown) | null; use: { words: string; name: string; go: () => void } }) {
  return (
    <li>
      {onPlay ? (
        <button type="button" className="join-play" aria-label={playing ? `Stop ${title}` : `Hear ${title}, ${more}`} aria-pressed={playing} onClick={onPlay}>
          <Icon name={playing ? 'stop' : 'play'} size={14} />
        </button>
      ) : (
        <span />
      )}
      <span className="song-name">
        <strong>{title}</strong>
        <span>{more}</span>
      </span>
      {onPlay ? (
        <button type="button" className="button" onClick={use.go} aria-label={`${use.words}: ${use.name}`}>
          {use.words}
        </button>
      ) : (
        <span className="fine">No clip</span>
      )}
    </li>
  );
}

/** Other recordings to choose from, and a search for when none of them is right. `searching`: look for some at once. */
function Versions({ id, heading, searching, onChosen }: { id: string; heading?: string; searching: boolean; onChosen: () => void }) {
  const { session } = useDesk();
  const finder = useFinder();
  const ws = useWorkspace();
  const choose = useChoose(id);
  usePlayerState();
  const song = ws.songs[id];
  const [words, setWords] = useState([song.asked.artist, song.asked.title || song.title].filter(Boolean).join(' ') || (song.asked.link ? '' : song.asked.text));
  const [results, setResults] = useState<FoundSong[] | null>(null);
  const [state, setState] = useState<'idle' | 'searching' | 'failed'>('idle');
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

  // After a reload the other recordings are not known any more, so they are looked for when they are wanted.
  useEffect(() => {
    if (searching && !finder.others(id).length && results === null && state === 'idle') search();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching]);

  const playing = list.find((s) => session.player.isOnSong(s.id));
  return (
    <div className="versions">
      {heading && list.length > 0 && <h3>{heading}</h3>}
      {list.length > 0 && (
        <ul className="versions-list" role="list">
          {list.slice(0, 12).map((s) => (
            <Recording
              key={s.id}
              title={s.title}
              more={[s.artist, s.album, s.seconds && formatTime(s.seconds)].filter(Boolean).join(' · ')}
              playing={s === playing}
              onPlay={s.playable && s.preview ? () => !pressedTwice(s.id) && (s === playing ? session.player.stop() : void session.player.playRecording(s)) : null}
              use={{
                words: 'Use this one',
                name: [`${s.title} by ${s.artist}`, s.seconds && formatTime(s.seconds)].filter(Boolean).join(', '),
                go: () => {
                  choose(s);
                  onChosen();
                },
              }}
            />
          ))}
        </ul>
      )}
      {results !== null && !list.length && state === 'idle' && <p>{results.length ? 'No other version was found.' : 'Nothing was found.'} Try fewer words, or use your own file.</p>}
      {state === 'failed' && <p role="alert">Apple’s song search cannot be reached right now. Try again in a moment.</p>}
      <form
        className="versions-search"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input type="search" value={words} aria-label="Artist and title" placeholder="Artist and title" autoComplete="off" onChange={(e) => setWords(e.target.value)} />
        <button type="submit" className="button" disabled={state === 'searching' || !words.trim()}>
          {state === 'searching' ? 'Looking…' : 'Search'}
        </button>
      </form>
    </div>
  );
}

/** What was pasted, when that is not simply the name of the song. */
function Pasted({ song }: { song: SetSong }) {
  const { text, link } = song.asked;
  if (!text && !link) return null;
  if (!link && text.toLowerCase() === `${song.artist} ${song.title}`.toLowerCase().trim()) return null;
  const words = text && !/^https?:/i.test(text) ? text : '';
  const service = link && SERVICE_NAME[link.service];
  return (
    <p className="fine">
      You pasted: {words}
      {link && (
        <>
          {words ? ' (' : ''}
          <a href={link.url} target="_blank" rel="noreferrer">
            {/^[AEIOU]/.test(service!) ? 'an' : 'a'} {service} link
          </a>
          {words ? ')' : ''}
        </>
      )}
    </p>
  );
}

function OwnFile({ id, words }: { id: string; words: string }) {
  const { bringFiles } = useUi();
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="button" onClick={() => ref.current?.click()}>
        {words}
      </button>
      <input
        ref={ref}
        type="file"
        accept="audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aiff,.aif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) bringFiles([file], id);
        }}
      />
    </>
  );
}

/** The page is not sure of this song, or has found nothing. One question, with everything that can answer it. */
function Question({ id, lost, others, onSettled, onSkip }: { id: string; lost: boolean; others: string[]; onSettled: () => void; onSkip?: () => void }) {
  const { session, run } = useDesk();
  const ws = useWorkspace();
  const news = useSessionNews();
  const song = ws.songs[id];
  const { order } = currentSet(ws);
  const unsure = [id, ...others].filter((x) => ws.songs[x]?.check);
  const alone = session.player.isOnSong(id);
  return (
    <section className="question">
      <div>
        <Pasted song={song} />
        <p>{!lost ? doubtWords(song) : song.problem ? problemWords(song) : NOT_FOUND_YET}</p>
        {news.isReading(id) && <p>Reading your file…</p>}
      </div>
      {song.check && song.audio && (
        <ul className="versions-list" role="list">
          <Recording
            title={songName(song)}
            more={[song.artist, song.album, song.seconds && formatTime(song.seconds)].filter(Boolean).join(' · ')}
            playing={alone}
            onPlay={() => !pressedTwice(id) && (alone ? session.player.stop() : void session.player.playSong(id))}
            use={{
              words: 'Yes, this one',
              name: `${songName(song)} by ${song.artist}`,
              go: () => {
                session.store.act(`“${songName(song)}” is right`, (w) => patchSong(w, id, { check: undefined }));
                run.say(`${songName(song)} is right.`);
                onSettled();
              },
            }}
          />
        </ul>
      )}
      <Versions id={id} heading={lost ? 'Songs that were found' : 'Other songs that were found'} searching onChosen={onSettled} />
      <div className="sheet-actions">
        <OwnFile id={id} words="Use my own file" />
        {order.includes(id) && (
          <button
            type="button"
            className="button"
            onClick={() => {
              run.aside(id);
              onSettled();
            }}
          >
            Set aside
          </button>
        )}
        {onSkip && (
          <button type="button" className="button" aria-label="Skip to the next song to check" onClick={onSkip}>
            Skip
          </button>
        )}
        {unsure.length > 1 && (
          <button
            type="button"
            className="button"
            onClick={() => {
              const n = unsure.length;
              session.store.act(`All ${n} are right`, (w) => unsure.reduce((all, x) => patchSong(all, x, { check: undefined }), w));
              run.say(`All ${n} are right.`);
              onSettled();
            }}
          >
            All {unsure.length} are right
          </button>
        )}
      </div>
    </section>
  );
}

// ── The rest ────────────────────────────────────────────────────────────────

function About({ id, asking, versions, onLeave }: { id: string; asking: boolean; versions: boolean; onLeave: () => void }) {
  const { session, run } = useDesk();
  const { follow } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const news = useSessionNews();
  const [picking, setPicking] = useState(versions);
  const song = ws.songs[id];
  const { order, crate } = currentSet(ws);
  const index = order.indexOf(id);
  const phase = finder.phase(id);
  const stuck = phase === 'stuck';
  const tag = songTag(song, phase, news.isReading(id));
  const alone = session.player.isOnSong(id);

  return (
    <>
      {!asking && (
        <div className="sheet-song">
          <Cover song={song} />
          <p>
            {song.artist && <strong>{song.artist}</strong>}
            <span>
              {[index >= 0 ? `Song ${index + 1} of ${order.length}` : 'Set aside', song.album, song.seconds && formatTime(song.seconds), song.audio?.kind === 'apple' && !stuck ? '30-second clip' : tag.text].filter(Boolean).join(' · ')}
            </span>
            <Numbers song={song} />
          </p>
        </div>
      )}
      {stuck && !asking && (
        <div className="sheet-trouble">
          <p>{problemWords(song)}</p>
          <button type="button" className="button" onClick={() => finder.retry(id)}>
            Try again
          </button>
        </div>
      )}
      {!stuck && !asking && (
        <button type="button" className="button" aria-pressed={alone} onClick={() => !pressedTwice(id) && (alone ? session.player.stop() : void session.player.playSong(id))}>
          <Icon name={alone ? 'stop' : 'play'} size={14} /> {alone ? 'Stop' : 'Hear this song on its own'}
        </button>
      )}
      {!asking && <Pasted song={song} />}
      {!asking && song.file && <p className="fine">Your file of this song is not in this browser. Until you choose it again, the song plays from a clip.</p>}
      {!asking && song.audio?.kind === 'apple' && (
        <details
          open={picking}
          onToggle={(e) => {
            const { open } = e.currentTarget;
            setPicking(open);
            // Its button to stop is folded away with it.
            if (!open && session.player.get().now?.kind === 'recording') session.player.stop();
          }}
        >
          <summary>
            <Icon name="open" size={14} /> Wrong song? Pick another version
          </summary>
          <Versions key={id} id={id} searching={picking} onChosen={onLeave} />
        </details>
      )}
      {!asking && song.audio?.kind !== 'demo' && (
        <div className="sheet-actions">
          <OwnFile id={id} words={song.audio?.kind === 'file' ? 'Use another file' : song.file ? 'Choose the file again' : 'Use my own file'} />
          {song.audio?.kind === 'file' && song.clip && (
            <button
              type="button"
              className="button"
              onClick={() => {
                finder.detach(id, `Went back to the clip of “${songName(song)}”`);
                run.tellOf(id, { kind: 'recording', song: id, lines: [`“${songName(song)}” plays from its clip again.`] });
              }}
            >
              Go back to the clip
            </button>
          )}
          {index >= 0 && order.length + crate.length > 1 && (
            <button
              type="button"
              className="button"
              onClick={() => {
                onLeave();
                run.explore(id);
                follow(true);
              }}
            >
              What could follow it?
            </button>
          )}
        </div>
      )}
      <Place id={id} index={index} onLeave={onLeave} />
      {song.audio && !stuck && <Corrections id={id} />}
      <WholeSong key={`whole ${id}`} id={id} />
      <div>
        <button
          type="button"
          className="button"
          onClick={() => {
            run.remove(id);
            onLeave();
          }}
        >
          Remove from this set
        </button>
      </div>
    </>
  );
}

function Place({ id, index, onLeave }: { id: string; index: number; onLeave: () => void }) {
  const { run, session } = useDesk();
  const ws = useWorkspace();
  const set = currentSet(ws);
  const total = set.order.length;
  const [wanted, setWanted] = useState(index);
  useEffect(() => setWanted(index), [index]);
  /** The songs as they stand once this one is taken out: place i is after the i-th of them. */
  const rest = set.order.filter((x) => x !== id);

  return (
    <section className="place">
      <h3>Its place</h3>
      {index < 0 ? (
        <div className="sheet-actions">
          <button type="button" className="button" onClick={() => run.move(id, total)}>
            Put back at the end
          </button>
        </div>
      ) : (
        <>
          <div className="sheet-actions">
            <button type="button" className="button" {...idleWhen(index === 0, () => run.move(id, index - 1))} aria-label={index > 0 ? `Up, to number ${index}` : 'Up'}>
              <Icon name="up" size={14} /> Up
            </button>
            <button type="button" className="button" {...idleWhen(index === total - 1, () => run.move(id, index + 1))} aria-label={index < total - 1 ? `Down, to number ${index + 2}` : 'Down'}>
              <Icon name="down" size={14} /> Down
            </button>
            <button type="button" className="button" aria-pressed={set.opener === id} onClick={() => session.store.act(set.opener === id ? 'Let go of the first song' : 'Chose the first song', (w) => pin(w, id, 'opener', set.opener !== id))}>
              Always first
            </button>
            <button type="button" className="button" aria-pressed={set.closer === id} onClick={() => session.store.act(set.closer === id ? 'Let go of the last song' : 'Chose the last song', (w) => pin(w, id, 'closer', set.closer !== id))}>
              Always last
            </button>
          </div>
          {total > 2 && (
            <div className="sheet-actions">
              <label className="field place-number">
                <span>Place</span>
                <select value={wanted} onChange={(e) => setWanted(Number(e.target.value))}>
                  {set.order.map((_, i) => (
                    <option key={i} value={i}>
                      {i + 1}
                      {i === 0 ? ', at the start' : `, after “${songName(ws.songs[rest[i - 1]])}”`}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="button" {...idleWhen(wanted === index, () => run.move(id, wanted))}>
                Move it there
              </button>
            </div>
          )}
          <div className="sheet-actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                run.aside(id);
                onLeave();
              }}
            >
              Set aside
            </button>
            {index > 0 && index < total - 1 && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  run.endAt(id);
                  onLeave();
                }}
              >
                End the set here
              </button>
            )}
          </div>
        </>
      )}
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
  const shift = fix.shift ?? 0;
  const doubt = (song.keyTrust ?? 1) < KEY_SURE;
  return (
    <section className="corrections">
      <h3>Put the numbers right</h3>
      <div className="sheet-actions">
        <div className="field">
          <span>Speed{speedSure(song) ? '' : ' (a guess)'}</span>
          <span className="segmented" role="group" aria-label="Speed">
            {([0.5, 1, 2] as const).filter((c) => c === count || isTempo((song.bpm! / count) * c)).map((c) => (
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
          <span>Beats don’t line up?{shift > 0 && ` Moved by ${shift} ${shift === 1 ? 'beat' : 'beats'}.`}</span>
          <span className="sheet-actions" role="group" aria-label="Move its beats">
            {/* After four beats the bars begin where they began before. */}
            <button type="button" className="button" onClick={() => finder.fix(id, { shift: (shift + 1) % 4 })}>
              Move by one beat
            </button>
            <button type="button" className="button" onClick={() => finder.fix(id, { shift: (shift + 0.5) % 4 })}>
              Move by half a beat
            </button>
          </span>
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
            focusSoon('.whole iframe');
          }}
        >
          Hear the whole song in Apple’s own player
        </button>
      )}
      {shown && <p className="fine">Apple plays the whole song to people who have Apple Music and are signed in, and 30 seconds of it to everyone else.</p>}
    </section>
  );
}
