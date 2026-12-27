import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DecksPart, DecksState } from './components/DecksPage';
import { focusSoon } from './components/set/focus';
import { SetPage } from './components/set/SetPage';
import type { Notice } from './components/set/ui';
import { putIn } from './set/bring';
import { withExamples } from './set/examples';
import { applyShared, readShareHash } from './set/exports';
import { DeskContext, type Desk } from './set/hooks';
import { addSongs, createSet, currentSet, openSet, renameSet, type DjSet, type NewSong } from './set/model';
import { Run } from './set/run';
import { Session } from './set/session';
import { reportLines } from './set/words';
import { LIBRARY_PREFIX } from './useDeck';
import { useLibrary } from './useLibrary';

const DecksPage = lazy(() => import('./components/DecksPage'));

/** State that survives a reload of the page by its host. */
export type SavedState = DecksState & { part?: DecksPart | null };

const PARTS: { part: DecksPart | null; label: string }[] = [
  { part: null, label: 'Your set' },
  { part: 'decks', label: 'Two decks' },
  { part: 'library', label: 'Your library' },
  { part: 'next', label: 'What to play next' },
  { part: 'field-notes', label: 'How it decides' },
];

const partOf = (hash: string): DecksPart | null => PARTS.find((p) => p.part && `#${p.part}` === hash)?.part ?? null;

function openDesk(): Desk {
  const session = new Session();
  if (session.store.isNew) session.store.learn(withExamples);
  return { session, run: new Run({ store: session.store, finder: session.finder, player: session.player }) };
}

/** A set that came in a link opens beside the sets that are here already. */
function openShared({ session }: Desk): Notice | null {
  const { hash } = window.location;
  if (!hash.startsWith('#set=')) return null;
  const shared = readShareHash(hash);
  // The address is only an errand: loading the page again must not bring the set in twice.
  try {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  } catch {
    // Not allowed inside some frames, where the address is not the person's to reload either.
  }
  if (!shared) return { lines: ['That link is damaged, or a part of it is missing, so the set in it could not be opened. Ask for the link once more.'], tone: 'bad' };
  let known: DjSet | undefined;
  session.store.act(`Opened “${shared.name}”`, (ws) => {
    const set = currentSet(ws);
    let next = set.order.length + set.crate.length ? createSet(ws, shared.name) : renameSet(ws, shared.name);
    // In the order it was sent in, which somebody has thought about.
    next = addSongs(next, shared.order, 'order').ws;
    next = addSongs(next, shared.crate, 'crate').ws;
    // Songs that are known keep their numbers, so a link that is opened once more makes a set that is here already.
    const songs = (s: DjSet) => [...s.order, '|', ...[...s.crate].sort()].join(' ');
    known = ws.sets.find((s) => songs(s) === songs(currentSet(next)));
    if (known) return openSet(ws, known.id);
    next = { ...next, sets: next.sets.map((s) => (s.id === next.current ? { ...s, auto: false } : s)) };
    return applyShared(next, shared);
  });
  if (known) return { lines: [`The set in that link is here already. This is “${known.name}”.`] };
  return { lines: [`This is “${shared.name}”, a set somebody sent you as a link. It is kept beside your own sets.`] };
}

/** A part of the page that comes in a file of its own, which can be gone after a new version, or out of reach. */
class Loads extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page-loading" role="alert">
        <p>This part of the page did not load. Check your connection, then load the page again. Your sets are safe.</p>
        <button type="button" className="button" onClick={() => window.location.reload()}>
          Load the page again
        </button>
      </div>
    );
  }
}

