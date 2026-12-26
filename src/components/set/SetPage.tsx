import { useCallback, useEffect, useMemo, useState } from 'react';
import { filesFromDrop } from '../../lib/dropFiles';
import { plural } from '../../lib/format';
import { onlyExamples, putIn, type Report } from '../../set/bring';
import { exampleSongs } from '../../set/examples';
import { DeskContext, useDesk, useFinder, useHistory, useMedia, usePlayerState, useRunState, useSessionNews, useWorkspace, type Desk } from '../../set/hooks';
import { changeOvers, createSet, currentSet, pairKey, removeSong } from '../../set/model';
import { readSettings, saveSettings, type Settings } from '../../set/settings';
import type { FileReport } from '../../set/session';
import { reportLines, setLength, songName, songTag, statusLine } from '../../set/words';
import { AddBox, HowToBring, PASTE_KEYS, TOUCH } from './AddBox';
import { FollowList, FollowSheet } from './FollowList';
import { Icon } from './icons';
import { PlayerBar } from './PlayerBar';
import { PlaylistSheet } from './PlaylistSheet';
import { SetSheet } from './SetSheet';
import { Cover, Numbers, SongList } from './SongList';
import { SongSheet } from './SongSheet';
import { useKeys } from './useKeys';
import { UiContext, useUi, type Notice, type Panel, type Ui } from './ui';

/**
 * The set: a list of songs to be put in order by listening. Paste, press Play,
 * and answer one question at a time.
 */

/** Room for a list of follow-ups beside the running order. */
const WIDE = '(min-width: 1100px)';

export function SetPage({ desk, greeting, onDecks }: { desk: Desk; greeting: Notice | null; onDecks: (from: string, to: string) => void }) {
  const { session, run } = desk;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<Notice | null>(greeting);
  const [settings, setSettings] = useState<Settings>(readSettings);

  useEffect(() => setNotice(greeting), [greeting]);

  // Before anything is played or drawn, so in the order in which effects run: first of all.
  session.player.keyLock = settings.keepPitch;
  useEffect(() => {
    saveSettings(settings);
    run.setRolling(settings.goOn);
    run.setQuiet(settings.onlyPlay);
  }, [settings, run]);

  useEffect(() => {
    const stop = run.start();
    return () => {
      stop();
      session.player.stop();
    };
  }, [run, session]);

  const change = useCallback((some: Partial<Settings>) => setSettings((s) => ({ ...s, ...some })), []);

  const ui = useMemo<Ui>(() => {
    /** Say what became of what was brought in. True when there was something in it. */
    const take = (report: Report | FileReport, before: number): boolean => {
      if (report.playlists.length) setPanel({ kind: 'playlists', playlists: report.playlists });
      const lines = reportLines(report);
      const { added } = report;
      if (added.length) run.say(`${plural(added.length, 'song')} added.`);
      const offer: Notice['offer'] = report.closed.length
        ? { label: 'Choose the file', go: () => document.querySelector<HTMLInputElement>('#add input[type="file"]')?.click() }
        : added.length > 1 && before > 1
          ? {
              label: `Start a new set with ${added.length === 1 ? 'it' : `these ${added.length}`} instead`,
              go: () => {
                const songs = added.map((id) => session.store.get().songs[id]).filter(Boolean);
                session.player.stop();
                session.store.undo();
                session.store.act('Started a new set', (ws) => createSet(ws));
                putIn(session, songs, 'order', { ordered: report.ordered });
                setNotice(null);
              },
            }
          : undefined;
      if (offer && added.length && !lines.length) lines.push(`${plural(added.length, 'song')} added to “${currentSet(session.store.get()).name}”.`);
      const read = added.length > 0 || report.repeats > 0 || report.closed.length > 0 || report.playlists.length > 0 || report.opening !== null || !!('replacing' in report && report.replacing.length);
      setNotice(lines.length ? { lines, undo: added.length > 0, tone: read ? 'plain' : 'bad', offer } : null);
      void report.opening?.then((more) => take(more, before));
      return read;
    };
    /** Songs of the person's own that are in the set. The examples make room by themselves. */
    const count = () => (onlyExamples(session.store.get()) ? 0 : currentSet(session.store.get()).order.length);
    return {
      panel,
      open: setPanel,
      close: () => setPanel(null),
      notice,
      tell: setNotice,
      settings,
      change,
      bringText: (text, html = '') => {
        const before = count();
        return take(session.bringText(text, html), before);
      },
      bringFiles: (files, onto) => {
        const before = count();
        void session.bringFiles(files, onto).then((report) => take(report, before));
      },
      onDecks,
    };
  }, [panel, notice, settings, change, run, session, onDecks]);

  return (
    <DeskContext.Provider value={desk}>
      <UiContext.Provider value={ui}>
        <Page />
      </UiContext.Provider>
    </DeskContext.Provider>
  );
}

