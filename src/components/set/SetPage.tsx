import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { filesFromDrop } from '../../lib/dropFiles';
import { plural } from '../../lib/format';
import { isSealed } from '../../lib/sealed';
import { glide } from '../glide';
import { onlyExamples, putIn, type Report } from '../../set/bring';
import { exampleSongs } from '../../set/examples';
import { DeskContext, useDesk, useFinder, useHistory, useMedia, useRunState, useSessionNews, useWorkspace, type Desk } from '../../set/hooks';
import { changeOvers, createSet, currentSet, pairKey, type SetSong } from '../../set/model';
import { readSettings, saveSettings, type Settings } from '../../set/settings';
import type { FileReport } from '../../set/session';
import { SEALED, fileNews, lengthLine, numberWords, reportLines, songName, songTag, statusLine } from '../../set/words';
import { AddBox, HowToBring, PASTE_KEYS, TOUCH } from './AddBox';
import { focusSoon, giveFocus, idleWhen } from './focus';
import { FollowList } from './FollowList';
import { Icon } from './icons';
import { PlayerBar } from './PlayerBar';
import { PlaylistSheet } from './PlaylistSheet';
import { Sets, SetSheet } from './SetSheet';
import { copySetList } from './takeAway';
import { Cover, Numbers, SongList } from './SongList';
import { SongSheet } from './SongSheet';
import { useKeys } from './useKeys';
import { UiContext, covered, useNumbers, useUi, type Notice, type Panel, type Told, type Ui } from './ui';

/**
 * The set: a list of songs to be put in order by listening. Paste, press Play,
 * and answer one question at a time.
 */

/** Room for a list of follow-ups beside the running order. */
const WIDE = '(min-width: 1100px)';
/** Nobody wonders before this whether something is happening. */
const SLOW_MS = 600;

