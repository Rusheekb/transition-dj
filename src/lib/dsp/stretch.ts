/**
 * Playing a song faster or slower, with or without changing its pitch.
 *
 * With the pitch kept (what DJ gear calls key lock or master tempo) this is
 * WSOLA: chop the input into overlapping grains, lay them down at a different
 * spacing, and slide each grain a few milliseconds to wherever its waveform
 * best continues the audio already written. Sliding would also move the drums,
 * by up to a hundredth of a second, and two kicks that far apart are heard as
 * two. So grains that hold the start of a hit stay where they belong, and only
 * those between hits may slide.
 *
 * Good for the few percent of tempo change DJs actually use; larger stretches
 * smear transients, which is exactly why DJs avoid them.
 */

/** Closer to 1 than this a song is not changed at all: after half a minute it is still within half a millisecond. */
export const SAME_SPEED = 1.5e-5;

/**
 * @param rate Playback speed: 1.03 makes the audio 3% faster (and shorter).
 * @param beats Where the beats are, in seconds. Quiet hits are looked for on and between them.
 */
export function stretch(input: Float32Array, sampleRate: number, rate: number, beats?: ArrayLike<number>): Float32Array {
  return stretchChannels([input], sampleRate, rate, beats)[0];
}

/** Stretch several channels with identical grain positions, so the stereo image stays put. */
export function stretchChannels(channels: Float32Array[], sampleRate: number, rate: number, beats: ArrayLike<number> = []): Float32Array[] {
  if (Math.abs(rate - 1) < SAME_SPEED) return channels.map((c) => c.slice());
  const length = channels[0].length;
  // Grain positions are chosen on the mono sum.
  let guide = channels[0];
  if (channels.length > 1) {
    guide = new Float32Array(length);
    for (const c of channels) for (let i = 0; i < length; i++) guide[i] += c[i];
  }

  const grain = Math.round(sampleRate * 0.046) & ~1;
  const synthesisHop = grain >> 1;
  const analysisHop = synthesisHop * rate;
  const seek = Math.round(sampleRate * 0.012);
  const outLength = Math.floor(length / rate);
  const window = new Float32Array(grain);
  for (let i = 0; i < grain; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / grain);

  const hits = findHits(guide, sampleRate, beats);
  let next = 0;
  const starts: number[] = [0];
  let previous = 0;
  const STEP = 4; // correlate on every 4th sample: plenty for finding the best lag
  for (let k = 1; ; k++) {
    if (k * synthesisHop + grain > outLength + grain) break;
    const ideal = Math.round(k * analysisHop);
    if (ideal + grain + seek >= length) break;
    // A hit in this grain, and of several the one nearest its middle, where it is loudest.
    while (next < hits.length && hits[next] < ideal) next++;
    const middle = ideal + synthesisHop;
    let hit = -1;
    for (let h = next; h < hits.length && hits[h] < ideal + grain; h++) if (hit < 0 || Math.abs(hits[h] - middle) < Math.abs(hit - middle)) hit = hits[h];

    let best = 0;
    if (hit >= 0) {
      // It is the hit that has to be exactly in time, not the start of the grain. The two grains that share a hit agree on that.
      best = Math.round((hit - ideal) * (1 - 1 / rate));
    } else {
      // The natural continuation of the previous grain starts one hop after it.
      const target = previous + synthesisHop;
      let bestScore = -Infinity;
      for (let lag = Math.max(-seek, -ideal); lag <= seek; lag += 2) {
        const start = ideal + lag;
        let dot = 0;
        let energy = 1e-9;
        for (let i = 0; i < synthesisHop; i += STEP) {
          const v = guide[start + i];
          dot += v * guide[target + i];
          energy += v * v;
        }
        const score = dot / Math.sqrt(energy);
        if (score > bestScore) {
          bestScore = score;
          best = lag;
        }
      }
    }
    previous = ideal + best;
    starts.push(previous);
  }

  return channels.map((input) => {
    const out = new Float32Array(outLength + grain);
    // First grain goes down as is; every later one is cross-faded in.
    for (let i = 0; i < grain && i < length; i++) out[i] = input[i] * (i < synthesisHop ? 1 : window[i]);
    for (let k = 1; k < starts.length; k++) {
      const outPos = k * synthesisHop;
      const start = starts[k];
      for (let i = 0; i < grain; i++) out[outPos + i] += input[start + i] * window[i];
    }
    return out.slice(0, outLength);
  });
}

/** Louder than a moment ago by this factor of energy: a hit, wherever it is. */
const SURE = 2.5;
/** Enough where one is to be expected: on a beat or a sixteenth between two. */
const LIKELY = 1.7;

/**
 * Where drums and other sudden sounds begin, in samples. The top and the
 * bottom of the sound are watched separately, so that a kick is found under a
 * loud chord and a hi-hat over a loud bass.
 */
