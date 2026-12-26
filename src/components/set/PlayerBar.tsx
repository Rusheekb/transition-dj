import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { timing } from '../../audio/engine';
import { STYLE_NAME, type MixStyle } from '../../lib/pair';
import { formatTime, plural } from '../../lib/format';
import { numbersFit } from '../../set/arrange';
import { useDesk, useFinder, usePlayerState, useRunState, useWorkspace } from '../../set/hooks';
import { changeOvers, currentSet, ownFiles, pairKey, type SetSong } from '../../set/model';
import { endWords, nowWords, reasons, silenceWords, songName, verdictWords, type Part } from '../../set/words';
import { FitMark } from './FitMark';
import { Timeline } from './Timeline';
import { copySetList } from './takeAway';
import { Icon } from './icons';
import { useUi } from './ui';

/** The one place where sound is started, stopped and answered. It stays at the bottom of the window, and its buttons never move. */

/** "Getting ready" is only worth saying when it takes a moment. */
const PATIENCE_MS = 300;

function useLate(waiting: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return setLate(false);
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return late && waiting;
}

/** Tells the page how much room the player takes, so that nothing is hidden behind it. */
function useHeight(ref: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const player = ref.current;
    if (!player) return;
    const { style } = document.documentElement;
    const note = () => style.setProperty('--player-height', `${player.offsetHeight}px`);
    note();
    const observer = new ResizeObserver(note);
    observer.observe(player);
    return () => {
      observer.disconnect();
      style.removeProperty('--player-height');
    };
  }, [ref]);
}

/** Where the clips come from, with a way to the whole songs. Apple asks for both. */
export function Credits({ songs }: { songs: (SetSong | undefined)[] }) {
  const clips = songs.filter((s): s is SetSong => s?.audio?.kind === 'apple' && !!s.page);
  if (!clips.length) return null;
  return (
    <p className="credits">
      Listen on Apple Music:{' '}
      {clips.map((s) => (
        <a key={s.id} href={s.page} target="_blank" rel="noreferrer">
          {songName(s)}
          <Icon name="out" size={11} />
        </a>
      ))}
      <span>Previews provided courtesy of iTunes.</span>
    </p>
  );
}

interface Props {
  /** There is a list of follow-ups beside the running order. */
  wide: boolean;
  /** Only the example songs are in the set. */
  example: boolean;
  /** Make room for the person's own songs. */
  onOwn: () => void;
}

export function PlayerBar({ wide, example, onOwn }: Props) {
  const ref = useRef<HTMLElement>(null);
  useHeight(ref);
  const { over, at } = useRunState();
  const ws = useWorkspace();
  const { order } = currentSet(ws);
  return (
    <section className="player" aria-label="Player" id="player" ref={ref} data-keys>
      <div className="player-inner">
        {over ? <TheEnd example={example} onOwn={onOwn} /> : at ? <Listening wide={wide} example={example} onOwn={onOwn} /> : <p className="player-empty">{order.length === 1 ? 'Add one more song to hear a transition.' : 'Two songs in the list make a transition.'}</p>}
      </div>
    </section>
  );
}

