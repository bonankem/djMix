/**
 * DJ effects. Every effect is INSERTED in a deck's own signal chain (… filter → FX 1 → FX 2 → limiter → channel fader), so it
 * processes the song that deck is playing, independently of the other deck, and a bypass is simply the always-connected dry path.
 *
 *   slot.in ──► dry ───────────────────────────────► slot.out
 *      └──► gate ─► [ effect ] ─► wet ─────────────► slot.out
 *
 * Time-based effects (echo, reverb, noise) are "send" type: the dry signal is untouched and the wet return is added; when the effect
 * is switched off the input stops and the tail rings out. Modulation / filter / gate are "insert" type: an equal-power dry/wet
 * crossfade, so the level never jumps. Roll works on the deck's playback itself (see DeckUnit.rollStart).
 */
type P = Record<string, number>;
export type FxKind = 'send' | 'insert' | 'deck';
export type FxType = 'echo' | 'reverb' | 'filter' | 'flanger' | 'phaser' | 'gate' | 'sweep' | 'roll';

/** What an effect needs to know about the deck it sits on. */
export interface FxHost {
  readonly id: string;
  /** tempo as the listener hears it (file tempo × pitch), 0 when the song has no reliable beat grid */
  readonly bpm: number;
  readonly grid: { bpm: number; downbeat: number } | null;
  getPos(): number;
  rollStart(div: number): boolean;
  rollEnd(): void;
  fxChanged(): void;
  fxMessage(text: string): void;
}
export interface FxSlotSnap { type: FxType; on: boolean; p: P }

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const logHz = (c: number, lo: number, hi: number) => lo * Math.pow(hi / lo, c);
const rp = (c: AudioContext, p: AudioParam, v: number, tc = 0.02) => { try { p.setTargetAtTime(v, c.currentTime, tc); } catch { /* node already gone */ } };
/** seconds per beat as heard; a steady 120 BPM when the song has no detected beat */
export const beatSec = (h: FxHost): number => (h.bpm > 0 ? 60 / h.bpm : 0.5);
const biq = (c: AudioContext, type: BiquadFilterType, f: number, q?: number) => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = f; if (q != null) n.Q.value = q; return n; };

export const DIVS: [string, number][] = [['1', 1], ['1/2', 0.5], ['1/4', 0.25], ['1/8', 0.125], ['1/16', 0.0625]];
export const RDIVS: [string, number][] = DIVS.slice(1);

// ───────────── shared DSP material ─────────────
let pink: AudioBuffer | null = null;
function pinkBuf(c: AudioContext): AudioBuffer {
  if (pink && pink.sampleRate === c.sampleRate) return pink;
  const n = Math.floor(c.sampleRate * 4), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch); let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
    }
  }
  return (pink = b);
}
/** Algorithmic impulse response: early reflections plus a decaying noise tail that gets darker as it dies, like a real room. */
export function makeIR(c: BaseAudioContext, sec: number, hall: boolean): AudioBuffer {
  const sr = c.sampleRate, n = Math.max(64, Math.floor(sr * sec)), b = c.createBuffer(2, n, sr);
  const taps = hall ? [0.013, 0.021, 0.034, 0.047, 0.063, 0.083, 0.11] : [0.006, 0.011, 0.017, 0.024, 0.031, 0.043];
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch); let y = 0, env = 1, ad = 1;
    const kEnv = Math.exp(-6.9 / (sec * sr)), kA = Math.exp(-2.4 / sr), fade = Math.floor(sr * 0.004);
    for (let i = 0; i < n; i++) {
      y += (0.06 + 0.62 * ad) * ((Math.random() * 2 - 1) * env - y); // darker as the tail dies
      env *= kEnv; ad *= kA;
      d[i] = i < fade ? (y * i) / fade : y;
    }
    taps.forEach((tp, k) => { const j = Math.floor((tp + (ch ? 0.0013 : 0)) * sr); if (j < n) d[j] += (k % 2 ? -1 : 1) * (0.8 - k * 0.08); });
  }
  return b;
}

