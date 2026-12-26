import { DEMO_TRACKS } from '../lib/synth';
import { addSongs, setAuto, type NewSong, type Workspace } from './model';

/** Songs made by this page itself, for hearing what it does before having a list at hand. */

/** An order with one change-over of each kind, from one that fits to one that hardly can. */
const ORDER = ['paper-suns', 'glasshouse', 'redshift', 'northern-line', 'slow-lantern'];

export function exampleSongs(): NewSong[] {
  return ORDER.map((id) => {
    const { title, bpm, key } = DEMO_TRACKS.find((t) => t.id === id)!;
    return { title, artist: 'Example song', audio: { kind: 'demo', id }, bpm, key, numbers: 'published', asked: { text: title, title, artist: '', bpm, key } };
  });
}

/** What a first visit begins with, so that there is something to press before anybody has a list at hand. */
export const withExamples = (ws: Workspace): Workspace => setAuto(addSongs(ws, exampleSongs()).ws, false);
