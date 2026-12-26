import { DEMO_TRACKS } from '../lib/synth';
import type { NewSong } from './model';

/** Songs made by this page itself, for hearing what it does before having a list at hand. */

/** An order with one change-over of each kind, from one that fits to one that hardly can. */
const ORDER = ['paper-suns', 'glasshouse', 'redshift', 'northern-line', 'slow-lantern'];

export function exampleSongs(): NewSong[] {
  return ORDER.map((id) => {
    const { title, bpm, key } = DEMO_TRACKS.find((t) => t.id === id)!;
    return { title, artist: 'Example song', audio: { kind: 'demo', id }, asked: { text: title, title, artist: '', bpm, key } };
  });
}