// ───────────── effect definitions ─────────────
interface Obj {
  in?: AudioNode; out?: AudioNode; nodes: AudioNode[]; oscs?: OscillatorNode[]; srcs?: AudioBufferSourceNode[];
  set?(k: string, v: number): void; update?(h: FxHost, p: P): void; on?(v: boolean): void; tail?(h: FxHost, p: P): number; dispose?(): void;
}
export interface FxDef {
  label: string; kind: FxKind; trim: number; defaults: P;
  knobs: [key: string, label: string, min: number, max: number][];
  opt?: [key: string, choices: [label: string, value: number][]];
  hint: string;
  build(s: FxSlot): Obj;
}

export const FXDEF: Record<FxType, FxDef> = {
  echo: {
    label: 'Echo', kind: 'send', trim: 1, defaults: { amt: 0.5, fb: 0.45, div: 0.5 }, hint: 'Tempo-synced echo: repeats the song in time with the beat',
    knobs: [['amt', 'MIX', 0, 1], ['fb', 'FEEDBACK', 0, 0.85]], opt: ['div', DIVS],
    build(s) {
      const c = s.ctx, inn = c.createGain(), dly = c.createDelay(4), fb = c.createGain(), lp = biq(c, 'lowpass', 5200, 0.5), hp = biq(c, 'highpass', 140, 0.5), out = c.createGain();
      dly.delayTime.value = 0.25; fb.gain.value = Math.min(0.85, s.p.fb);
      inn.connect(dly); dly.connect(lp); lp.connect(hp); hp.connect(fb); fb.connect(dly); hp.connect(out); // tone-shaped feedback: repeats get softer and darker
      let last = 0;
      return {
        in: inn, out, nodes: [inn, dly, fb, lp, hp, out],
        set(k, v) { if (k === 'fb') rp(c, fb.gain, Math.min(0.85, v), 0.03); },
        update(h, p) { // follows the song's tempo, even while it is pitched
          const t = clamp(beatSec(h) * p.div, 0.012, 3.9);
          if (Math.abs(t - last) > 1e-4) { if (last) dly.delayTime.setTargetAtTime(t, c.currentTime, 0.04); else dly.delayTime.value = t; last = t; }
        },
        tail: (h, p) => Math.min(6, (6.9 / -Math.log(clamp(p.fb, 0.05, 0.85))) * Math.max(0.05, beatSec(h) * p.div) + 0.2),
      };
    },
  },

  reverb: {
    label: 'Reverb', kind: 'send', trim: 0.9, defaults: { amt: 0.35, decay: 0.5, mode: 1 }, hint: 'Room or hall reverb with a natural, darkening tail',
    knobs: [['amt', 'MIX', 0, 1], ['decay', 'DECAY', 0, 1]], opt: ['mode', [['ROOM', 0], ['HALL', 1]]],
    build(s) {
      const c = s.ctx, inn = c.createGain(), pre = c.createDelay(0.2), hp = biq(c, 'highpass', 200, 0.5), lp = biq(c, 'lowpass', 7000, 0.5), out = c.createGain();
      pre.delayTime.value = 0.018; inn.connect(pre); hp.connect(lp); lp.connect(out);
      const secs = (p: P) => (p.mode ? 1.2 + p.decay * 2.4 : 0.3 + p.decay * 0.9);
      let conv: ConvolverNode | null = null, tm: ReturnType<typeof setTimeout> | undefined;
      const swap = () => { // a fresh convolver per impulse response: no glitch, the old one is freed
        const cv = c.createConvolver(); cv.buffer = makeIR(c, secs(s.p), !!s.p.mode);
        pre.connect(cv); cv.connect(hp);
        if (conv) { try { pre.disconnect(conv); conv.disconnect(); } catch { /* already detached */ } }
        conv = cv;
      };
      tm = setTimeout(() => { try { swap(); } catch { /* reverb stays silent, dry is unaffected */ } }, 0); // built right after the click, not inside it
      return {
        in: inn, out, nodes: [inn, pre, hp, lp, out],
        set(k) { if (k === 'decay' || k === 'mode') { clearTimeout(tm); rp(c, out.gain, 0, 0.008); tm = setTimeout(() => { try { swap(); } catch { /* keep the old tail */ } rp(c, out.gain, 1, 0.04); }, 50); } },
        tail: (_h, p) => secs(p) + 0.1,
        dispose() { clearTimeout(tm); if (conv) { try { conv.disconnect(); } catch { /* ok */ } } },
      };
    },
  },

  filter: {
    label: 'Filter', kind: 'insert', trim: 1, defaults: { amt: 1, cut: 0.55, res: 0.25, mode: 0 }, hint: 'Low-pass or high-pass sweep with adjustable resonance',
    knobs: [['amt', 'MIX', 0, 1], ['cut', 'CUTOFF', 0, 1], ['res', 'RESO', 0, 1]], opt: ['mode', [['LOW-PASS', 0], ['HIGH-PASS', 1]]],
    build(s) {
      const c = s.ctx, a = biq(c, 'lowpass', 1000, 0.7), b = biq(c, 'lowpass', 1000, 0.7), out = c.createGain();
      a.connect(b); b.connect(out); // two stages: a steep 24 dB/oct slope
      const apply = () => {
        const p = s.p, f = logHz(p.cut, 40, 16000);
        a.type = b.type = p.mode ? 'highpass' : 'lowpass';
        rp(c, a.frequency, f, 0.015); rp(c, b.frequency, f, 0.015); rp(c, a.Q, 0.7 + p.res * 9, 0.02); rp(c, out.gain, 1 / (1 + p.res * 0.8), 0.02); // resonance never adds loudness
      };
      apply();
      return { in: a, out, nodes: [a, b, out], set: apply, tail: () => 0.05 };
    },
  },

  flanger: {
    label: 'Flanger', kind: 'insert', trim: 1, defaults: { amt: 0.8, rate: 0.3, depth: 0.6, fb: 0.5, sync: 0 }, hint: 'Swept short delay: the classic jet sweep. Can lock to the tempo',
    knobs: [['amt', 'MIX', 0, 1], ['rate', 'RATE', 0, 1], ['depth', 'DEPTH', 0, 1], ['fb', 'FEEDBACK', 0, 1]], opt: ['sync', [['FREE', 0], ['2 BEATS', 2], ['4 BEATS', 4], ['8 BEATS', 8]]],
    build(s) {
      const c = s.ctx, inn = c.createGain(), dly = c.createDelay(0.03), fb = c.createGain(), lfo = c.createOscillator(), ld = c.createGain(), dg = c.createGain(), wg = c.createGain(), out = c.createGain();
      dly.delayTime.value = 0.004; lfo.type = 'sine'; lfo.connect(ld); ld.connect(dly.delayTime); lfo.start();
      inn.connect(dg); dg.connect(out); inn.connect(dly); dly.connect(wg); wg.connect(out); dly.connect(fb); fb.connect(dly); // dry + swept short delay = moving comb filter
      dg.gain.value = 0.6; wg.gain.value = 0.6;
      const apply = () => { const p = s.p; rp(c, ld.gain, 0.0005 + p.depth * 0.003, 0.03); rp(c, fb.gain, p.fb * 0.78, 0.03); if (!p.sync) rp(c, lfo.frequency, logHz(p.rate, 0.05, 4), 0.05); };
      apply();
      return { in: inn, out, nodes: [inn, dly, fb, ld, dg, wg, out], oscs: [lfo], set: apply, update(h, p) { if (p.sync) rp(c, lfo.frequency, 1 / (p.sync * beatSec(h)), 0.08); }, tail: () => 0.15 };
    },
  },

  phaser: {
    label: 'Phaser', kind: 'insert', trim: 1, defaults: { amt: 0.8, rate: 0.3, depth: 0.7, fb: 0.45, sync: 0 }, hint: 'Six all-pass stages sweeping: moving notches with a soft, liquid motion',
    knobs: [['amt', 'MIX', 0, 1], ['rate', 'RATE', 0, 1], ['depth', 'DEPTH', 0, 1], ['fb', 'FEEDBACK', 0, 1]], opt: ['sync', [['FREE', 0], ['2 BEATS', 2], ['4 BEATS', 4], ['8 BEATS', 8]]],
    build(s) {
      const c = s.ctx, inn = c.createGain(), out = c.createGain(), fbG = c.createGain(), fbD = c.createDelay(0.02), lfo = c.createOscillator(), dg = c.createGain(), wg = c.createGain();
      const base = [260, 420, 700, 1100, 1700, 2600], st = base.map((f) => biq(c, 'allpass', f, 0.8));
      const mods = st.map((n) => { const g = c.createGain(); lfo.connect(g); g.connect(n.frequency); return g; });
      inn.connect(st[0]); for (let i = 0; i < 5; i++) st[i].connect(st[i + 1]);
      const last = st[5]; last.connect(wg); wg.connect(out); inn.connect(dg); dg.connect(out); // dry + phase-shifted = moving notches
      last.connect(fbG); fbG.connect(fbD); fbD.connect(st[0]); fbD.delayTime.value = 0.003;
      dg.gain.value = 0.6; wg.gain.value = 0.6; lfo.type = 'sine'; lfo.start();
      const apply = () => { const p = s.p; mods.forEach((g, i) => rp(c, g.gain, base[i] * p.depth * 0.85, 0.03)); rp(c, fbG.gain, p.fb * 0.72, 0.03); if (!p.sync) rp(c, lfo.frequency, logHz(p.rate, 0.05, 3), 0.05); };
      apply();
      return { in: inn, out, nodes: [inn, out, fbG, fbD, dg, wg, ...st, ...mods], oscs: [lfo], set: apply, update(h, p) { if (p.sync) rp(c, lfo.frequency, 1 / (p.sync * beatSec(h)), 0.08); }, tail: () => 0.2 };
    },
  },

  gate: {
    label: 'Gate', kind: 'insert', trim: 1, defaults: { amt: 1, duty: 0.5, div: 0.25 }, hint: 'Rhythmic gate / stutter locked to the beat grid',
    knobs: [['amt', 'DEPTH', 0, 1], ['duty', 'LENGTH', 0.1, 0.95]], opt: ['div', RDIVS],
    build(s) {
      const c = s.ctx, g = c.createGain(); let next = 0;
      return {
        in: g, out: g, nodes: [g],
        on(v) { next = 0; const now = c.currentTime; g.gain.cancelScheduledValues(now); if (!v) g.gain.setTargetAtTime(1, now, 0.01); },
        update(h, p) { // opens on every 1/div of a beat of the song's own grid; re-scheduled ten times a second
          const now = c.currentTime; if (now < next) return; next = now + 0.1;
          const bs = beatSec(h), gr = h.grid, bp = gr ? (h.getPos() - gr.downbeat) / (60 / gr.bpm) : now / bs, step = bs * p.div, horizon = now + 0.35, f = g.gain;
          f.cancelScheduledValues(now);
          const phase = (((bp / p.div) % 1) + 1) % 1; f.setValueAtTime(phase < p.duty ? 1 : 0, now);
          for (let k = Math.floor(bp / p.div); ; k++) {
            const t0 = now + (k * p.div - bp) * bs, tc = t0 + p.duty * step;
            if (t0 > horizon) break;
            if (t0 >= now) { f.setValueAtTime(0, t0); f.linearRampToValueAtTime(1, t0 + 0.003); }
            if (tc > now) { f.setValueAtTime(1, Math.max(now, tc)); f.linearRampToValueAtTime(0, Math.max(now, tc) + 0.003); }
          }
          f.setValueAtTime(1, horizon + 0.05); // fail-safe: if updates ever stop, the gate ends up open, never stuck shut
        },
        tail: () => 0.05,
      };
    },
  },

  sweep: {
    label: 'Noise sweep', kind: 'send', trim: 0.7, defaults: { amt: 0.6, cut: 0.4, res: 0.35, auto: 0 }, hint: 'Pink noise through a swept resonant filter, for build-ups and transitions',
    knobs: [['amt', 'LEVEL', 0, 1], ['cut', 'SWEEP', 0, 1], ['res', 'RESO', 0, 1]], opt: ['auto', [['MANUAL', 0], ['RISE 4', 4], ['RISE 8', 8], ['RISE 16', 16]]],
    build(s) {
      const c = s.ctx, src = c.createBufferSource(), f = biq(c, 'bandpass', 1000, 1), lv = c.createGain(), out = c.createGain(); let t0 = 0;
      src.buffer = pinkBuf(c); src.loop = true; src.start(); src.connect(f); f.connect(lv); lv.connect(out);
      const place = (cut: number) => { rp(c, f.frequency, logHz(cut, 180, 14000), 0.03); rp(c, f.Q, 0.6 + s.p.res * 7, 0.05); };
      place(s.p.cut);
      return {
        out, nodes: [f, lv, out], srcs: [src],
        set() { if (!s.p.auto) place(s.p.cut); },
        on(v) { if (v) t0 = c.currentTime; },
        update(h, p) {
          if (!p.auto) { place(p.cut); rp(c, lv.gain, 1, 0.05); return; }
          const prog = clamp((c.currentTime - t0) / (p.auto * beatSec(h)), 0, 1);
          place(lerp(0.1, 0.95, prog)); rp(c, lv.gain, 0.25 + 0.75 * prog, 0.05);
        },
        tail: () => 0.3,
      };
    },
  },

  /** Beat repeat / roll: loops a quantised slice of the song itself; on release the track rejoins where it would have been. */
  roll: {
    label: 'Beat roll', kind: 'deck', trim: 1, defaults: { div: 0.25 }, knobs: [], opt: ['div', RDIVS], hint: 'Repeats the last slice of the playing song, then rejoins the track in time',
    build(s) {
      return {
        nodes: [], tail: () => 0,
        on(v) { if (v) { if (!s.host.rollStart(s.p.div)) { s.on = false; s.wasOn = false; s.host.fxMessage(`Deck ${s.host.id}: beat roll needs a playing song.`); s.host.fxChanged(); } } else s.host.rollEnd(); },
        set(k) { if (k === 'div' && s.on) { s.host.rollEnd(); setTimeout(() => { if (s.on) s.host.rollStart(s.p.div); }, 30); } },
      };
    },
  },
};
export const FX_ORDER: FxType[] = ['echo', 'reverb', 'filter', 'flanger', 'phaser', 'gate', 'roll', 'sweep'];