export function App({ saved = {} }: { saved?: SavedState }) {
  const library = useLibrary();
  const [desk] = useState(openDesk);
  const [greeting, setGreeting] = useState<Notice | null>(null);
  const [part, setPart] = useState<DecksPart | null>(() => partOf(window.location.hash) ?? saved.part ?? null);
  const [visit, setVisit] = useState(0);
  const goTo = useMemo(() => ({ part: part ?? 'decks', n: visit }) as const, [part, visit]);
  const [menu, setMenu] = useState(false);
  const decks = useRef<DecksState>(saved);
  const { session } = desk;

  useEffect(() => {
    const opened = openShared(desk);
    if (opened) setGreeting(opened);
    return desk.session.start(window);
  }, [desk]);

  useEffect(() => session.useLibrary(library, library.ready), [session, library]);

  // The browser's back button goes back to the page before.
  useEffect(() => {
    const follow = () => {
      const opened = openShared(desk);
      if (opened) {
        session.finder.start();
        setGreeting(opened);
      }
      const to = partOf(window.location.hash);
      // It has been said by the time somebody goes to another page.
      if (to) setGreeting(null);
      setPart(to);
      setVisit((n) => n + 1);
      setMenu(false);
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [desk, session]);

  // Somebody who cannot see the page has to be told that it is another one now, and starts where that one begins.
  const seen = useRef(visit);
  useEffect(() => {
    const name = part && PARTS.find((p) => p.part === part)?.label;
    document.title = name ? `${name} – Transition DJ` : 'Transition DJ';
    const moved = seen.current !== visit;
    seen.current = visit;
    // The other pages come later, and do it themselves. A set that is playing already begins at the player.
    if (moved && !part) focusSoon(...(desk.run.get().listening ? ['#play'] : []), '.set-page h1', '.set-name');
  }, [part, visit, desk]);

  const remember = useCallback(() => window.claude?.hot?.snapshot?.(() => ({ ...decks.current, part })), [part]);
  useEffect(remember, [remember]);
  const onState = useCallback(
    (state: DecksState) => {
      decks.current = state;
      remember();
    },
    [remember],
  );

  const onDecks = useCallback(
    (from: string, to: string) => {
      const { songs } = session.store.get();
      const source = (id: string) => {
        const audio = songs[id]?.audio;
        return audio?.kind === 'file' ? `${LIBRARY_PREFIX}${audio.id}` : audio?.kind === 'demo' ? audio.id : undefined;
      };
      decks.current = { ...decks.current, a: source(from), b: source(to) };
      window.location.hash = '#decks';
    },
    [session],
  );

  const addToSet = useCallback((songs: NewSong[]) => putIn(session, songs).added.length, [session]);
  const bringToSet = useCallback(
    (text: string) => {
      const report = session.bringText(text);
      const lines = reportLines(report, session.store.get());
      setGreeting({ lines: lines.length ? lines : ['Added to your set.'], undo: report.added.length > 0 });
      window.location.hash = '#set';
    },
    [session],
  );

  return (
    <div className="page">
      <a className="skip-link" href={part ? '#decks' : '#set'}>
        Skip to the page
      </a>
      <header className="masthead">
        <a className="wordmark" href="#set" translate="no">
          Transition<span>DJ</span>
        </a>
        <button type="button" className="button masthead-menu" aria-expanded={menu} aria-controls="masthead-nav" onClick={() => setMenu(!menu)}>
          Menu
        </button>
        <nav id="masthead-nav" aria-label="Pages" className={menu ? 'open' : ''}>
          {PARTS.map(({ part: p, label }) => (
            <a key={label} href={`#${p ?? 'set'}`} aria-current={p === part ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
      </header>

      {part === null ? (
        <SetPage desk={desk} greeting={greeting} onDecks={onDecks} />
      ) : (
        <Loads>
          <Suspense fallback={<p className="page-loading">Loading…</p>}>
            <DeskContext.Provider value={desk}>
              <DecksPage library={library} saved={decks.current} goTo={goTo} onState={onState} onAddToSet={addToSet} onBring={bringToSet} />
            </DeskContext.Provider>
          </Suspense>
        </Loads>
      )}

      <footer className="colophon">
        <p>
          Everything is worked out in this browser. Your own files are kept only here and sent nowhere. To find a clip of a song, its name goes to Apple’s public song search, and a link goes to the
          service it belongs to. Speed, key and structure are estimates: trust your ears over the numbers.
        </p>
      </footer>
    </div>
  );
}