function Listening({ wide, example, onOwn }: Props) {
  const { session, run } = useDesk();
  const { settings, change, open } = useUi();
  const ws = useWorkspace();
  const state = useRunState();
  const player = usePlayerState();
  useFinder();
  const [part, setPart] = useState<Part | null>(null);
  const [more, setMore] = useState(false);

  const at = state.at!;
  const { from, to } = at;
  const a = ws.songs[from];
  const b = ws.songs[to];
  const names: [string, string] = [songName(a), songName(b)];
  const note = ws.pairs[pairKey(from, to)];
  const on = session.player.isOn(from, to);
  const playing = on && player.phase === 'playing';
  const waiting = (on && player.phase === 'getting-ready') || state.starting;
  const late = useLate(waiting);
  const fit = numbersFit(ws, from, to, settings.keepPitch);
  const take = session.player.take(from, to, on ? player.length : run.usualLength());
  const set = currentSet(ws);
  const pairs = set.order.length - 1;
  const others = run.followers(from).length;
  const alone = player.phase !== 'idle' && player.now?.kind !== 'pair' ? player.now : null;
  const silence = !waiting && player.now?.kind === 'pair' && player.now.from === from && player.now.to === to ? silenceWords(player, ws.songs) : null;

  const caption = silence
    ? silence
    : state.starting
      ? 'Finding the first songs. It starts by itself.'
      : late
        ? 'Getting ready. It starts by itself.'
        : playing
          ? part && nowWords(part, names[0], names[1])
          : alone
            ? `Playing only “${alone.kind === 'song' ? songName(ws.songs[alone.id]) : 'another version'}”.`
            : state.exhausted
              ? `No other song is left to try after “${names[0]}”.`
              : note?.verdict
                ? `You said: ${verdictWords(note, ownFiles(ws, from, to))!.toLowerCase()}.`
                : note?.heard
                  ? example
                    ? `That was “${names[0]}” going into “${names[1]}”: a transition. If it sounds good to you, it works.`
                    : `Does “${names[1]}” work after “${names[0]}”?`
                  : `Hear “${names[0]}” go into “${names[1]}”.`;

  const answer = (go: () => void) => () => {
    go();
    if (!settings.knowsAnswers && !example) change({ knowsAnswers: true });
  };
  const asked = playing || (!!note?.heard && !waiting);

  return (
    <>
      <div className="player-what">
        <p className="player-place">
          <span className="mono">{state.joinCount > 1 ? `New ${state.joinCount - state.joins.length + 1} of ${state.joinCount}` : state.trying ? `Trying ${state.tried.indexOf(to) + 1} of ${others}` : `${run.index() + 1} of ${pairs}`}</span>
          <FitMark fit={fit} />
          <span className="player-why">{fit && reasons(fit)}</span>
        </p>
        <p className="player-pair">
          <button type="button" className="player-song ink-a" onClick={() => open({ kind: 'song', id: from })} title="Wrong song? Look at it here">
            {names[0]}
          </button>
          <Icon name="right" size={14} />
          <span className="visually-hidden">into</span>
          <button type="button" className="player-song ink-b" onClick={() => open({ kind: 'song', id: to })} title="Wrong song? Look at it here">
            {names[1]}
          </button>
        </p>
        <p className={`player-caption ${silence ? 'player-trouble' : ''}`} role={silence ? 'alert' : undefined}>
          {caption}
        </p>
      </div>

      <Timeline take={take} names={names} player={session.player} playing={playing} part={part} onPart={setPart} />

      <div className="player-answers">
        <button type="button" className={`answer answer-other ${asked ? 'answer-asked' : ''}`} onClick={answer(() => run.another())} title={`Hear a different song after “${names[0]}”`}>
          <Icon name="left" />
          Try another
        </button>
        <button type="button" id="play" className={`answer answer-play ${asked ? '' : 'answer-first'}`} onClick={() => run.toggle()}>
          <Icon name={playing || waiting ? 'stop' : 'play'} />
          {waiting ? 'Cancel' : playing ? 'Stop' : note?.heard ? 'Again' : 'Play'}
        </button>
        <button type="button" className={`answer answer-works ${asked ? 'answer-asked' : ''}`} aria-pressed={note?.verdict === 'works'} onClick={answer(() => run.keep())} title="These two stay together">
          Works
          <Icon name="right" />
        </button>
      </div>

      <div className="player-side">
        <button type="button" className="side-button" onClick={() => run.step(1)} title="Leave this one open and go on">
          Skip <Icon name="down" size={13} />
        </button>
        <button type="button" className="side-button" aria-pressed={note?.verdict === 'no'} onClick={() => run.reject()} title="Remember that these two do not go together, and hear the next song here">
          Doesn’t work
        </button>
        {!wide && (
          <button type="button" className="side-button" onClick={() => open({ kind: 'follow' })} title={`Everything that could follow “${names[0]}”`}>
            All {others}
          </button>
        )}
        <button type="button" className="side-button" aria-expanded={more} aria-controls="player-more" onClick={() => setMore(!more)}>
          {more ? 'Less' : 'More'}
        </button>
      </div>

      {example && note?.heard && !playing && !waiting && !more && (
        <p className="player-hint">
          <button type="button" className="button button-primary" onClick={onOwn}>
            Now with your own songs
          </button>
        </p>
      )}
      {more && <More from={from} to={to} names={names} trying={state.trying} spots={take?.pair.spots ?? 0} />}
      {!settings.knowsAnswers && !example && asked && !more && (
        <p className="player-hint">
          <b>Works</b>: these two stay together. <b>Try another</b>: hear a different song after “{names[0]}”.
        </p>
      )}
      <Credits songs={[a, b]} />
    </>
  );
}

