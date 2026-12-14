import { playPadSound } from './synth';
import type { RecipeId } from './personality';

/**
 * Effects engine. One insert on the deck mix (before the master limiter):
 *
 *   in → low-pass → high-pass → gate ─┬→ dry ───────────────────────┐
 *                                     ├→ echo send → delay loop ────┤
 *                                     ├→ ping-pong send ────────────┤→ duck → out
 *                                     ├→ reverb send → convolver ───┤
 *                                     ├→ flanger / phaser sends ────┤
 *                                     └→ beat-repeat loop ──────────┘
 *
 * Effects act on the whole deck mix (both decks), not on one deck. Delay times follow the playing track's tempo.
 */
export type SendFx = 'echo' | 'delay' | 'reverb' | 'flanger' | 'phaser';
export const SEND_LABEL: Record<SendFx, string> = { echo: 'Echo', delay: 'Ping-pong delay', reverb: 'Reverb', flanger: 'Flanger', phaser: 'Phaser' };
const MAX_SEND = { echo: 0.85, delay: 0.8, reverb: 0.9, flanger: 0.7, phaser: 0.8 };

export class FxEngine {
  readonly input: GainNode;
  readonly output: GainNode;
  private lp: BiquadFilterNode;
  private hp: BiquadFilterNode;
  private gate: GainNode;
  private dry: GainNode;
  private sends: Record<SendFx, GainNode>;
  private echoDelay: DelayNode;
  private echoFb: GainNode;
  private pingL: DelayNode;
  private pingR: DelayNode;
  private repIn: GainNode; private repDelay: DelayNode; private repFb: GainNode; private repOut: GainNode;
  private stutterOsc: OscillatorNode | null = null;
  private beat = 0.5;
  private levels: Record<SendFx, number> = { echo: 0, delay: 0, reverb: 0, flanger: 0, phaser: 0 };
  private filterV = 0;
  private repeating = false;
  private timers = new Set<number>();
  readonly nodes: AudioNode[] = [];

  constructor(readonly ctx: AudioContext) {
    const g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; this.nodes.push(n); return n; };
    this.input = g(); this.output = g();
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 20000; this.lp.Q.value = 0.9;
    this.hp = ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 10; this.hp.Q.value = 0.9;
    this.gate = g(); this.dry = g();
    this.input.connect(this.lp).connect(this.hp).connect(this.gate);
    this.gate.connect(this.dry).connect(this.output);
    const send = (): GainNode => { const s = g(0); this.gate.connect(s); return s; };
    this.sends = { echo: send(), delay: send(), reverb: send(), flanger: send(), phaser: send() };

    // echo: feedback delay with a darkening filter in the loop
    this.echoDelay = ctx.createDelay(2); this.echoDelay.delayTime.value = this.beat * 0.75;
    this.echoFb = g(0.5);
    const echoLp = ctx.createBiquadFilter(); echoLp.type = 'lowpass'; echoLp.frequency.value = 3800;
    this.sends.echo.connect(this.echoDelay); this.echoDelay.connect(echoLp).connect(this.echoFb).connect(this.echoDelay);
    echoLp.connect(this.output);

    // ping-pong delay
    this.pingL = ctx.createDelay(2); this.pingR = ctx.createDelay(2);
    const pfb = g(0.45); const merger = ctx.createChannelMerger(2);
    this.sends.delay.connect(this.pingL);
    this.pingL.connect(this.pingR).connect(pfb).connect(this.pingL);
    this.pingL.connect(merger, 0, 0); this.pingR.connect(merger, 0, 1);
    merger.connect(this.output);

    // reverb: generated decaying noise impulse (no sample files)
    const conv = ctx.createConvolver(); conv.buffer = this.impulse(2.4, 2.6);
    this.sends.reverb.connect(conv); conv.connect(this.output);

    // flanger: short modulated delay with feedback
    const fl = ctx.createDelay(0.05); fl.delayTime.value = 0.003;
    const flFb = g(0.5); const flLfo = ctx.createOscillator(); flLfo.frequency.value = 0.25; const flDepth = g(0.0018);
    flLfo.connect(flDepth).connect(fl.delayTime); flLfo.start();
    this.sends.flanger.connect(fl); fl.connect(flFb).connect(fl); fl.connect(this.output);

    // phaser: four all-pass stages swept by an LFO
    const stages = [0, 1, 2, 3].map(() => { const a = ctx.createBiquadFilter(); a.type = 'allpass'; a.frequency.value = 700; a.Q.value = 0.8; return a; });
    const phLfo = ctx.createOscillator(); phLfo.frequency.value = 0.35; const phDepth = g(500); phLfo.connect(phDepth);
    stages.forEach((a) => phDepth.connect(a.frequency)); phLfo.start();
    this.sends.phaser.connect(stages[0]); stages.reduce((p, n) => { p.connect(n); return n; });
    stages[3].connect(this.output);