function Page() {
  const { session, run } = useDesk();
  const ui = useUi();
  const ws = useWorkspace();
  const { said } = useRunState();
  const wide = useMedia(WIDE);
  const [dropping, setDropping] = useState(false);
  const set = currentSet(ws);
  const empty = set.order.length + set.crate.length === 0;
  const example = onlyExamples(ws);
  const { panel, bringText, bringFiles, close } = ui;

  useKeys(panel !== null);

  // Pasting works anywhere on the page, with nothing to click first.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.defaultPrevented || target?.closest?.('input, textarea, select, dialog, [contenteditable]') || !e.clipboardData) return;
      const files = Array.from(e.clipboardData.files);
      const text = e.clipboardData.getData('text/plain');
      const html = e.clipboardData.getData('text/html');
      if (!text && !html && !files.length) return;
      e.preventDefault();
      if (files.length && !text) bringFiles(files);
      else bringText(text, html);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [bringText, bringFiles]);

  // So does dropping: files, folders, or songs dragged out of a player.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const over = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types ?? []);
      if (!types.some((t) => t === 'Files' || t === 'text/plain' || t === 'text/uri-list')) return;
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea')) return;
      e.preventDefault();
      setDropping(true);
      if (timer) clearTimeout(timer);
      // Leaving the window is not reported reliably, so the sign goes away when nothing moves over the page any more.
      timer = setTimeout(() => setDropping(false), 250);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || (e.target as HTMLElement | null)?.closest?.('input, textarea')) return;
      e.preventDefault();
      setDropping(false);
      const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list');
      const html = e.dataTransfer.getData('text/html');
      if (e.dataTransfer.types.includes('Files')) void filesFromDrop(e.dataTransfer).then((files) => files.length && bringFiles(files));
      else if (text) bringText(text, html);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [bringText, bringFiles]);

  const playExample = () => {
    putIn(session, exampleSongs(), 'order', { ordered: true });
    const { order } = currentSet(session.store.get());
    run.playAt(order[0], order[1]);
    window.scrollTo(0, 0);
  };

  /** Takes the examples out, which leaves the page as it was at first: ready for a list. */
  const ownSongs = () => {
    session.player.stop();
    session.store.act('Took the example songs out', (w) => [...set.order, ...set.crate].reduce(removeSong, w));
    window.scrollTo(0, 0);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('#add textarea')?.focus());
  };

  return (
    <main className={`set-page ${empty ? 'set-page-empty' : ''}`} id="set">
      {!empty && (
        <label className="skip-link">
          <input type="checkbox" checked={ui.settings.onlyPlay} onChange={(e) => ui.change({ onlyPlay: e.target.checked })} /> Play only when I press Play
        </label>
      )}
      {/* The space at the end makes the same words count as news when they are said twice. */}
      <p className="visually-hidden" role="status">
        {said.text}
        {said.n % 2 ? '\u00a0' : ''}
      </p>
      {empty ? (
        <Welcome onExample={playExample} />
      ) : (
        <>
          <div className="set-main">
            <SetHead example={example} />
            <Notices />
            {set.order.length > 0 && <SongList />}
            <Aside />
          </div>
          {wide && set.order.length > 1 && <FollowColumn />}
          <PlayerBar wide={wide} example={example} onOwn={ownSongs} />
        </>
      )}
      {panel?.kind === 'song' && <SongSheet key="song" id={panel.id} />}
      {panel?.kind === 'set' && <SetSheet />}
      {panel?.kind === 'follow' && <FollowSheet />}
      {panel?.kind === 'playlists' && (
        <PlaylistSheet
          playlists={panel.playlists}
          onClose={close}
          onPick={(songs) => {
            session.player.stop();
            session.bringPlaylist(songs);
            close();
          }}
        />
      )}
      {dropping && (
        <div className="drop-sign" aria-hidden="true">
          Drop songs, links or a playlist file
        </div>
      )}
    </main>
  );
}