export function SetPage({ desk, greeting, onDecks }: { desk: Desk; greeting: Notice | null; onDecks: (from: string, to: string) => void }) {
  const { session, run } = desk;
  const [panel, setPanel] = useState<Panel | null>(null);
  const told = useCallback((notice: Notice | null): Told | null => notice && { ...notice, set: session.store.get().current, step: session.store.undoLabel }, [session]);
  const [notice, setNotice] = useState<Told | null>(() => told(greeting));
  const [settings, setSettings] = useState<Settings>(readSettings);
  const [following, setFollowing] = useState(false);
  const leftAt = useRef(0);
  /** Songs that a file was brought for and that wait for it to be read. */
  const filing = useRef<string[]>([]);

  useEffect(() => setNotice(told(greeting)), [greeting, told]);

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

  // Nothing in the list moves by itself while somebody is reaching for it, or while a dialog about it is open.
  useEffect(() => {
    const stir = () => run.stir();
    const kinds = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove', 'scroll'] as const;
    for (const kind of kinds) window.addEventListener(kind, stir, { passive: true, capture: true });
    return () => {
      for (const kind of kinds) window.removeEventListener(kind, stir, { capture: true });
    };
  }, [run]);
  useEffect(() => run.occupy('dialog', panel !== null), [run, panel]);

  // A song has got the file that was brought for it: that is worth hearing.
  useEffect(
    () =>
      session.subscribe(() => {
        if (!filing.current.length || session.reading()) return;
        const { songs } = session.store.get();
        const done = filing.current.filter((id) => songs[id]?.audio?.kind === 'file');
        filing.current = [];
        if (!done.length) return;
        const lines = fileNews(done, songs, run.get().at);
        // Whoever is listening goes on listening.
        if (run.sounding()) run.say(lines.join(' '));
        else run.tellOf(done[0], { kind: 'file', song: done[0], lines, passed: !session.gaveLast() });
      }),
    [session, run],
  );

  const follow = useCallback((open: boolean) => {
    const wide = window.matchMedia(WIDE).matches;
    // Coming back to the set is coming back to where one was in it.
    if (open) leftAt.current = window.scrollY;
    setFollowing(open);
    requestAnimationFrame(() => {
      if (!wide) window.scrollTo(0, open ? 0 : leftAt.current);
      giveFocus(open ? '#follow-title' : '#show-follow');
    });
  }, []);

  const change = useCallback((some: Partial<Settings>) => setSettings((s) => ({ ...s, ...some })), []);

  const ui = useMemo<Ui>(() => {
    /** What is said above the list is said on the player as well, when somebody has scrolled away from there. */
    const repeat = (where: string, text: string, short?: string) => requestAnimationFrame(() => outOfView(where) && run.remark(text, short));
    const tell = (what: Notice | null, short?: string) => {
      setNotice(told(what));
      if (what) repeat('.notices', what.lines[0], short);
    };
    /** Say what became of what was brought in. True when there was something in it. */
    const take = (report: Report | FileReport, before: number): boolean => {
      if (report.playlists.length) setPanel({ kind: 'playlists', playlists: report.playlists });
      const lines = reportLines(report, session.store.get());
      const { added, elsewhere } = report;
      if (elsewhere && added.length) {
        // Nothing on the page has changed, so nobody would know.
        lines.unshift(`${plural(added.length, 'song')} added to “${elsewhere}”.`);
        run.say(lines.join(' '));
      } else if (added.length) {
        run.say([`${plural(added.length, 'song')} added.`, ...lines].join(' '));
        // The next thing to do is to listen. Somebody who is typing one song after another stays in the box.
        const typing = document.activeElement?.closest('.add') && !document.activeElement.closest('.add-large');
        if (!typing) focusSoon('#play');
        // A list that brings its own numbers was made by somebody who works with them.
        const { songs } = session.store.get();
        if (added.some((id) => songs[id]?.asked.bpm || songs[id]?.asked.key)) setSettings((s) => (s.numbers === 'fits' ? { ...s, numbers: 'on' } : s));
      } else if (lines.length) run.say(lines.join(' '));
      const files = 'replacing' in report ? report : null;
      const [known, ...others] = added.length ? [] : new Set(report.there);
      /** What somebody may want to do about it next. */
      const offer = ((): Notice['offer'] => {
        if (report.closed.length) return { label: 'Choose the file', go: () => document.querySelector<HTMLInputElement>('#add input[type="file"]')?.click() };
        if (elsewhere) return undefined;
        if (known && !others.length) {
          const go = () => {
            setNotice(null);
            setFollowing(false);
            requestAnimationFrame(() => showSong(known));
          };
          return { label: 'Show it', go };
        }
        // Files of which some belong to songs that are here were meant for this set.
        if (added.length < 2 || before < 2 || files?.replacing.length) return undefined;
        const go = () => {
          const songs = added.map((id) => session.store.get().songs[id]).filter(Boolean);
          session.player.stop();
          session.store.undo();
          session.store.act('Started a new set', (ws) => createSet(ws));
          putIn(session, songs, 'order', { ordered: report.ordered });
          setNotice(null);
        };
        return { label: `Start a new set with these ${added.length} instead`, go, instead: true };
      })();
      if (offer && added.length && !lines.length) lines.push(`${plural(added.length, 'song')} added to “${currentSet(session.store.get()).name}”.`);
      const read = added.length > 0 || report.repeats > 0 || report.closed.length > 0 || report.playlists.length > 0 || report.opening !== null || !!files?.replacing.length || !!files?.opened;
      tell(lines.length ? { lines, undo: added.length > 0 || !!files?.opened?.sets, tone: read ? 'plain' : 'bad', offer } : null, read ? undefined : 'Nothing was added.');
      if (added.length && !lines.length) repeat('.set-lines', `${plural(added.length, 'song')} added.`);
      if (report.opening) {
        // Apple can take a while, and until then nothing on the page has changed.
        const slow = setTimeout(() => {
          const line = 'Getting the songs of the album from Apple…';
          if (!lines.length) tell({ lines: [line], tone: 'plain' });
          run.say(line);
        }, SLOW_MS);
        void report.opening.then((more) => {
          clearTimeout(slow);
          take(more, before);
        });
      }
      return read;
    };
    /** Songs of the person's own that are in the set. The examples make room by themselves. */
    const count = () => (onlyExamples(session.store.get()) ? 0 : currentSet(session.store.get()).order.length);
    return {
      panel,
      open: setPanel,
      close: () => setPanel(null),
      notice,
      tell,
      settings,
      change,
      bringText: (text, html = '') => {
        const before = count();
        return take(session.bringText(text, html), before);
      },
      bringFiles: (files, onto) => {
        const before = count();
        void session.bringFiles(files, onto).then((report) => {
          filing.current.push(...report.replacing);
          take(report, before);
        });
      },
      following,
      follow,
      onDecks,
    };
  }, [panel, notice, told, settings, change, following, follow, run, session, onDecks]);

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
  const { at } = useRunState();
  const wide = useMedia(WIDE);
  /** Something is being dragged over the page, and a song that it would belong to. */
  const [dropping, setDropping] = useState<{ onto: string | null } | null>(null);
  const set = currentSet(ws);
  const empty = set.order.length + set.crate.length === 0;
  const example = onlyExamples(ws);
  const { panel, bringText, bringFiles, close, follow } = ui;

  useKeys(panel !== null);

  // In a wide window it is beside the running order all the time.
  const inPlace = ui.following && !wide && at !== null;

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
      const onto = holdsOneFile(e.dataTransfer) ? songUnder(e.target) : null;
      setDropping((was) => (was?.onto === onto ? was : { onto }));
      if (timer) clearTimeout(timer);
      // Leaving the window is not reported reliably, so the sign goes away when nothing moves over the page any more.
      timer = setTimeout(() => setDropping(null), 250);
    };
    /** A song under the pointer that a file of its own can be given to. The examples have all the sound they need. */
    const songUnder = (target: EventTarget | null): string | null => {
      const id = (target as HTMLElement | null)?.closest?.('.song')?.querySelector<HTMLElement>('[data-song]')?.dataset.song;
      return id && session.store.get().songs[id]?.audio?.kind !== 'demo' ? id : null;
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || (e.target as HTMLElement | null)?.closest?.('input, textarea')) return;
      e.preventDefault();
      setDropping(null);
      const onto = songUnder(e.target) ?? undefined;
      const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list');
      const html = e.dataTransfer.getData('text/html');
      if (e.dataTransfer.types.includes('Files')) void filesFromDrop(e.dataTransfer).then((files) => files.length && bringFiles(files, onto));
      else if (text) bringText(text, html);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [bringText, bringFiles, session]);

  const playExample = () => {
    putIn(session, exampleSongs(), 'order', { ordered: true });
    const { order } = currentSet(session.store.get());
    run.playAt(order[0], order[1]);
    window.scrollTo(0, 0);
  };

  /** To where songs are pasted. The examples make room by themselves when some come in. */
  const ownSongs = () => {
    run.stop();
    const box = document.querySelector<HTMLElement>('#add textarea');
    giveFocus(box);
    box?.scrollIntoView({ block: 'center' });
  };

  const list = inPlace ? (
    <FollowInPlace onBack={() => follow(false)} />
  ) : (
    <>
      {example ? (
        <>
          <h2 id="examples-title">Example songs</h2>
          <p className="fine">Five short songs made by this page, so you can try it now.</p>
        </>
      ) : (
        <>
          <SetHead />
          <Notices />
        </>
      )}
      {set.order.length > 0 && <SongList />}
      <Aside />
    </>
  );

  return (
    <main className={`set-page ${empty ? 'set-page-empty' : example ? 'set-page-first' : ''}`} id="set">
      {!empty && (
        <>
          <a className="skip-link" href="#songs" onClick={(e) => skipTo(e, '.songs .song-open', '#follow-title')}>
            Skip to the songs
          </a>
          <label className="skip-link">
            <input type="checkbox" checked={ui.settings.onlyPlay} onChange={(e) => ui.change({ onlyPlay: e.target.checked })} /> Play only when I press Play
          </label>
          <a className="skip-link" href="#play" onClick={(e) => skipTo(e, '#play', '.player .button')}>
            Skip to the player
          </a>
        </>
      )}
      <Said covered={panel !== null} />
      {empty ? (
        <div className="welcome">
          <Welcome />
          <OtherSets />
          <div className="welcome-example">
            <p>No list to hand?</p>
            <button type="button" className="button button-large" onClick={playExample}>
              <Icon name="play" /> Hear an example first
            </button>
          </div>
        </div>
      ) : (
        <>
          {example && (
            <div className="welcome">
              <Welcome />
            </div>
          )}
          <div className="set-main" role={example && !inPlace ? 'group' : undefined} aria-labelledby={example && !inPlace ? 'examples-title' : undefined}>
            {list}
          </div>
          {wide && !example && set.order.length > 1 && <FollowColumn />}
          <PlayerBar wide={wide} example={example} onOwn={ownSongs} following={inPlace} onFollow={() => follow(!inPlace)} />
        </>
      )}
      {panel?.kind === 'song' && <SongSheet key="song" id={panel.id} versions={panel.versions} />}
      {panel?.kind === 'set' && <SetSheet />}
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
          {dropping.onto ? `Drop it here to hear “${songName(ws.songs[dropping.onto])}” from this file` : 'Drop songs, links or a playlist file'}
        </div>
      )}
    </main>
  );
}

