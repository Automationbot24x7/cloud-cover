/**
 * Sound design, all synthesised. Every voice takes an audio context, a destination and a start time,
 * so the same code plays live in the game and renders offline to a file for review.
 * Nothing here is sampled or downloaded: the game ships no audio files and needs no network.
 */

type Ctx = BaseAudioContext;

const noiseCache = new WeakMap<Ctx, AudioBuffer>();

/** Two seconds of white noise, made once per context. */
export function noiseBuffer(ctx: Ctx): AudioBuffer {
  let buf = noiseCache.get(ctx);
  if (!buf) {
    buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
    const d = buf.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      d[i] = (seed / 4294967296) * 2 - 1;
    }
    noiseCache.set(ctx, buf);
  }
  return buf;
}

/** An envelope gain: quick attack to `peak`, exponential fall to silence over `decay` seconds. */
function env(ctx: Ctx, dest: AudioNode, t: number, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  g.connect(dest);
  return g;
}

// The two short steps, leap, dip and held high A also appear in the music.
export const RESCUE = [69, 72, 79, 76, 81] as const;
export const BANK_NOTES = [74, 77, 81, 84, 88] as const;

interface ToneSpec {
  type?: OscillatorType;
  freq: number;
  to?: number;
  glide?: number;
  peak: number;
  attack?: number;
  decay: number;
  detune?: number;
}

function tone(ctx: Ctx, dest: AudioNode, t: number, s: ToneSpec): void {
  const o = ctx.createOscillator();
  o.type = s.type ?? 'sine';
  o.frequency.setValueAtTime(s.freq, t);
  if (s.to !== undefined) o.frequency.exponentialRampToValueAtTime(Math.max(1, s.to), t + (s.glide ?? s.decay));
  if (s.detune) o.detune.value = s.detune;
  const g = env(ctx, dest, t, s.peak, s.attack ?? 0.004, s.decay);
  o.connect(g);
  o.start(t);
  o.stop(t + (s.attack ?? 0.004) + s.decay + 0.05);
}

interface NoiseSpec {
  type: BiquadFilterType;
  freq: number;
  to?: number;
  q?: number;
  peak: number;
  attack?: number;
  decay: number;
}

function noise(ctx: Ctx, dest: AudioNode, t: number, s: NoiseSpec): void {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = s.type;
  f.Q.value = s.q ?? 0.8;
  f.frequency.setValueAtTime(s.freq, t);
  if (s.to !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(20, s.to), t + (s.attack ?? 0.01) + s.decay);
  const g = env(ctx, dest, t, s.peak, s.attack ?? 0.01, s.decay);
  src.connect(f).connect(g);
  src.start(t, Math.random() * 1.5);
  src.stop(t + (s.attack ?? 0.01) + s.decay + 0.05);
}

const curveCache = new WeakMap<Ctx, WaveShaperNode['curve']>();

/** A gentle tanh saturator, so low thumps grow harmonics that laptop speakers can play. */
export function saturator(ctx: Ctx, dest: AudioNode, drive = 2.5): WaveShaperNode {
  const ws = ctx.createWaveShaper();
  let curve = curveCache.get(ctx);
  if (!curve) {
    const c = new Float32Array(1024);
    for (let i = 0; i < c.length; i++) {
      const x = (i / (c.length - 1)) * 2 - 1;
      c[i] = Math.tanh(x * drive) / Math.tanh(drive);
    }
    curve = c;
    curveCache.set(ctx, curve);
  }
  ws.curve = curve;
  ws.oversample = '2x';
  ws.connect(dest);
  return ws;
}

/** Midi note number to frequency. */
export const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

