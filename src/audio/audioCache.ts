/**
 * Decoded audio kept ready to play, up to a memory budget.
 *
 * A thirty-second stereo clip takes about 10 MB once decoded and a whole track
 * about 100 MB, so a set of forty songs cannot all stay decoded. The songs used
 * least recently are dropped first and decoded again if they are wanted.
 */
export class AudioCache {
  private entries = new Map<string, { bytes: number; ready: Promise<AudioBuffer> }>();

  constructor(
    private budget: number,
    /** Kept however large they are: the pair being played, and the next one. */
    private keep = 3,
  ) {}

  /** The audio for a song, decoded now if it is not already here. */
  get(id: string, load: () => Promise<AudioBuffer>): Promise<AudioBuffer> {
    const known = this.entries.get(id);
    if (known) {
      this.entries.delete(id);
      this.entries.set(id, known);
      return known.ready;
    }
    const entry = { bytes: 0, ready: load() };
    this.entries.set(id, entry);
    entry.ready.then(
      (buffer) => {
        entry.bytes = buffer.length * buffer.numberOfChannels * 4;
        this.trim();
      },
      () => {
        if (this.entries.get(id) === entry) this.entries.delete(id);
      },
    );
    return entry.ready;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  drop(id: string): void {
    this.entries.delete(id);
  }

  private trim(): void {
    let total = 0;
    for (const e of this.entries.values()) total += e.bytes;
    for (const [id, e] of this.entries) {
      if (total <= this.budget || this.entries.size <= this.keep) return;
      total -= e.bytes;
      this.entries.delete(id);
    }
  }
}