export function findHits(x: Float32Array, sampleRate: number, beats: ArrayLike<number> = []): number[] {
  const frame = Math.round(sampleRate * 0.002);
  const frames = Math.floor(x.length / frame);
  // Everything above 2 kHz, everything below 120 Hz, and all of it.
  const top = new Float32Array(frames);
  const bottom = new Float32Array(frames);
  const whole = new Float32Array(frames);
  const passOf = (hz: number) => 1 - Math.exp((-2 * Math.PI * hz) / sampleRate);
  const [high, deep] = [passOf(2000), passOf(120)];
  let [h1, h2, d1, d2] = [0, 0, 0, 0];
  for (let k = 0; k < frames; k++) {
    for (let i = k * frame; i < (k + 1) * frame; i++) {
      h1 += high * (x[i] - h1);
      const above = x[i] - h1;
      h2 += high * (above - h2);
      top[k] += (above - h2) ** 2;
      d1 += deep * (x[i] - d1);
      d2 += deep * (d1 - d2);
      bottom[k] += d2 * d2;
      whole[k] += x[i] * x[i];
    }
  }

  // How much louder the next moment is than the last 20 ms. A deep note swings so slowly that this takes longer to tell and is less certain,
  // and where there is hardly any bass, what little there is swings all the time and nobody hears it.
  const rise = new Float32Array(frames);
  const BEFORE = 10;
  for (const [band, after, doubt, share] of [[top, 3, 1, 0], [bottom, 10, 1.6, 0.05]] as const) {
    // What comes out of near silence is no hit.
    const least = band.reduce((most, v) => Math.max(most, v), 0) * 1e-3 + 1e-9;
    let was = 0;
    let is = 0;
    let all = 0;
    for (let k = 0; k < BEFORE + after && k < frames; k++) {
      if (k < BEFORE) was += band[k];
      else {
        is += band[k];
        all += whole[k];
      }
    }
    for (let k = BEFORE; k + after < frames; k++) {
      const floor = Math.max(least, (share * all) / after);
      rise[k] = Math.max(rise[k], (is / after + floor) / (was / BEFORE + floor) / doubt);
      was += band[k] - band[k - BEFORE];
      is += band[k + after] - band[k];
      all += whole[k + after] - whole[k];
    }
  }

  const expected = new Uint8Array(frames);
  const near = 6;
  for (let b = 0; b + 1 < beats.length; b++) {
    for (let part = 0; part < 4; part++) {
      const at = Math.round(((beats[b] + ((beats[b + 1] - beats[b]) * part) / 4) * sampleRate) / frame);
      expected.fill(1, Math.max(0, at - near), Math.max(0, at + near + 1));
    }
  }

  // The sharpest within 30 ms on either side.
  const apart = 15;
  const hits: number[] = [];
  for (let k = BEFORE; k < frames; k++) {
    if (rise[k] < (expected[k] ? LIKELY : SURE)) continue;
    let sharpest = true;
    for (let j = Math.max(0, k - apart); j <= k + apart && j < frames && sharpest; j++) sharpest = j === k || rise[j] < rise[k] || (rise[j] === rise[k] && j > k);
    if (sharpest) hits.push(k * frame);
  }
  return hits;
}

/** Samples on either side that a value between two samples is made of. */
const REACH = 16;
const PHASES = 256;

/**
 * Faster or slower the way a record is: the pitch moves with the speed. A
 * browser can do this by itself, but it draws straight lines between samples,
 * and that takes the shine off the cymbals.
 */
export function varispeed(channels: Float32Array[], rate: number): Float32Array[] {
  if (Math.abs(rate - 1) < SAME_SPEED) return channels.map((c) => c.slice());
  // Sped up, the highest sounds would no longer fit, so they are left out.
  const cutoff = Math.min(1, 1 / rate) * 0.97;
  const taps = 2 * REACH;
  const table = new Float32Array((PHASES + 1) * taps);
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0;
    for (let t = 0; t < taps; t++) {
      const d = t - (REACH - 1) - p / PHASES;
      const angle = Math.PI * d * cutoff;
      const wave = Math.abs(d) < 1e-9 ? 1 : Math.sin(angle) / angle;
      // Blackman window, wide enough for both ends of the range.
      const w = Math.min(1, Math.abs(d) / REACH);
      table[p * taps + t] = wave * (0.42 + 0.5 * Math.cos(Math.PI * w) + 0.08 * Math.cos(2 * Math.PI * w));
      sum += table[p * taps + t];
    }
    for (let t = 0; t < taps; t++) table[p * taps + t] /= sum;
  }
  return channels.map((input) => {
    const out = new Float32Array(Math.floor(input.length / rate));
    for (let i = 0; i < out.length; i++) {
      const at = i * rate;
      const whole = Math.floor(at);
      const phase = (at - whole) * PHASES;
      const p = Math.floor(phase);
      const between = phase - p;
      let v = 0;
      for (let t = 0; t < taps; t++) {
        const from = whole + t - (REACH - 1);
        if (from < 0 || from >= input.length) continue;
        const a = table[p * taps + t];
        v += input[from] * (a + between * (table[(p + 1) * taps + t] - a));
      }
      out[i] = v;
    }
    return out;
  });
}
