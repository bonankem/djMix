/**
 * The one-shot sampler of the deck workstation: drum-machine and DJ-booth sounds modelled on real kit sounds (kick with a click and
 * a soft-clipped body, snare with noise + two tonal modes, layered claps, metallic hats, crash, a stacked-saw air horn, a sub boom).
 * No sci-fi beeps. The deck effects live in effects.ts; they process the song itself, not these one-shots.
 */
export const SAMPLE_KEYS = ['z', 'x', 'c', 'v', 'b', 'n', 'm', ','] as const;
export const SAMPLE_NAMES = ['KICK', 'SNARE', 'CLAP', 'HAT', 'OPEN HAT', 'CRASH', 'AIRHORN', 'BOOM'] as const;

let noise: AudioBuffer | null = null;
function noiseBuf(ctx: BaseAudioContext, sec: number): AudioBuffer {
  if (!noise || noise.sampleRate !== ctx.sampleRate) {
    noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 3), ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  void sec;
  return noise;
}
let clip: Float32Array<ArrayBuffer> | null = null;
function softClip(): Float32Array<ArrayBuffer> {
  if (clip) return clip;
  const n = 1024, a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.tanh((i / (n - 1) * 2 - 1) * 2.2) / Math.tanh(2.2);
  return (clip = a);
}
const METAL = [263, 400, 421, 474, 587, 845];

function hat(ctx: AudioContext, out: AudioNode, open: boolean, t: number) {
  const dur = open ? 0.38 : 0.07;
  const hp = ctx.createBiquadFilter(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
  hp.type = 'highpass'; hp.frequency.value = 7000; bp.type = 'bandpass'; bp.frequency.value = 10000; bp.Q.value = 0.6;
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.5, t + 0.002); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  for (const f of METAL) { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f * 1.06; o.connect(bp); o.start(t); o.stop(t + dur + 0.02); }
  const n = ctx.createBufferSource(), ng = ctx.createGain(); n.buffer = noiseBuf(ctx, 0.5); ng.gain.value = 0.35; n.connect(ng); ng.connect(bp); n.start(t); n.stop(t + dur + 0.02);
  bp.connect(hp); hp.connect(g); g.connect(out);
}

