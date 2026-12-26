import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatTime, plural } from '../../lib/format';
import { GRADE_NAME, STYLE_NAME, type MixStyle, type PairFit } from '../../lib/pair';
import { numbersFit } from '../../set/arrange';
import { useDesk, useFinder, useHistory, usePlayerState, useRunState, useWorkspace } from '../../set/hooks';
import { changeOvers, currentSet, ownFiles, pairKey, type PairNote, type SetSong } from '../../set/model';
import type { Take } from '../../set/player';
import type { RunState } from '../../set/run';
import { FIRST_ENDING, askWords, endWords, nowWords, reasons, silenceWords, songName, verdictWords, type Part } from '../../set/words';
import { FitMark } from './FitMark';
import { Blocks, Timeline, timesOf } from './Timeline';
import { copySetList } from './takeAway';
import { Icon } from './icons';
import { useUi } from './ui';

/**
 * The one place where sound is started, stopped and answered. It stays at the
 * bottom of the window. Before anything has been played, and after the list was
 * changed, it is a single wide button; while somebody is listening its height
 * never changes, so no button ever moves under a finger.
 */

interface Props {
  /** Room for waves, and for a list of follow-ups beside the running order. */
  wide: boolean;
  /** Only the example songs are in the set. */
  example: boolean;
  /** Go to where songs are pasted. */
  onOwn: () => void;
  /** In a narrow window: everything that could follow stands in the place of the running order. */
  following: boolean;
  onFollow: () => void;
}

/** Set when a button that had the focus has just gone. */
const FocusLost = createContext<{ current: boolean }>({ current: false });

/**
 * The player changes its form under somebody who works with the keyboard.
 * Whatever main button the new form has then takes the focus over.
 */
