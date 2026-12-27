import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { GRADE_NAME, type PairFit } from '../../lib/pair';
import { formatBpm } from '../../lib/format';
import { numbersFit } from '../../set/arrange';
import { useDesk, useFinder, usePlayerState, useRunState, useSessionNews, useWorkspace } from '../../set/hooks';
import { currentSet, ownFiles, pairKey, secondChoices, type SetSong } from '../../set/model';
import { VERDICT_WORDS, keySure, numberWords, reasons, songName, songTag, speedSure, verdictWords, type Tag } from '../../set/words';
import { KeyChip } from '../bits';
import { glide } from '../glide';
import { FitMark } from './FitMark';
import { Icon } from './icons';
import { useNumbers, useUi } from './ui';

/** The running order: every song, and between every two a button that plays one into the other. */

/** What a join is doing, or what was said about it. */
type JoinState = 'playing' | 'waiting' | 'works' | 'no' | 'maybe' | 'heard' | 'silent' | 'new';

export function Cover({ song }: { song: SetSong | undefined }) {
  const [broken, setBroken] = useState(false);
  return song?.artwork && !broken ? (
    <img className="cover" src={song.artwork} alt="" width={40} height={40} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
  ) : (
    <span className="cover cover-none" aria-hidden="true">
      {song?.audio?.kind === 'demo' ? <Icon name="note" size={20} /> : (/[\p{L}\p{N}]/u.exec(songName(song))?.[0] ?? '?').toUpperCase()}
    </span>
  );
}

export function Numbers({ song }: { song: SetSong }) {
  if (song.bpm === undefined && !song.key) return null;
  const sure = keySure(song);
  const fast = speedSure(song);
  return (
    <span className={`song-numbers ${song.numbers === 'measured' ? '' : 'song-numbers-told'}`}>
      {song.bpm !== undefined && (
        <span className={`mono ${fast ? '' : 'key-doubt'}`} title={fast ? undefined : 'A guess: the beat is hard to hear here'}>
          {formatBpm(song.bpm)}
          <span className="visually-hidden"> BPM</span>
          {!fast && <span aria-label="uncertain">?</span>}
        </span>
      )}
      {song.key && (
        <span className={sure ? '' : 'key-doubt'} title={sure ? undefined : 'A guess: half a minute of sound is often too little to be sure of a key'}>
          <KeyChip musicalKey={song.key} />
          {!sure && <span aria-label="uncertain">?</span>}
        </span>
      )}
    </span>
  );
}

const JOIN_WORDS: Record<JoinState, string> = { playing: 'Playing', waiting: 'Getting ready…', works: VERDICT_WORDS.works, no: VERDICT_WORDS.no, maybe: VERDICT_WORDS.maybe, heard: 'Heard', silent: 'No sound', new: 'New' };

interface JoinProps {
  from: string;
  to: string;
  names: [string, string];
  fit: PairFit | null;
  state: JoinState | null;
  /** The state in words, where the usual ones do not do. */
  words?: string | null;
  /** Which other songs work in this place, and how many they are. */
  others?: string;
  more?: number;
  here: boolean;
  /** It is one that is only being tried. */
  trying?: boolean;
  onPress: (from: string, to: string, trying?: boolean) => void;
}

const Join = memo(function Join({ from, to, names, fit, state, words: said, others, more, here, trying, onPress }: JoinProps) {
  const sounding = state === 'playing' || state === 'waiting';
  const words = (!sounding && said) || (state ? JOIN_WORDS[state] : '');
  return (
    <button
      type="button"
      className={`join ${state ? `join-${state}` : ''} ${here ? 'join-here' : ''}`}
      data-join={pairKey(from, to)}
      aria-current={here || undefined}
      aria-pressed={sounding}
      aria-label={`Hear “${names[0]}” go into “${names[1]}”. ${fit ? `${GRADE_NAME[fit.grade]}: ${reasons(fit)}` : 'Fit not known yet'}.${words ? ` ${words}.` : ''}${others ? ` ${others}` : ''}`}
      onClick={(e) => {
        e.currentTarget.focus(); // Safari does not, and the arrow keys go by where the focus is
        onPress(from, to, trying);
      }}
    >
      <span className="join-play">
        <Icon name={sounding ? 'stop' : 'play'} size={14} />
      </span>
      <FitMark fit={fit} />
      <span className="join-why">{fit && reasons(fit)}</span>
      {words && (
        <span className="join-state">
          {state === 'works' && <Icon name="check" size={14} />}
          {state === 'no' && <Icon name="cross" size={14} />}
          {words}
        </span>
      )}
      {others && (
        <span className="join-more" title={others}>
          +{more}
          {state !== 'works' && ' works'}
        </span>
      )}
    </button>
  );
});

