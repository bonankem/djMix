import type { Voice } from './drumLogic';

/**
 * Every built-in sound here is synthesised in real time (oscillators + filtered noise). Nothing is a sampled
 * recording, so the cheer / air horn / siren are recognisable imitations, not real recordings. Users can replace any
 * of them with their own samples.
 */
const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();
export function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}
function noise(ctx: AudioContext, when: number, dur: number): AudioBufferSourceNode {
  const s = ctx.createBufferSource(); s.buffer = noiseBuffer(ctx); s.loop = true;
  s.start(when, Math.random() * 1.5); s.stop(when + dur + 0.05);
  return s;
}
function env(ctx: AudioContext, dest: AudioNode, when: number, peak: number, attack: number, decay: number): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.linearRampToValueAtTime(peak, when + Math.max(0.001, attack));
  g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
  g.connect(dest);
  return g;
}
function osc(ctx: AudioContext, type: OscillatorType, f: number, when: number, dur: number): OscillatorNode {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, when); o.start(when); o.stop(when + dur + 0.05);
  return o;
}
function filt(ctx: AudioContext, type: BiquadFilterType, f: number, q = 0.7): BiquadFilterNode {
  const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b;
}

export function playBuffer(ctx: AudioContext, dest: AudioNode, buf: AudioBuffer, when: number, gain: number, rate = 1, maxSec?: number) {
  const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
  const g = ctx.createGain(); g.gain.value = gain;
  s.connect(g).connect(dest);
  s.start(when, 0, maxSec);
  return { src: s, gain: g };
}

export function playDrum(ctx: AudioContext, dest: AudioNode, v: Voice, when: number, vel = 1): void {
  const t = Math.max(when, ctx.currentTime);
  switch (v) {
    case 'kick': {
      const g = env(ctx, dest, t, 1.0 * vel, 0.002, 0.42);
      const o = osc(ctx, 'sine', 160, t, 0.5);
      o.frequency.exponentialRampToValueAtTime(46, t + 0.11);
      o.connect(g);
      const c = env(ctx, dest, t, 0.35 * vel, 0.001, 0.02); // click
      noise(ctx, t, 0.03).connect(filt(ctx, 'highpass', 2500)).connect(c);
      break;
    }
    case 'snare': {
      const g = env(ctx, dest, t, 0.7 * vel, 0.001, 0.2);
      noise(ctx, t, 0.25).connect(filt(ctx, 'highpass', 1700)).connect(g);
      const o = osc(ctx, 'triangle', 200, t, 0.15); o.frequency.exponentialRampToValueAtTime(120, t + 0.1);
      o.connect(env(ctx, dest, t, 0.5 * vel, 0.001, 0.12));
      break;
    }
    case 'clap': {
      for (const [dt, d] of [[0, 0.02], [0.011, 0.02], [0.022, 0.02], [0.034, 0.17]] as [number, number][]) {
        noise(ctx, t + dt, d + 0.05).connect(filt(ctx, 'bandpass', 1300, 1.2)).connect(env(ctx, dest, t + dt, 0.75 * vel, 0.001, d));
      }
      break;
    }
    case 'chat': noise(ctx, t, 0.07).connect(filt(ctx, 'highpass', 7200)).connect(env(ctx, dest, t, 0.4 * vel, 0.001, 0.045)); break;
    case 'ohat': noise(ctx, t, 0.4).connect(filt(ctx, 'highpass', 6500)).connect(env(ctx, dest, t, 0.38 * vel, 0.001, 0.28)); break;
    case 'shaker': noise(ctx, t, 0.12).connect(filt(ctx, 'bandpass', 6200, 1.4)).connect(env(ctx, dest, t, 0.32 * vel, 0.018, 0.06)); break;
    case 'tomLo': case 'tomHi': {
      const f = v === 'tomLo' ? 105 : 175;
      const o = osc(ctx, 'sine', f * 1.6, t, 0.4); o.frequency.exponentialRampToValueAtTime(f, t + 0.08);
      o.connect(env(ctx, dest, t, 0.8 * vel, 0.002, 0.32));
      break;
    }
    case 'crash': {
      noise(ctx, t, 1.5).connect(filt(ctx, 'highpass', 4200)).connect(env(ctx, dest, t, 0.35 * vel, 0.002, 1.2));
      noise(ctx, t, 0.6).connect(filt(ctx, 'bandpass', 9000, 2)).connect(env(ctx, dest, t, 0.2 * vel, 0.002, 0.5));
      break;
    }
    case 'perc': {
      for (const f of [540, 800]) osc(ctx, 'square', f, t, 0.25).connect(filt(ctx, 'bandpass', 700, 2)).connect(env(ctx, dest, t, 0.22 * vel, 0.001, 0.18));
      break;
    }
  }
}

export type PadSound = 'airhorn' | 'siren' | 'cheer' | 'scratch' | 'impact' | 'riser' | 'downlifter' | 'fill';
export const PAD_SOUNDS: { id: PadSound; label: string }[] = [
  { id: 'airhorn', label: 'Air horn' }, { id: 'siren', label: 'Siren' }, { id: 'cheer', label: 'Crowd cheer' }, { id: 'scratch', label: 'Scratch' },
  { id: 'impact', label: 'Impact' }, { id: 'riser', label: 'Riser' }, { id: 'downlifter', label: 'Downlifter' }, { id: 'fill', label: 'Drum fill' },
];