function useTakesFocus(button: React.RefObject<HTMLElement | null>, selector?: string) {
  const lost = useContext(FocusLost);
  useLayoutEffect(() => {
    if (lost.current) (selector ? button.current?.querySelector<HTMLElement>(selector) : button.current)?.focus({ preventScroll: true });
    lost.current = false;
    return () => {
      // Asked while the old buttons are still on the page.
      lost.current = document.activeElement?.closest('.player') != null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function PlayerBar(props: Props) {
  const ref = useRef<HTMLElement>(null);
  const lost = useRef(false);
  useHeight(ref);
  const { over, at } = useRunState();
  const { order } = currentSet(useWorkspace());
  return (
    <section className={`player ${props.wide ? 'player-wide' : 'player-narrow'}`} aria-label="Player" id="player" ref={ref} data-keys>
      <div className="player-inner">
        <FocusLost.Provider value={lost}>
          {over ? <TheEnd {...props} /> : at ? <Listening {...props} /> : <p className="player-empty">{order.length === 1 ? 'Add one more song to hear a transition.' : 'Two songs in the list make a transition.'}</p>}
        </FocusLost.Provider>
      </div>
    </section>
  );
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

/** Long enough to be read. */
const READ_MS = 4000;

function useRemark(remark: RunState['remark'], place: string): RunState['remark'] {
  const [shown, setShown] = useState<RunState['remark']>(null);
  const seen = useRef(remark?.n ?? 0);
  // It is about the transition it was made on. The order of these two matters.
  useEffect(() => setShown(null), [place]);
  useEffect(() => {
    if (!remark || remark.n === seen.current) return;
    seen.current = remark.n;
    setShown(remark);
    const timer = setTimeout(() => setShown(null), READ_MS);
    return () => clearTimeout(timer);
  }, [remark]);
  return shown;
}

/** Where the clips come from, with a way to the whole songs. Apple asks for both. */
export function Credits({ songs, short = false }: { songs: (SetSong | undefined)[]; short?: boolean }) {
  const clips = songs.filter((s): s is SetSong => s?.audio?.kind === 'apple' && !!s.page);
  if (!clips.length) return null;
  return (
    <p className="credits">
      <span className="credits-songs">
        {short ? 'Apple Music:' : 'Listen on Apple Music:'}{' '}
        {clips.map((s) => (
          <a key={s.id} href={s.page} target="_blank" rel="noreferrer">
            <span>{songName(s)}</span>
            <Icon name="out" size={11} />
          </a>
        ))}
      </span>
      <span>Previews provided courtesy of iTunes{short ? '' : '.'}</span>
    </p>
  );
}

// ── What is on the player ───────────────────────────────────────────────────

/** Everything the player shows about the transition it is on. */
interface Stage {
  from: string;
  to: string;
  names: [string, string];
  songs: [SetSong, SetSong];
  note: PairNote | undefined;
  fit: PairFit | null;
  take: Take | null;
  playing: boolean;
  waiting: boolean;
  late: boolean;
  overlap: boolean;
  /** "4 of 29" */
  place: string;
  /** How many songs could follow the first one. */
  others: number;
}

interface Caption {
  text: string;
  /** More than fits beside the buttons on a phone. */
  long?: boolean;
  /** The very first ending, which explains the two answers. */
  first?: boolean;
  bad?: boolean;
  /** A song that needs a look before anything can be heard. */
  look?: string;
}

function Listening(props: Props) {
  const { wide, following, onFollow } = props;
  const { session, run } = useDesk();
  const { settings, change, open } = useUi();
  const ws = useWorkspace();
  const state = useRunState();
  const player = usePlayerState();
  useFinder();
  const [part, setPart] = useState<Part | null>(null);
  const [more, setMore] = useState(false);

  const { from, to } = state.at!;
  const songs: [SetSong, SetSong] = [ws.songs[from], ws.songs[to]];
  const names: [string, string] = [songName(songs[0]), songName(songs[1])];
  const note = ws.pairs[pairKey(from, to)];
  const on = session.player.isOn(from, to);
  const playing = on && player.phase === 'playing';
  const waiting = on && player.phase === 'getting-ready';
  const late = useLate(waiting);
  const take = session.player.take(from, to, on ? player.length : run.usualLength());
  const remark = useRemark(state.remark, pairKey(from, to));
  const others = run.followers(from).length;
  const s: Stage = {
    from,
    to,
    names,
    songs,
    note,
    take,
    playing,
    waiting,
    late,
    others,
    fit: numbersFit(ws, from, to, settings.keepPitch),
    overlap: !take || timesOf(take)!.overlap > 0,
    place:
      state.joinCount > 1
        ? `New ${state.joinCount - state.joins.length + 1} of ${state.joinCount}`
        : state.trying
          ? `Song ${state.tried.indexOf(to) + 1} of ${others}`
          : `${run.index() + 1} of ${currentSet(ws).order.length - 1}`,
  };
  const openSong = useCallback((which: 0 | 1) => open({ kind: 'song', id: which ? to : from, versions: true }), [open, from, to]);

  if (state.starting || ((state.fresh || state.news) && !playing && !waiting)) return <Before s={s} wide={wide} more={more} setMore={setMore} />;

  const about = player.now?.kind === 'pair' && player.now.from === from && player.now.to === to;
  const alone = player.phase !== 'idle' && player.now?.kind !== 'pair' ? player.now : null;
  const caption = ((): Caption => {
    const short = !wide;
    const silence = about && !waiting ? silenceWords(player, ws.songs) : null;
    if (silence) {
      const look = player.problem === 'no-sound' ? player.about[0] : undefined;
      return { text: short && look ? `No sound for “${songName(ws.songs[look])}”.` : silence, long: true, bad: true, look };
    }
    if (late) return { text: short ? 'Getting ready…' : 'Getting ready. It starts by itself.' };
    if (remark) return { text: short ? remark.short : remark.text };
    // It starts within a moment, so what will be true then is said already.
    if (playing || waiting) return { text: nowWords(part ?? 'first', names[0], names[1], { short, overlap: s.overlap }) };
    if (alone) return { text: `Playing only “${alone.kind === 'song' ? songName(ws.songs[alone.id]) : 'another version'}”.` };
    if (state.exhausted) return { text: `No other song is left to try after “${names[0]}”.`, long: true };
    if (about && player.ended && !settings.knowsAnswers) return { text: FIRST_ENDING, long: true, first: true };
    const said = verdictWords(note, ownFiles(ws, from, to));
    if (said) return { text: `You said: ${said[0].toLowerCase()}${said.slice(1)}.` };
    if (!note?.heard) return { text: short ? 'Not heard yet.' : `Hear “${names[0]}” go into “${names[1]}”.` };
    if (about && !player.ended) return { text: 'Stopped. Does it work?' };
    return { text: askWords(names[0], names[1], { short, trying: state.trying }) };
  })();

  const answers = <Answers s={s} wide={wide} onAnswer={() => !settings.knowsAnswers && change({ knowsAnswers: true })} />;
  const beats = (
    <button type="button" className="small-button" style={s.overlap ? undefined : { visibility: 'hidden' }} onClick={() => run.shiftBeats()} aria-label={`Beats clash? Move “${names[1]}” by one beat and play it again`}>
      Beats clash?
    </button>
  );
  const moreButton = (
    <button type="button" className="small-button" aria-expanded={more} aria-controls="player-more" onClick={() => setMore(!more)}>
      {more ? 'Less' : 'More'}
    </button>
  );
  const no = (
    <button type="button" className="small-button" aria-pressed={note?.verdict === 'no'} onClick={() => run.reject()} aria-label={`Doesn’t work: “${names[0]}” into “${names[1]}”`}>
      Doesn’t work
    </button>
  );
  const previous = (
    <button type="button" className="small-button" disabled={!state.trying && run.index() <= 0} onClick={() => run.step(-1)} aria-label={state.trying ? 'Previous song tried here' : 'Previous transition'}>
      <Icon name="up" />
    </button>
  );
  const next = (
    <button type="button" className="small-button" onClick={() => run.step(1)} aria-label="Next transition">
      Next <Icon name="down" size={14} />
    </button>
  );
  const panel = more && <More s={s} wide={wide} />;

  if (!wide) {
    return (
      <>
        {panel}
        <div className="narrow-top">
          <div className="narrow-words">
            {caption.long ? (
              <p className={`narrow-long ${caption.bad ? 'player-trouble' : ''}`}>{caption.text}</p>
            ) : (
              <>
                <p>
                  {s.place}
                  {s.fit && ` · ${GRADE_NAME[s.fit.grade]}`}
                </p>
                <p className="narrow-now">{caption.text}</p>
              </>
            )}
          </div>
          {caption.look ? (
            <button type="button" className="small-button" onClick={() => open({ kind: 'song', id: caption.look! })}>
              Fix it
            </button>
          ) : (
            !caption.long && beats
          )}
          {(!caption.first || more) && moreButton}
        </div>
        <Blocks take={take} names={names} player={session.player} playing={playing} part={part} onPart={setPart} onOpen={openSong} />
        <div className="narrow-side">
          {previous}
          {no}
          <button type="button" className="small-button" id="show-follow" aria-expanded={following} onClick={onFollow} aria-label={following ? 'Back to the set' : others > 1 ? `Show all ${others} songs that could follow “${names[0]}”` : `Find other songs that could follow “${names[0]}”`}>
            {following ? (
              'Back to set'
            ) : others < 2 ? (
              'Find others'
            ) : (
              <>
                <span className="roomy">Show all</span>
                <span className="tight">All</span> {others}
              </>
            )}
          </button>
          {next}
        </div>
        {answers}
        <CreditLine songs={songs} />
      </>
    );
  }

  return (
    <>
      {panel}
      <div className="player-what">
        <p className="player-place">
          <span className="mono">{s.place}</span>
          <FitMark fit={s.fit} />
        </p>
        <p className="player-pair">
          <button type="button" className="player-song ink-a" onClick={() => openSong(0)} title="Wrong song? Look at it here">
            {names[0]}
          </button>
          <Icon name="right" size={14} />
          <span className="visually-hidden">into</span>
          <button type="button" className="player-song ink-b" onClick={() => openSong(1)} title="Wrong song? Look at it here">
            {names[1]}
          </button>
        </p>
        {!caption.long && s.fit && <p className="player-why">{reasons(s.fit)}</p>}
        <p className={`player-caption ${caption.bad ? 'player-trouble' : ''}`}>
          {caption.text}{' '}
          {caption.look && (
            <button type="button" className="link-button" onClick={() => open({ kind: 'song', id: caption.look! })}>
              Fix it
            </button>
          )}
        </p>
      </div>
      <div className="player-middle">
        <Timeline take={take} names={names} player={session.player} playing={playing} part={part} onPart={setPart} />
        <div className="player-side">
          {beats}
          <Longer s={s} className="small-button" />
          {state.trying && (
            <button type="button" className="small-button" aria-pressed={note?.verdict === 'works'} onClick={() => run.alsoWorks()} aria-label={`Also works: “${names[0]}” into “${names[1]}”. The set stays as it is`}>
              Also works
            </button>
          )}
        </div>
      </div>
      <div className="player-right">
        {answers}
        <div className="player-side">
          {previous}
          {next}
          {no}
          {moreButton}
        </div>
      </div>
      <Credits songs={songs} />
    </>
  );
}

/** Keeps its place in a set that has clips, so that the buttons above it stay where they are from one transition to the next. */
function CreditLine({ songs }: { songs: SetSong[] }) {
  const ws = useWorkspace();
  const { order, crate } = currentSet(ws);
  const clips = [...order, ...crate].some((id) => ws.songs[id]?.audio?.kind === 'apple');
  return clips ? (
    <div className="credit-place">
      <Credits songs={songs} short />
    </div>
  ) : null;
}

/** The three big buttons: always there, always in the same place. */
function Answers({ s, wide, onAnswer }: { s: Stage; wide: boolean; onAnswer: () => void }) {
  const { run } = useDesk();
  const main = useRef<HTMLButtonElement>(null);
  useTakesFocus(main);
  const [a, b] = s.names;
  const heard = s.note?.heard;
  const asked = s.playing || (!!heard && !s.waiting);
  const active = s.playing || s.waiting;
  return (
    <div className="answers">
      <button
        type="button"
        className={`answer answer-other ${asked ? 'answer-asked' : ''}`}
        onClick={() => {
          onAnswer();
          run.another();
        }}
        aria-label={`Try another song after “${a}”`}
      >
        {wide && <Icon name="left" />}
        <span>Try another song</span>
      </button>
      <button type="button" id="play" ref={main} className={`answer answer-play ${asked || active ? '' : 'answer-first'}`} onClick={() => run.toggle()} aria-label={active ? undefined : heard ? 'Hear it again' : `Play “${a}” into “${b}”`}>
        <Icon name={active ? 'stop' : 'play'} />
        {s.late ? 'Cancel' : active ? 'Stop' : heard ? 'Again' : 'Play'}
      </button>
      <button
        type="button"
        className={`answer answer-works ${asked ? 'answer-asked' : ''}`}
        aria-pressed={s.note?.verdict === 'works'}
        onClick={() => {
          onAnswer();
          run.keep();
        }}
        aria-label={`Works: “${a}” into “${b}”`}
      >
        {!wide && <Icon name="check" />}
        Works
        {wide && <Icon name="right" />}
      </button>
    </div>
  );
}

const isWhole = (song: SetSong): boolean => song.audio?.kind === 'file' || song.audio?.kind === 'demo';

function longWords(take: Take | null): string {
  const times = timesOf(take);
  return times ? formatTime(times.lead + times.overlap + times.tail) : '';
}

/** More of both songs before and after. With two whole songs it is the real mix, at the best place in them. */
function Longer({ s, className, words }: { s: Stage; className: string; words?: string }) {
  const { session, run } = useDesk();
  const long = longWords(session.player.take(s.from, s.to, 'long'));
  const full = s.songs.every((song) => song.audio?.kind === 'file');
  return (
    <button type="button" className={className} onClick={() => run.play('long')} aria-label={`${full ? 'Hear the full mix' : 'Hear it longer'}${long ? `, ${long}` : ''}`}>
      <Icon name="play" size={12} /> {words ?? (full ? 'Full mix' : 'Longer')}
      {long && <span className="mono">{long}</span>}
    </button>
  );
}

// ── Before the first play, and after a change ───────────────────────────────

/** One wide button, with what has changed above it. */
function Before({ s, wide, more, setMore }: { s: Stage; wide: boolean; more: boolean; setMore: (more: boolean) => void }) {
  const { session, run } = useDesk();
  const state = useRunState();
  const history = useHistory();
  const { news, joins, starting } = state;
  const main = useRef<HTMLButtonElement>(null);
  useTakesFocus(main);
  const late = useLate(starting);
  const [a, b] = s.names;
  const long = news?.kind === 'file' ? longWords(session.player.take(s.from, s.to, 'long')) : '';
  const files = s.songs.filter((song) => song.audio?.kind === 'file').length;

  const label = starting
    ? late
      ? 'Cancel'
      : `Hear “${a}” go into “${b}”`
    : news && joins.length
      ? joins.length === 1
        ? 'Hear the new transition'
        : `Hear the ${joins.length} new transitions`
      : news?.kind === 'file' && long
        ? files === 2
          ? `Hear the full mix of “${a}” into “${b}”`
          : `Hear “${a}” go into “${b}”, longer`
        : news?.kind === 'recording'
          ? news.song === s.from
            ? `Hear it go into “${b}”`
            : `Hear “${a}” go into it`
          : // Once everything has an answer, there is nothing to carry on with.
            news?.kind === 'back' && !s.note?.verdict
            ? `Carry on with “${a}” into “${b}”`
            : `Hear “${a}” go into “${b}”`;

  return (
    <div className={`before ${news || starting ? 'before-news' : ''}`}>
      {more && news && <More s={s} wide={wide} />}
      {(news || (starting && late)) && (
        <div className="before-words">
          <p>{starting ? 'Finding the first songs. It starts by itself.' : news!.lines.join(' ')}</p>
          {news && news.kind !== 'back' && !starting && (
            <>
              {history.undo && (
                <button type="button" className="small-button" onClick={() => run.undo()} aria-label={`Undo: ${history.undo}`}>
                  Undo
                </button>
              )}
              <button type="button" className="small-button" aria-expanded={more} aria-controls="player-more" onClick={() => setMore(!more)}>
                {more ? 'Less' : 'More'}
              </button>
            </>
          )}
        </div>
      )}
      <button type="button" id="play" ref={main} className="answer answer-first before-play" onClick={() => (news?.kind === 'file' && long && !starting ? run.play('long') : run.toggle())}>
        <Icon name={starting && late ? 'stop' : 'play'} />
        <span>{label}</span>
        {long && <span className="mono">{long}</span>}
      </button>
      {/* One of the two can be heard on its own from here. */}
      {session.player.get().phase !== 'idle' && !starting && <Credits songs={s.songs} short={!wide} />}
    </div>
  );
}

// ── More ────────────────────────────────────────────────────────────────────

const STYLES: MixStyle[] = ['auto', 'blend', 'quick', 'echo', 'cut'];

/** What is wanted less often: hearing more of it, another way of mixing, and putting right what is off. */
function More({ s, wide }: { s: Stage; wide: boolean }) {
  const { session, run } = useDesk();
  const { onDecks } = useUi();
  const { trying } = useRunState();
  const history = useHistory();
  const { from, to, names, note, songs, fit } = s;
  const spots = s.take?.pair.spots ?? 0;
  const files = songs.map((song) => song.audio?.kind === 'file');
  const long = session.player.take(from, to, 'long');

  return (
    <div className="player-more" id="player-more">
      {!wide && fit && (
        <p>
          {GRADE_NAME[fit.grade]}: {reasons(fit)}
        </p>
      )}
      <div className="player-more-row">
        {!wide && <Longer s={s} className="button" words={files.every(Boolean) ? 'Hear the full mix' : 'Hear it longer'} />}
        {spots > 1 && (
          <button type="button" className="button" onClick={() => run.anotherSpot(spots)}>
            <Icon name="play" size={13} /> Another spot ({(note?.spot ?? 0) + 1} of {spots})
          </button>
        )}
        <label className="field">
          <span>How to mix</span>
          <select value={note?.style ?? 'auto'} onChange={(e) => run.setStyle(e.target.value as MixStyle)}>
            {STYLES.map((style) => (
              <option key={style} value={style}>
                {STYLE_NAME[style]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="player-more-row">
        {[from, to].map((id, i) => {
          const on = session.player.isOnSong(id);
          return (
            <button key={id} type="button" className="button" aria-pressed={on} onClick={() => (on ? session.player.stop() : void session.player.playSong(id))}>
              <Icon name={on ? 'stop' : 'play'} size={13} /> Only “{names[i]}”
            </button>
          );
        })}
        {!wide && trying && (
          <button type="button" className="button" aria-pressed={note?.verdict === 'works'} onClick={() => run.alsoWorks()} title="Remember it as a second choice, without changing the set">
            Also works
          </button>
        )}
        {note?.verdict && (
          <button type="button" className="button" onClick={() => run.forget(from, to)}>
            Clear my answer
          </button>
        )}
        {!wide && history.undo && (
          <button type="button" className="button" onClick={() => run.undo()}>
            Undo: {history.undo}
          </button>
        )}
        {songs.every(isWhole) && (
          <button type="button" className="button" onClick={() => onDecks(from, to)} title="Every bar of both songs, and other places to mix them">
            Open on the two decks
          </button>
        )}
      </div>
      {files[0] && files[1] && long ? (
        <p>
          Start “{names[1]}” at {formatTime(long.pair.plan.bStart)} when “{names[0]}” is at {formatTime(long.pair.plan.aStart)}. {long.pair.plan.headline}. Both songs are your own files, so this is the best place in the whole songs.
        </p>
      ) : files[0] ? (
        <p className="fine">
          “{names[0]}” leaves at its real ending. “{names[1]}” is still a clip, so where it comes in is a guess.
        </p>
      ) : files[1] ? (
        <p className="fine">
          “{names[1]}” comes in where it really begins. “{names[0]}” is still a clip, so where it leaves is a guess.
        </p>
      ) : songs.some((song) => song.audio?.kind === 'apple') ? (
        <p className="fine">A clip is 30 seconds from somewhere in the song. It shows whether two songs go together, not where to mix them. For that, add your own files of both.</p>
      ) : null}
      <p className="fine">Can’t hear it? Turn the volume up. On an older iPhone, also check the silent switch on the side.</p>
    </div>
  );
}

// ── The end ─────────────────────────────────────────────────────────────────

/** Everything has been gone through: what now? */
function TheEnd({ example, onOwn }: Props) {
  const { run, session } = useDesk();
  const { tell, open: openPanel, settings, change } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const { ends } = useRunState();
  const set = currentSet(ws);
  const pairs = changeOvers(set);
  const works = new Set(pairs.filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works').map(([a, b]) => pairKey(a, b)));
  const silent = set.order.filter((id) => finder.phase(id) === 'stuck');
  // Next to a song without sound there is nothing to hear, so nothing to hear again either.
  const open = pairs.filter(([a, b]) => !works.has(pairKey(a, b)) && !silent.includes(a) && !silent.includes(b)).length;
  // Songs that go well with neither of their neighbours.
  const loose = set.order.filter((id, i) => !works.has(pairKey(set.order[i - 1] ?? '', id)) && !works.has(pairKey(id, set.order[i + 1] ?? '')));
  const box = useRef<HTMLDivElement>(null);
  useTakesFocus(box, '.button-primary');
  const [copied, setCopied] = useState(false);
  const done = works.size === pairs.length;
  // Said once, when there is something worth keeping and nothing playing.
  const [advise] = useState(!example && !settings.toldToSave && works.size >= 3);
  useEffect(() => {
    if (advise) change({ toldToSave: true });
  }, [advise, change]);

  /** The first of them that applies is the one to go for. */
  const buttons: ({ key: string; words: string; go: () => void; play?: boolean } | false)[] = example
    ? [
        { key: 'own', words: 'Paste your own songs', go: onOwn },
        { key: 'top', words: 'Hear it all from the top', play: true, go: () => run.hearAll() },
      ]
    : (() => {
        const copy = {
          key: 'copy',
          words: copied ? 'Copied' : 'Copy the set list',
          go: () =>
            void copySetList(session).then((ok) => {
              if (!ok) return tell({ lines: ['The browser did not let this page copy. Open the set’s page and copy it from there.'], tone: 'bad' });
              setCopied(true);
              run.say('The set list is copied.');
            }),
        };
        if (done) return [copy, { key: 'top', words: 'Hear it all from the top', play: true, go: () => run.hearAll() }];
        const rearrange = open > 1 && { key: 'rearrange', words: 'Rearrange the others and play', play: true, go: () => run.rearrangeRest() };
        const again = open > 0 && { key: 'again', words: open === 1 ? 'Hear the other one again' : `Hear the other ${open} again`, play: true, go: () => run.hearRest() };
        return [
          ...(set.auto ? [rearrange, again] : [again, rearrange]),
          silent.length > 0 && { key: 'silent', words: `Find ${silent.length === 1 ? 'its sound' : 'their sound'}`, go: () => openPanel({ kind: 'song', id: silent[0] }) },
          ends > 1 && loose.length > 0 && works.size > 0 && { key: 'loose', words: `Set ${plural(loose.length, 'leftover song')} aside`, go: () => run.asideAll(loose) },
          copy,
        ];
      })();

  return (
    <div className="the-end" ref={box}>
      <p className="the-end-words">{endWords(works.size, pairs.length)}</p>
      {!example && silent.length > 0 && (
        <p>{silent.length === 1 ? `“${songName(ws.songs[silent[0]])}” has no sound, so what goes into it and comes after it could not be heard.` : `${silent.length} songs have no sound, so what goes into them and comes after them could not be heard.`}</p>
      )}
      <div className="the-end-buttons">
        {buttons
          .filter((b) => b !== false)
          .map((b, i) => (
            <button key={b.key} type="button" className={`button ${i === 0 ? 'button-primary' : ''}`} onClick={b.go}>
              {b.play && <Icon name="play" size={13} />} {b.words}
            </button>
          ))}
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