/** "“Jaguar” works here too." */
function othersWords(ids: string[], songs: Record<string, SetSong>): string {
  const names = ids.slice(0, 3).map((id) => `“${songName(songs[id])}”`);
  const rest = ids.length - names.length;
  const list = [...names, ...(rest ? [`${rest} more`] : [])];
  return `${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]} ${ids.length > 1 ? 'work' : 'works'} here too.`;
}

interface RowProps {
  song: SetSong;
  number: number;
  total: number;
  tag: Tag;
  numbers: boolean;
  /** Which part this song has in what is on the player. */
  part: 'first' | 'second' | null;
  onOpen: (id: string) => void;
  onGrip: (e: ReactPointerEvent, id: string) => void;
}

const Row = memo(function Row({ song, number, total, tag, numbers, part, onOpen, onGrip }: RowProps) {
  return (
    <div className={`song ${part ? `song-${part}` : ''}`}>
      <span className="song-grip" onPointerDown={(e) => onGrip(e, song.id)} title="Drag to move this song" aria-hidden="true">
        <Icon name="grip" size={14} />
        <span className="mono">{number}</span>
      </span>
      <button
        type="button"
        className="song-open"
        data-song={song.id}
        aria-label={`Song ${number} of ${total}: ${songName(song)}${song.artist ? `, by ${song.artist}` : ''}. ${numbers ? numberWords(song) : ''}${tag.text}. Open`}
        onClick={() => onOpen(song.id)}
      >
        <Cover song={song} />
        <span className="song-name">
          <strong translate="no">{songName(song)}</strong>
          {song.artist && <span translate="no">{song.artist}</span>}
        </span>
        {numbers && <Numbers song={song} />}
        <span className={`song-tag song-tag-${tag.tone}`}>{tag.text}</span>
        <Icon name="open" size={14} />
      </button>
    </div>
  );
});

/** Scrolling by hand means that someone is reading, so the list does not move away under them. */
const READING_MS = 4000;

/** Brings the change-over that is being played, or was just gone to, into view. */
function useKeepInView(joinKey: string | null, sounding: boolean, listRef: React.RefObject<HTMLOListElement | null>) {
  const scrolledAt = useRef(-Infinity);
  useEffect(() => {
    const note = () => (scrolledAt.current = performance.now());
    window.addEventListener('wheel', note, { passive: true });
    window.addEventListener('touchmove', note, { passive: true });
    return () => {
      window.removeEventListener('wheel', note);
      window.removeEventListener('touchmove', note);
    };
  }, []);
  const last = useRef({ joinKey, sounding });
  useEffect(() => {
    const before = last.current;
    last.current = { joinKey, sounding };
    // Only when something was started or gone to. What the page has put on the player by itself, when it opens or when songs come in, can wait.
    if (!joinKey || (!sounding && !before.joinKey) || (before.joinKey === joinKey && (before.sounding || !sounding))) return;
    if (performance.now() - scrolledAt.current < READING_MS) return;
    const join = listRef.current?.querySelector<HTMLElement>(`[data-join="${CSS.escape(joinKey)}"]`);
    if (!join) return;
    const { top, bottom } = join.getBoundingClientRect();
    const player = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--player-height')) || 0;
    if (top > 90 && bottom < window.innerHeight - player - 90) return;
    join.scrollIntoView({ block: 'center', behavior: glide() });
  }, [joinKey, sounding, listRef]);
}

