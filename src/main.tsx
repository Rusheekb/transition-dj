import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, type SavedState } from './App';
import { Boundary } from './components/Boundary';
import '@fontsource-variable/big-shoulders-display/wght.css';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import './styles.css';
import './set.css';
import { bearTranslation } from './translated';

function start(saved: SavedState) {
  const root = document.getElementById('root')!;
  bearTranslation(root);
  createRoot(root).render(
    <StrictMode>
      <Boundary whole says="Something on this page went wrong.">
        <App saved={saved ?? {}} />
      </Boundary>
    </StrictMode>,
  );
}

// When a host page can restore state across reloads, wait for it; otherwise start straight away.
const hot = window.claude?.hot;
if (hot?.ready) hot.ready((data) => start((data ?? {}) as SavedState));
else start((hot?.data ?? {}) as SavedState);
