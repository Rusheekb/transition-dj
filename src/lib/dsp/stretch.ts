/**
 * Time-stretch without changing pitch (what DJ gear calls key lock or master tempo).
 *
 * WSOLA: chop the input into overlapping grains, lay them down at a different
 * spacing, and slide each grain a few milliseconds to wherever its waveform
 * best continues the audio already written. Good for the few percent of tempo
 * change DJs actually use; larger stretches smear transients, which is exactly
 * why DJs avoid them.
 *
 * @param rate Playback speed: 1.03 makes the audio 3% faster (and shorter).
 */
export function stretch(input: Float32Array, sampleRate: number, rate: number): Float32Array {
  return stretchChannels([input], sampleRate, rate)[0];
}

/** Stretch several channels with identical grain positions, so the stereo image stays put. */
export function stretchChannels(channels: Float32Array[], sampleRate: number, rate: number): Float32Array[] {
  if (Math.abs(rate - 1) < 1e-4) return channels.map((c) => c.slice());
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

  const starts: number[] = [0];
  let previous = 0;
  const STEP = 4; // correlate on every 4th sample: plenty for finding the best lag
  for (let k = 1; ; k++) {
    if (k * synthesisHop + grain > outLength + grain) break;
    const ideal = Math.round(k * analysisHop);
    if (ideal + grain + seek >= length) break;
    // The natural continuation of the previous grain starts one hop after it.
    const target = previous + synthesisHop;
    let best = 0;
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