export const voices = {
  /** The canister leaves the hand: a whip of air in the midrange over a short cloth-snap thump. */
  throw(ctx: Ctx, dest: AudioNode, t: number): void {
    noise(ctx,dest,t,{type:'bandpass',freq:2600,to:720,q:0.85,peak:0.48,attack:0.003,decay:0.082});
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 2.2;
    f.frequency.setValueAtTime(350, t);
    f.frequency.exponentialRampToValueAtTime(1900, t + 0.065);
    f.frequency.exponentialRampToValueAtTime(450, t + 0.22);
    src.connect(f).connect(env(ctx, dest, t, 0.95, 0.047, 0.155));
    src.start(t, 0.3);
    src.stop(t + 0.26);
    tone(ctx, dest, t, { freq: 170, to: 65, glide: 0.055, peak: 0.22, decay: 0.07 });
  },

  /** Glancing hits tick. A square hit adds a much deeper knock under the ring. */
  bounce(ctx: Ctx, dest: AudioNode, t: number, index: number, strength = 1): void {
    const fundamental = hz(BANK_NOTES[index]);
    tone(ctx,dest,t,{freq:310,to:111,glide:0.04,peak:0.28*strength**2,attack:0.002,decay:0.10});
    for (const [ratio, gain, decay] of [[1,0.21,0.29],[2.04,0.076,0.18],[3.32,0.033,0.10]]) {
      tone(ctx,dest,t,{freq:fundamental*ratio,peak:gain*(0.52+0.48*strength),attack:0.002,decay});
    }
    noise(ctx,dest,t,{type:'bandpass',freq:2130,q:1.1,peak:0.24*strength,attack:0.001,decay:0.04});
  },

  /** Smoke vents: a sub thump and a small pop, then turbulent gas that swells and rolls for two seconds. */
  bloom(ctx: Ctx, dest: AudioNode, t: number): void {
    // A short intake, then an airy octave as the pressure wave opens.
    tone(ctx,dest,t,{freq:570,to:195,glide:0.047,peak:0.066,attack:0.002,decay:0.052});
    tone(ctx,dest,t+0.055,{freq:330,to:660,glide:0.19,peak:0.045,attack:0.047,decay:0.39});
    tone(ctx, saturator(ctx, dest, 3), t, { freq: 90, to: 38, glide: 0.12, peak: 0.55, attack: 0.004, decay: 0.3 });
    noise(ctx, dest, t, { type: 'bandpass', freq: 1200, q: 1.2, peak: 0.12, attack: 0.002, decay: 0.035 });
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    src.loop = true;
    const lp1 = ctx.createBiquadFilter();
    lp1.type = 'lowpass';
    lp1.Q.value = 1.2;
    lp1.frequency.setValueAtTime(2000, t + 0.03);
    lp1.frequency.exponentialRampToValueAtTime(320, t + 2.1);
    const lp2 = ctx.createBiquadFilter();
    lp2.type = 'lowpass';
    lp2.frequency.value = 2400;
    // Turbulence: wobble the cutoff so the hiss rolls instead of sitting still.
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.5;
    const depth = ctx.createGain();
    depth.gain.value = 100;
    lfo.connect(depth).connect(lp1.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.3, t + 0.17);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 180;
    src.connect(lp1).connect(lp2).connect(hp).connect(g).connect(dest);
    src.start(t + 0.03, 0.7);
    lfo.start(t + 0.03);
    src.stop(t + 2.3);
    lfo.stop(t + 2.3);
  },

  /** The scanner gates shut in a series of short downward chirps. */
  block(ctx: Ctx, dest: AudioNode, t: number, step: number): void {
    tone(ctx,dest,t,{type:'triangle',freq:1410-step*70,to:260,glide:0.034,peak:0.115,attack:0.002,decay:0.086});
    noise(ctx,dest,t+0.015,{type:'bandpass',freq:1930,q:2,peak:0.13,attack:0.001,decay:0.03});
  },

  /** Two soft spring-loaded footfalls leading into the run. */
  go(ctx: Ctx, dest: AudioNode, t: number): void {
    for (const i of [0,1]) {
      const at = t+i*0.16;
      tone(ctx,dest,at,{freq:240+i*60,to:90,glide:0.07,peak:0.19,decay:0.23});
      noise(ctx,dest,at,{type:'bandpass',freq:640,to:1260,peak:0.14,attack:0.006,decay:0.125});
    }
  },

  /** Round result: from an alarm (0) through a shaky close call (1) to a bright perfect swell (3). */
  result(ctx: Ctx, dest: AudioNode, t: number, grade: number): void {
    if (grade === 0) {
      for (const d of [-14, 0, 13]) tone(ctx, dest, t, { type: 'sawtooth', freq: hz(45), peak: 0.09, decay: 0.55, detune: d });
      tone(ctx, dest, t, { type: 'square', freq: hz(76), peak: 0.06, decay: 0.09 });
      tone(ctx, dest, t + 0.14, { type: 'square', freq: hz(76), peak: 0.06, decay: 0.09 });
      return;
    }
    if (grade === 1) {
      // A wobbly falling third: "survived, but only just".
      for (const [n, dt] of [
        [76, 0],
        [72, 0.13],
      ] as const) {
        const o = ctx.createOscillator();
        o.type = 'triangle';
        o.frequency.value = hz(n);
        const vib = ctx.createOscillator();
        const vg = ctx.createGain();
        vib.frequency.value = 6;
        vg.gain.value = 8;
        vib.connect(vg).connect(o.frequency);
        o.connect(env(ctx, dest, t + dt, 0.14, 0.005, 0.35));
        o.start(t + dt);
        vib.start(t + dt);
        o.stop(t + dt + 0.4);
        vib.stop(t + dt + 0.4);
      }
      return;
    }
    const chord = grade === 2 ? [57, 64] : [45, 64, 69, 72];
    chord.forEach((n,i) => tone(ctx,dest,t+i*0.032,{type:'triangle',freq:hz(n),peak:0.115,attack:0.009,decay:0.68}));
  },

  safe(ctx: Ctx, dest: AudioNode, t: number, index: number): void {
    const note = RESCUE[index];
    const last = index === RESCUE.length - 1;
    tone(ctx,dest,t,{type:'triangle',freq:hz(note),peak:0.215,decay:last?0.66:0.31});
    tone(ctx,dest,t,{freq:hz(note+12),peak:0.056,attack:0.003,decay:0.16});
    if (last) {
      for (const n of [57,64,72,76]) tone(ctx,dest,t,{freq:hz(n),peak:0.094,attack:0.016,decay:0.85});
      noise(ctx,dest,t,{type:'bandpass',freq:1100,to:4100,q:1,peak:0.088,attack:0.09,decay:0.48});
    }
  },

  /** A runner is spotted: a short, cutting sting. */
  spotted(ctx: Ctx, dest: AudioNode, t: number, index = 0): void {
    tone(ctx, dest, t, { type: 'triangle', freq: hz(84 - index), to: hz(67 - index), peak: 0.17, decay: 0.15 });
    noise(ctx, dest, t, { type: 'bandpass', freq: 1700, peak: 0.25, attack: 0.001, decay: 0.064 });
  },

  /** An answering flourish after the fifth bell on a perfect multi-bank. */
  encore(ctx: Ctx, dest: AudioNode, t: number): void {
    [76, 79, 81, 88].forEach((note, i) => {
      tone(ctx, dest, t + 0.08 + i * 0.074, { freq: hz(note), peak: 0.083, decay: 0.28 });
    });
  },

  /** Only a confirmed new daily leader gets the two-part fanfare. */
  record(ctx: Ctx, dest: AudioNode, t: number): void {
    for (const [i,n] of RESCUE.entries()) {
      const at = t + [0,0.116,0.232,0.348,0.58][i];
      tone(ctx,dest,at,{type:'triangle',freq:hz(n),peak:0.23,decay:0.49});
      tone(ctx,dest,at,{freq:hz(n-12),peak:0.14,decay:0.48});
    }
    for (const [i,n] of [45,64,69,73,76,81,88].entries()) {
      tone(ctx,dest,t+0.88+i*0.043,{freq:hz(n),peak:0.15,attack:0.012,decay:1.4});
    }
    noise(ctx,dest,t+0.48,{type:'bandpass',freq:560,to:3400,peak:0.16,attack:0.4,decay:1.15});
  },

  /** Last-seconds clock tick. */
  tick(ctx: Ctx, dest: AudioNode, t: number): void {
    tone(ctx, dest, t, { freq: 1900, to: 1300, peak: 0.12, attack: 0.001, decay: 0.05 });
    noise(ctx, dest, t, { type: 'bandpass', freq: 2500, q: 3, peak: 0.08, attack: 0.001, decay: 0.02 });
  },

  /** Menu feedback. */
  ui(ctx: Ctx, dest: AudioNode, t: number): void {
    tone(ctx, dest, t, { type: 'triangle', freq: hz(79), to: hz(84), glide: 0.05, peak: 0.1, decay: 0.09 });
  },

  /** Run starts: a riser into a sub drop, an open A minor 9 chord and a crash. */
  start(ctx: Ctx, dest: AudioNode, t: number): void {
    noise(ctx, dest, t, { type: 'bandpass', freq: 300, to: 4000, q: 0.8, peak: 0.2, attack: 0.35, decay: 0.05 });
    const h = t + 0.38;
    tone(ctx, saturator(ctx, dest, 3), h, { freq: 140, to: 38, glide: 0.25, peak: 0.55, decay: 0.35 });
    for (const n of [57, 64, 71, 72]) {
      tone(ctx, dest, h, { type: 'sawtooth', freq: hz(n), peak: 0.045, attack: 0.01, decay: 0.6, detune: -6 });
      tone(ctx, dest, h, { type: 'sawtooth', freq: hz(n), peak: 0.045, attack: 0.01, decay: 0.6, detune: 6 });
    }
    noise(ctx, dest, h, { type: 'highpass', freq: 5000, peak: 0.22, attack: 0.002, decay: 0.9 });
  },
};


