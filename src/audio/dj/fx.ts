/**
 * Shared effects unit (echo / reverb / flanger on a send bus) and the one-shot sampler of the deck workstation.
 * Ported from the old deck console; everything is synthesised with Web Audio, nothing is a placeholder.
 */
export type FxType = 'echo' | 'reverb' | 'flanger';
export interface FxState { type: FxType; on: boolean; assign: { A: boolean; B: boolean }; param: number; wet: number; feedback: number }

export const DEFAULT_FX: FxState = { type: 'echo', on: false, assign: { A: true, B: true }, param: 0.5, wet: 0.5, feedback: 0.5 };

export class FxUnit {
  state: FxState = { ...DEFAULT_FX, assign: { ...DEFAULT_FX.assign } };
  readonly input: GainNode;
  private ctx: AudioContext;
  private wetG: GainNode;
  private eIn: GainNode; private dly: DelayNode; private fb: GainNode;
  private rIn: GainNode; private rTone: BiquadFilterNode;
  private fIn: GainNode; private fd: DelayNode; private ffb: GainNode; private lfo: OscillatorNode;
  /** deck send gains, set by the engine so a deck can be switched in and out of the effect */
  sends: Partial<Record<'A' | 'B', GainNode>> = {};

  constructor(ctx: AudioContext, out: AudioNode) {
    this.ctx = ctx;
    const mk = () => ctx.createGain();
    this.input = mk(); this.wetG = mk(); this.wetG.gain.value = this.state.wet; this.wetG.connect(out);
    // echo
    this.eIn = mk(); this.dly = ctx.createDelay(2); this.fb = mk(); this.fb.gain.value = this.state.feedback;
    const eOut = mk(), tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 5000;
    this.input.connect(this.eIn); this.eIn.connect(this.dly); this.dly.connect(tone); tone.connect(this.fb); this.fb.connect(this.dly); tone.connect(eOut); eOut.connect(this.wetG);
    // reverb (decaying noise impulse)
    this.rIn = mk(); const conv = ctx.createConvolver(); const sr = ctx.sampleRate, len = Math.floor(sr * 2.6), ir = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
    conv.buffer = ir; this.rTone = ctx.createBiquadFilter(); this.rTone.type = 'lowpass'; this.rTone.frequency.value = 6000;
    const rOut = mk();
    this.input.connect(this.rIn); this.rIn.connect(conv); conv.connect(this.rTone); this.rTone.connect(rOut); rOut.connect(this.wetG);
    // flanger
    this.fIn = mk(); this.fd = ctx.createDelay(0.05); this.fd.delayTime.value = 0.004; this.ffb = mk(); this.ffb.gain.value = 0.6;
    const fOut = mk(); this.lfo = ctx.createOscillator(); this.lfo.frequency.value = 0.5; const lg = mk(); lg.gain.value = 0.0025;
    this.lfo.connect(lg); lg.connect(this.fd.delayTime); this.lfo.start();
    this.input.connect(this.fIn); this.fIn.connect(this.fd); this.fIn.connect(fOut); this.fd.connect(this.ffb); this.ffb.connect(this.fd); this.fd.connect(fOut); fOut.connect(this.wetG);
    this.apply();
  }

  set(p: Partial<Omit<FxState, 'assign'>> & { assign?: Partial<FxState['assign']> }) {
    const s = this.state;
    if (p.type) s.type = p.type;
    if (p.on !== undefined) s.on = p.on;
    if (p.param !== undefined) s.param = p.param;
    if (p.wet !== undefined) s.wet = p.wet;
    if (p.feedback !== undefined) s.feedback = p.feedback;
    if (p.assign) s.assign = { ...s.assign, ...p.assign };
    this.apply();
  }

  private apply() {
    const s = this.state, t = this.ctx.currentTime, p = s.param;
    this.eIn.gain.value = s.type === 'echo' ? 1 : 0;
    this.rIn.gain.value = s.type === 'reverb' ? 1 : 0;
    this.fIn.gain.value = s.type === 'flanger' ? 0.7 : 0;
    this.dly.delayTime.setTargetAtTime(0.06 + p * 0.8, t, 0.02);
    this.rTone.frequency.setTargetAtTime(800 + p * p * 11000, t, 0.02);
    this.lfo.frequency.setTargetAtTime(0.1 + p * 4, t, 0.02);
    this.wetG.gain.setTargetAtTime(s.wet, t, 0.01);
    this.fb.gain.value = s.feedback;
    this.ffb.gain.value = Math.min(0.85, s.feedback);
    for (const id of ['A', 'B'] as const) this.sends[id]?.gain.setTargetAtTime(s.on && s.assign[id] ? 1 : 0, t, 0.02);
  }
}