/** `beat` = seconds per beat (for the drum fill and riser length); falls back to 120 BPM. */
export function playPadSound(ctx: AudioContext, dest: AudioNode, s: PadSound, when: number, beat = 0.5): void {
  const t = Math.max(when, ctx.currentTime);
  switch (s) {
    case 'airhorn': {
      for (let i = 0; i < 3; i++) {
        const st = t + i * 0.34, len = i === 2 ? 0.9 : 0.26;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, st); g.gain.linearRampToValueAtTime(0.5, st + 0.015); g.gain.setValueAtTime(0.5, st + len - 0.04); g.gain.exponentialRampToValueAtTime(0.0001, st + len);
        const bp = filt(ctx, 'bandpass', 1500, 0.8); bp.connect(g).connect(dest);
        for (const f of [415, 523, 622]) { const o = osc(ctx, 'sawtooth', f * (i === 2 ? 1.0 : 1.0), st, len); o.connect(bp); }
      }
      break;
    }
    case 'siren': {
      const o = osc(ctx, 'sawtooth', 800, t, 3);
      const lfo = osc(ctx, 'sine', 1.3, t, 3); const depth = ctx.createGain(); depth.gain.value = 320;
      lfo.connect(depth).connect(o.frequency);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.28, t + 0.1); g.gain.setValueAtTime(0.28, t + 2.5); g.gain.exponentialRampToValueAtTime(0.0001, t + 3);
      o.connect(filt(ctx, 'lowpass', 2600)).connect(g).connect(dest);
      break;
    }
    case 'cheer': {
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.5, t + 0.5); g.gain.setValueAtTime(0.5, t + 1.7); g.gain.exponentialRampToValueAtTime(0.0001, t + 3);
      const flutter = ctx.createGain(); flutter.gain.value = 1;
      for (let i = 0; i < 24; i++) flutter.gain.setValueAtTime(0.55 + Math.random() * 0.45, t + i * 0.12);
      noise(ctx, t, 3.1).connect(filt(ctx, 'bandpass', 1500 + Math.random() * 500, 0.6)).connect(flutter).connect(g).connect(dest);
      noise(ctx, t, 3.1).connect(filt(ctx, 'highpass', 4000)).connect(env(ctx, dest, t, 0.12, 0.6, 2.2));
      break;
    }
    case 'scratch': {
      const o = osc(ctx, 'sawtooth', 220, t, 0.7);
      const hits: [number, number][] = [[0, 900], [0.14, 160], [0.27, 1100], [0.38, 140], [0.52, 700]];
      for (const [dt, f] of hits) o.frequency.exponentialRampToValueAtTime(f, t + dt + 0.1);
      const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.5, t + 0.02); g.gain.setValueAtTime(0.5, t + 0.55); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.72);
      o.connect(filt(ctx, 'bandpass', 1400, 1.5)).connect(g).connect(dest);
      noise(ctx, t, 0.7).connect(filt(ctx, 'bandpass', 2500, 1)).connect(env(ctx, dest, t, 0.12, 0.01, 0.6));
      break;
    }
    case 'impact': {
      const o = osc(ctx, 'sine', 90, t, 1.8); o.frequency.exponentialRampToValueAtTime(28, t + 1.2);
      o.connect(env(ctx, dest, t, 1.0, 0.003, 1.6));
      const lp = filt(ctx, 'lowpass', 6000); lp.frequency.exponentialRampToValueAtTime(200, t + 1.2);
      noise(ctx, t, 1.4).connect(lp).connect(env(ctx, dest, t, 0.5, 0.002, 1.2));
      break;
    }
    case 'riser': case 'downlifter': {
      const len = Math.max(2, Math.min(8, beat * 8)); // two bars
      const up = s === 'riser';
      const bp = filt(ctx, 'bandpass', up ? 300 : 7000, 1.5);
      bp.frequency.exponentialRampToValueAtTime(up ? 7000 : 250, t + len);
      const g = ctx.createGain();
      if (up) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.55, t + len); g.gain.linearRampToValueAtTime(0.0001, t + len + 0.05); }
      else { g.gain.setValueAtTime(0.55, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len); }
      noise(ctx, t, len + 0.1).connect(bp).connect(g).connect(dest);
      const o = osc(ctx, 'sawtooth', up ? 110 : 880, t, len);
      o.frequency.exponentialRampToValueAtTime(up ? 880 : 110, t + len);
      const og = ctx.createGain(); og.gain.value = 0.06; o.connect(filt(ctx, 'lowpass', 2000)).connect(og).connect(g);
      break;
    }
    case 'fill': {
      // eight 16ths of toms and snares accelerating into a cymbal, one bar-half long
      const step = beat / 4;
      const seq: Voice[] = ['snare', 'snare', 'tomHi', 'tomHi', 'tomLo', 'snare', 'tomLo', 'tomLo'];
      seq.forEach((v, i) => playDrum(ctx, dest, v, t + i * step * (i > 4 ? 0.9 : 1), 0.7 + i * 0.04));
      playDrum(ctx, dest, 'crash', t + 8 * step, 0.9);
      playDrum(ctx, dest, 'kick', t + 8 * step, 1);
      break;
    }
  }
}
