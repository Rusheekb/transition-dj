import { useEffect, useMemo, useState } from 'react';
import { plainWords } from '../../lib/links';
import { GRADE_NAME, pairFit } from '../../lib/pair';
import { loadCatalog, recommend, type Catalog } from '../../lib/recommend';
import { numbersFit, numbersOf } from '../../set/arrange';
import { hear } from '../../set/hear';
import { useDesk, useFinder, usePlayerState, useRunState, useWorkspace } from '../../set/hooks';
import { currentSet, fromCatalog, pairKey } from '../../set/model';
import { VERDICT_WORDS, reasons, songName } from '../../set/words';
import { FitMark } from './FitMark';
import { focusSoon } from './focus';
import { Icon } from './icons';
import { Cover } from './SongList';
import { useUi } from './ui';

/** Everything that could come after the song that is playing, best first. One press plays it. */

const SHOWN = 12;

export function FollowList() {
  const { run, session } = useDesk();
  const { settings } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const { at } = useRunState();
  usePlayerState();
  const [wanted, setWanted] = useState('');
  const [all, setAll] = useState(false);
  const from = at?.from ?? null;
  useEffect(() => {
    setWanted('');
    setAll(false);
  }, [from]);
  if (!from || !at) return null;

  const { order } = currentSet(ws);
  const next = order[order.indexOf(from) + 1];
  const words = plainWords(wanted).split(' ').filter(Boolean);
  const list = run.followers(from).filter(({ id }) => {
    const song = ws.songs[id];
    return words.every((w) => plainWords(`${song.artist} ${songName(song)}`).includes(w));
  });
  const shown = all || words.length ? list : list.slice(0, SHOWN);

  const place = (id: string): string => {
    const note = ws.pairs[pairKey(from, id)];
    if (finder.phase(id) === 'stuck') return 'No sound';
    if (note?.verdict) return VERDICT_WORDS[note.verdict];
    const leader = run.keptAfter(id, from);
    if (leader) return `Kept after “${songName(ws.songs[leader])}”`;
    if (note?.heard) return 'Heard';
    if (id === next) return 'Next now';
    const i = order.indexOf(id);
    return i < 0 ? 'Set aside' : `Number ${i + 1}`;
  };

  return (
    <div className="follow">
      <p className="fine">Best fit first, by speed, key and energy. Nothing in the set changes until you press Works.</p>
      {list.length > SHOWN || wanted ? (
        <input type="search" className="follow-find" value={wanted} placeholder="Find a song in this list" aria-label="Find a song in this list" onChange={(e) => setWanted(e.target.value)} />
      ) : null}
      <ol className="follow-list" role="list" aria-label={`Songs that could follow “${songName(ws.songs[from])}”`}>
        {shown.map(({ id }) => {
          const song = ws.songs[id];
          const fit = numbersFit(ws, from, id, settings.keepPitch);
          const on = session.player.isOn(from, id);
          const note = ws.pairs[pairKey(from, id)];
          const where = place(id);
          return (
            <li key={id}>
              <button
                type="button"
                className={`follow-song ${at.to === id ? 'follow-here' : ''} ${note?.verdict ? `follow-${note.verdict}` : ''}`}
                aria-pressed={on}
                disabled={finder.phase(id) === 'stuck'}
                aria-label={`Hear “${songName(ws.songs[from])}” go into “${songName(song)}”${song.artist ? ` by ${song.artist}` : ''}. ${fit ? `${GRADE_NAME[fit.grade]}: ${reasons(fit)}` : 'Fit not known yet'}. ${where}.`}
                onClick={(e) => {
                  e.currentTarget.focus();
                  run.press(from, id, true);
                }}
              >
                <span className="join-play">
                  <Icon name={on ? 'stop' : 'play'} size={14} />
                </span>
                <Cover song={song} />
                <span className="song-name">
                  <strong translate="no">{songName(song)}</strong>
                  {song.artist && <span translate="no">{song.artist}</span>}
                </span>
                <span className="follow-fit">
                  <FitMark fit={fit} />
                  <span>{where}</span>
                </span>
              </button>
            </li>
          );
        })}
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
      <Ideas key={from} from={from} />
    </div>
  );
}

/** Well-known songs that would fit here and are not in the set. Pressing one plays it in this place. */
function Ideas({ from }: { from: string }) {
  const desk = useDesk();
  const { session } = desk;
  const { settings } = useUi();
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [failed, setFailed] = useState(false);
  const song = ws.songs[from];
  const numbers = numbersOf(song);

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
    if (!catalog || !numbers) return [];
    const { order, crate } = currentSet(session.store.get());
    const have = new Set([...order, ...crate].map((id) => session.store.get().songs[id]).map((s) => plainWords(`${s.artist} ${s.title}`)));
    return recommend(catalog, numbers, {
      direction: 'hold',
      genres: [],
      keyLock: settings.keepPitch,
      limit: 10,
      exclude: { title: song.title, artist: song.artist },
      skip: (s) => have.has(plainWords(`${s.artist} ${s.title}`)),
    }).map((r) => r.song);
    // One list per visit to a place: pressing an idea puts it in the set, and must not take it from under the finger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, numbers?.bpm, numbers?.key, settings.keepPitch]);

  return (
    <details className="ideas" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Icon name="open" size={14} /> Ideas from 3,300 well-known songs
      </summary>
      {!numbers ? (
        <p className="fine">This works once the speed and key of “{songName(song)}” are known.</p>
      ) : failed ? (
        <p className="fine">The list of songs could not be loaded. Reload the page to try again.</p>
      ) : !catalog ? (
        <p className="fine">Loading…</p>
      ) : ideas.length ? (
        <>
          <p className="fine">Press one to hear “{songName(song)}” go into it. It is put with the songs you have set aside.</p>
          <ol className="follow-list" role="list">
            {ideas.map((idea) => {
              const fit = pairFit(numbers, { bpm: idea.bpm, key: idea.key, energy: idea.energy }, settings.keepPitch);
              return (
                <li key={idea.id}>
                  <button type="button" className="follow-song" onClick={() => hear(desk, from, fromCatalog(idea))} aria-label={`Hear “${songName(song)}” go into “${idea.title}” by ${idea.artist}. ${GRADE_NAME[fit.grade]}: ${reasons(fit)}.`}>
                    <span className="join-play">
                      <Icon name="play" size={14} />
                    </span>
                    <span className="song-name">
                      <strong translate="no">{idea.title}</strong>
                      <span translate="no">{idea.artist}</span>
                    </span>
                    <span className="follow-fit">
                      <FitMark fit={fit} />
                      <span>{idea.year}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <p className="fine">None of them fits here.</p>
      )}
    </details>
  );
}