/** Whether something is not to be seen just now: not on the page, scrolled away, or behind the player. */
function outOfView(selector: string): boolean {
  const box = document.querySelector(selector)?.getBoundingClientRect();
  const edges = covered();
  return !box || box.bottom < edges.top + 40 || box.top > window.innerHeight - edges.bottom - 40;
}

/** Brings a song of the set into view, and the focus to it. */
function showSong(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-song="${CSS.escape(id)}"]`);
  const fold = row?.closest('details');
  if (fold) fold.open = true;
  row?.scrollIntoView({ block: 'center', behavior: glide() });
  giveFocus(row);
}

/** What is being dragged is a single file that may be music. Not every browser tells before it is dropped. */
function holdsOneFile(data: DataTransfer | null): boolean {
  const items = Array.from(data?.items ?? []);
  return items.length === 1 && items[0].kind === 'file' && (items[0].type === '' || items[0].type.startsWith('audio/'));
}

/** Said so shortly before a dialog closes that nobody can have heard it there. */
const JUST_NOW_MS = 500;

/**
 * Everything that is said to a screen reader comes from here, one thing at a
 * time. A dialog says things itself, because the page behind it is out of
 * reach then; what is said as it closes is said here once it has gone.
 */
function Said({ covered }: { covered: boolean }) {
  const { said } = useRunState();
  const [shown, setShown] = useState(said);
  const last = useRef({ n: said.n, at: -Infinity });
  useEffect(() => {
    if (last.current.n !== said.n) last.current = { n: said.n, at: performance.now() };
    if (covered) return setShown({ text: '', n: 0 });
    if (performance.now() - last.current.at > JUST_NOW_MS) return;
    const timer = setTimeout(() => setShown(said), 60);
    return () => clearTimeout(timer);
  }, [said, covered]);
  return (
    <p className="visually-hidden" role="status">
      {/* The same words count as news when they are said twice. */}
      {`${shown.text}${shown.n % 2 ? '\u00a0' : ''}`}
    </p>
  );
}

/** Moves the focus without touching the address, which says which page is open. */
function skipTo(e: React.MouseEvent, ...places: string[]) {
  e.preventDefault();
  places.some(giveFocus);
}

function Welcome() {
  return (
    <>
      <h1 tabIndex={-1}>Hear your songs go into each other</h1>
      <p className="welcome-lede">Paste a list of songs. This page finds each one, puts them in an order that mixes well, and plays you every change from one song to the next.</p>
      <Notices />
      <AddBox large />
      <p className="fine">
        Names, links, tracklists, playlist files, your own music and saved copies of your sets all work.{TOUCH ? '' : ` ${PASTE_KEYS} works anywhere on this page.`}
      </p>
      <HowToBring />
      <p className="fine welcome-privacy">
        Song names are sent to Apple’s public song search to find a 30-second clip of each. Each clip is about 1 MB. Your own files never leave this device.
      </p>
    </>
  );
}

/** The way back from a set without songs. */
function OtherSets() {
  const { run } = useDesk();
  const ws = useWorkspace();
  const sets = ws.sets.filter((s) => s.id !== ws.current && s.order.length + s.crate.length > 0);
  if (!sets.length) return null;
  return (
    <section className="welcome-sets">
      <h2>{sets.length === 1 ? 'Your other set' : 'Your other sets'}</h2>
      <Sets
        sets={sets}
        onOpen={(s) => {
          run.say(`This is “${s.name}”.`);
          focusSoon('#play');
          window.scrollTo(0, 0);
        }}
      />
    </section>
  );
}

function SetHead() {
  const { run, session } = useDesk();
  const { open, change } = useUi();
  const numbers = useNumbers();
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
  const stuck = (why: SetSong['problem']) => ids.filter((id) => finder.phase(id) === 'stuck' && ws.songs[id]?.problem === why);
  const failed = stuck('offline');
  const unnamed = stuck('unnamed');
  const look = finder.toCheck();
  const reading = news.reading();
  const length = progress.busy ? null : lengthLine(ws);
  const known = set.pasted.filter((id) => set.order.includes(id));
  const asPasted = known.length === set.order.length && known.every((id, i) => set.order[i] === id);

  return (
    <header className="set-head">
      <div className="set-title">
        <h1>
          <button type="button" className="set-name" onClick={() => open({ kind: 'set' })} aria-haspopup="dialog">
            {set.name}
            <Icon name="more" />
            <span className="visually-hidden">. Open everything about this set</span>
          </button>
        </h1>
        {pairs.length > 0 && (
          <p className="set-count">
            <b>{works}</b> of {pairs.length} {works === 1 ? 'works' : 'work'}
          </p>
        )}
        <div className="set-history">
          <button type="button" className="square-button" {...idleWhen(!history.undo, () => run.undo())} aria-label={history.undo ? `Undo: ${history.undo}` : 'Undo'} title={history.undo ? `Undo: ${history.undo}` : undefined}>
            <Icon name="undo" />
          </button>
          <button type="button" className="square-button" {...idleWhen(!history.redo, () => run.redo())} aria-label={history.redo ? `Redo: ${history.redo}` : 'Redo'} title={history.redo ? `Redo: ${history.redo}` : undefined}>
            <Icon name="redo" />
          </button>
        </div>
      </div>
      <AddBox large={false} />
      <div className="set-lines">
        <p>
          {reading > 0 ? `Reading ${plural(reading, 'file')}. ` : ''}
          {statusLine(progress)}
          {length && ` ${length}`}
        </p>
        {failed.length > 0 && (
          <p className="set-look">
            {failed.length === 1 ? '1 song did not load.' : `${failed.length} songs did not load.`}{' '}
            {isSealed() ? (
              SEALED
            ) : (
              <>
                Check your connection.{' '}
                <button type="button" className="link-button" onClick={() => finder.retry(failed[0])}>
                  Try again
                </button>
              </>
            )}
          </p>
        )}
        {unnamed.length > 0 && (
          <p className="set-look">
            {unnamed.length === 1 ? '1 link has not said what song it is.' : `${unnamed.length} links have not said what songs they are.`} This page asks again by itself.{' '}
            <button type="button" className="link-button" onClick={() => finder.retry(unnamed[0])}>
              Ask now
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
        {set.order.length > 2 && (
          <p>
            {set.auto ? (
              <>
                {progress.busy ? 'Arranging by speed, key and energy while songs come in.' : 'Arranged by speed, key and energy. Your ear decides.'}{' '}
                {!asPasted && (
                  <button type="button" className="link-button" onClick={() => run.usePastedOrder()}>
                    Use the order they came in
                  </button>
                )}
              </>
            ) : (
              <>
                {asPasted ? 'In the order they came in.' : 'In your own order.'}{' '}
                {moved && set.order.includes(moved) ? (
                  <button type="button" className="link-button" onClick={() => run.arrangeBelow(moved)}>
                    Arrange the songs below “{songName(ws.songs[moved])}” for me
                  </button>
                ) : (
                  <button type="button" className="link-button" onClick={() => run.arrange()}>
                    Arrange them for me
                  </button>
                )}
              </>
            )}
          </p>
        )}
        <p className="roomy">
          <button type="button" className="small-button" aria-pressed={numbers} onClick={() => change({ numbers: numbers ? 'off' : 'on' })}>
            BPM and key
          </button>
        </p>
      </div>
      {session.doubtful().length > 0 && <Doubts />}
    </header>
  );
}

/** Dropped files that may be songs of the set, but are named a little differently. */
function Doubts() {
  const session = useSessionNews();
  const ws = useWorkspace();
  const doubts = session.doubtful().filter((d) => ws.songs[d.song] && ws.songs[d.row]);
  return (
    <ul className="doubts" role="list">
      {doubts.length > 1 && (
        <li>
          <p>{doubts.length} of your files are named like songs of this set. Are they your copies of those songs?</p>
          <button type="button" className="button" onClick={() => session.settleDoubts(doubts, true)}>
            Yes, play them all
          </button>
          <button type="button" className="button" onClick={() => session.settleDoubts(doubts, false)}>
            No, keep all of both
          </button>
        </li>
      )}
      {doubts.slice(0, 5).map((d) => (
        <li key={d.row}>
          <p>
            Is “{d.fileName}” your copy of “{songName(ws.songs[d.song])}”?
          </p>
          <button type="button" className="button" onClick={() => session.settleDoubts([d], true)}>
            Yes, play that file
          </button>
          <button type="button" className="button" onClick={() => session.settleDoubts([d], false)}>
            No, keep both
          </button>
        </li>
      ))}
      {doubts.length > 5 && <li className="fine">And {doubts.length - 5} more like these.</li>}
    </ul>
  );
}

/** What there is to say about the last thing that was brought in. */
function Notices() {
  const { run } = useDesk();
  const { notice: told, tell } = useUi();
  const session = useSessionNews();
  const { saved, trouble, undo } = useHistory();
  const { current } = useWorkspace();
  const notice = told?.set === current ? told : null;
  // Anything done since would be taken back instead.
  const undoes = notice?.undo && notice.step === undo;
  const offer = notice?.offer && (undoes || !notice.offer.instead) ? notice.offer : undefined;
  const [warned, setWarned] = useState(false);
  const [read, setRead] = useState(false);
  const [copied, setCopied] = useState(false);
  const troubles = session.fileTroubles();
  // Trouble with a file turns up long after it was dropped.
  const latest = troubles.at(-1);
  const known = useRef(latest);
  useEffect(() => {
    if (latest && latest !== known.current) run.say(latest);
    known.current = latest;
  }, [latest, run]);
  const close = () => {
    tell(null);
    focusSoon('#play', '.set-name');
  };
  const copyList = () => void copySetList(session).then((ok) => (setCopied(ok), run.say(ok ? 'The set list is copied.' : 'The browser did not let this page copy.')));
  return (
    <div className="notices">
      {trouble === 'later' && (
        <Message bad>
          <p>Your sets were saved by a newer version of this page. Load the page again to see them. Nothing you do before that is kept.</p>
          <p className="notice-buttons">
            <button type="button" className="button" onClick={() => window.location.reload()}>
              Load the page again
            </button>
          </p>
        </Message>
      )}
      {trouble === 'damaged' && !read && (
        <Message bad onClose={() => setRead(true)}>
          <p>The sets saved in this browser are damaged and could not be opened. If you have a saved copy of them, drop that file here.</p>
        </Message>
      )}
      {notice && (
        <Message bad={notice.tone === 'bad'} onClose={close}>
          {notice.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {(offer || undoes) && (
            <p className="notice-buttons">
              {offer && (
                <button type="button" className="button" onClick={offer.go}>
                  {offer.label}
                </button>
              )}
              {undoes && (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    run.undo();
                    close();
                  }}
                >
                  Undo
                </button>
              )}
            </p>
          )}
        </Message>
      )}
      {!saved && !warned && trouble !== 'later' && currentSet(session.store.get()).order.length > 0 && (
        <Message bad onClose={() => setWarned(true)}>
          <p>This browser is not keeping your set. Copy the list before you close the page.</p>
          <p className="notice-buttons">
            <button type="button" className="button" onClick={copyList}>
              {copied ? 'Copied' : 'Copy the set list'}
            </button>
          </p>
        </Message>
      )}
      {troubles.length > 0 && (
        <Message bad onClose={() => session.forgetTroubles()}>
          {troubles.slice(0, 5).map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {troubles.length > 5 && <p>And {troubles.length - 5} more.</p>}
        </Message>
      )}
    </div>
  );
}

function Message({ bad = false, onClose, children }: { bad?: boolean; onClose?: () => void; children: ReactNode }) {
  return (
    <div className={`notice ${bad ? 'notice-bad' : ''}`}>
      <div>{children}</div>
      {onClose && (
        <button type="button" className="square-button" aria-label="Close this message" onClick={onClose}>
          <Icon name="cross" />
        </button>
      )}
    </div>
  );
}

/** Songs that are not in the running order, but still at hand. */
function Aside() {
  const { run } = useDesk();
  const { open } = useUi();
  const numbers = useNumbers();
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
      {crate.length > 1 && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            run.clearAside();
            focusSoon('#play');
          }}
        >
          Remove all {crate.length} from the set
        </button>
      )}
      <ul className="songs" role="list">
        {crate.map((id, i) => {
          const song = ws.songs[id];
          const tag = songTag(song, finder.phase(id), news.isReading(id));
          const next = crate[i + 1] ?? crate[i - 1];
          return (
            <li key={id}>
              <div className="song">
                <button type="button" className="song-open" data-song={id} onClick={() => open({ kind: 'song', id })} aria-label={`${songName(song)}${song.artist ? `, by ${song.artist}` : ''}. ${numbers ? numberWords(song) : ''}${tag.text}. Open`}>
                  <Cover song={song} />
                  <span className="song-name">
                    <strong translate="no">{songName(song)}</strong>
                    {song.artist && <span translate="no">{song.artist}</span>}
                  </span>
                  {numbers && <Numbers song={song} />}
                  <span className={`song-tag song-tag-${tag.tone}`}>{tag.text}</span>
                </button>
                <button
                  type="button"
                  className="button song-back"
                  data-back={id}
                  onClick={() => {
                    run.move(id, order.length);
                    // The row goes, and the next one of these is what somebody who sorts them wants.
                    focusSoon(...(next ? [`[data-back="${CSS.escape(next)}"]`] : []), '#play');
                  }}
                >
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

/** What could follow another song is another list. Its best songs are at the top, wherever the old one was left. */
function useFromTheTop(from: string | undefined, toTop: () => void) {
  const last = useRef(from);
  useLayoutEffect(() => {
    if (last.current !== from) toTop();
    last.current = from;
  });
}

function FollowColumn() {
  const { at } = useRunState();
  const ws = useWorkspace();
  const ref = useRef<HTMLElement>(null);
  useFromTheTop(at?.from, () => ref.current?.scrollTo(0, 0));
  if (!at) return null;
  return (
    <aside className="set-follow" aria-labelledby="follow-title" ref={ref}>
      <h2 id="follow-title" tabIndex={-1}>
        What could follow “{songName(ws.songs[at.from])}”?
      </h2>
      <FollowList />
    </aside>
  );
}

/** The same in a narrow window, where it takes the place of the running order. The player stays, so every song costs one press. */
function FollowInPlace({ onBack }: { onBack: () => void }) {
  const { at } = useRunState();
  const ws = useWorkspace();
  useFromTheTop(at?.from, () => window.scrollTo(0, 0));
  if (!at) return null;
  return (
    <section className="follow-in-place" aria-labelledby="follow-title">
      <button type="button" className="button" onClick={onBack}>
        <Icon name="left" size={14} /> Back to the set
      </button>
      <h2 id="follow-title" tabIndex={-1}>
        What could follow “{songName(ws.songs[at.from])}”?
      </h2>
      <FollowList />
    </section>
  );
}