function Welcome({ onExample }: { onExample: () => void }) {
  const [first, second] = exampleSongs();
  return (
    <div className="welcome">
      <h1>Hear your songs go into each other</h1>
      <p className="welcome-lede">Paste a list of songs. This page finds each one, puts them in an order that mixes well, and plays you every change from one song to the next.</p>
      <Notices />
      <AddBox large />
      <p className="fine">
        Names, links, tracklists, playlist files and your own music all work.{TOUCH ? '' : ` ${PASTE_KEYS} works anywhere on this page.`}
      </p>
      <HowToBring />
      <div className="welcome-example">
        <p>No list to hand?</p>
        <button type="button" className="button button-large" onClick={onExample}>
          <Icon name="play" /> Hear “{first.title}” go into “{second.title}”
        </button>
      </div>
      <p className="fine welcome-privacy">
        Song names are sent to Apple’s public song search to find a 30-second clip of each. Each clip is about 1 MB. Your own files never leave this device.
      </p>
    </div>
  );
}

function SetHead({ example }: { example: boolean }) {
  const { run, session } = useDesk();
  const { open } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const history = useHistory();
  const news = useSessionNews();
  const { moved } = useRunState();
  const set = currentSet(ws);
  const pairs = changeOvers(set);
  const works = pairs.filter(([a, b]) => ws.pairs[pairKey(a, b)]?.verdict === 'works').length;
  const progress = finder.progress();
  const ids = [...set.order, ...set.crate];
  const waiting = ids.some((id) => ws.songs[id]?.problem === 'busy' && finder.phase(id) === 'stuck');
  const failed = ids.filter((id) => finder.phase(id) === 'stuck' && ws.songs[id]?.problem === 'offline');
  const look = ids.filter((id) => ws.songs[id]?.check || (finder.phase(id) === 'stuck' && ws.songs[id]?.problem !== 'busy' && !failed.includes(id)));
  const reading = news.reading();
  const length = progress.busy ? null : setLength(ws);
  const known = set.pasted.filter((id) => set.order.includes(id));
  const asPasted = known.length === set.order.length && known.every((id, i) => set.order[i] === id);

  return (
    <header className="set-head">
      <div className="set-title">
        <h1>
          <button type="button" className="set-name" onClick={() => open({ kind: 'set' })} aria-haspopup="dialog">
            {example ? 'Example songs' : set.name}
            <Icon name="more" />
            <span className="visually-hidden">. Open everything about this set</span>
          </button>
        </h1>
        {pairs.length > 0 && (
          <p className="set-count">
            <b>{works}</b> of {pairs.length} work
          </p>
        )}
        <div className="set-history">
          <button type="button" className="square-button" disabled={!history.undo} onClick={() => run.undo()} aria-label={history.undo ? `Undo: ${history.undo}` : 'Undo'} title={history.undo ? `Undo: ${history.undo}` : undefined}>
            <Icon name="undo" />
          </button>
          <button type="button" className="square-button" disabled={!history.redo} onClick={() => run.redo()} aria-label={history.redo ? `Redo: ${history.redo}` : 'Redo'} title={history.redo ? `Redo: ${history.redo}` : undefined}>
            <Icon name="redo" />
          </button>
        </div>
      </div>
      {example && <p className="set-own">These songs were made by this page. Paste your own to start your set:</p>}
      <AddBox large={false} />
      <div className="set-lines">
        <p>
          {reading > 0 ? `Reading ${plural(reading, 'file')}. ` : ''}
          {statusLine(progress, waiting)}
          {length && !example && ` ${length[0].toUpperCase()}${length.slice(1)} of music.`}
        </p>
        {failed.length > 0 && (
          <p className="set-look">
            {failed.length === 1 ? '1 song did not load.' : `${failed.length} songs did not load.`} Check your connection.{' '}
            <button type="button" className="link-button" onClick={() => finder.retry(failed[0])}>
              Try again
            </button>
          </p>
        )}
        {look.length > 0 && (
          <p className="set-look">
            {look.length === 1 ? '1 song needs a look.' : `${look.length} songs need a look.`}{' '}
            <button type="button" className="link-button" onClick={() => open({ kind: 'song', id: look[0] })}>
              {look.length === 1 ? 'Check it' : 'Check them'}
            </button>
          </p>
        )}
        {set.order.length > 2 && !example && (
          <p>
            {set.auto ? (
              <>
                Sorted to mix well<span className="roomy">, by speed, key and energy</span>.{' '}
                {!asPasted && (
                  <button type="button" className="link-button" onClick={() => run.usePastedOrder()}>
                    Use the order I pasted
                  </button>
                )}
              </>
            ) : (
              <>
                {asPasted ? 'In the order you pasted.' : 'In your own order.'}{' '}
                {moved && set.order.includes(moved) ? (
                  <button type="button" className="link-button" onClick={() => run.arrangeBelow(moved)}>
                    Sort the songs below “{songName(ws.songs[moved])}” for me
                  </button>
                ) : (
                  <button type="button" className="link-button" onClick={() => run.arrange()}>
                    Sort them to mix well
                  </button>
                )}
              </>
            )}
          </p>
        )}
      </div>
      {session.doubtful().length > 0 && <Doubts />}
    </header>
  );
}