export function SongList() {
  const { run, session } = useDesk();
  const { open, settings } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const news = useSessionNews();
  const state = useRunState();
  const player = usePlayerState();
  const numbers = useNumbers();
  const set = currentSet(ws);
  const listRef = useRef<HTMLOListElement>(null);
  const [dragging, setDragging] = useState<{ id: string; to: number } | null>(null);

  const { at, trying, tried, joins, over } = state;
  const joinHere = at && !over ? pairKey(at.from, at.to) : null;
  useKeepInView(joinHere, at !== null && session.player.isOn(at.from, at.to), listRef);

  const openSong = useCallback((id: string) => open({ kind: 'song', id }), [open]);
  const press = useCallback((from: string, to: string, trying?: boolean) => run.press(from, to, trying), [run]);
  const choices = useMemo(() => secondChoices(ws), [ws]);

  // Dragging by the grip, the same for mouse, pen and finger. Alt+↑/↓ and the song's own page do it without.
  const onGrip = useCallback(
    (e: ReactPointerEvent, id: string) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const grip = e.currentTarget as HTMLElement;
      grip.setPointerCapture(e.pointerId);
      const { order } = currentSet(session.store.get());
      const from = order.indexOf(id);
      let to = from;
      let y = e.clientY;
      let frame = 0;
      const place = () => {
        const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('li[data-row]') ?? [])];
        const before = rows.filter((row) => {
          const { top, height } = row.getBoundingClientRect();
          return y > top + height / 2;
        }).length;
        to = Math.max(0, Math.min(order.length - 1, before > from ? before - 1 : before));
        setDragging({ id, to });
      };
      const scroll = () => {
        // Near an edge the page moves along, faster the closer it gets.
        const edge = 80;
        const low = window.innerHeight - edge - (document.querySelector('.player')?.clientHeight ?? 0);
        const by = y < edge ? (y - edge) / 6 : y > low ? (y - low) / 6 : 0;
        if (by) {
          window.scrollBy(0, by);
          place();
        }
        frame = requestAnimationFrame(scroll);
      };
      const move = (m: PointerEvent) => {
        y = m.clientY;
        place();
      };
      const done = (m: PointerEvent) => {
        cancelAnimationFrame(frame);
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', done);
        grip.removeEventListener('pointercancel', done);
        setDragging(null);
        run.occupy('drag', false);
        if (m.type === 'pointerup' && to !== from) run.move(id, to);
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', done);
      grip.addEventListener('pointercancel', done);
      frame = requestAnimationFrame(scroll);
      setDragging({ id, to });
      run.occupy('drag', true);
    },
    [run, session],
  );

  const fresh = new Set(joins.map(([a, b]) => pairKey(a, b)));
  const stateOf = (from: string, to: string): JoinState | null => {
    if (session.player.isOn(from, to)) return player.phase === 'playing' ? 'playing' : 'waiting';
    const note = ws.pairs[pairKey(from, to)];
    if (note?.verdict) return note.verdict;
    if (finder.phase(from) === 'stuck' || finder.phase(to) === 'stuck') return 'silent';
    if (fresh.has(pairKey(from, to))) return 'new';
    return note?.heard ? 'heard' : null;
  };
  const isHere = (from: string, to: string) => !over && at?.from === from && at.to === to;
  const join = (from: string, to: string, number?: number) => {
    const others = number ? [] : (choices.get(from) ?? []);
    return (
      <Join
        from={from}
        to={to}
        names={[songName(ws.songs[from]), songName(ws.songs[to])]}
        fit={numbersFit(ws, from, to, settings.keepPitch)}
        state={stateOf(from, to)}
        words={number ? (verdictWords(ws.pairs[pairKey(from, to)], ownFiles(ws, from, to)) ?? `Trying, number ${number}`) : verdictWords(ws.pairs[pairKey(from, to)], ownFiles(ws, from, to))}
        others={others.length ? othersWords(others, ws.songs) : undefined}
        more={others.length}
        here={isHere(from, to)}
        trying={number !== undefined}
        onPress={press}
      />
    );
  };

  const dragFrom = dragging ? set.order.indexOf(dragging.id) : -1;
  const total = set.order.length;
  return (
    <ol className="songs" role="list" ref={listRef} aria-label="Songs in order">
      {set.order.map((id, i) => {
        const song = ws.songs[id];
        const before = set.order[i - 1];
        const triedHere = trying && at !== null && at.from === before ? ws.songs[at.to] : undefined;
        const last = i === total - 1 && trying && at?.from === id ? ws.songs[at.to] : undefined;
        const drop = !dragging || dragging.to === dragFrom ? '' : dragging.to === i ? (dragging.to < dragFrom ? 'drop-before' : 'drop-after') : '';
        return (
          <li key={id} data-row className={`${dragging?.id === id ? 'dragging' : ''} ${drop}`}>
            {triedHere && at && <Tried song={triedHere} join={join(at.from, at.to, tried.indexOf(at.to) + 1)} />}
            {before && !triedHere && join(before, id)}
            <Row
              song={song}
              number={i + 1}
              total={total}
              tag={songTag(song, finder.phase(id), news.isReading(id))}
              numbers={numbers}
              part={over || !at ? null : at.from === id ? 'first' : at.to === id && !trying ? 'second' : null}
              onOpen={openSong}
              onGrip={onGrip}
            />
            {last && at && <Tried song={last} join={join(at.from, at.to, tried.indexOf(at.to) + 1)} />}
          </li>
        );
      })}
    </ol>
  );
}

/** A song being tried in a place that is not its own. */
function Tried({ song, join }: { song: SetSong; join: React.ReactNode }) {
  return (
    <div className="tried">
      {join}
      <div className="tried-song">
        <Cover song={song} />
        <span className="song-name">
          <strong translate="no">{songName(song)}</strong>
          {song.artist && <span translate="no">{song.artist}</span>}
        </span>
        <span className="tried-note">Nothing has changed yet. “Works” puts it in this place.</span>
      </div>
    </div>
  );
}
