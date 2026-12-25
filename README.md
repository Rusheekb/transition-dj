# Transition DJ

Load two songs and the app works out where to mix from the first into the second: which bar to bring the new track in on, how long to overlap, when to swap the basslines, and when the old track should be gone. It then suggests songs that would mix well after the one that is playing.

Everything runs in the browser. Audio files never leave the machine.

## What it does

- **Analyses each track**: tempo and beat grid, downbeats and bars, key (shown in Camelot notation), an energy level from 1 to 10, and the song's sections (intro, groove, peak, break, outro) with a phrase line every 8 bars.
- **Plans the hand-over**: scores every pair of phrase lines in the two songs and ranks the results. Each plan has a technique (bass-swap blend, fade, filter blend, echo-out, or cut), a cue sheet with times, and the reasons it scored as it did.
- **Plays the plan**: "Hear this transition" renders the last bars before the mix, the hand-over with its fader and EQ moves, and the first bars of the new track alone. The incoming track is tempo-matched, with or without key lock.
- **Recommends what to play next**: ranks a catalog of 3,300 songs by key, tempo and energy compatibility with either deck, or with any song picked from the catalog. You can ask to hold the energy, lift it or cool it down, and filter by genre.
- **Explains itself**: the "How DJs choose the moment" section lists each rule the planner uses and where it comes from.

Five synthesised demo tracks are built in, so the app works with no files. Drop an MP3, WAV, FLAC, M4A or OGG on a deck to use your own (20 seconds to 20 minutes).

## Run it

```bash
npm install
```

```bash
npm run dev
```

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Type-checks and builds to `dist/` (static files, relative paths) |
| `npm run preview` | Serves the built app |
| `npm test` | Runs the analysis, planner and time-stretch tests |

## Deploy

`.github/workflows/pages.yml` tests and builds every pull request, and publishes `dist/` to GitHub Pages on every push to `main`. Pages has to be turned on once in the repository: Settings → Pages → Source: "GitHub Actions". The build uses relative paths, so it also works from any static host or subfolder.

## How the timing is calculated

The planner (`src/lib/planner.ts`) considers every candidate where track A leaves on one of its phrase lines and track B enters on one of its own, for blend lengths of 8, 16 and 32 bars plus no-overlap options. Each candidate gets a score from seven parts:

| Part | Weight | What scores well |
| --- | --- | --- |
| Phrasing | 0.22 | B starts on a phrase line of A, and the blend ends where B opens a new section |
| Exit from A | 0.16 | A is in its outro or a thin section, late in the song |
| Entry into B | 0.16 | B is in its intro, with little of the song skipped |
| No clashes | 0.14 | Little melody or vocal energy overlapping, and only one bassline at a time |
| Energy flow | 0.12 | Energy level holds or moves a step, not a jump |
| Tempo | 0.10 | Small tempo change (over 6% is audible, over 10% is not blended) |
| Key | 0.10 | Camelot-compatible keys, after accounting for the tempo change when key lock is off |

When the keys clash or the tempos are too far apart to beat-match, long blends score badly and the planner offers an echo-out or a cut on a phrase line instead. "Quick mix" moves the exit to the end of A's first peak instead of its outro.

## How the analysis works

All of it is in `src/lib/dsp/` and runs in a Web Worker.

1. **Features** (`features.ts`): the audio is mixed to mono and decimated to about 22 kHz. A short-time Fourier transform gives spectral flux (onsets), low, mid and high band levels, a tonal mid-range measure used as a stand-in for vocals and leads, and a tuning-corrected chromagram.
2. **Tempo and beats** (`rhythm.ts`): autocorrelation of the onset envelope with a prior centred on 125 BPM picks the tempo; a rigid grid is fitted to the attacks. Tracks whose tempo drifts fall back to a dynamic-programming beat tracker.
3. **Downbeats and sections** (`structure.ts`): the bar phase is chosen from 4- and 16-beat novelty and kick strength. Per-bar features are compared across neighbouring bars to find section boundaries, which are snapped to a 4-bar grid and labelled by energy, bass and drums.
4. **Key** (`key.ts`): the chromagram is matched against the Sha'ath (KeyFinder) key profiles.
5. **Time-stretch** (`stretch.ts`): WSOLA, used for key-locked tempo matching in the preview.

## The research behind it

The rules come from DJ teaching material and from published work on real DJ mixes:

- **Phrase mixing.** Dance music is built in 8-, 16- and 32-bar phrases. Start the new track on a phrase line so both songs change together. [Native Instruments](https://www.native-instruments.com/blogs/blog/phrase-mixing), [DJ.Studio](https://dj.studio/blog/phrasing-dj-mixing), [Wikipedia](https://en.wikipedia.org/wiki/Phrasing_(DJ))
- **Harmonic mixing.** On the Camelot wheel, the same number, one step either side, or the relative major/minor mix cleanly; +2 or +7 lifts the energy. [Mixed In Key: Camelot wheel](https://mixedinkey.com/workflows/how-to-use-the-camelot-wheel/), [Mixed In Key: changing energy](https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/)
- **Energy.** Rate tracks 1 to 10 and move a step at a time. [Mixed In Key: energy level](https://mixedinkey.com/book/control-the-energy-level-of-your-dj-sets/)
- **Techniques.** Bass swap, fade, filter, echo-out and cut, and when each fits. [Digital DJ Tips](https://www.digitaldjtips.com/the-only-five-dj-transitions-youll-ever-need/), [DJ.Studio](https://dj.studio/blog/basic-transition-techniques), [MusicRadar](https://www.musicradar.com/news/eq-and-filter-tricks-for-djs)
- **What DJs actually do.** [Kim et al., ISMIR 2020](https://arxiv.org/abs/2008.10267) analysed 1,557 real DJ mixes; [Zehren et al.](https://arxiv.org/abs/2007.08411) studied where DJs place cue points; [Vande Veire and De Bie](https://www.researchgate.net/publication/327851916_From_raw_audio_to_a_seamless_mix_creating_an_automated_DJ_system_for_Drum_and_Bass) built an automatic DJ system.

The three academic papers could not be opened from the environment this was built in. What the app says about them (transition lengths clustering at multiples of 32 beats, small tempo changes, rare key shifts) comes from search-result summaries and has not been checked against the papers themselves.

## The song catalog

`src/data/catalog.json` holds 3,300 songs (550 each of EDM, Latin, pop, R&B, rap and rock) with tempo, key, mode and energy. It is built from the Spotify audio-features dataset published by [TidyTuesday on 2020-01-21](https://github.com/rfordatascience/tidytuesday/tree/master/data/2020/2020-01-21), so it contains nothing released after early 2020. The app does not play these songs; it lists them as suggestions.

To rebuild it from the dataset's `spotify_songs.csv`:

```bash
python3 scripts/build_catalog.py path/to/spotify_songs.csv
```

## Limits

- **Tested on synthesised audio only.** The automated tests use the five built-in demo tracks, where tempo, key, bar count and sections are known exactly. MP3 and OGG re-encodes of them at altered speeds were also loaded by hand in the browser. The analysis has not been checked against commercial recordings.
- **Tempo can be read at half or double speed**, and the first beat of the bar can be off. "Fix the grid" on each deck corrects both, and the plan updates.
- **Key detection can confuse a key with its relative major or minor** (for example 8B read as 8A). These share a Camelot number, so the compatibility advice is unaffected.
- **4/4 only.** Other time signatures and songs with large tempo changes will give a poor grid.
- **Vocals are estimated**, not detected: the planner uses tonal mid-range energy as a proxy.
- **Section labels are heuristics** based on energy, bass and drums.
