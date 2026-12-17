import { sharedContext } from '../context';
import { output } from '../output';
import { getBlob, prioritizeAnalysis, useStore } from '../../store/useStore';
import { useView } from '../../store/useView';
import { detectCues, effectiveCues, padCues, type Cue } from '../cues';
import type { Analysis } from '../../types';
import { computeWaveform, type Waveform } from './waveform';
import { barBeat, beatLen, beatPos, beatLoop, gridOf, matchRate, phaseDiff, rangeFor, snapToBeat, type Grid } from './grid';
import { faderCurve, isLive, pickSafeDeck, xfGains, otherDeck, type DeckId, type XfCurve } from './safe';
import { drumBridge, playSample, riser } from './fx';
import { FxSlot, type FxHost } from './effects';
import { markPlayed } from './plays';
import { emptyDeck, useDJ, type DeckSnap, type HotCue, type MixerSnap } from './store';
import { getMem, loadMemory, setMem } from './memory';
import { startTicker } from './ticker';
import { whoosh } from '../skipfx';

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const dbToGain = (db: number) => Math.pow(10, db / 20);
/** EQ knob (-1..1) to dB: up to +6 dB boost, down to -26 dB cut; KILL drops it fully. */
const eqDb = (v: number) => (v >= 0 ? v * 6 : v * 26);
const notify = (text: string, kind: 'info' | 'error' = 'info') => useStore.getState().notify(text, kind);

export const DECK_COLOR: Record<DeckId, string> = { A: '#2fb8ff', B: '#ff5fa2' };
export const HOT_COLORS = ['#ff4d4d', '#ffa629', '#f2e03a', '#3ddc84', '#2fd6ff', '#6c8bff', '#c36bff', '#ff62b4'];

export class DeckUnit implements FxHost {
  readonly id: DeckId;
  readonly input: GainNode; readonly trimN: GainNode;
  readonly lo: BiquadFilterNode; readonly mid: BiquadFilterNode; readonly hi: BiquadFilterNode;
  readonly hp: BiquadFilterNode; readonly lp: BiquadFilterNode;
  readonly pflGain: GainNode; readonly faderN: GainNode; readonly xfN: GainNode; readonly post: GainNode;
  /** a gain that only Auto-DJ's transitions touch: the outgoing song dips under each beat of the incoming one (side-chain feel) */
  readonly duckN: GainNode;
  /** two effect slots inside this deck's own chain, then a transparent limiter so stacked effects cannot clip */
  readonly fxs: FxSlot[]; readonly safe: DynamicsCompressorNode;
  readonly an: AnalyserNode;
  private anBuf = new Float32Array(1024);

  buf: AudioBuffer | null = null;
  private rev: AudioBuffer | null = null;
  wave: Waveform | null = null;
  trackId: string | null = null;
  name = '';
  phase: DeckSnap['phase'] = 'empty';
  note = '';
  error = '';
  token = 0;

  offset = 0;
  private t0 = 0;
  playing = false;
  private src: AudioBufferSourceNode | null = null;
  private srcGain: GainNode | null = null;
  pitch = 0;
  /** tempo the deck is really playing at: eases toward `rate` so tempo changes (SYNC, pitch fader) are never a jump */
  private cur = 1;
  /** `cur` plus the phase slide: the playbackRate actually set on the source (position is integrated with this) */
  private eff = 1;
  /** file seconds the playhead still has to slide to line its beats up with the other deck */
  private slide = 0;
  private exCur = 0;
  range = 0.08;
  bend = 0;
  sync = false;
  cue = 0;
  hot: (HotCue | null)[] = Array(8).fill(null);
  mem: number[] = [];
  loop = { on: false, s: 0, e: 0 };
  private cuePrev = false;
  private seeded = false;
  private padIds = new Set<string>();
  private lastAnalysis: Analysis | undefined;
  private trimTouched = false;

  fader = 1; trimDb = 0; eq = { lo: 0, mid: 0, hi: 0 }; kill = { lo: false, mid: false, hi: false }; filt = 0; pfl = false;

  /** turntable brake / backspin in progress (position is then a closed-form curve, not offset + time × rate) */
  private bfx: { kind: 'brake' | 'spin'; t: number; T: number; p0: number; r0: number; r1: number; dir: 1 | -1 } | null = null;
  brakeT = 1.5; spinT = 1; resume = false;
  private roll: { t0: number; p0: number; r: number; prev: { on: boolean; s: number; e: number } } | null = null;

  private scr: { was: boolean; acc: number; v: number; t: number; grain: { src: AudioBufferSourceNode; g: GainNode } | null } | null = null;

  constructor(private eng: DJEngine, id: DeckId) {
    this.id = id;
    const c = eng.ctx;
    const bq = (type: BiquadFilterType, f: number, q?: number) => { const n = c.createBiquadFilter(); n.type = type; n.frequency.value = f; if (q) n.Q.value = q; return n; };
    this.input = c.createGain(); this.trimN = c.createGain();
    this.lo = bq('lowshelf', 250); this.mid = bq('peaking', 1000, 0.8); this.hi = bq('highshelf', 3500);
    this.hp = bq('highpass', 20, 0.7); this.lp = bq('lowpass', 20000, 0.7);
    this.pflGain = c.createGain(); this.pflGain.gain.value = 0;
    this.faderN = c.createGain(); this.xfN = c.createGain(); this.post = c.createGain(); this.duckN = c.createGain();
    this.an = c.createAnalyser(); this.an.fftSize = 1024;
    this.input.connect(this.trimN); this.trimN.connect(this.lo); this.lo.connect(this.mid); this.mid.connect(this.hi); this.hi.connect(this.hp); this.hp.connect(this.lp);
    this.fxs = [new FxSlot(c, this, 0), new FxSlot(c, this, 1)];
    this.lp.connect(this.fxs[0].in); this.fxs[0].out.connect(this.fxs[1].in);
    this.safe = c.createDynamicsCompressor(); this.safe.threshold.value = -3; this.safe.knee.value = 0; this.safe.ratio.value = 20; this.safe.attack.value = 0.003; this.safe.release.value = 0.1;
    this.fxs[1].out.connect(this.safe);
    this.safe.connect(this.an); this.safe.connect(this.pflGain); this.pflGain.connect(output.pflInput); // meter and headphone cue hear the effects too
    this.safe.connect(this.faderN); this.faderN.connect(this.xfN); this.xfN.connect(this.duckN); this.duckN.connect(this.post); this.post.connect(eng.deckBus);
  }

  // ───────────── derived ─────────────
  get ctx() { return this.eng.ctx; }
  get rate() { return (1 + this.pitch) * (1 + this.bend); }
  get dur() { return this.buf?.duration ?? 0; }
  get loaded() { return !!this.buf; }
  get braking() { return !!this.bfx; }
  get rolling() { return !!this.roll; }
  get analysis(): Analysis | undefined { return this.trackId ? useStore.getState().tracks[this.trackId]?.analysis : undefined; }
  get grid(): Grid | null { return gridOf(this.analysis); }
  get other(): DeckUnit { return this.eng.decks[otherDeck(this.id)]; }
  /** Effective tempo right now (file tempo × pitch), 0 when unknown. */
  get bpm(): number { const g = this.grid; return g ? g.bpm * this.rate : 0; }