const STYLES: MixStyle[] = ['auto', 'blend', 'quick', 'echo', 'cut'];

/** What is wanted less often: hearing more of it, another way of mixing, and putting right what is off. */
function More({ from, to, names, trying, spots }: { from: string; to: string; names: [string, string]; trying: boolean; spots: number }) {
  const { session, run } = useDesk();
  const ws = useWorkspace();
  const note = ws.pairs[pairKey(from, to)];
  const songs = [ws.songs[from], ws.songs[to]];
  const files = songs.filter((s) => s.audio?.kind === 'file').length;
  const { onDecks } = useUi();
  const whole = songs.every((s) => s.audio?.kind === 'file' || s.audio?.kind === 'demo');
  const long = session.player.take(from, to, 'long');
  const times = long && timing({ plan: long.pair.plan, a: long.a.side.analysis, b: long.b.side.analysis, leadBars: long.pair.leadBars, tailBars: long.pair.tailBars });
  const length = times ? formatTime(times.lead + times.overlap + times.tail) : '';

  return (
    <div className="player-more" id="player-more">
      <div className="player-more-row">
        <button type="button" className="button" onClick={() => run.play('long')}>
          <Icon name="play" size={13} /> {files === 2 ? 'Hear it in full' : 'Hear it longer'}
          {length && <span className="mono">{length}</span>}
        </button>
        {spots > 1 && (
          <button type="button" className="button" onClick={() => run.anotherSpot(spots)}>
            <Icon name="play" size={13} /> Another spot ({(note?.spot ?? 0) + 1} of {spots})
          </button>
        )}
        <button type="button" className="button" onClick={() => run.shiftBeats()} title="Moves one of the two songs along by a beat and plays it again">
          <Icon name="play" size={13} /> Beats are off? Shift one beat
        </button>
      </div>
      <div className="player-more-row">
        <label className="field">
          <span>How to mix</span>
          <select value={note?.style ?? 'auto'} onChange={(e) => run.setStyle(e.target.value as MixStyle)}>
            {STYLES.map((s) => (
              <option key={s} value={s}>
                {STYLE_NAME[s]}
              </option>
            ))}
          </select>
        </label>
        {trying && note?.verdict !== 'works' && (
          <button type="button" className="button" onClick={() => run.alsoWorks()} title="Remember it as a second choice, without changing the set">
            Also works
          </button>
        )}
        {note?.verdict && (
          <button type="button" className="button" onClick={() => run.forget(from, to)}>
            Clear my answer
          </button>
        )}
      </div>
      <div className="player-more-row">
        {[from, to].map((id, i) => (
          <button key={id} type="button" className="button" onClick={() => void session.player.playSong(id)}>
            <Icon name="play" size={13} /> Only “{names[i]}”
          </button>
        ))}
        {whole && (
          <button type="button" className="button" onClick={() => onDecks(from, to)} title="Every bar of both songs, and other places to mix them">
            See both songs in full
          </button>
        )}
      </div>
      {files === 2 && long && (
        <p>
          Start “{names[1]}” at {formatTime(long.pair.plan.bStart)} when “{names[0]}” is at {formatTime(long.pair.plan.aStart)}. {long.pair.plan.headline}.
        </p>
      )}
      <p className="fine">
        {files === 2
          ? 'Both songs are your own files, so the mix is made at the best place in the whole songs.'
          : 'A clip is 30 seconds from somewhere in the song. It shows whether two songs go together, not where to mix them. For that, add your own files of both.'}
      </p>
    </div>
  );
}

