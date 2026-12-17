// The Long Vigil — continuous, clock-free Web Audio score. All modulation
// runs on the audio thread; no sample downloads or JS scheduling timers.
export function ergMix(ctx, random = Math.random) {
  const gain = (out, level) => {
    const node = ctx.createGain();
    node.gain.value = level;
    node.connect(out);
    return node;
  };
  const master = gain(ctx.destination, 0);
  const wind = gain(master, 0),
    music = gain(master, 0);
  function sine(out, hz, level) {
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    osc.connect(gain(out, level));
    osc.start();
    return osc;
  }
  function space(out, pan, period) {
    const node = ctx.createStereoPanner();
    node.pan.value = pan;
    sine(node.pan, 1 / period, 0.12);
    node.connect(out);
    return node;
  }
  // Successive unipolar envelopes leave stretches of air between phrases.
  function swell(out, seconds, depth = 0.5) {
    const node = gain(out, 1 - depth);
    sine(node.gain, 1 / seconds, depth);
    return node;
  }
  const noise = ctx.createBuffer(1, ctx.sampleRate * 11, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
  // Broad moving air, dry sand shearing across the ridge and a distant roll.
  function air(hz, q, level, pan, period, rate) {
    const source = ctx.createBufferSource(),
      filter = ctx.createBiquadFilter();
    source.buffer = noise;
    source.loop = true;
    source.playbackRate.value = rate;
    filter.type = "bandpass";
    filter.frequency.value = hz;
    filter.Q.value = q;
    sine(filter.frequency, 1 / (period * 1.64), hz * 0.29);
    source.connect(filter);
    const bed = swell(space(wind, pan, period * 2.4), period, 0.42);
    filter.connect(gain(swell(bed, period * 0.37, 0.24), level));
    source.start(0, random() * 10);
  }
  air(245, 0.88, 0.64, -0.25, 19, 0.89);
  air(1840, 1.3, 0.088, 0.41, 13.7, 0.97);
  air(83, 1.1, 0.79, 0.09, 73, 0.76);

  // D suspended fifths with a minor third and ninth that rarely coincide.
  // Slightly beating pairs and an airy harmonic, no percussion or attacks.
  for (const [hz, level, pan, phrase, breath] of [
    [73.416, 0.079, 0, 71, 29],
    [110, 0.047, -0.28, 47, 19],
    [146.832, 0.036, 0.24, 37, 23],
    [220, 0.025, 0.41, 59, 17],
    [349.228, 0.021, -0.46, 43, 13],
    [329.628, 0.017, 0.32, 79, 11],
  ]) {
    const bed = swell(space(music, pan, phrase), phrase, hz < 120 ? 0.27 : 0.5);
    const voice = gain(swell(bed, breath), level);
    sine(voice, hz, 0.68);
    sine(voice, hz * 1.0017, 0.32);
    sine(voice, hz * 2.002, 0.095);
  }
  return ({ effects, score, volume, quiet }) => {
    const t = ctx.currentTime;
    wind.gain.setTargetAtTime(effects ? 1 : 0, t, effects ? 0.9 : 0.095);
    music.gain.setTargetAtTime(score ? 1 : 0, t, score ? 1.8 : 0.095);
    master.gain.setTargetAtTime(
      quiet ? 0 : volume / 100,
      t,
      quiet ? 0.065 : 0.42,
    );
  };
}

// Created only by a user gesture. Release the graph after fading on exit.
export function ergPlayer() {
  const ctx = new AudioContext({ latencyHint: "playback" });
  const mix = ergMix(ctx);
  let timer;
  return {
    set(state) {
      clearTimeout(timer);
      mix(state);
      if (state.quiet) timer = setTimeout(() => ctx.suspend(), 500);
      else ctx.resume();
    },
    close() {
      clearTimeout(timer);
      mix({ quiet: true });
      setTimeout(() => ctx.close(), 500);
    },
  };
}