// ───────────── one effect slot in a deck's chain ─────────────
interface Inst { gate: GainNode; wet: GainNode; obj: Obj; def: FxDef }

export class FxSlot {
  readonly in: GainNode; readonly out: GainNode; private readonly dry: GainNode;
  on = false; wasOn = false; type: FxType; p: P = {};
  private inst: Inst | null = null;
  private tm: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly ctx: AudioContext, readonly host: FxHost, readonly idx: number) {
    this.in = ctx.createGain(); this.out = ctx.createGain(); this.dry = ctx.createGain();
    this.in.connect(this.dry); this.dry.connect(this.out); // the song always passes through dry: if anything fails, the music still plays
    this.type = idx ? 'filter' : 'echo';
    this.select(this.type);
  }

  snap(): FxSlotSnap { return { type: this.type, on: this.on, p: { ...this.p } }; }

  select(type: FxType, params?: P) {
    const def = FXDEF[type]; if (!def) return;
    this.retire(this.inst); this.inst = null; clearTimeout(this.tm);
    this.type = type; this.p = { ...def.defaults, ...(params ?? {}) }; this.wasOn = false;
    try {
      const gate = this.ctx.createGain(), wet = this.ctx.createGain(); gate.gain.value = 0; wet.gain.value = 0;
      const obj = def.build(this);
      if (obj.in) { this.in.connect(gate); gate.connect(obj.in); }
      if (obj.out) obj.out.connect(wet);
      wet.connect(this.out);
      this.inst = { gate, wet, obj, def };
    } catch (e) { console.error('[afterbeat] fx build', e); this.inst = null; this.host.fxMessage('That effect could not start. Your track is unaffected.'); }
    this.apply();
    this.host.fxChanged();
  }

  /** Let the old effect's tail ring out (echo repeats, reverb decay) before freeing its nodes. */
  private retire(inst: Inst | null) {
    if (!inst) return;
    try { if (this.wasOn) inst.obj.on?.(false); } catch { /* ignore */ }
    const tail = this.on && inst.def.kind === 'send' && inst.obj.tail ? inst.obj.tail(this.host, this.p) : 0;
    rp(this.ctx, inst.gate.gain, 0, 0.012);
    const t1 = setTimeout(() => rp(this.ctx, inst.wet.gain, 0, tail ? 0.15 : 0.01), tail * 1000);
    setTimeout(() => {
      clearTimeout(t1);
      try {
        inst.obj.dispose?.();
        for (const n of [...(inst.obj.oscs ?? []), ...(inst.obj.srcs ?? [])]) { try { n.stop(); } catch { /* stopped */ } }
        for (const n of [inst.gate, inst.wet, ...inst.obj.nodes, ...(inst.obj.oscs ?? []), ...(inst.obj.srcs ?? [])]) { try { n.disconnect(); } catch { /* gone */ } }
      } catch { /* ignore */ }
    }, tail * 1000 + 400);
  }

  private apply() {
    const i = this.inst, c = this.ctx;
    if (!i) { rp(c, this.dry.gain, 1, 0.01); return; }
    const d = i.def, amt = clamp(this.p.amt ?? 1, 0, 1); clearTimeout(this.tm);
    try {
      if (this.on) {
        if (c.state !== 'running') void c.resume().catch(() => undefined);
        if (d.kind !== 'deck') {
          rp(c, i.gate.gain, 1, 0.012);
          if (d.kind === 'insert') { rp(c, this.dry.gain, Math.cos((amt * Math.PI) / 2), 0.015); rp(c, i.wet.gain, Math.sin((amt * Math.PI) / 2) * d.trim, 0.015); } // equal power: no level jump
          else { rp(c, this.dry.gain, 1, 0.015); rp(c, i.wet.gain, amt * d.trim, 0.015); }
        }
        if (!this.wasOn) { this.wasOn = true; i.obj.on?.(true); }
        i.obj.update?.(this.host, this.p);
      } else {
        if (this.wasOn) { this.wasOn = false; i.obj.on?.(false); }
        rp(c, i.gate.gain, 0, 0.012);
        if (d.kind === 'insert') { rp(c, this.dry.gain, 1, 0.02); rp(c, i.wet.gain, 0, 0.02); }
        else if (d.kind === 'send') { rp(c, this.dry.gain, 1, 0.015); const tail = i.obj.tail ? i.obj.tail(this.host, this.p) : 0.3; this.tm = setTimeout(() => rp(c, i.wet.gain, 0, 0.15), tail * 1000); } // input stops, the tail rings out, then fades
      }
    } catch (e) { this.fail(e); }
  }

  setParam(k: string, v: number) {
    this.p[k] = v;
    if (k === 'amt') this.apply();
    else { try { this.inst?.obj.set?.(k, v); } catch (e) { this.fail(e); } }
    this.host.fxChanged();
  }
  toggle(v?: boolean) { this.on = v ?? !this.on; this.apply(); this.host.fxChanged(); }
  /** Called from the engine tick: keeps tempo-following effects locked to the song. */
  update() {
    const i = this.inst;
    if (i?.obj.update && (this.on || this.tm !== undefined)) { try { i.obj.update(this.host, this.p); } catch (e) { this.fail(e); } }
  }
  /** Emergency dry: wet gone in ~20 ms and the effect rebuilt empty, so no stale echo or reverb comes back later. */
  hardDry() { const t = this.type, p = this.p; this.on = false; this.apply(); this.select(t, p); }
  private fail(e: unknown) {
    console.error('[afterbeat] fx failed, bypassing', e);
    this.on = false; this.wasOn = false;
    try { this.retire(this.inst); } catch { /* ignore */ }
    this.inst = null; rp(this.ctx, this.dry.gain, 1, 0.01);
    this.host.fxMessage('An effect stopped working and was bypassed. The song keeps playing.');
    this.host.fxChanged();
  }
}