/** Everything has been gone through: what now? */
function TheEnd({ example, onOwn }: Omit<Props, 'wide'>) {
  const { run, session } = useDesk();
  const { tell, open: openPanel, settings, change } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const set = currentSet(ws);
  const pairs = changeOvers(set);
  const works = new Set(pairs.filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works').map(([a, b]) => pairKey(a, b)));
  const silent = set.order.filter((id) => finder.phase(id) === 'stuck');
  // Next to a song without sound there is nothing to hear, so nothing to hear again either.
  const open = pairs.filter(([a, b]) => !works.has(pairKey(a, b)) && !silent.includes(a) && !silent.includes(b)).length;
  // Songs that go well with neither of their neighbours.
  const loose = set.order.filter((id, i) => !works.has(pairKey(set.order[i - 1] ?? '', id)) && !works.has(pairKey(id, set.order[i + 1] ?? '')));
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const [copied, setCopied] = useState(false);
  const copy = (
    <button
      type="button"
      className="button"
      onClick={() =>
        void copySetList(session.store.get()).then((ok) => {
          if (ok) setCopied(true);
          else tell({ lines: ['The browser did not let this page copy. Open “Set” and copy it from there.'], tone: 'bad' });
        })
      }
    >
      {copied ? 'Copied' : 'Copy the set list'}
    </button>
  );
  const done = works.size === pairs.length;
  // Said once, when there is something worth keeping and nothing playing.
  const [advise] = useState(!example && !settings.toldToSave && works.size >= 3);
  useEffect(() => {
    if (advise) change({ toldToSave: true });
  }, [advise, change]);

  if (example) {
    return (
      <div className="the-end">
        <p className="the-end-words">{endWords(works.size, pairs.length)}</p>
        <div className="the-end-buttons">
          <button type="button" className="button button-primary" ref={first} onClick={onOwn}>
            Now with your own songs
          </button>
          <button type="button" className="button" onClick={() => run.playAt(pairs[0][0], pairs[0][1])}>
            <Icon name="play" size={13} /> Hear the examples again
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="the-end">
      <p className="the-end-words">{endWords(works.size, pairs.length)}</p>
      {silent.length > 0 && <p>{silent.length === 1 ? `“${songName(ws.songs[silent[0]])}” has no sound, so what goes into it and comes after it could not be heard.` : `${silent.length} songs have no sound, so what goes into them and comes after them could not be heard.`}</p>}
      <div className="the-end-buttons">
        {!done ? (
          <>
            {open > 1 && (
              <button type="button" className="button button-primary" ref={first} onClick={() => run.rearrangeRest()} title="Pairs that work stay together. The other songs get new neighbours.">
                <Icon name="play" size={13} /> Rearrange the others and play
              </button>
            )}
            {open > 0 && (
              <button type="button" className={`button ${open > 1 ? '' : 'button-primary'}`} ref={open > 1 ? undefined : first} onClick={() => run.hearRest()}>
                <Icon name="play" size={13} /> {open === 1 ? 'Hear the other one again' : `Hear the other ${open} again`}
              </button>
            )}
            {silent.length > 0 && (
              <button type="button" className={`button ${open > 0 ? '' : 'button-primary'}`} ref={open > 0 ? undefined : first} onClick={() => openPanel({ kind: 'song', id: silent[0] })}>
                Find {silent.length === 1 ? 'its sound' : 'their sound'}
              </button>
            )}
            {loose.length > 0 && works.size > 0 && (
              <button type="button" className="button" onClick={() => run.asideAll(loose)}>
                Set {plural(loose.length, 'leftover song')} aside
              </button>
            )}
            {copy}
          </>
        ) : (
          <>
            <button
              type="button"
              className="button button-primary"
              ref={first}
              onClick={() => {
                run.setRolling(true);
                run.playAt(pairs[0][0], pairs[0][1]);
              }}
            >
              <Icon name="play" size={13} /> Hear it all from the top
            </button>
            {copy}
          </>
        )}
      </div>
      {advise && (
        <p>
          This set is saved in this browser only, and Safari removes it after 7 days without a visit.{' '}
          <button type="button" className="link-button" onClick={() => openPanel({ kind: 'set' })}>
            Keep a copy
          </button>
        </p>
      )}
    </div>
  );
}