/** Dropped files that may be songs of the set, but are named a little differently. */
function Doubts() {
  const session = useSessionNews();
  const ws = useWorkspace();
  return (
    <ul className="doubts" role="list">
      {session
        .doubtful()
        .filter((d) => ws.songs[d.song] && ws.songs[d.row])
        .slice(0, 5)
        .map((d) => (
          <li key={d.row}>
            <p>
              Is “{d.fileName}” your copy of “{songName(ws.songs[d.song])}”?
            </p>
            <button type="button" className="button" onClick={() => session.settleDoubt(d, true)}>
              Yes, play that file
            </button>
            <button type="button" className="button" onClick={() => session.settleDoubt(d, false)}>
              No, keep both
            </button>
          </li>
        ))}
    </ul>
  );
}

/** What there is to say about the last thing that was brought in. */
function Notices() {
  const { run } = useDesk();
  const { notice, tell } = useUi();
  const session = useSessionNews();
  const troubles = session.fileTroubles();
  return (
    <div className="notices" role="status">
      {notice && (
        <div className={`notice ${notice.tone === 'bad' ? 'notice-bad' : ''}`}>
          <div>
            {notice.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
            {(notice.offer || notice.undo) && (
              <p className="notice-buttons">
                {notice.offer && (
                  <button type="button" className="button" onClick={notice.offer.go}>
                    {notice.offer.label}
                  </button>
                )}
                {notice.undo && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      run.undo();
                      tell(null);
                    }}
                  >
                    Undo
                  </button>
                )}
              </p>
            )}
          </div>
          <button type="button" className="square-button" aria-label="Close this message" onClick={() => tell(null)}>
            <Icon name="cross" />
          </button>
        </div>
      )}
      {troubles.length > 0 && (
        <div className="notice notice-bad">
          <div>
            {troubles.slice(0, 5).map((line, i) => (
              <p key={i}>{line}</p>
            ))}
            {troubles.length > 5 && <p>And {troubles.length - 5} more.</p>}
          </div>
          <button type="button" className="square-button" aria-label="Close this message" onClick={() => session.forgetTroubles()}>
            <Icon name="cross" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Songs that are not in the running order, but still at hand. */
function Aside() {
  const { run } = useDesk();
  const { open, settings } = useUi();
  const ws = useWorkspace();
  const finder = useFinder();
  const news = useSessionNews();
  const { order, crate } = currentSet(ws);
  if (!crate.length) return null;
  return (
    <details className="set-aside" open={order.length < 2}>
      <summary>
        <Icon name="open" size={14} /> Set aside ({crate.length})
      </summary>
      <ul className="songs" role="list">
        {crate.map((id) => {
          const song = ws.songs[id];
          const tag = songTag(song, finder.phase(id), news.isReading(id));
          return (
            <li key={id}>
              <div className="song">
                <button type="button" className="song-open" onClick={() => open({ kind: 'song', id })} aria-label={`${songName(song)}${song.artist ? `, by ${song.artist}` : ''}. ${tag.text}. Open`}>
                  <Cover song={song} />
                  <span className="song-name">
                    <strong>{songName(song)}</strong>
                    {song.artist && <span>{song.artist}</span>}
                  </span>
                  {settings.numbers && <Numbers song={song} />}
                  <span className={`song-tag song-tag-${tag.tone}`}>{tag.text}</span>
                </button>
                <button type="button" className="button song-back" onClick={() => run.move(id, order.length)}>
                  Put back<span className="visually-hidden"> {songName(song)}</span>
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function FollowColumn() {
  const { at } = useRunState();
  usePlayerState();
  const ws = useWorkspace();
  if (!at) return null;
  return (
    <aside className="set-follow" aria-labelledby="follow-title">
      <h2 id="follow-title">What could follow “{songName(ws.songs[at.from])}”?</h2>
      <FollowList />
    </aside>
  );
}