/** Fire one sampler hit into `out`, now or (with `at`, an audio-clock time) exactly then. */
export function playSample(ctx: AudioContext, out: AudioNode, index: number, at?: number): void {
  const t = Math.max(ctx.currentTime, at ?? 0);
  switch (index) {
    case 0: { // kick: pitch-dropping sine body, soft clip, short click
      const o = ctx.createOscillator(), g = ctx.createGain(), sh = ctx.createWaveShaper(), n = ctx.createBufferSource(), nf = ctx.createBiquadFilter(), ng = ctx.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(165, t); o.frequency.exponentialRampToValueAtTime(52, t + 0.07); o.frequency.exponentialRampToValueAtTime(40, t + 0.45);
      g.gain.setValueAtTime(1, t); g.gain.setTargetAtTime(0, t + 0.05, 0.11); sh.curve = softClip();
      o.connect(g); g.connect(sh); sh.connect(out); o.start(t); o.stop(t + 0.7);
      n.buffer = noiseBuf(ctx, 0.05); nf.type = 'lowpass'; nf.frequency.value = 3500; ng.gain.setValueAtTime(0.45, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
      n.connect(nf); nf.connect(ng); ng.connect(out); n.start(t); n.stop(t + 0.05);
      break;
    }
    case 1: { // snare: noise wires + two tonal modes
      const n = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), ng = ctx.createGain();
      n.buffer = noiseBuf(ctx, 0.4); hp.type = 'highpass'; hp.frequency.value = 1400; ng.gain.setValueAtTime(0.8, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      n.connect(hp); hp.connect(ng); ng.connect(out); n.start(t); n.stop(t + 0.3);
      for (const [f, d] of [[185, 0.1], [330, 0.06]] as const) {
        const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(f * 1.25, t); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
        g.gain.setValueAtTime(0.55, t); g.gain.exponentialRampToValueAtTime(0.001, t + d); o.connect(g); g.connect(out); o.start(t); o.stop(t + d + 0.02);
      }
      break;
    }
    case 2: { // clap: four tight noise bursts, then a decaying body
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = noiseBuf(ctx, 0.35); f.type = 'bandpass'; f.frequency.value = 1500; f.Q.value = 0.9; g.gain.setValueAtTime(0, t);
      for (const d of [0, 0.011, 0.023, 0.036]) { g.gain.setValueAtTime(0.85, t + d); g.gain.exponentialRampToValueAtTime(0.12, t + d + 0.0095); }
      g.gain.setValueAtTime(0.7, t + 0.036); g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      s.connect(f); f.connect(g); g.connect(out); s.start(t); s.stop(t + 0.35);
      break;
    }
    case 3: hat(ctx, out, false, t); break;
    case 4: hat(ctx, out, true, t); break;
    case 5: { // crash: bright noise + inharmonic metal, slow decay
      const hp = ctx.createBiquadFilter(), g = ctx.createGain(), n = ctx.createBufferSource();
      hp.type = 'highpass'; hp.frequency.value = 3500; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.55, t + 0.004); g.gain.setTargetAtTime(0, t + 0.05, 0.5);
      n.buffer = noiseBuf(ctx, 2.4); n.connect(hp);
      for (const f of METAL) { const o = ctx.createOscillator(), og = ctx.createGain(); o.type = 'square'; o.frequency.value = f * 1.4; og.gain.value = 0.05; o.connect(og); og.connect(hp); o.start(t); o.stop(t + 2.4); }
      hp.connect(g); g.connect(out); n.start(t); n.stop(t + 2.4);
      break;
    }
    case 6: { // air horn: stacked, detuned saws through a formant bump, three blasts
      const lp = ctx.createBiquadFilter(), pk = ctx.createBiquadFilter(), o2 = ctx.createGain();
      lp.type = 'lowpass'; lp.frequency.value = 3200; pk.type = 'peaking'; pk.frequency.value = 1100; pk.gain.value = 7; pk.Q.value = 0.8;
      lp.connect(pk); pk.connect(o2); o2.connect(out);
      for (const [d, len] of [[0, 0.26], [0.3, 0.26], [0.6, 0.85]] as const) {
        const g = ctx.createGain(), st = t + d;
        g.gain.setValueAtTime(0.0001, st); g.gain.linearRampToValueAtTime(0.42, st + 0.018); g.gain.setValueAtTime(0.42, st + len - 0.05); g.gain.exponentialRampToValueAtTime(0.0001, st + len); g.connect(lp);
        for (const [f, dt] of [[466, 0], [466, 7], [698, -5], [932, 4]] as const) {
          const s = ctx.createOscillator(), gg = ctx.createGain(); s.type = 'sawtooth'; s.frequency.setValueAtTime(f * 0.93, st); s.frequency.exponentialRampToValueAtTime(f, st + 0.05); s.detune.value = dt;
          gg.gain.value = f > 600 ? 0.35 : 1; s.connect(gg); gg.connect(g); s.start(st); s.stop(st + len + 0.02);
        }
        const nz = ctx.createBufferSource(), nb = ctx.createBiquadFilter(), ng = ctx.createGain();
        nz.buffer = noiseBuf(ctx, len + 0.1); nb.type = 'bandpass'; nb.frequency.value = 2200; ng.gain.value = 0.05; nz.connect(nb); nb.connect(ng); ng.connect(g); nz.start(st); nz.stop(st + len + 0.1);
      }
      break;
    }
    default: { // boom: sub drop + falling noise
      const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), o = ctx.createOscillator(), og = ctx.createGain();
      n.buffer = noiseBuf(ctx, 2); f.type = 'lowpass'; f.frequency.setValueAtTime(4000, t); f.frequency.exponentialRampToValueAtTime(70, t + 1.4);
      g.gain.setValueAtTime(0.8, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.5);
      o.frequency.setValueAtTime(75, t); o.frequency.exponentialRampToValueAtTime(30, t + 1); og.gain.setValueAtTime(1, t); og.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
      n.connect(f); f.connect(g); g.connect(out); o.connect(og); og.connect(out); n.start(t); n.stop(t + 2); o.start(t); o.stop(t + 1.4);
    }
  }
}

