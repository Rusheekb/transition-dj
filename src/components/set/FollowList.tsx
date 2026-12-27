import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { plainWords } from '../../lib/links';
import { GRADE_NAME, pairFit, type PairFit } from '../../lib/pair';
import { loadCatalog, recommend, type Catalog, type CatalogSong } from '../../lib/recommend';
import { numbersFit, numbersOf } from '../../set/arrange';
import { hear } from '../../set/hear';
import { useDesk, useFinder, usePlayerState, useRunState, useWorkspace } from '../../set/hooks';
import { currentSet, fromCatalog, pairKey, songInSet, type Verdict } from '../../set/model';
import { VERDICT_WORDS, reasons, songName } from '../../set/words';
import { FitMark } from './FitMark';
import { focusSoon } from './focus';
import { Icon } from './icons';
import { Cover } from './SongList';
import { useUi } from './ui';

/** Everything that could come after the song that is playing, best first. One press plays it. */

const SHOWN = 12;

/** What is to be said about a song after `from`: whether it is the one that sounds, and what has come of it. */
function usePlaces(from: string | null) {
  const { run, session } = useDesk();
  const ws = useWorkspace();
  const finder = useFinder();
  const { at } = useRunState();
  usePlayerState();
  return (id: string | null, otherwise: string): Place => {
    if (!from || !id) return { on: false, here: false, stuck: false, where: otherwise };
    const note = ws.pairs[pairKey(from, id)];
    const stuck = finder.phase(id) === 'stuck';
    const leader = run.keptAfter(id, from);
    return {
      on: session.player.isOn(from, id),
      here: at?.to === id,
      stuck,
      verdict: note?.verdict,
      kept: !stuck && !note?.verdict && leader !== null,
      where: stuck ? 'No sound' : note?.verdict ? VERDICT_WORDS[note.verdict] : leader ? `Kept after “${songName(ws.songs[leader])}”` : note?.heard ? 'Heard' : otherwise,
    };
  };
}

interface Place {
  on: boolean;
  here: boolean;
  stuck: boolean;
  verdict?: Verdict;
  /** `where` names the song it is kept after, which can be as long as any name. */
  kept?: boolean;
  where: string;
}

/** One song that could come next. Pressing it plays the change into it. */
function Row({ from, title, artist, cover, fit, place, onPress }: { from: string; title: string; artist: string; cover?: ReactNode; fit: PairFit | null; place: Place; onPress: () => void }) {
  return (
    <button
      type="button"
      className={`follow-song ${place.here ? 'follow-here' : ''} ${place.verdict ? `follow-${place.verdict}` : ''}`}
      aria-pressed={place.on}
      disabled={place.stuck}
      aria-label={`Hear “${from}” go into “${title}”${artist ? ` by ${artist}` : ''}. ${fit ? `${GRADE_NAME[fit.grade]}: ${reasons(fit)}` : 'Fit not known yet'}. ${place.where}.`}
      onClick={(e) => {
        e.currentTarget.focus();
        onPress();
      }}
    >
      <span className="join-play">
        <Icon name={place.on ? 'stop' : 'play'} size={14} />
      </span>
      {cover}
      <span className="follow-words">
        <span className="song-name">
          <strong translate="no">{title}</strong>
          {artist && <span translate="no">{artist}</span>}
        </span>
        <span className="follow-fit">
          <FitMark fit={fit} />
          {!place.kept && <span>{place.where}</span>}
        </span>
        {place.kept && <span className="follow-note">{place.where}</span>}
      </span>
    </button>
  );
}

export function FollowList() {
  const { run } = useDesk();
  const { settings } = useUi();
  const ws = useWorkspace();
  const { at } = useRunState();
  const [wanted, setWanted] = useState('');
  const [all, setAll] = useState(false);
  const [ideas, setIdeas] = useState<CatalogSong[]>([]);
  const from = at?.from ?? null;
  const placeOf = usePlaces(from);
  useEffect(() => {
    setWanted('');
    setAll(false);
  }, [from]);
  if (!from || !at) return null;

  const { order } = currentSet(ws);
  const next = order[order.indexOf(from) + 1];
  const words = plainWords(wanted).split(' ').filter(Boolean);
  // An idea that has been tried stays where it was pressed. Here it would push everything below it down.
  const tried = new Set(ideas.map((idea) => songInSet(ws, fromCatalog(idea))));
  const list = run.followers(from).filter(({ id }) => {
    const song = ws.songs[id];
    return !tried.has(id) && words.every((w) => plainWords(`${song.artist} ${songName(song)}`).includes(w));
  });
  const shown = all || words.length ? list : list.slice(0, SHOWN);
  const numberOf = (id: string) => (id === next ? 'Next now' : order.includes(id) ? `Number ${order.indexOf(id) + 1}` : 'Set aside');

  return (
    <div className="follow">
      <p className="fine">Best fit first, by speed, key and energy. Nothing in the set changes until you press Works.</p>
      {list.length > SHOWN || wanted ? (
        <input type="search" className="follow-find" value={wanted} placeholder="Find a song in this list" aria-label="Find a song in this list" onChange={(e) => setWanted(e.target.value)} />
      ) : null}
      <ol className="follow-list" role="list" aria-label={`Songs that could follow “${songName(ws.songs[from])}”`}>
        {shown.map(({ id }) => (
          <li key={id}>
            <Row
              from={songName(ws.songs[from])}
              title={songName(ws.songs[id])}
              artist={ws.songs[id].artist}
              cover={<Cover song={ws.songs[id]} />}
              fit={numbersFit(ws, from, id, settings.keepPitch)}
              place={placeOf(id, numberOf(id))}
              onPress={() => run.press(from, id, true)}
            />
          </li>
        ))}
      </ol>
      {!list.length && <p className="fine">{wanted ? 'No song in this set is called that.' : 'There is no other song in the set yet.'}</p>}
      {shown.length < list.length && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setAll(true);
            focusSoon(`.follow > .follow-list li:nth-child(${SHOWN + 1}) button`);
          }}
        >
          Show all {list.length}
        </button>
      )}
      <Ideas key={from} from={from} onList={setIdeas} />
    </div>
  );
}