// ───────────── ready-made combinations (two slots: for the outgoing or incoming deck) ─────────────
export const COMBOS: { name: string; hint: string; slots: [FxType, P][] }[] = [
  { name: 'Echo out', hint: 'Outgoing deck: echo tail through a closing low-pass', slots: [['echo', { amt: 0.55, fb: 0.6, div: 0.5 }], ['filter', { amt: 1, cut: 0.35, res: 0.2, mode: 0 }]] },
  { name: 'Wash out', hint: 'Outgoing deck: hall reverb with the bass taken out', slots: [['reverb', { amt: 0.6, decay: 0.8, mode: 1 }], ['filter', { amt: 1, cut: 0.5, res: 0.15, mode: 1 }]] },
  { name: 'Build up', hint: 'Incoming deck: rising noise with a high-pass', slots: [['sweep', { amt: 0.7, cut: 0.2, res: 0.5, auto: 8 }], ['filter', { amt: 1, cut: 0.45, res: 0.3, mode: 1 }]] },
  { name: 'Phase echo', hint: 'Sweeping phaser feeding a short echo', slots: [['phaser', { amt: 0.8, rate: 0.25, depth: 0.7, fb: 0.45 }], ['echo', { amt: 0.35, fb: 0.4, div: 0.25 }]] },
  { name: 'Beat chop', hint: 'Gated 1/4-beat chops with a light echo', slots: [['gate', { amt: 1, duty: 0.5, div: 0.25 }], ['echo', { amt: 0.3, fb: 0.35, div: 0.25 }]] },
];