// ───────────── sampler ─────────────
export const SAMPLE_KEYS = ['z', 'x', 'c', 'v', 'b', 'n', 'm', ','] as const;
export const SAMPLE_NAMES = ['AIRHORN', 'SIREN', 'ZAP', 'CLAP', 'KICK', 'SNARE', 'RISER', 'IMPACT'] as const;

function noiseBuf(ctx: AudioContext, sec: number): AudioBuffer {
  const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * sec), ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

/** Fire one synthesised one-shot into `out`. */
export function playSample(ctx: AudioContext, out: AudioNode, index: number): void {
  const t = ctx.currentTime;
  const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  switch (index) {
    case 0: { // airhorn
      const e = g(); e.connect(out); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(0.5, t + 0.02); e.gain.setValueAtTime(0.5, t + 0.55); e.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      for (const f of [440, 554, 660]) { const s = ctx.createOscillator(); s.type = 'sawtooth'; s.frequency.setValueAtTime(f * 0.96, t); s.frequency.linearRampToValueAtTime(f, t + 0.06); s.connect(e); s.start(t); s.stop(t + 0.95); }
      break;
    }
    case 1: { // siren
      const s = ctx.createOscillator(), e = g(0.18); s.type = 'square';
      for (let i = 0; i < 4; i++) { s.frequency.linearRampToValueAtTime(900, t + i * 0.5 + 0.25); s.frequency.linearRampToValueAtTime(500, t + i * 0.5 + 0.5); }
      e.gain.setValueAtTime(0.18, t); e.gain.linearRampToValueAtTime(0, t + 2); s.connect(e); e.connect(out); s.start(t); s.stop(t + 2);
      break;
    }
    case 2: { // zap
      const s = ctx.createOscillator(), e = g(); s.type = 'sawtooth'; s.frequency.setValueAtTime(3500, t); s.frequency.exponentialRampToValueAtTime(90, t + 0.3);
      e.gain.setValueAtTime(0.3, t); e.gain.exponentialRampToValueAtTime(0.001, t + 0.32); s.connect(e); e.connect(out); s.start(t); s.stop(t + 0.35);
      break;
    }
    case 3: { // clap
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = g(0); s.buffer = noiseBuf(ctx, 0.3); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
      for (const d of [0, 0.012, 0.024]) { e.gain.setValueAtTime(0.9, t + d); e.gain.exponentialRampToValueAtTime(0.1, t + d + 0.011); }
      e.gain.setValueAtTime(0.8, t + 0.036); e.gain.exponentialRampToValueAtTime(0.001, t + 0.25); s.connect(f); f.connect(e); e.connect(out); s.start(t);
      break;
    }
    case 4: { // kick
      const s = ctx.createOscillator(), e = g(); s.frequency.setValueAtTime(170, t); s.frequency.exponentialRampToValueAtTime(40, t + 0.12);
      e.gain.setValueAtTime(1, t); e.gain.exponentialRampToValueAtTime(0.001, t + 0.4); s.connect(e); e.connect(out); s.start(t); s.stop(t + 0.42);
      break;
    }
    case 5: { // snare
      const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = g(), o = ctx.createOscillator(), oe = g();
      n.buffer = noiseBuf(ctx, 0.3); f.type = 'highpass'; f.frequency.value = 1500; e.gain.setValueAtTime(0.7, t); e.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      o.frequency.value = 190; oe.gain.setValueAtTime(0.5, t); oe.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
      n.connect(f); f.connect(e); e.connect(out); o.connect(oe); oe.connect(out); n.start(t); o.start(t); o.stop(t + 0.15);
      break;
    }
    case 6: { // riser
      const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = g(); n.buffer = noiseBuf(ctx, 3); f.type = 'bandpass'; f.Q.value = 4;
      f.frequency.setValueAtTime(200, t); f.frequency.exponentialRampToValueAtTime(9000, t + 2.5);
      e.gain.setValueAtTime(0.02, t); e.gain.exponentialRampToValueAtTime(0.8, t + 2.5); e.gain.linearRampToValueAtTime(0, t + 2.7);
      n.connect(f); f.connect(e); e.connect(out); n.start(t); n.stop(t + 2.8);
      break;
    }
    default: { // impact
      const n = ctx.createBufferSource(), f = ctx.createBiquadFilter(), e = g(), o = ctx.createOscillator(), oe = g();
      n.buffer = noiseBuf(ctx, 2); f.type = 'lowpass'; f.frequency.setValueAtTime(5000, t); f.frequency.exponentialRampToValueAtTime(80, t + 1.5);
      e.gain.setValueAtTime(0.9, t); e.gain.exponentialRampToValueAtTime(0.001, t + 1.6);
      o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(30, t + 1); oe.gain.setValueAtTime(1, t); oe.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
      n.connect(f); f.connect(e); e.connect(out); o.connect(oe); oe.connect(out); n.start(t); o.start(t); o.stop(t + 1.3);
    }
  }
}