const STYLE_NAME: Record<string, string> = { edm: 'EDM', latin: 'Latin', pop: 'Pop', 'r&b': 'R&B', rap: 'Rap', rock: 'Rock' };
/** So many ideas at a time. */
const A_FEW = 10;

/** Well-known songs that would fit here and are not in the set. Pressing one plays it in this place. */
function Ideas({ from, onList }: { from: string; onList: (ideas: CatalogSong[]) => void }) {
  const desk = useDesk();
  const { session, run } = desk;
  const { settings, change } = useUi();
  const ws = useWorkspace();
  const placeOf = usePlaces(from);
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(A_FEW);
  // As it was when this place was come to: an idea that is pressed is in the set from then on, and stays in this list all the same.
  const [had] = useState(() => new Set(session.songs().map((s) => plainWords(`${s.artist} ${s.title}`))));
  const song = ws.songs[from];
  const known = numbersOf(song);
  // The list does not change under a finger because the song has been measured in the meantime.
  const [first, setFirst] = useState(known);
  if (!first && known) setFirst(known);
  const numbers = first ?? known;
  const style = catalog?.genres.includes(settings.style) ? settings.style : '';

  useEffect(() => {
    if (!open || catalog) return;
    let here = true;
    loadCatalog()
      .then((c) => here && setCatalog(c))
      .catch(() => here && setFailed(true));
    return () => {
      here = false;
    };
  }, [open, catalog]);

  const ideas = useMemo(() => {
    if (!open || !catalog || !numbers) return [];
    return recommend(catalog, numbers, {
      direction: 'hold',
      genres: style ? [style] : [],
      keyLock: settings.keepPitch,
      limit,
      exclude: { title: song.title, artist: song.artist },
      skip: (s) => had.has(plainWords(`${s.artist} ${s.title}`)),
    }).map((r) => r.song);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, catalog, numbers?.bpm, numbers?.key, settings.keepPitch, style, limit, had]);

  useEffect(() => {
    onList(ideas);
    return () => onList([]);
  }, [ideas, onList]);

  return (
    <details
      className="ideas"
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (e.currentTarget.open) setFirst(known);
      }}
    >
      <summary>
        <Icon name="open" size={14} /> Ideas from 3,300 well-known songs
      </summary>
      {!numbers ? (
        <p className="fine">This works once the speed and key of “{songName(song)}” are known.</p>
      ) : failed ? (
        <p className="fine">The list of songs could not be loaded. Load the page again to try once more.</p>
      ) : !catalog ? (
        <p className="fine">Loading…</p>
      ) : (
        <>
          <p className="fine">Press one to hear “{songName(song)}” go into it. It is put with the songs you have set aside.</p>
          <label className="ideas-style">
            Style
            <select
              value={style}
              onChange={(e) => {
                setLimit(A_FEW);
                change({ style: e.target.value });
              }}
            >
              <option value="">All styles</option>
              {catalog.genres.map((g) => (
                <option key={g} value={g}>
                  {STYLE_NAME[g] ?? g}
                </option>
              ))}
            </select>
          </label>
          <ol className="follow-list" role="list" aria-label={`Ideas for a song after “${songName(song)}”`}>
            {ideas.map((idea) => {
              const id = songInSet(ws, fromCatalog(idea));
              return (
                <li key={idea.id}>
                  <Row
                    from={songName(song)}
                    title={idea.title}
                    artist={idea.artist}
                    fit={(id && numbersFit(ws, from, id, settings.keepPitch)) || pairFit(known ?? numbers, { bpm: idea.bpm, key: idea.key, energy: idea.energy }, settings.keepPitch)}
                    place={placeOf(id, String(idea.year))}
                    onPress={() => (id ? run.press(from, id, true) : hear(desk, from, fromCatalog(idea)))}
                  />
                </li>
              );
            })}
          </ol>
          {!ideas.length && <p className="fine">None of them fits here.</p>}
          {ideas.length === limit && (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setLimit(limit + A_FEW);
                focusSoon(`.ideas li:nth-child(${limit + 1}) button`);
              }}
            >
              {A_FEW} more ideas
            </button>
          )}
        </>
      )}
    </details>
  );
}
