import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, type SavedState } from './App';
import './styles.css';
import './set.css';

function start(saved: SavedState) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App saved={saved ?? {}} />
    </StrictMode>,
  );
}

// When a host page can restore state across reloads, wait for it; otherwise start straight away.
const hot = window.claude?.hot;
if (hot?.ready) hot.ready((data) => start((data ?? {}) as SavedState));
else start((hot?.data ?? {}) as SavedState);
