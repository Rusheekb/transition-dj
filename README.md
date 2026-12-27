# Transition DJ

Paste the songs you are thinking of playing and hear each one go into the next. The app finds every song, puts them in an order that mixes well and plays you the change from one to the next, so that you can go through dozens of songs and combinations in one sitting and keep the ones that work.

It runs at <https://rusheekb.github.io/transition-dj/>, on a phone or a computer, in Chrome or Edge 93, Firefox 98, Safari 15.4 or anything later. There is no account and nothing to install. Your own music files never leave your device.

## What it does

- **Your set** is where the page opens. Paste a list of names or links, and every song gets a 30-second clip, a tempo and a key. Press play between any two songs to hear one go into the other, matched in speed and lined up on the bar, then say whether it works. The next one starts by itself.
- **Two decks** works out where to mix from one whole song into another: which bar to bring the new track in on, how long to overlap, when to swap the basslines, and when the old track should be gone. It draws both songs, explains its choice and plays it.
- **Your library** keeps your own files. Each is analysed once and saved in the browser, so that afterwards you pick it from a list.
- **What to play next** ranks 3,300 well-known songs, or your own library, by how well they follow a song. Each suggestion can be heard after that song with one press.
- **How it decides** lists each rule the app uses and where it comes from.

With nothing pasted, the set starts with five built-in example songs, so there is something to hear at once.

## Planning a set

**Bringing songs in.** One box takes everything, and nothing has to be sorted out first:

| What you have | What to do |
| --- | --- |
| Names or a tracklist, one song per line | Paste it. Numbers, times and labels around the names do no harm, and the words around the list are left out |
| Links to songs on Apple Music, Spotify, YouTube, SoundCloud, Deezer, TIDAL, Beatport, Bandcamp, Traxsource, Audius or Shazam | Paste them. What an app writes around a link when you share a song does no harm. Apple Music albums work too. Playlist links do not, because services do not let a page open them |
| A Spotify playlist | Export it at [exportify.app](https://exportify.app/) and choose the file, or copy the songs in the desktop app and paste them |
| A playlist from rekordbox, Traktor or Serato, or your library from Shazam | Choose the exported text, CSV, M3U or XML file |
| Your own music | Drop MP3, WAV, FLAC, AIFF, M4A or OGG files anywhere on the page |

Up to 200 songs are added at once. A few links give no name (TIDAL and Deezer, for example), and the page asks for it.

**Listening.** A transition takes about 12 seconds: a few seconds of the first song, both together, then the second alone. *Works* keeps the two together and goes on. *Try another song* plays the next best song in the same place; that is not a no, and the first can still come back. After *Doesn't work* the page does not put those two next to each other again. *Longer* gives both songs more time; with two whole songs of your own it is the full mix, at the best place in them. With a keyboard, the arrow keys and the space bar do all of it.

**Looking for something better.** Beside the player is a list of every song in the set that could follow the one that is playing, best first, and below it ideas from outside the set, ten at a time and in one style if you like. Each has a play button, keeps showing what you said about it, and changes nothing in the set until you say so.

**Order.** The page arranges the songs by itself while they come in. Move one, and from then on the order is yours; *Arrange them for me* brings the automatic one back, with the energy rising, peaking or falling through the set as you choose. Everything can be undone.

**Your own files.** A dropped file takes the place of a song of the same name. The change is then planned from its real outro and intro, not from half a minute somewhere in it. Name, tempo and key written in the file by a DJ program are used.

**Taking it with you.** Copy the set list as text, with the times of the full mix where both songs are your own files. Save it as a spreadsheet, copy a link that opens the same set elsewhere, or copy the list of songs you still have to get. *Save a copy of everything* writes all your sets into one file, which is worth doing: browsers may clear what a page has saved, and [Safari does so after seven days without a visit](https://webkit.org/tracking-prevention/).

## Where the sound comes from

The clips are the 30-second previews of [Apple's public song search](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/index.html). Services such as Spotify and YouTube do not let a web page read a song's audio, so a link to one of them is used for the song's name, and the clip of that song comes from Apple.

What to know about them:

- **A clip is 30 seconds from somewhere in the song.** It tells you whether two songs go together. It cannot tell you where in the song to mix; for that, add your own file.
- **Most songs are found within seconds.** Apple turns a page away after about 20 searches a minute, so the app looks songs up by their artist instead, many artists in one request ([how](#the-artist-table)). With 40 real songs, the first two could be played after about 3 seconds and 37 after 9. A song by somebody the app has no number for needs a search of its own, and with many of those the last ones can take a minute or two. You can listen meanwhile. Links from Apple Music and Shazam carry the song's number and need no search.
- **Not every song has a clip**, and sometimes the wrong version is found. The page says when it is unsure and shows the other versions.
- **Clips are never saved.** They are held in memory while they are needed and fetched again on the next visit. There is no recording or downloading of anything made from them.

**Before you run a copy of this for others, read the terms.** Apple offers its previews to promote its store, wants them streamed and not kept, and asks for a link to the song and the words "provided courtesy of iTunes" ([terms](https://performance-partners.apple.com/search-api)). The app does all of that. The terms do not say whether two previews may be played into each other, and "not for entertainment purposes" can be read as a no. If you would rather not rely on it, set `PLAY_CLIPS` in `src/lib/sources/apple.ts` to `false`: songs are still found, matched and put in order, and everything can be played from your own files.

## What is sent where

There is no server behind this page, and it sets no cookies and counts no visits. The browser itself talks to:

| To | What | When |
| --- | --- | --- |
| Apple (`itunes.apple.com`) | The names of the songs, or Apple's numbers for them and their artists, and a country | When songs are added to a set, and each time the page is opened with a set in it |
| Apple (`*.itunes.apple.com`, `*.mzstatic.com`) | Requests for clips and cover pictures | When a song has been found or is about to be played |
| Spotify, YouTube or SoundCloud | The link you pasted, to ask what the song is called | When you paste a link to one of them, or open a set with one that has not told its name yet |
| Apple Music's own player | Which song | Only if you press "Hear the whole song in Apple's own player" |

The typefaces come with the page (SIL Open Font License; the licences are in `font-licenses.txt` of the build). Your files, your sets and your answers stay in the browser. A link to a set carries the set in the part of the address after the `#`, which browsers do not send to servers.

## Your library

"Add files", "Add a folder" or a drag-and-drop onto the library panel analyses every audio file in turn. A file loaded straight onto a deck or dropped on your set is saved too. For each track the browser keeps:

- a summary (name, artist, tempo, key, energy, length), which is what the list shows;
- the analysis features and waveform picture, about 1 MB per track, so the track never needs analysing again and "Fix the grid" still works;
- a copy of the file itself, so the track can be loaded and played without the original.

It is stored in IndexedDB, in this browser on this device only. Nothing is uploaded, and nothing syncs between devices. The engine of Safari keeps no files in a private window: there they play until you close the page. If the browser runs out of room for a file, the analysis is still kept and the track can be used for suggestions; add the file again to play it. Grid corrections (half or double tempo, downbeat) are remembered per track, and the two tracks last on the decks come back on the next visit. In a browser that gives the page no storage, the library works for the visit and is then forgotten.

Files may be 20 seconds to 20 minutes long, or 10 minutes on a phone or tablet, which has no memory for more. AIFF is read by the app itself, since most browsers cannot. Apple Lossless plays in Safari only.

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
| `npm test` | Runs the tests |

## Deploy

`.github/workflows/pages.yml` tests and builds every pull request, and publishes `dist/` to GitHub Pages on every push to `main`. Pages has to be turned on once in the repository: Settings → Pages → Source: "GitHub Actions". The build uses relative paths, so it also works from any static host or subfolder.

## How a set is put together

**How well two songs fit** (`src/lib/pair.ts`) is worked out from three numbers, before anything is heard:

| Part | Weight | What scores well |
| --- | --- | --- |
| Tempo | 0.42 | The same speed, or half or double. Over 10% apart, the beats are not overlapped at all |
| Key | 0.38 | Camelot-compatible keys as they sound after the change in speed. A doubtful key counts for less, either way |
| Energy | 0.20 | A step or two up or down. Big drops cost more than big lifts |

The result is shown as "Great fit", "Good fit", "Tricky" or "Hard to mix". It only decides what you hear first; what you say about a transition always counts for more.

**The order** (`src/lib/order.ts`, `src/set/arrange.ts`) starts with the best pair and grows from there while songs are still being found. Once all are there, it is improved by trying thousands of small changes: good fits next to each other, one weak transition counting for more than several good ones, the energy following the chosen shape, and songs by one artist kept apart. Transitions that work stay together, and those that don't are not made again.

**The change from one clip to the next** is planned bar by bar. The app finds the beat and the bar lines in both clips, works out which bars begin a group of four, and looks for a stretch where the first song is still full, the second is on its way up, and their melodies and basslines get in each other's way least. The second song is matched in speed with its pitch kept, and the bass is swapped halfway. Where the tempos are too far apart to line up the beats, it plays an echo or a straight cut instead; where the keys clash, *Longer* keeps the overlap short. If the beats clash because a bar line was found in the wrong place, *Beats clash?* moves it by a beat, and the page remembers.

**Finding the right song** (`src/lib/resolve.ts`, `src/lib/match.ts`) compares title, artist, version and length with what was pasted, and prefers the version that was asked for: an extended mix is not answered with a radio edit without saying so.

## How the timing is calculated

For two whole songs, the planner (`src/lib/planner.ts`) considers every candidate where track A leaves on one of its phrase lines and track B enters on one of its own, for blend lengths of 8, 16 and 32 bars plus no-overlap options. Each candidate gets a score from seven parts:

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
2. **Tempo and beats** (`rhythm.ts`): the tempo is the one at which the attacks repeat after one, two, four and eight beats and pulse with the beat itself. Every eight beats are then laid over the average beat of the whole, which tells exactly how long a beat lasts and whether one length fits them all. Where it does not, the beats follow the music. Whether a beat starts on the drum or halfway between two is decided by how suddenly the low end gets loud and how soon it is gone again.
3. **Bar lines and sections** (`structure.ts`): the "one" is chosen by where chords change, where the clap or snare falls and where the kick is strongest, each counting for as much as it is clear in the song. Neighbouring bars are compared to find where a section ends, on a 4-bar grid, and sections are labelled by energy, bass and drums.
4. **Key** (`key.ts`): how much of each note is heard is compared with the tone profiles that Ibrahim Sha'ath measured for KeyFinder, with the overtones of each note added. On real clips they named the key more often than the other profiles tried.
5. **Time-stretch** (`stretch.ts`): WSOLA, used to change a song's speed without its pitch. Drum hits stay exactly where they belong, and only the sound between them is moved, so that the beats of both songs stay together.

## The research behind it

The rules come from DJ teaching material and from published work on real DJ mixes:

- **Phrase mixing.** Dance music is built in 8-, 16- and 32-bar phrases. Start the new track on a phrase line so both songs change together. [Native Instruments](https://www.native-instruments.com/blogs/blog/phrase-mixing), [DJ.Studio](https://dj.studio/blog/phrasing-dj-mixing), [Wikipedia](https://en.wikipedia.org/wiki/Phrasing_(DJ))
- **Harmonic mixing.** On the Camelot wheel, the same number, one step either side, or the relative major/minor mix cleanly; +2 or +7 lifts the energy. [Mixed In Key: Camelot wheel](https://mixedinkey.com/workflows/how-to-use-the-camelot-wheel/), [Mixed In Key: changing energy](https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/)
- **Energy.** Rate tracks 1 to 10 and move a step at a time. [Mixed In Key: energy level](https://mixedinkey.com/book/control-the-energy-level-of-your-dj-sets/)
- **Techniques.** Bass swap, fade, filter, echo-out and cut, and when each fits. [Digital DJ Tips](https://www.digitaldjtips.com/the-only-five-dj-transitions-youll-ever-need/), [DJ.Studio](https://dj.studio/blog/basic-transition-techniques), [MusicRadar](https://www.musicradar.com/news/eq-and-filter-tricks-for-djs)
- **What DJs actually do.** [Kim et al., ISMIR 2020](https://arxiv.org/abs/2008.10267) analysed 1,557 real DJ mixes; [Zehren et al.](https://arxiv.org/abs/2007.08411) studied where DJs place cue points; [Vande Veire and De Bie](https://www.researchgate.net/publication/327851916_From_raw_audio_to_a_seamless_mix_creating_an_automated_DJ_system_for_Drum_and_Bass) built an automatic DJ system.

The three academic papers could not be opened from the environment this was built in. What the app says about them (transition lengths clustering at multiples of 32 beats, small tempo changes, rare key shifts) comes from search-result summaries and has not been checked against the papers themselves.

## The song catalog

`src/data/catalog.json` holds 3,300 songs (550 each of EDM, Latin, pop, R&B, rap and rock) with tempo, key, mode and energy; suggestions are drawn from it. `src/data/lookup.json` holds all 26,123 songs in the dataset with only name, tempo, key and energy; it gives songs a first tempo and key before their clip has been measured, and finds a song by name or link on "What to play next". It is downloaded only when it is needed. Both are built from the Spotify audio-features dataset published by [TidyTuesday on 2020-01-21](https://github.com/rfordatascience/tidytuesday/tree/master/data/2020/2020-01-21), so it contains nothing released after early 2020.

To rebuild both from the dataset's `spotify_songs.csv`:

```bash
python3 scripts/build_catalog.py path/to/spotify_songs.csv
```

## The artist table

`src/data/artists.json` holds Apple's numbers for about 51,000 artists. With an artist's number, one request brings the best-known songs of many artists together, where a search brings one song. It is downloaded when the first songs are added to a set. The numbers come from [Wikidata](https://www.wikidata.org/) (property P2850, free to use under CC0) and, for the many DJs and producers who are not there, from Apple's own lookup service: whoever is named on published DJ sets and dance compilations. To build it anew, with pauses between requests as Apple asks:

```bash
python3 scripts/build_artists.py path/to/work-folder
```

## Limits

- **What it hears is right most of the time, not always.** Checked with 100 clips of real songs that had not been used to build it: with a tempo from the song table to go by, the tempo was right for 91 of 92 songs, and without one for 97 of 100. Two beat-matched songs are typically 4 milliseconds apart, and one time in ten more than 12, where you begin to hear two drums. About one song in ten could be counted from its off-beat just as well, fast drum and bass above all. The first and second half of a clip agree on where the bar begins in 74 of 100 clips.
- **When the beats clash**, *Beats clash?* and the page of each song put it right in your set, and the page remembers; on the decks, "Fix the grid" does.
- **The key of a clip is a guess.** Half a minute is little to go by: on the same clips the key was the one that established programs agree on in 68 of 97. A key marked with "?" is treated as uncertain. Over a whole song, a key is mostly confused with its relative major or minor (8B read as 8A), which share a Camelot number and mix alike.
- **Not tried everywhere.** All of this was tested in Chromium, with Apple's real service and with a stand-in for it, at the sizes of a phone and a computer. The way through a set (pasting, hearing, answering, by mouse and by keys), own files in six formats and the two decks were also run in Firefox 162 and in WebKit 2.52, the engine inside Safari (there with Apple's real service too), both on Linux and with the sound recorded. The Orca screen reader was taken through a set in Firefox, by keys and with every spoken word written down. Nobody has run the page on an iPhone, an iPad or a Mac yet, nor with VoiceOver, NVDA or JAWS.
- **4/4 only.** Other time signatures and songs with large tempo changes will give a poor grid.
- **Vocals are estimated**, not detected: the planner uses tonal mid-range energy as a proxy.
- **Section labels are heuristics** based on energy, bass and drums.
- **It depends on services it has no say in.** The clips need Apple's search, and the names of links need the public oEmbed pages of Spotify, YouTube and SoundCloud. Any of them can change or end. Spotify gives a title without an artist, so songs from Spotify links are more often in need of a second look.
- **Memory on phones.** Your own song of five minutes takes about 350 MB while it is being read. If a phone closes the page over that, the set is there again when you come back.
- **The song table stops at early 2020** and its tempos are Spotify's own estimates, which are sometimes double or half what a DJ would count.
- **Sets and library belong to one browser.** They do not sync between devices, clearing site data removes them, and a browser under storage pressure may evict them. Save a copy of your sets now and then.
