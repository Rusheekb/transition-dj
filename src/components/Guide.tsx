interface Rule {
  title: string;
  practice: string;
  app: string;
}

const RULES: Rule[] = [
  {
    title: 'Count in phrases',
    practice:
      'Dance and pop music moves in blocks of 8, 16 and 32 bars. DJs start the new track on the first beat of a phrase so both tracks change together, and they count back from where they want it to land.',
    app: 'Finds the beat grid, the downbeat and the section changes, then only considers transitions that start on a phrase line. The best score goes to ones that end exactly where track B opens a new section.',
  },
  {
    title: 'Mix thin over thin',
    practice:
      'Intros and outros are written for mixing: often drums alone. The usual mix-out cue is the start of the outro, or the end of a chorus or drop.',
    app: 'Measures how full each bar is (level, bass, melodic content) and prefers overlaps where A is emptying out and B has not filled up yet.',
  },
  {
    title: 'One bassline at a time',
    practice:
      'Two kick drums and two basslines together turn to mud. DJs bring the new track in with its low EQ cut, then swap the lows on a phrase line.',
    app: 'When both tracks have low end in the overlap it plans a bass swap on the middle phrase line, and the preview performs it with a low-shelf EQ on each deck.',
  },
  {
    title: 'Keep melodies and vocals apart',
    practice:
      'Even compatible keys sound messy with a vocal over a vocal. If both tracks are busy, DJs shorten the blend, filter one track or wait for a break.',
    app: 'Estimates tonal mid-range content per bar as a stand-in for vocals and leads, and penalises bars where both tracks have it. The penalty grows as the keys get further apart.',
  },
  {
    title: 'Stay close on the Camelot wheel',
    practice:
      'Same number, one step either way, or the relative major or minor share six or seven notes. Two steps up is the energy boost: effective, but tiring if overused.',
    app: 'Detects each track’s key, scores the move between them, and shortens the recommended blend as the keys drift apart. Without key lock it also accounts for the pitch change that comes with a tempo change.',
  },
  {
    title: 'Small tempo moves',
    practice:
      'Decks offer a few percent of pitch range for a reason. Stretching further is audible, and key lock starts to smear the sound. Half-time and double-time matches are the exception.',
    app: 'Speeds B up or down to A’s tempo, marks anything past 6% as audible, and stops proposing beat-matched blends past 10%.',
  },
  {
    title: 'Move energy one step at a time',
    practice:
      'DJ libraries tag tracks with an energy level from 1 to 10. Sets build by moving a level at a time, with the occasional planned drop.',
    app: 'Rates each track’s energy and checks that the room does not sag when B takes over. Recommendations can hold, lift or cool the energy by a step.',
  },
  {
    title: 'When nothing fits, do not blend',
    practice:
      'Hip-hop, drum and bass and open-format DJs often cut on the one or echo the old track out. With a key clash or a big tempo gap, that is the smooth option.',
    app: 'Always offers a no-overlap option, and makes it the first choice when the tempos cannot be matched.',
  },
];

/** How the set page comes to what it shows and plays. */
const IN_A_SET: [string, string][] = [
  [
    'How well two songs fit',
    'Speed counts most, then key, then energy. That makes “Great fit”, “Good fit”, “Tricky” or “Hard to mix”. It is worked out before anything has been heard, so it only decides what you hear first. Your ear decides the rest.',
  ],
  [
    'How the songs are put in order',
    'Good fits go next to each other, one bad change counts for more than several good ones, and the energy follows the shape you choose. Transitions you said work stay together. The ones that don’t are not made again.',
  ],
  [
    'How one song goes into the next',
    'Both are counted in bars. The second song is brought to the speed of the first with its pitch kept, comes in on a bar line, and takes over the bass halfway. Where the speeds are too far apart for that, it is an echo or a cut. Where the keys clash, the longer version keeps the two together for less time.',
  ],
  [
    'What a clip can tell you',
    'A clip is 30 seconds from somewhere in the song. That is enough to hear whether two songs go together, and not enough to say where in the song to mix. Its key is a guess, and a question mark says when it is an unsure one. With your own files, whole songs are mixed, at the places where a DJ would.',
  ],
];

const SOURCES: [string, string][] = [
  ['Native Instruments: Phrase mixing', 'https://www.native-instruments.com/blogs/blog/phrase-mixing'],
  ['DJ.Studio: Phrasing in DJ mixing', 'https://dj.studio/blog/phrasing-dj-mixing'],
  ['Wikipedia: Phrasing (DJ)', 'https://en.wikipedia.org/wiki/Phrasing_(DJ)'],
  ['Mixed In Key: How to use the Camelot wheel', 'https://mixedinkey.com/workflows/how-to-use-the-camelot-wheel/'],
  ['Mixed In Key: Change energy with the Camelot wheel', 'https://mixedinkey.com/workflows/change-energy-with-camelot-wheel/'],
  ['Mixed In Key: Control the energy level of your DJ sets', 'https://mixedinkey.com/book/control-the-energy-level-of-your-dj-sets/'],
  ['Digital DJ Tips: The only five DJ transitions you’ll ever need', 'https://www.digitaldjtips.com/the-only-five-dj-transitions-youll-ever-need/'],
  ['DJ.Studio: 16 basic transition techniques', 'https://dj.studio/blog/basic-transition-techniques'],
  ['MusicRadar: 5 essential EQ and filter tricks for DJs', 'https://www.musicradar.com/news/eq-and-filter-tricks-for-djs'],
  ['Kim et al., ISMIR 2020: A computational analysis of real-world DJ mixes', 'https://arxiv.org/abs/2008.10267'],
  ['Zehren et al.: Automatic detection of cue points for DJ mixing', 'https://arxiv.org/abs/2007.08411'],
  ['Vande Veire and De Bie: From raw audio to a seamless mix', 'https://www.researchgate.net/publication/327851916_From_raw_audio_to_a_seamless_mix_creating_an_automated_DJ_system_for_Drum_and_Bass'],
];

export function Guide() {
  return (
    <section className="guide" aria-labelledby="guide-title">
      <header>
        <p className="eyebrow">Field notes</p>
        <h2 id="guide-title">How DJs choose the moment, and how this app copies them</h2>
      </header>
      <section className="guide-set" aria-labelledby="guide-set-title">
        <h3 id="guide-set-title">In your set</h3>
        <dl>
          {IN_A_SET.map(([what, how]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>{how}</dd>
            </div>
          ))}
        </dl>
      </section>
      <h3>The rules behind it</h3>
      <div className="rules">
        {RULES.map((r) => (
          <article key={r.title} className="rule">
            <h4>{r.title}</h4>
            <p>{r.practice}</p>
            <p className="rule-app">
              <span>In the app</span>
              {r.app}
            </p>
          </article>
        ))}
      </div>
      <details className="sources">
        <summary>Sources</summary>
        <ul>
          {SOURCES.map(([label, url]) => (
            <li key={url}>
              <a href={url} target="_blank" rel="noreferrer">
                {label}
              </a>
            </li>
          ))}
        </ul>
        <p className="fine">
          The research papers analyse how working DJs place cue points and how long their transitions run. Published summaries report
          transition lengths clustering at multiples of 32 beats, which is the phrase rule above showing up in real sets.
        </p>
      </details>
    </section>
  );
}