  getPos(): number {
    if (this.bfx) { const f = this.bfx, tau = clamp(this.ctx.currentTime - f.t, 0, f.T); return clamp(f.p0 + f.dir * (f.r0 * tau + ((f.r1 - f.r0) * tau * tau) / (2 * f.T)), 0, this.dur); }
    if (!this.playing) return this.offset;
    let p = this.offset + Math.max(0, this.ctx.currentTime - this.t0) * this.eff;
    if (this.loop.on && p >= this.loop.e) { const { s, e } = this.loop; p = s + ((p - s) % (e - s)); }
    return Math.min(p, this.dur);
  }
  private rebase() { if (this.playing) { this.offset = this.getPos(); this.t0 = this.ctx.currentTime; } }
  // FxHost: what the effects need to know about this deck
  fxChanged() { this.eng.emit(); }
  fxMessage(text: string) { notify(text); }

  /** Peak level of the channel (pre-fader), linear 0..1. */
  level(): number {
    this.an.getFloatTimeDomainData(this.anBuf);
    let p = 0;
    for (let i = 0; i < this.anBuf.length; i++) { const a = Math.abs(this.anBuf[i]); if (a > p) p = a; }
    return p;
  }

  snap(audible: number): DeckSnap {
    return {
      id: this.id, phase: this.phase, note: this.note, error: this.error, trackId: this.trackId, name: this.name, duration: this.dur,
      playing: this.playing, pitch: this.pitch, range: this.range, rate: this.rate, sync: this.sync, loop: { ...this.loop }, cue: this.cue,
      hot: this.hot.slice(), mem: this.mem.slice(), fader: this.fader, trimDb: this.trimDb, eq: { ...this.eq }, kill: { ...this.kill }, filt: this.filt,
      pfl: this.pfl, audible, live: isLive({ loaded: this.loaded, playing: this.playing, audible }),
      fx: this.fxs.map((x) => x.snap()), brakeT: this.brakeT, spinT: this.spinT, resume: this.resume, braking: !!this.bfx, rolling: !!this.roll,
    };
  }

  // ───────────── loading ─────────────
  clear() {
    this.token++;
    this.roll = null; this.bfx = null; this.fxs.forEach((f) => { if (f.on) f.toggle(false); });
    this.pause(); this.killSrc(); this.scr = null;
    this.buf = null; this.rev = null; this.wave = null; this.trackId = null; this.name = ''; this.phase = 'empty'; this.note = ''; this.error = '';
    this.offset = 0; this.cue = 0; this.hot = Array(8).fill(null); this.mem = []; this.loop = { on: false, s: 0, e: 0 }; this.sync = false;
    this.pitch = 0; this.bend = 0; this.seeded = false; this.padIds.clear(); this.lastAnalysis = undefined; this.trimTouched = false;
    this.setTrimDb(0, true);
    this.eng.emit();
  }

  /** Called once the audio and waveform of a track are ready. */
  attach(trackId: string, buf: AudioBuffer, wave: Waveform, name: string) {
    this.pause(); this.killSrc();
    this.countedFor = null; this.trackId = trackId; this.buf = buf; this.rev = null; this.wave = wave; this.name = name;
    this.phase = 'ready'; this.note = ''; this.error = '';
    this.offset = 0; this.cue = 0; this.loop = { on: false, s: 0, e: 0 }; this.sync = false; this.pitch = 0; this.bend = 0;
    this.hot = Array(8).fill(null); this.padIds.clear(); this.seeded = false; this.trimTouched = false; this.lastAnalysis = undefined;
    this.mem = getMem(trackId);
    this.applyRate();
    this.seed();
  }

  /** Hot cues / cue point / auto-gain from the saved cues and (when available) the analysis. Runs again once analysis arrives. */
  seed() {
    if (!this.trackId || !this.buf) return;
    const st = useStore.getState();
    const a = st.tracks[this.trackId]?.analysis;
    const saved = st.customCues[this.trackId];
    if (!a && !saved) return;
    const wasUntouched = !this.playing && (this.offset === 0 || Math.abs(this.offset - this.cue) < 0.02);
    const base: Cue[] = a ? effectiveCues(detectCues(a), saved) : saved ?? [];
    const pads = padCues(base);
    this.hot = Array.from({ length: 8 }, (_, i) => (pads[i] ? { t: pads[i].t, label: pads[i].label, cueId: pads[i].id, kind: pads[i].kind } : null));
    this.padIds = new Set(pads.map((c) => c.id));
    const mix = base.find((c) => c.kind === 'mixin');
    this.cue = mix?.t ?? a?.trimStart ?? 0;
    if (wasUntouched) this.offset = clamp(this.cue, 0, Math.max(0, this.dur - 0.05));
    if (a && !this.trimTouched && a.normGain > 0) this.setTrimDb(clamp(20 * Math.log10(a.normGain), -9, 9), true);
    this.seeded = true; this.lastAnalysis = a;
    this.eng.emit();
  }

  /** The analysis record of the loaded track changed (finished analysing, or the grid was edited). */
  onTrackUpdate() {
    if (!this.trackId) return;
    const a = this.analysis;
    if (a === this.lastAnalysis) return;
    if (!this.seeded) this.seed(); else this.lastAnalysis = a;
    this.eng.emit();
  }

  // ───────────── transport ─────────────
  private startSrc(fadeIn = 0, when = 0) {
    if (!this.buf) return;
    const s = this.ctx.createBufferSource(), sg = this.ctx.createGain();
    this.cur = this.eff = this.rate; this.slide = 0; this.exCur = 0;
    s.buffer = this.buf; s.playbackRate.value = this.eff;
    if (this.loop.on) { s.loop = true; s.loopStart = this.loop.s; s.loopEnd = this.loop.e; }
    const now = this.ctx.currentTime, at = Math.max(now, when);   // `when` > now: a start scheduled on the audio clock, sample-exact
    if (fadeIn > 0) { sg.gain.setValueAtTime(0, at); sg.gain.linearRampToValueAtTime(1, at + fadeIn); }
    s.connect(sg); sg.connect(this.input);
    this.t0 = at;
    s.start(at, clamp(this.offset, 0, Math.max(0, this.dur - 0.01)));
    s.onended = () => { try { sg.disconnect(); } catch { /* gone */ } if (this.src === s && this.playing) { this.playing = false; this.src = null; this.srcGain = null; this.offset = this.dur; this.eng.emit(); } };
    this.src = s; this.srcGain = sg;
  }
  private killSrc(fadeOut = 0) {
    const s = this.src, g = this.srcGain; this.src = null; this.srcGain = null;
    if (!s) return;
    if (fadeOut > 0 && g) {
      const now = this.ctx.currentTime;
      g.gain.cancelScheduledValues(now); g.gain.setValueAtTime(g.gain.value, now); g.gain.linearRampToValueAtTime(0, now + fadeOut);
      try { s.stop(now + fadeOut + 0.01); } catch { /* already stopped */ }
      s.onended = () => { try { g.disconnect(); } catch { /* gone */ } };
      return;
    }
    s.onended = null; try { s.stop(); } catch { /* already stopped */ } s.disconnect(); try { g?.disconnect(); } catch { /* gone */ }
  }

