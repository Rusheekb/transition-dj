import { plural } from '../../lib/format';
import type { IntakeSong } from '../../lib/intake';
import { Sheet } from './Sheet';

/** A DJ program exports all it has. Which of its playlists is meant? */
export function PlaylistSheet({ playlists, onPick, onClose }: { playlists: { name: string; songs: IntakeSong[] }[]; onPick: (songs: IntakeSong[]) => void; onClose: () => void }) {
  return (
    <Sheet title="Which playlist?" onClose={onClose}>
      <p>That file holds {plural(playlists.length, 'playlist')}. Pick the one to work on.</p>
      <ul className="sets" role="list">
        {playlists.map((p, i) => (
          <li key={i}>
            <button type="button" className="button" onClick={() => onPick(p.songs)}>
              {p.name}
              <span className="fine">{plural(p.songs.length, 'song')}</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