    // beat repeat: a loop the length of the repeat slice. Fill with input, then close the input and loop it.
    this.repIn = g(0); this.repDelay = ctx.createDelay(2); this.repFb = g(0); this.repOut = g(0);
    this.gate.connect(this.repIn).connect(this.repDelay);
    this.repDelay.connect(this.repFb).connect(this.repDelay);
    this.repDelay.connect(this.repOut).connect(this.output);
  }

  private impulse(sec: number, decay: number): AudioBuffer {
    const len = Math.floor(this.ctx.sampleRate * sec);
    const b = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return b;
  }

  // ───────── continuous controls ─────────
  setBeat(sec: number | null) {
    if (!sec || !isFinite(sec)) return;
    this.beat = Math.min(1.5, Math.max(0.25, sec));
    const t = this.ctx.currentTime;
    this.echoDelay.delayTime.setTargetAtTime(this.beat * 0.75, t, 0.05); // dotted eighth
    this.pingL.delayTime.setTargetAtTime(this.beat * 0.5, t, 0.05);
    this.pingR.delayTime.setTargetAtTime(this.beat * 0.5, t, 0.05);
  }
  beatSec() { return this.beat; }
  level(fx: SendFx) { return this.levels[fx]; }
  setLevel(fx: SendFx, v: number, intensity = 1) {
    this.levels[fx] = Math.min(1, Math.max(0, v));
    this.sends[fx].gain.setTargetAtTime(this.levels[fx] * MAX_SEND[fx] * intensity, this.ctx.currentTime, 0.04);
  }
  /** −1 = closed low-pass … 0 = off … +1 = thin high-pass */
  setFilter(v: number, when = this.ctx.currentTime, tc = 0.03) {
    this.filterV = Math.min(1, Math.max(-1, v));
    const lpF = this.filterV < 0 ? 20000 * Math.pow(220 / 20000, -this.filterV) : 20000;
    const hpF = this.filterV > 0 ? 10 * Math.pow(2800 / 10, this.filterV) : 10;
    this.lp.frequency.setTargetAtTime(lpF, when, tc);
    this.hp.frequency.setTargetAtTime(hpF, when, tc);
  }
  filterValue() { return this.filterV; }
  /** Rhythmic gate on the mix: 50 % duty at `beats` (1/4 → 0.25 beats). */
  stutter(on: boolean, beats = 0.25, when = this.ctx.currentTime) {
    const t = Math.max(when, this.ctx.currentTime);
    if (this.stutterOsc) { try { this.stutterOsc.stop(t); } catch { /* already stopped */ } this.stutterOsc = null; this.gate.gain.cancelScheduledValues(t); this.gate.gain.setValueAtTime(1, t + 0.005); }
    if (!on) return;
    const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = 1 / (this.beat * beats * 2);
    const depth = this.ctx.createGain(); depth.gain.value = 0.5;
    this.gate.gain.cancelScheduledValues(t); this.gate.gain.setValueAtTime(0.5, t);
    o.connect(depth).connect(this.gate.gain);
    o.start(t); this.stutterOsc = o;
    o.onended = () => { depth.disconnect(); };
  }
  stuttering() { return !!this.stutterOsc; }
  /** Captures the last `beats` of the mix and loops it until released. */
  beatRepeat(on: boolean, beats = 1, when = this.ctx.currentTime) {
    const t = Math.max(when, this.ctx.currentTime);
    if (on === this.repeating) return;
    this.repeating = on;
    const len = Math.min(1.9, this.beat * beats);
    if (on) {
      this.repDelay.delayTime.setValueAtTime(len, t);
      this.repFb.gain.setValueAtTime(0, t);
      this.repOut.gain.setValueAtTime(0, t);
      this.repIn.gain.setValueAtTime(1, t);
      this.repIn.gain.setValueAtTime(0, t + len);       // slice captured
      this.repFb.gain.setValueAtTime(1, t + len);       // loop it
      this.repOut.gain.setValueAtTime(1, t + len);
      this.dry.gain.setValueAtTime(1, t); this.dry.gain.setValueAtTime(0, t + len);
    } else {
      this.dry.gain.cancelScheduledValues(t); this.dry.gain.setValueAtTime(0, t); this.dry.gain.linearRampToValueAtTime(1, t + 0.02);
      this.repOut.gain.cancelScheduledValues(t); this.repOut.gain.setValueAtTime(1, t); this.repOut.gain.linearRampToValueAtTime(0, t + 0.02);
      this.repFb.gain.cancelScheduledValues(t); this.repFb.gain.setValueAtTime(0, t + 0.03);
      this.repIn.gain.setValueAtTime(0, t);
    }
  }
  isRepeating() { return this.repeating; }
  /** Lower the whole mix briefly (used under DJ tags). */
  duck(amount: number, attack: number, hold: number, release: number, when = this.ctx.currentTime) {
    const t = Math.max(when, this.ctx.currentTime), p = this.output.gain;
    p.cancelScheduledValues(t); p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(1 - amount, t + attack);
    p.setValueAtTime(1 - amount, t + attack + hold);
    p.linearRampToValueAtTime(1, t + attack + hold + release);
  }

  /** Neutral: everything off. */
  reset() {
    for (const k of Object.keys(this.levels) as SendFx[]) this.setLevel(k, 0);
    this.setFilter(0);
    this.stutter(false);
    this.beatRepeat(false);
    this.echoFb.gain.setTargetAtTime(0.5, this.ctx.currentTime, 0.05);
    this.timers.forEach((id) => clearTimeout(id)); this.timers.clear();
  }

  // ───────── one-shot builds ─────────
  /** Rising noise + filter sweep. */
  noiseSweep(when: number, len: number, up = true) {
    playPadSound(this.ctx, this.input, up ? 'riser' : 'downlifter', when, len / 8);
  }
  /** Filter rises on the mix while a gate stutter accelerates, then releases. */
  buildUp(when: number, len: number, intensity: number) {
    const t = Math.max(when, this.ctx.currentTime), end = t + len;
    this.hp.frequency.cancelScheduledValues(t);
    this.hp.frequency.setValueAtTime(10, t);
    this.hp.frequency.exponentialRampToValueAtTime(300 + 1800 * intensity, end);
    this.hp.frequency.setValueAtTime(10, end + 0.02);
    this.noiseSweep(t, len, true);
  }
  /** Sub drop: the mix dips for a beat, then a boom lands. */
  bassDrop(when: number, intensity: number) {
    const t = Math.max(when, this.ctx.currentTime);
    this.duck(0.85 * intensity, 0.01, this.beat * 0.9, 0.05, t - 0.01);
    playPadSound(this.ctx, this.output, 'impact', t + this.beat);
  }
  /** Schedule one of the recipes. `len` = overlap length (real s); `when` = ctx time of its start. */
  recipe(id: RecipeId, when: number, len: number, intensity: number) {
    const ctx = this.ctx, b = this.beat, t = Math.max(when, ctx.currentTime);
    const I = Math.min(1, Math.max(0.1, intensity));
    switch (id) {
      case 'echoOut': {
        const a = t + len * 0.35, tail = b * 8;
        this.echoFb.gain.setValueAtTime(0.3 + 0.35 * I, a);
        this.sends.echo.gain.cancelScheduledValues(a);
        this.sends.echo.gain.setValueAtTime(this.levels.echo * MAX_SEND.echo * I, a);
        this.sends.echo.gain.linearRampToValueAtTime(0.85 * I, a + b);
        this.sends.echo.gain.setValueAtTime(0.85 * I, a + len * 0.35);
        this.sends.echo.gain.linearRampToValueAtTime(0, a + len * 0.35 + b * 2);
        this.echoFb.gain.setValueAtTime(0.5, a + len * 0.35 + tail);
        break;
      }
      case 'bassSwap': {
        const a = t + len * 0.45, hold = b * 2;
        this.hp.frequency.cancelScheduledValues(a);
        this.hp.frequency.setValueAtTime(10, a);
        this.hp.frequency.exponentialRampToValueAtTime(140 + 160 * I, a + b * 0.5);
        this.hp.frequency.setValueAtTime(140 + 160 * I, a + hold);
        this.hp.frequency.exponentialRampToValueAtTime(10, a + hold + b * 0.25);
        break;
      }
      case 'festival': {
        const rise = Math.min(len * 0.6, b * 8), a = t + len * 0.5 - rise;
        this.buildUp(Math.max(t, a), rise, I);
        this.reverbBurst(a + rise, b * 2, I);
        playPadSound(ctx, this.output, 'impact', a + rise);
        break;
      }
      case 'energyBuild': {
        const span = Math.min(len, b * 8), a = t + len - span;
        this.buildUp(a, span, I);
        // gate speeds up: 1/2 → 1/4 → 1/8 over the last half of the build
        const q = span / 2;
        this.timers.add(window.setTimeout(() => this.stutter(true, 0.5, a + q), Math.max(0, (a + q - ctx.currentTime) * 1000 - 50)));
        this.timers.add(window.setTimeout(() => this.stutter(true, 0.25, a + q * 1.5), Math.max(0, (a + q * 1.5 - ctx.currentTime) * 1000 - 50)));
        this.timers.add(window.setTimeout(() => this.stutter(true, 0.125, a + q * 1.8), Math.max(0, (a + q * 1.8 - ctx.currentTime) * 1000 - 50)));
        this.timers.add(window.setTimeout(() => { this.stutter(false, 0, a + span); playPadSound(ctx, this.output, 'impact', a + span); }, Math.max(0, (a + span - ctx.currentTime) * 1000 - 50)));
        break;
      }
      default: break; // clean / smoothFade / quickCut add no live effect
    }
  }
  private reverbBurst(when: number, len: number, I: number) {
    const s = this.sends.reverb.gain; s.cancelScheduledValues(when);
    s.setValueAtTime(0.9 * I, when); s.linearRampToValueAtTime(this.levels.reverb * MAX_SEND.reverb, when + len);
  }

  dispose() {
    this.timers.forEach((id) => clearTimeout(id));
    try { this.stutterOsc?.stop(); } catch { /* ok */ }
    try { this.input.disconnect(); this.output.disconnect(); } catch { /* ok */ }
  }
}