  private countedFor: string | null = null;
  /** Start playing now, or (with `when`, an audio-clock time in the future) exactly then: Auto-DJ lands the new song on the bar line this way. */
  play(when = 0) {
    if (!this.buf || this.playing) return;
    void this.eng.resume();
    if (this.offset >= this.dur - 0.05) this.offset = this.cue;
    const later = when > this.ctx.currentTime + 0.001;
    this.startSrc(later ? 0.003 : 0, later ? when : 0);
    this.playing = true;
    if (this.trackId && this.countedFor !== this.trackId) { this.countedFor = this.trackId; markPlayed(this.trackId); } // once per load, whoever pressed play
    if (this.sync && !later) this.alignPhase(true);
    this.eng.emit();
  }
  /**
   * Silence the song at audio-clock time `when` (a 12 ms fade, no click) but keep the deck's effects running: an echo or reverb tail
   * then rings on over whatever comes next. The deck still counts as playing until pause().
   */
  cutSourceAt(when: number, fade = 0.012) {
    const s = this.src, g = this.srcGain;
    if (!s || !g) return;
    const t = Math.max(this.ctx.currentTime, when);
    g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(1, t); g.gain.linearRampToValueAtTime(0, t + fade);
    s.onended = () => { try { g.disconnect(); } catch { /* gone */ } };
    try { s.stop(t + fade + 0.02); } catch { /* already stopped */ }
  }
  /** Call off a scheduled cut that has not happened yet. */
  uncutSource() {
    const s = this.src, g = this.srcGain;
    if (!s || !g) return;
    const t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(1, t);
    try { s.stop(t + 86400); } catch { /* already stopped */ }
    s.onended = () => { try { g.disconnect(); } catch { /* gone */ } if (this.src === s && this.playing) { this.playing = false; this.src = null; this.srcGain = null; this.offset = this.dur; this.eng.emit(); } };
  }
  /** Audio-clock time at which the playhead reaches file position `pos` (at the current tempo). */
  timeAt(pos: number): number { return this.ctx.currentTime + Math.max(0, pos - this.getPos()) / Math.max(0.05, this.eff); }
  pause() {
    if (!this.playing) return;
    this.offset = this.getPos(); this.bfx = null; this.playing = false; this.killSrc(); this.eng.emit();
  }
  toggle() { if (this.playing) this.pause(); else this.play(); }
  /**
   * Move the playhead. While the deck is playing and the jump is more than a moment, the skip is hidden: the old and new
   * positions are cross-faded, a rising (forward) or falling (back) sweep plays over it, and for ordinary seeks the landing is
   * shifted by under half a beat so the groove carries on in time. `exact` keeps the position as given (hot / memory cues).
   */
  seek(t: number, o: { fx?: boolean; exact?: boolean } = {}) {
    if (!this.buf) return;
    if (this.bfx) { this.offset = this.getPos(); this.t0 = this.ctx.currentTime; this.bfx = null; this.killSrc(); } // a seek ends a brake and the deck carries on from there
    let target = clamp(t, 0, Math.max(0, this.dur - 0.01));
    const cur = this.getPos();
    if (this.playing && o.fx !== false && !this.loop.on && Math.abs(target - cur) > 0.3 && useDJ.getState().ui.skipFx !== false) {
      const g = this.grid;
      if (g && !o.exact) {
        const k = beatPos(g, target) - beatPos(g, cur);
        const shifted = target - (k - Math.round(k)) * beatLen(g);
        if (shifted >= 0 && shifted < this.dur - 0.5) target = shifted;
      }
      const dir: 1 | -1 = target > cur ? 1 : -1;
      this.killSrc(0.03);
      this.offset = target;
      this.startSrc(0.03);
      whoosh(this.ctx, this.input, dir);
      this.eng.emit();
      return;
    }
    this.offset = target;
    if (this.playing) { this.killSrc(); this.startSrc(); }
    this.eng.emit();
  }

  /** CDJ-style cue: playing → back to the cue point and stop; stopped at the cue → preview while held; stopped elsewhere → set the cue here. */
  cueDown() {
    if (!this.buf) return;
    if (this.playing) { this.pause(); this.seek(this.cue); }
    else if (Math.abs(this.offset - this.cue) < 0.03) { this.cuePrev = true; this.play(); }
    else { this.cue = this.quant(this.offset); this.offset = this.cue; this.eng.emit(); }
  }
  cueUp() { if (this.cuePrev) { this.cuePrev = false; this.pause(); this.seek(this.cue); } }

  private quant(t: number): number { return this.eng.quant ? snapToBeat(this.grid, t, 0.4) : t; }

  // ───────────── hot cues / memory cues ─────────────
  hotPress(i: number, del = false) {
    if (!this.buf) return;
    const cur = this.hot[i];
    if (del) { if (cur) { this.hot[i] = null; this.persistCues(); } return; }
    if (!cur) {
      this.hot[i] = { t: Math.round(this.quant(this.getPos()) * 100) / 100, label: '' };
      this.persistCues();
    } else {
      this.seek(cur.t, { exact: true });
      if (!this.playing) this.play();
    }
  }
  /** Hot-cue edits become the track's saved cue points, so Auto DJ and the player timeline use them too. */
  private persistCues() {
    this.eng.emit();
    const id = this.trackId;
    if (!id) return;
    const st = useStore.getState();
    const a = st.tracks[id]?.analysis;
    const base: Cue[] = a ? effectiveCues(detectCues(a), st.customCues[id]) : st.customCues[id] ?? [];
    const rest = base.filter((c) => !this.padIds.has(c.id));
    const fresh: Cue[] = [];
    this.padIds = new Set();
    this.hot = this.hot.map((h, i) => {
      if (!h) return h;
      const cueId = h.cueId ?? `c${Date.now()}${i}`;
      this.padIds.add(cueId);
      const orig = h.cueId ? base.find((c) => c.id === h.cueId) : undefined;
      fresh.push({ id: cueId, t: Math.round(h.t * 100) / 100, label: h.label || `Cue ${i + 1}`, kind: orig?.kind ?? 'custom', auto: !!orig?.auto && Math.abs(orig.t - h.t) < 0.01 });
      return { ...h, cueId, kind: orig?.kind ?? 'custom' };
    });
    st.setCustomCues(id, [...rest, ...fresh].sort((x, y) => x.t - y.t));
    this.eng.emit();
  }
  memAdd() {
    if (!this.buf || !this.trackId) return;
    const t = Math.round(this.quant(this.getPos()) * 100) / 100;
    if (this.mem.some((m) => Math.abs(m - t) < 0.05)) { this.memDelete(t); return; }
    this.mem = [...this.mem, t].sort((a, b) => a - b); setMem(this.trackId, this.mem); this.eng.emit();
  }
  memDelete(t: number) { if (!this.trackId) return; this.mem = this.mem.filter((m) => Math.abs(m - t) >= 0.05); setMem(this.trackId, this.mem); this.eng.emit(); }
  memStep(dir: 1 | -1) {
    const p = this.getPos();
    const t = dir > 0 ? this.mem.find((m) => m > p + 0.05) : [...this.mem].reverse().find((m) => m < p - 0.05);
    if (t !== undefined) this.seek(t, { exact: true }); else notify(dir > 0 ? 'No later memory cue on this track.' : 'No earlier memory cue on this track.');
  }