// ───────────── transition sounds (scheduled on the audio clock, so they land exactly on the bar line) ─────────────
/**
 * A riser: band-passed noise sweeping up three octaves over `secs`, with a rising tone underneath. It ends exactly at `t + secs`,
 * where the next song's drop lands.
 */
export function riser(ctx: AudioContext, out: AudioNode, t: number, secs: number, level = 0.5): void {
  const n = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), g = ctx.createGain(), o = ctx.createOscillator(), og = ctx.createGain();
  n.buffer = noiseBuf(ctx, secs); n.loop = true;
  bp.type = 'bandpass'; bp.Q.value = 1.1; bp.frequency.setValueAtTime(350, t); bp.frequency.exponentialRampToValueAtTime(9500, t + secs);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(level, t + secs * 0.96); g.gain.linearRampToValueAtTime(0.0001, t + secs + 0.03);
  o.type = 'sawtooth'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(880, t + secs);
  og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(level * 0.16, t + secs * 0.96); og.gain.linearRampToValueAtTime(0.0001, t + secs + 0.03);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(600, t); lp.frequency.exponentialRampToValueAtTime(6000, t + secs);
  n.connect(bp); bp.connect(g); g.connect(out); o.connect(lp); lp.connect(og); og.connect(out);
  n.start(t, Math.random() * 1.5); n.stop(t + secs + 0.06); o.start(t); o.stop(t + secs + 0.06);
  o.onended = () => { try { n.disconnect(); bp.disconnect(); g.disconnect(); o.disconnect(); lp.disconnect(); og.disconnect(); } catch { /* gone */ } };
}

/**
 * A short drum loop at `bpm` for `beats` beats, starting at `t`: kick on every beat, clap on 2 and 4, off-beat hats and, in the last
 * beat, a rising snare roll. It carries the groove across a cut when the two songs are too far apart in tempo to be matched.
 */
export function drumBridge(ctx: AudioContext, out: AudioNode, t: number, bpm: number, beats: number, level = 0.6): void {
  const bs = 60 / Math.max(40, Math.min(220, bpm));
  const bus = ctx.createGain(); bus.gain.value = level; bus.connect(out);
  const kick = (at: number) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), sh = ctx.createWaveShaper();
    o.type = 'sine'; o.frequency.setValueAtTime(160, at); o.frequency.exponentialRampToValueAtTime(50, at + 0.06); o.frequency.exponentialRampToValueAtTime(42, at + 0.35);
    g.gain.setValueAtTime(1, at); g.gain.setTargetAtTime(0, at + 0.04, 0.09); sh.curve = softClip();
    o.connect(g); g.connect(sh); sh.connect(bus); o.start(at); o.stop(at + 0.5);
  };
  const burst = (at: number, f: number, q: number, dur: number, vol: number, type: BiquadFilterType = 'bandpass') => {
    const s = ctx.createBufferSource(), fl = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf(ctx, dur); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur);
    s.connect(fl); fl.connect(g); g.connect(bus); s.start(at, Math.random() * 1.5); s.stop(at + dur + 0.02);
  };
  for (let i = 0; i < beats; i++) {
    const at = t + i * bs, last = i === beats - 1;
    if (!last) kick(at);
    if (i % 2 === 1 && !last) burst(at, 1500, 0.9, 0.18, 0.7);                   // clap on 2 and 4
    burst(at + bs * 0.5, 7500, 0.5, 0.05, 0.35, 'highpass');                      // off-beat hat
    if (last) for (let k = 0; k < 4; k++) burst(at + (k * bs) / 4, 1900, 0.8, 0.09, 0.35 + 0.18 * k); // snare roll into the next song
  }
  setTimeout(() => { try { bus.disconnect(); } catch { /* gone */ } }, (t - ctx.currentTime + beats * bs + 1) * 1000);
}