/** A pair of geared tones with a latch at each reversal. */
export function chargeVoice(ctx: Ctx, dest: AudioNode, t: number) {
  const out = ctx.createGain();
  out.gain.setValueAtTime(0.0001, t);
  out.gain.exponentialRampToValueAtTime(0.05, t + 0.08);
  out.connect(dest);
  const chop = ctx.createGain();
  chop.gain.value = 0.75;
  chop.connect(out);
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 4;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = 0.25;
  lfo.connect(lfoDepth).connect(chop.gain);
  lfo.start(t);
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.Q.value = 4.5;
  f.frequency.value = 160;
  f.connect(chop);
  const gears = [1, 2.013].map(ratio => {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = 156*ratio;
    o.connect(f);
    o.start(t);
    return { o, ratio };
  });
  let last = 1;
  return {
    set(level: number, at: number, direction: number) {
      const k = Math.max(0, Math.min(1, level));
      if (direction !== last) {
        tone(ctx,dest,at,{freq:last>0?810:335,to:last>0?335:810,glide:0.049,peak:0.12,decay:0.13});
        last = direction;
      }
      for (const {o,ratio} of gears) o.frequency.setTargetAtTime((156+301*k)*ratio,at,0.018);
      f.frequency.setTargetAtTime(670+k*1650,at,0.025);
      lfo.frequency.setTargetAtTime(5+k*18,at,0.025);
    },
    stop(at: number) {
      out.gain.cancelScheduledValues(at);
      out.gain.setTargetAtTime(0.0001, at, 0.03);
      lfo.stop(at + 0.2);
      for (const {o} of gears) o.stop(at + 0.2);
    },
  };
}