  // ───────────── loops ─────────────
  setLoop(s: number, e: number) {
    if (!this.buf || e - s < 0.02 || e > this.dur) return;
    this.rebase(); this.loop = { on: true, s, e };
    if (this.src) { this.src.loop = true; this.src.loopStart = s; this.src.loopEnd = e; }
    const p = this.getPos();
    if (this.playing && (p < s || p >= e)) this.seek(s, { fx: false });
    this.eng.emit();
  }
  exitLoop() { if (!this.loop.on) return; this.rebase(); this.loop.on = false; if (this.src) this.src.loop = false; this.eng.emit(); }
  /** Loop of `beats` beats from the nearest beat; pressing the same size again leaves the loop. */
  autoLoop(beats: number) {
    const g = this.grid;
    if (!this.buf || !g) { notify(`Deck ${this.id}: loops by beat need a reliable beat grid${this.analysis ? '' : ' (still analysing)'}.`); return; }
    const l = beatLoop(g, this.getPos(), beats);
    if (this.loop.on && Math.abs(this.loop.e - this.loop.s - (l.e - l.s)) < 1e-3) { this.exitLoop(); return; }
    this.setLoop(l.s, l.e);
  }
  loopIn() { if (this.buf) { this.loopInAt = this.quant(this.getPos()); this.eng.emit(); } }
  loopInAt: number | null = null;
  loopOut() {
    if (this.loopInAt == null) { notify('Press IN first, then OUT.'); return; }
    this.setLoop(this.loopInAt, this.quant(this.getPos()));
  }
  /** EXIT while looping, RELOOP (re-enter the last loop) otherwise. */
  loopToggle() { if (this.loop.on) this.exitLoop(); else if (this.loop.e > this.loop.s) this.setLoop(this.loop.s, this.loop.e); }
  loopScale(f: number) { if (this.loop.e > this.loop.s) this.setLoop(this.loop.s, this.loop.s + (this.loop.e - this.loop.s) * f); }
  jump(beats: number) {
    if (!this.buf) return;
    const g = this.grid;
    this.seek(this.getPos() + beats * (g ? beatLen(g) : 0.5));
  }

  // ───────────── tempo ─────────────
  /** The target tempo changed. A stopped deck takes it at once; a playing deck glides there (see ease()). */
  applyRate() { if (!this.playing) { this.cur = this.eff = this.rate; this.slide = 0; } }
  /**
   * Called every engine tick. Moves the real tempo toward the target smoothly (about 80 ms for the pitch fader, 0.5 s and at most 5 %/s
   * while SYNC follows the other deck) and feeds in the phase slide, so neither a tempo change nor a beat alignment is ever a jump.
   */
  ease(dt: number) {
    if (!this.playing || !this.src || this.bfx || this.ctx.currentTime < this.t0) return;
    if (this.sync) { // while SYNC is on the beats are held together continuously: a gentle correction of the speed, never a jump
      const g = this.grid, o = this.other, og = o.grid;
      if (g && og && o.playing) { const d = phaseDiff(g, this.getPos(), og, o.getPos()); this.slide = Math.abs(d) < 0.004 ? 0 : -d * beatLen(g); }
    }
    const target = this.rate;
    let next = this.cur + (target - this.cur) * (1 - Math.exp(-dt / (this.sync ? 0.5 : 0.08)));
    if (this.sync) next = this.cur + clamp(next - this.cur, -0.05 * dt, 0.05 * dt);
    if (Math.abs(target - next) < 1e-5) next = target;
    // the phase correction is itself eased in and out (at most 4 % extra speed, changing no faster than 8 %/s)
    const want = Math.abs(this.slide) < 0.003 ? 0 : clamp(this.slide / 1.2, -0.04, 0.04);
    this.exCur += clamp(want - this.exCur, -0.08 * dt, 0.08 * dt);
    this.slide -= this.exCur * dt;
    if (Math.abs(this.slide) < 0.003 && Math.abs(this.exCur) < 1e-4) { this.slide = 0; this.exCur = 0; }
    const ex = this.exCur;
    const eff = clamp(next + ex, 0.05, 4);
    if (Math.abs(eff - this.eff) < 1e-7 && next === this.cur) return;
    this.rebase();
    this.cur = next; this.eff = eff;
    this.src.playbackRate.value = eff;
  }
  setPitch(p: number, keepSync = false) {
    if (!keepSync) this.sync = false;
    this.pitch = clamp(p, -0.5, 0.5);
    this.applyRate(); this.eng.emit();
  }
  setRange(r: number) { this.range = r; this.setPitch(clamp(this.pitch, -r, r), this.sync); }
  setBend(v: number) { this.bend = v; this.applyRate(); this.eng.emit(); }
  /** Match tempo to the other deck now and keep following it. */
  engageSync(): boolean {
    const g = this.grid, o = this.other, og = o.grid;
    if (!g || !og || !o.loaded) {
      notify(!o.loaded ? 'Load a track on the other deck first: SYNC matches this deck to it.' : 'SYNC needs a reliable beat grid on both decks (analysis may still be running).');
      return false;
    }
    o.sync = false;
    this.sync = true;
    this.followTempo(); // the tempo glides there and the beats slide into line (see ease())
    this.eng.emit();
    return true;
  }
  disengageSync() { this.sync = false; this.eng.emit(); }
  followTempo() {
    const g = this.grid, o = this.other, og = o.grid;
    if (!g || !og) return;
    const target = matchRate(g, og, o.rate) / (1 + this.bend) - 1;
    if (Math.abs(target - this.pitch) > 1e-5) {
      this.pitch = clamp(target, -0.5, 0.5);
      if (Math.abs(this.pitch) > this.range) this.range = rangeFor(this.pitch);
      this.applyRate(); this.eng.emit();
    }
  }
  /** Shift this deck's playhead by the beat-phase difference so both decks' beats land together. */
  alignPhase(hard = false) {
    const g = this.grid, o = this.other, og = o.grid;
    if (!g || !og || !this.playing || !o.playing) return;
    const d = phaseDiff(g, this.getPos(), og, o.getPos());
    if (hard) this.seek(this.getPos() - d * beatLen(g), { fx: false }); // just started: nothing to hear yet
    else this.slide = -d * beatLen(g); // playing: the beats slide into line over a few seconds instead of skipping
  }

  // ───────────── grid editing (writes the corrected grid back to the library record) ─────────────
  gridTool(op: 'half' | 'double' | 'here') {
    const id = this.trackId, a = this.analysis;
    if (!id || !a) { notify('Wait until the track has been analysed.'); return; }
    let next: Analysis = a;
    if (op === 'half') next = { ...a, bpm: Math.round((a.bpm / 2) * 100) / 100, beatConfidence: Math.max(a.beatConfidence, 0.5) };
    else if (op === 'double') next = { ...a, bpm: Math.round(a.bpm * 2 * 100) / 100, beatConfidence: Math.max(a.beatConfidence, 0.5) };
    else { const t = this.getPos(); next = { ...a, firstBeat: t, downbeat: t, beatConfidence: Math.max(a.beatConfidence, 0.6) }; }
    if (!(next.bpm > 0)) { notify('That tempo is not possible.'); return; }
    useStore.getState().patchTracks({ [id]: { analysis: next } });
    notify(op === 'here' ? `Deck ${this.id}: beat 1 set at the playhead.` : `Deck ${this.id}: tempo is now ${next.bpm} BPM.`);
  }

  // ───────────── channel strip ─────────────
  setFader(v: number) { this.fader = clamp(v, 0, 1); this.eng.applyXf(); }
  setTrimDb(db: number, auto = false) {
    if (!auto) this.trimTouched = true;
    this.trimDb = clamp(db, -12, 12);
    this.trimN.gain.setTargetAtTime(dbToGain(this.trimDb), this.ctx.currentTime, 0.01);
    if (!auto) this.eng.emit();
  }
  setEq(band: 'lo' | 'mid' | 'hi', v: number) { this.eq[band] = clamp(v, -1, 1); this.applyEq(); this.eng.emit(); }
  toggleKill(band: 'lo' | 'mid' | 'hi') { this.kill[band] = !this.kill[band]; this.applyEq(); this.eng.emit(); }
  private applyEq() {
    const t = this.ctx.currentTime;
    for (const b of ['lo', 'mid', 'hi'] as const) this[b].gain.setTargetAtTime(this.kill[b] ? -60 : eqDb(this.eq[b]), t, 0.01);
  }
  setFilter(v: number) {
    this.filt = clamp(v, -1, 1);
    const t = this.ctx.currentTime;
    this.lp.frequency.setTargetAtTime(v < 0 ? 20000 * Math.pow(0.01, -v) : 20000, t, 0.01);
    this.hp.frequency.setTargetAtTime(v > 0 ? 20 * Math.pow(400, v) : 20, t, 0.01);
    this.lp.Q.value = this.hp.Q.value = Math.abs(v) > 0.05 ? 3 : 0.7;
    this.eng.emit();
  }
  setPfl(on: boolean) { this.pfl = on; this.pflGain.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.01); this.eng.emit(); }

  // ───────────── brake / backspin (the song itself winds down or spins back: never a mute) ─────────────
  brake(kind: 'brake' | 'spin') {
    if (!this.buf || !this.playing || this.bfx || this.scr) return;
    if (this.roll) this.fxs.forEach((f) => { if (f.type === 'roll' && f.on) f.toggle(false); });
    if (this.loop.on) this.exitLoop();
    const c = this.ctx, t = c.currentTime, p0 = this.getPos(), spin = kind === 'spin', T = spin ? this.spinT : this.brakeT;
    if (spin && p0 >= this.dur - 0.02) { this.pause(); return; }
    const r0 = this.eff;
    let src: AudioBufferSourceNode, g: GainNode;
    if (spin) {
      if (!this.rev) this.makeRev();
      this.killSrc();
      src = c.createBufferSource(); g = c.createGain(); src.buffer = this.rev;
      src.playbackRate.setValueAtTime(2.6, t); src.playbackRate.linearRampToValueAtTime(0.04, t + T);
      src.connect(g); g.connect(this.input); src.start(0, clamp(this.dur - p0, 0, Math.max(0, this.dur - 0.01)));
    } else {
      if (!this.src || !this.srcGain) return;
      src = this.src; g = this.srcGain;
      src.playbackRate.cancelScheduledValues(t); src.playbackRate.setValueAtTime(r0, t); src.playbackRate.linearRampToValueAtTime(0.03, t + T);
    }
    g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(1, Math.max(t, t + T - 0.12)); g.gain.linearRampToValueAtTime(0, t + T);
    src.onended = null; this.src = src; this.srcGain = g;
    this.bfx = { kind, t, T, p0, r0: spin ? 2.6 : r0, r1: spin ? 0.04 : 0.03, dir: spin ? -1 : 1 };
    this.eng.emit();
  }
  /** Engine tick: finish a brake / backspin; with RESUME on, the deck winds back up to speed from where it stopped. */
  brakeTick() {
    const f = this.bfx;
    if (!f || this.ctx.currentTime < f.t + f.T) return;
    const pos = this.getPos();
    this.bfx = null; this.offset = pos; this.playing = false; this.killSrc();
    if (this.resume && pos < this.dur - 0.3) {
      this.play();
      if (this.src) { const t = this.ctx.currentTime, r = this.eff, R = 0.3, dist = ((r + 0.05) / 2) * R; this.src.playbackRate.setValueAtTime(0.05, t); this.src.playbackRate.linearRampToValueAtTime(r, t + R); this.t0 = t + R - dist / r; }
    }
    this.eng.emit();
  }
  setBrake(p: { brakeT?: number; spinT?: number; resume?: boolean }) {
    if (p.brakeT !== undefined) this.brakeT = clamp(p.brakeT, 0.2, 6);
    if (p.spinT !== undefined) this.spinT = clamp(p.spinT, 0.2, 4);
    if (p.resume !== undefined) this.resume = p.resume;
    this.eng.emit();
  }

  // ───────────── beat roll: loop a quantised slice, then rejoin the track where it would have been ─────────────
  /** A 4 ms dip around a jump so the cut cannot click. */
  private duck(fn: () => void) {
    const g = this.input.gain, c = this.ctx, t = c.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(1, t); g.linearRampToValueAtTime(0, t + 0.004);
    setTimeout(() => { try { fn(); } catch (e) { console.error(e); } const n = c.currentTime; g.cancelScheduledValues(n); g.setValueAtTime(0, n); g.linearRampToValueAtTime(1, n + 0.006); }, 6);
  }
  rollStart(div: number): boolean {
    if (!this.buf || !this.playing || this.bfx || this.scr || this.roll) return false;
    const g = this.grid, len = (g ? beatLen(g) : 0.5) * div, pos = this.getPos();
    if (this.dur < len + 0.05) return false;
    let st = pos;
    if (g) st = g.downbeat + Math.round((pos - g.downbeat) / len) * len; // nearest 1/div-beat boundary: quantised
    st = clamp(st, 0, this.dur - len - 0.01);
    this.roll = { t0: this.ctx.currentTime, p0: pos, r: this.eff, prev: { ...this.loop } };
    this.duck(() => { this.setLoop(st, st + len); this.seek(st, { fx: false }); });
    this.eng.emit();
    return true;
  }
  rollEnd() {
    const r = this.roll;
    if (!r) return;
    this.roll = null;
    const target = r.p0 + (this.ctx.currentTime - r.t0) * r.r;
    this.duck(() => {
      if (r.prev.on) this.setLoop(r.prev.s, r.prev.e); else this.exitLoop();
      this.seek(clamp(target, 0, Math.max(0, this.dur - 0.05)), { fx: false });
    });
    this.eng.emit();
  }

  // ───────────── scratch (drag on the waveform) ─────────────
  scratchStart() {
    if (!this.buf) return;
    this.cuePrev = false;
    this.scr = { was: this.playing, acc: 0, v: 0, t: performance.now(), grain: null };
    if (this.playing) this.pause();
  }
  /** Move the playhead by `ds` seconds of track time. */
  scratchMove(ds: number) { if (!this.scr || !this.buf) return; this.scr.acc += ds; this.offset = clamp(this.offset + ds, 0, Math.max(0, this.dur - 0.01)); }
  scratchTick(now: number) {
    const s = this.scr, b = this.buf;
    if (!s || !b) return;
    const dt = (now - s.t) / 1000;
    if (dt < 0.03) return;
    s.v = s.v * 0.35 + (s.acc / dt) * 0.65; s.acc = 0; s.t = now;
    const c = this.ctx;
    if (s.grain) { const g = s.grain; g.g.gain.cancelScheduledValues(c.currentTime); g.g.gain.setTargetAtTime(0, c.currentTime, 0.004); try { g.src.stop(c.currentTime + 0.03); } catch { /* done */ } s.grain = null; }
    const v = Math.abs(s.v);
    if (v < 0.04) return;
    const back = s.v < 0;
    if (back && !this.rev) this.makeRev();
    const src = c.createBufferSource(), g = c.createGain();
    src.buffer = back ? this.rev : b; src.playbackRate.value = clamp(v, 0.05, 6);
    g.gain.setValueAtTime(0, c.currentTime); g.gain.linearRampToValueAtTime(1, c.currentTime + 0.006);
    src.connect(g); g.connect(this.input);
    const off = back ? this.dur - this.offset : this.offset;
    try { src.start(0, clamp(off, 0, this.dur - 0.01), 0.12); } catch { /* out of range */ }
    s.grain = { src, g };
  }
  private makeRev() {
    const b = this.buf; if (!b) return;
    const r = this.ctx.createBuffer(b.numberOfChannels, b.length, b.sampleRate);
    for (let c = 0; c < b.numberOfChannels; c++) { const s = b.getChannelData(c), d = r.getChannelData(c); for (let i = 0, n = s.length; i < n; i++) d[i] = s[n - 1 - i]; }
    this.rev = r;
  }
  scratchEnd() {
    const s = this.scr; if (!s) return;
    if (s.grain) { try { s.grain.src.stop(); } catch { /* done */ } }
    this.scr = null;
    if (s.was) this.play(); else this.eng.emit();
  }
  get scratching() { return !!this.scr; }
}

// ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export class DJEngine {
  ctx!: AudioContext;
  master!: GainNode;
  /** both decks pass through here on the way to the master: the entrance song pulls it down so the decks keep playing, silently */
  deckBus!: GainNode;
  /** the DJ's own sound-effect buttons (air horn, rewind…) play into this, straight to the master: they stay audible over the entrance song */
  sfxOut!: GainNode;
  /** the song-request player has the room: Auto-DJ stands still until it is released */
  holdAuto = false;
  limiter!: DynamicsCompressorNode;
  /** last stage: a soft clipper that keeps the main output under full scale even when a limiter overshoots */
  clip!: WaveShaperNode;
  decks = {} as Record<DeckId, DeckUnit>;
  private anL!: AnalyserNode; private anR!: AnalyserNode;
  private bufL = new Float32Array(1024); private bufR = new Float32Array(1024);
  private sampOut!: GainNode;
  private recDest!: MediaStreamAudioDestinationNode;
  private recorder: MediaRecorder | null = null;
  private recStart = 0;
  private built = false;
  private stopTick: (() => void) | null = null;
  private lastResume = 0;
  private lastTick = performance.now();
  /** Called when the DJ moves the crossfader by hand (Auto-DJ hands control back / holds). */
  onUserCrossfade: (() => void) | null = null;
  private unsub: (() => void) | null = null;
  private dirty = false;
  private lastPublish = 0;
  x = 0.5; curve: XfCurve = 'smooth'; masterVol = 0.8; quant = true;
  private tr: { t0: number; x0: number; x1: number; dur: number; from: DeckUnit } | null = null;
  /** while Auto-DJ performs a transition it sets both channels' crossfader gains itself (the crossfader knob still travels for show) */
  private mixG: { A: number; B: number } | null = null;
  private onGesture = () => { void this.resume(); };

  /** Build the audio graph (idempotent). Safe to call before any user gesture; sound starts once the context runs. */
  ensure(): void {
    if (this.built) return;
    const ctx = sharedContext();
    this.ctx = ctx;
    output.init(ctx);
    this.master = ctx.createGain(); this.master.gain.value = this.masterVol;
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3; this.limiter.knee.value = 0; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.003; this.limiter.release.value = 0.12;
    this.clip = ctx.createWaveShaper(); this.clip.oversample = '2x';
    { const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= 0.85 ? a : 0.85 + 0.15 * Math.tanh((a - 0.85) / 0.15)); } this.clip.curve = c; } // transparent below 0.85, rounds peaks up to 1.0
    this.master.connect(this.limiter); this.limiter.connect(this.clip);
    this.clip.connect(output.mainInput);
    this.recDest = ctx.createMediaStreamDestination(); this.clip.connect(this.recDest);
    const sp = ctx.createChannelSplitter(2); this.anL = ctx.createAnalyser(); this.anR = ctx.createAnalyser(); this.anL.fftSize = this.anR.fftSize = 1024;
    this.clip.connect(sp); sp.connect(this.anL, 0); sp.connect(this.anR, 1);
    this.sampOut = ctx.createGain(); this.sampOut.gain.value = 0.7; this.sampOut.connect(this.master);
    this.deckBus = ctx.createGain(); this.deckBus.connect(this.master);
    this.sfxOut = ctx.createGain(); this.sfxOut.connect(this.master);
    this.decks = { A: new DeckUnit(this, 'A'), B: new DeckUnit(this, 'B') };
    this.built = true;
    this.applyXf();
    this.stopTick = startTicker(() => this.tick(), 25);
    this.unsub = useStore.subscribe(() => { for (const d of Object.values(this.decks)) d.onTrackUpdate(); });
    window.addEventListener('pointerdown', this.onGesture, { capture: true });
    window.addEventListener('keydown', this.onGesture, { capture: true });
    ctx.addEventListener('statechange', () => this.emit());
    useDJ.setState({ ready: true });
    void loadMemory();
    this.emit();
  }

  dispose() {
    if (!this.built) return;
    this.stopTick?.(); this.stopTick = null; this.unsub?.(); this.unsub = null;
    window.removeEventListener('pointerdown', this.onGesture, { capture: true });
    window.removeEventListener('keydown', this.onGesture, { capture: true });
    this.recorder?.stop();
    for (const d of Object.values(this.decks)) {
      d.clear();
      for (const n of [d.input, d.trimN, d.lo, d.mid, d.hi, d.hp, d.lp, d.pflGain, d.faderN, d.xfN, d.duckN, d.post, d.an, d.safe, ...d.fxs.flatMap((f) => [f.in, f.out])]) { try { n.disconnect(); } catch { /* gone */ } }
    }
    try { output.release(this.clip); this.master.disconnect(); this.limiter.disconnect(); this.clip.disconnect(); this.sampOut.disconnect(); this.deckBus.disconnect(); this.sfxOut.disconnect(); } catch { /* gone */ }
    this.built = false;
    useDJ.setState({ ready: false, A: emptyDeck('A'), B: emptyDeck('B') });
  }

  async resume() {
    if (!this.built) return;
    if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => undefined);
    this.emit();
  }

  deck(id: DeckId): DeckUnit { this.ensure(); return this.decks[id]; }

  // ───────────── loading ─────────────
  /** Decode `trackId` onto a deck. Resolves true when it is ready to play. */
  async load(id: DeckId, trackId: string): Promise<boolean> {
    this.ensure();
    const d = this.decks[id];
    const tr = useStore.getState().tracks[trackId];
    if (!tr) return false;
    const token = ++d.token;
    d.pause(); d.trackId = trackId; d.name = tr.title || tr.fileName; d.buf = null; d.wave = null;
    d.phase = 'loading'; d.note = 'Opening the file…'; d.error = '';
    this.emit();
    const fail = (msg: string) => { if (token !== d.token) return false; d.phase = 'error'; d.error = msg; d.note = ''; d.trackId = null; this.emit(); notify(`Deck ${id}: ${msg}`, 'error'); return false; };
    try {
      const blob = await getBlob(trackId);
      if (token !== d.token) return false;
      if (!blob) return fail('That file is no longer available. Re-import it to load it.');
      d.phase = 'decoding'; d.note = 'Decoding audio…'; this.emit();
      const bytes = await blob.arrayBuffer();
      let buf: AudioBuffer;
      try { buf = await this.ctx.decodeAudioData(bytes); } catch { return fail('This file could not be decoded by your browser.'); }
      if (token !== d.token) return false;
      d.note = 'Drawing the waveform…'; this.emit();
      const wave = await computeWaveform(buf, () => token !== d.token);
      if (!wave || token !== d.token) return false;
      await loadMemory();
      if (token !== d.token) return false;
      d.attach(trackId, buf, wave, tr.title || tr.fileName);
      useDJ.setState({ lastLoaded: id });
      prioritizeAnalysis(trackId);
      this.emit();
      return true;
    } catch (e) {
      return fail((e as Error)?.message || 'The track could not be loaded.');
    }
  }

  // ───────────── mixer ─────────────
  audible(id: DeckId): number {
    const g = (this.mixG ?? xfGains(this.x, this.curve))[id];
    return faderCurve(this.decks[id].fader) * g * Math.min(1, this.masterVol / 0.4);
  }
  /** Which deck an untargeted load should use, or null if both are live. */
  safeDeck(): DeckId | null {
    this.ensure();
    const lv = (id: DeckId) => ({ loaded: this.decks[id].loaded, playing: this.decks[id].playing, audible: this.audible(id) });
    return pickSafeDeck(lv('A'), lv('B'), useDJ.getState().lastLoaded);
  }
  applyXf() {
    const g = this.mixG ?? xfGains(this.x, this.curve), t = this.ctx.currentTime;
    for (const id of ['A', 'B'] as const) this.decks[id].xfN.gain.setTargetAtTime(g[id], t, 0.008);
    for (const id of ['A', 'B'] as const) this.decks[id].faderN.gain.setTargetAtTime(faderCurve(this.decks[id].fader), t, 0.01);
    this.emit();
  }
  setMixGains(g: { A: number; B: number } | null) { this.ensure(); this.mixG = g; this.applyXf(); }
  get mixGainsActive() { return !!this.mixG; }
  setCrossfader(x: number, fromUser = true) { this.ensure(); if (fromUser) { this.tr = null; this.onUserCrossfade?.(); } this.x = clamp(x, 0, 1); this.applyXf(); }
  setCurve(c: XfCurve) { this.ensure(); this.curve = c; this.applyXf(); }
  setMaster(v: number) { this.ensure(); this.masterVol = clamp(v, 0, 1.5); this.master.gain.setTargetAtTime(this.masterVol, this.ctx.currentTime, 0.01); this.emit(); }
  setQuant(on: boolean) { this.quant = on; useDJ.getState().setUi({ quant: on }); }

  /** Slide the crossfader to the other deck over 8 s, starting (and syncing) that deck if needed. */
  autoMix() {
    this.ensure();
    if (this.tr) { this.tr = null; this.emit(); return; }
    const A = this.decks.A, B = this.decks.B;
    const from = this.x < 0.5 ? A : B, to = from === A ? B : A;
    if (!to.loaded) { notify(`Load a track onto Deck ${to.id} first.`); return; }
    if (!from.playing && !to.playing) { notify('Press play on a deck first.'); return; }
    if (!to.playing) { if (from.grid && to.grid) to.engageSync(); to.play(); } else if (!from.playing) from.play();
    this.tr = { t0: performance.now(), x0: this.x, x1: to === B ? 1 : 0, dur: 8000, from };
    this.emit();
  }

  // ───────────── effects / sampler / recording ─────────────
  /** Emergency dry: every effect off on both decks and its tail cleared. A brake or backspin in progress is left alone. */
  fxDry() {
    this.ensure();
    for (const d of Object.values(this.decks)) { for (const f of d.fxs) { try { f.hardDry(); } catch (e) { console.error(e); } } }
    notify('All effects bypassed: both decks dry.');
    this.emit();
  }
  /** Is any effect switched on (for the ALL DRY indicator)? */
  fxActive(): boolean { return this.built && Object.values(this.decks).some((d) => d.fxs.some((f) => f.on)); }
  triggerSample(i: number) { this.ensure(); void this.resume(); playSample(this.ctx, this.sampOut, i); }
  /** A sampler hit at a set level (used by Auto-DJ for impacts and the odd air-horn). */
  fireSample(i: number, level: number, at?: number) {
    this.ensure();
    const g = this.ctx.createGain(); g.gain.value = clamp(level, 0, 1.5); g.connect(this.sampOut);
    playSample(this.ctx, g, i, at);
    setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, 4000);
  }
  /** Riser ending at audio-clock time `end`, and a drum bridge starting at `t`: both go to the sampler bus, below the master limiter. */
  fireRiser(end: number, secs: number, level = 0.5) { this.ensure(); riser(this.ctx, this.sampOut, Math.max(this.ctx.currentTime, end - secs), Math.min(secs, end - this.ctx.currentTime), level); }
  fireBridge(t: number, bpm: number, beats: number, level = 0.6) { this.ensure(); drumBridge(this.ctx, this.sampOut, Math.max(this.ctx.currentTime, t), bpm, beats, level); }
  setSampleVol(v: number) { this.ensure(); this.sampOut.gain.value = clamp(v, 0, 1.5); }
  recordingSeconds(): number { return this.recorder ? (performance.now() - this.recStart) / 1000 : 0; }
  toggleRecording() {
    this.ensure();
    if (this.recorder) { this.recorder.stop(); return; }
    if (typeof MediaRecorder === 'undefined') { notify('This browser cannot record the mix.', 'error'); return; }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(this.recDest.stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `dummybeat-mix-${new Date().toISOString().replace(/[:.]/g, '-')}.webm`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.recorder = null; this.emit(); notify('Mix saved to your downloads.');
    };
    rec.start(); this.recorder = rec; this.recStart = performance.now(); this.emit();
  }

  // ───────────── meters ─────────────
  masterLevels(): { l: number; r: number } {
    if (!this.built) return { l: 0, r: 0 };
    const peak = (an: AnalyserNode, b: Float32Array<ArrayBuffer>) => { an.getFloatTimeDomainData(b); let p = 0; for (let i = 0; i < b.length; i++) { const a = Math.abs(b[i]); if (a > p) p = a; } return p; };
    return { l: peak(this.anL, this.bufL), r: peak(this.anR, this.bufR) };
  }

  // ───────────── console-wide helpers used by Autopilot / other screens ─────────────
  positions(): { A: number; B: number } { return this.built ? { A: this.decks.A.getPos(), B: this.decks.B.getPos() } : { A: 0, B: 0 }; }
  pauseAll() { if (this.built) { this.decks.A.pause(); this.decks.B.pause(); } }
  /** Fade the master out over `secs`, then pause both decks and restore the master volume. */
  fadeOut(secs: number) {
    if (!this.built) return;
    const s = Math.max(0.05, secs), g = this.master.gain, v0 = this.masterVol, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(v0, t); g.linearRampToValueAtTime(0, t + s);
    setTimeout(() => { this.pauseAll(); const n = this.ctx.currentTime; g.cancelScheduledValues(n); g.setValueAtTime(v0, n); }, s * 1000 + 60);
  }

  // ───────────── state publishing ─────────────
  /** Mirror state to React (coalesced to one update per tick of the event loop). */
  emit() {
    if (!this.built || this.dirty) return;
    this.dirty = true;
    queueMicrotask(() => { this.dirty = false; this.flush(); });
  }
  private flush() {
    if (!this.built) return;
    const d = this.decks, cur = useDJ.getState();
    // Keep the old object when nothing in it changed, so only the panel that really changed re-renders.
    const A = keep(cur.A, d.A.snap(this.audible('A'))), B = keep(cur.B, d.B.snap(this.audible('B')));
    const mixer = keep(cur.mixer, { x: this.x, curve: this.curve, master: this.masterVol, autoMix: !!this.tr, recording: !!this.recorder, audio: this.ctx.state === 'running' ? 'running' : 'suspended' } as MixerSnap);
    if (A !== cur.A || B !== cur.B || mixer !== cur.mixer) useDJ.setState({ A, B, mixer });
    // The wider app only needs this when a deck starts/stops/loads or the crossfader moves; otherwise the 400 ms tick is enough.
    const key = `${d.A.trackId}|${d.A.playing}|${d.A.loaded}|${d.B.trackId}|${d.B.playing}|${d.B.loaded}|${this.x}`;
    if (key !== this.pubKey || performance.now() - this.lastPublish > 400) { this.pubKey = key; this.publishView(); }
  }
  private pubKey = '';
  /** The rest of DUMMY BEAT (recommendations, Autopilot) reads what the decks are doing from the view store. */
  private publishView() {
    this.lastPublish = performance.now();
    const slot = (u: DeckUnit) => ({ id: u.trackId, playing: u.playing, loaded: u.loaded, name: u.name, pos: u.getPos(), dur: u.dur, rate: u.rate });
    useView.getState().setDecks({ ready: true, x: this.x, A: slot(this.decks.A), B: slot(this.decks.B) });
  }

  private tick() {
    const now = performance.now();
    const { A, B } = this.decks;
    const dt = Math.min(0.25, Math.max(0.001, (now - this.lastTick) / 1000)); this.lastTick = now;
    A.scratchTick(now); B.scratchTick(now);
    A.ease(dt); B.ease(dt);
    for (const d of [A, B]) { d.brakeTick(); for (const f of d.fxs) f.update(); }
    if (A.sync) A.followTempo();
    if (B.sync) B.followTempo();
    if (this.tr) {
      const p = clamp((now - this.tr.t0) / this.tr.dur, 0, 1), e = p * p * (3 - 2 * p);
      this.x = this.tr.x0 + (this.tr.x1 - this.tr.x0) * e;
      this.applyXf();
      if (p >= 1) { const f = this.tr.from; this.tr = null; f.pause(); notify(`Mix done: Deck ${f.id} stopped. Load the next track on it.`); this.emit(); }
    }
    // a browser can suspend the audio clock (device change, power saving): wake it again while anything is playing
    if (this.ctx.state !== 'running' && (A.playing || B.playing) && now - this.lastResume > 1000) { this.lastResume = now; void this.ctx.resume().catch(() => undefined); }
    if (now - this.lastPublish > 400) this.publishView();
  }
}

/** Deep-compare two plain snapshots; return the previous one when equal so React sees no change. */
function keep<T>(prev: T, next: T): T {
  const eq = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!eq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
    return true;
  };
  return eq(prev, next) ? prev : next;
}

export const dj = new DJEngine();

/** Formatting helper used by the deck display. */
export const barBeatText = (deck: DeckUnit, t: number): string => {
  const g = deck.grid;
  const bb = g ? barBeat(g, t) : null;
  return bb ? `${bb.bar}.${bb.beat}` : '–';
};
