import { create } from 'zustand';
import { idb, safe } from '../../lib/db';
import { dj } from './engine';
import { beatLen } from './grid';
import type { DeckId } from './safe';
import { startTicker } from './ticker';
import { KITS, renderVoice, VOICES, VOICE_NAME, type KitId, type Voice } from './drumsynth';

/**
 * A playable drum instrument. Every pad is its own sample (rendered once per kit into an AudioBuffer ahead of time); a hit is
 * "start this buffer now" on the shared audio clock, with no React, no decoding and no allocation beyond one source node.
 * The drums have their own bus (pads → soft compressor → drum volume/mute → the deck limiter), so the drum volume never moves
 * a deck and a pile of simultaneous hits cannot clip. Decks are never touched.
 */
export const PADS: Voice[] = [...VOICES];
export const PAD_COUNT = PADS.length;
export const padName = (i: number) => VOICE_NAME[PADS[i]];
export const DEFAULT_KEYS = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyR', 'KeyK', 'KeyL', 'KeyT', 'KeyE', 'KeyQ', 'KeyW'];
// order of PADS: kick snare clap chat ohat ltom htom rim crash ride perc shaker conga bongo
export const keyLabel = (code: string) => (code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : code.replace('Semicolon', ';').replace('Comma', ',').replace('Period', '.').replace('Slash', '/').replace('Quote', "'").replace('Bracket', '[').replace('Backquote', '`'));

export interface Slot { id: string; name: string; steps: 16 | 32; bpm: number; swing: number; kit: KitId; pattern: number[][] }
interface Lock { on: boolean; deck: 'auto' | DeckId; div: 1 | 2 | 4 }
interface Seq { playing: boolean; rec: boolean; bpm: number; swing: number; steps: 16 | 32 }

interface DrumsState {
  open: boolean;
  keysOn: boolean;
  kit: KitId;
  master: number;
  muted: boolean;
  padVol: number[];
  padMute: boolean[];
  keymap: string[];
  velMode: 'fixed' | 'position';
  lock: Lock;
  mode: 'play' | 'pattern';
  sel: number;
  learn: number | null;
  custom: (string | null)[];
  seq: Seq;
  pattern: number[][];
  slots: Slot[];
  loading: boolean;
}

const PREF = 'afterbeat.drums', SLOTS = 'afterbeat.drums.slots';
const emptyPattern = (steps = 32): number[][] => Array.from({ length: PAD_COUNT }, () => new Array(steps).fill(0));
function load<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d, ...JSON.parse(v) } : d; } catch { return d; } }
const saved = load<Partial<DrumsState>>(PREF, {});
function loadSlots(): Slot[] { try { return JSON.parse(localStorage.getItem(SLOTS) || '[]'); } catch { return []; } }

export const useDrums = create<DrumsState>(() => ({
  open: false,
  keysOn: true,
  kit: (saved.kit as KitId) ?? 'acoustic',
  master: saved.master ?? 0.85,
  muted: false,
  padVol: saved.padVol?.length === PAD_COUNT ? saved.padVol : new Array(PAD_COUNT).fill(1),
  padMute: new Array(PAD_COUNT).fill(false),
  keymap: saved.keymap?.length === PAD_COUNT ? saved.keymap : DEFAULT_KEYS.slice(),
  velMode: saved.velMode ?? 'position',
  lock: { on: false, deck: 'auto', div: 4, ...(saved.lock ?? {}) },
  mode: 'play',
  sel: 0,
  learn: null,
  custom: new Array(PAD_COUNT).fill(null),
  seq: { bpm: 120, swing: 0, steps: 16, ...(saved.seq ?? {}), playing: false, rec: false } as Seq,
  pattern: emptyPattern(),
  slots: loadSlots(),
  loading: false,
}));
const st = () => useDrums.getState();
const set = (p: Partial<DrumsState>) => useDrums.setState(p);
function persist() {
  const s = st();
  try { localStorage.setItem(PREF, JSON.stringify({ kit: s.kit, master: s.master, padVol: s.padVol, keymap: s.keymap, velMode: s.velMode, lock: s.lock, seq: { bpm: s.seq.bpm, swing: s.seq.swing, steps: s.seq.steps } })); } catch { /* private mode */ }
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input:not([type=range]):not([type=checkbox]):not([type=button]), textarea, [contenteditable="true"]');

type HitListener = (pad: number, vel: number) => void;
interface Active { src: AudioBufferSourceNode; g: GainNode }

class DrumMachine {
  private built = false;
  private ctx!: AudioContext;
  private pads: GainNode[] = [];
  private bus!: GainNode;
  private cache = new Map<string, AudioBuffer>();
  private customBuf: (AudioBuffer | null)[] = new Array(PAD_COUNT).fill(null);
  private active: (Active | null)[] = new Array(PAD_COUNT).fill(null);
  private listeners = new Set<HitListener>();
  private stopTick: (() => void) | null = null;
  private queue: { t: number; idx: number }[] = [];
  private idx = 0; private nextTime = 0; private lastN: number | null = null; private wasSynced = false;
  private keysInstalled = false;

  // ───────────── graph / samples ─────────────
  ensure() {
    if (this.built) return;
    dj.ensure();
    const ctx = (this.ctx = dj.ctx);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.002; comp.release.value = 0.12;
    this.bus = ctx.createGain();
    comp.connect(this.bus); this.bus.connect(dj.limiter);
    for (let i = 0; i < PAD_COUNT; i++) { const g = ctx.createGain(); g.connect(comp); this.pads.push(g); }
    this.built = true;
    this.applyLevels();
    void this.preload(st().kit);
    void this.loadCustom();
    this.installKeys();
  }

  private buf(kit: KitId, v: Voice): AudioBuffer {
    const k = `${kit}:${v}`; let b = this.cache.get(k);
    if (!b) {
      const d = renderVoice(kit, v, this.ctx.sampleRate);
      b = this.ctx.createBuffer(1, d.length, this.ctx.sampleRate);
      b.copyToChannel(d as Float32Array<ArrayBuffer>, 0);
      this.cache.set(k, b);
    }
    return b;
  }
  /** Render a whole kit ahead of time, one voice per turn of the event loop so the page never stalls. */
  async preload(kit: KitId) {
    set({ loading: true });
    for (const v of VOICES) { this.buf(kit, v); await new Promise((r) => setTimeout(r, 0)); }
    if (st().kit === kit) set({ loading: false });
  }
  async setKit(kit: KitId) {
    this.ensure();
    set({ kit }); persist();
    await this.preload(kit);
  }

  private async loadCustom() {
    for (let i = 0; i < PAD_COUNT; i++) {
      const rec = await safe(idb.get<{ name: string; bytes: ArrayBuffer }>('kv', `drumsample:${i}`));
      if (!rec) continue;
      try { this.customBuf[i] = await this.ctx.decodeAudioData(rec.bytes.slice(0)); const c = st().custom.slice(); c[i] = rec.name; set({ custom: c }); } catch { /* unreadable: the pad keeps its kit sound */ }
    }
  }
  async loadSample(pad: number, file: File): Promise<string | null> {
    this.ensure();
    try {
      const bytes = await file.arrayBuffer();
      const buf = await this.ctx.decodeAudioData(bytes.slice(0));
      if (buf.duration > 15) return 'That file is longer than 15 s: use a short drum sample.';
      this.customBuf[pad] = buf;
      const c = st().custom.slice(); c[pad] = file.name; set({ custom: c });
      void safe(idb.put('kv', { name: file.name, bytes }, `drumsample:${pad}`));
      return null;
    } catch { return 'That file could not be decoded as audio.'; }
  }
  resetSample(pad: number) {
    this.customBuf[pad] = null;
    const c = st().custom.slice(); c[pad] = null; set({ custom: c });
    void safe(idb.delete('kv', `drumsample:${pad}`));
  }

  // ───────────── levels ─────────────
  applyLevels() {
    if (!this.built) return;
    const s = st(), t = this.ctx.currentTime;
    this.bus.gain.cancelScheduledValues(t);
    this.bus.gain.setTargetAtTime(s.muted ? 0 : s.master, t, 0.004);
    for (let i = 0; i < PAD_COUNT; i++) this.pads[i].gain.setTargetAtTime(s.padMute[i] ? 0 : s.padVol[i], t, 0.004);
  }
  setMaster(v: number) { set({ master: clamp(v, 0, 1.2) }); this.applyLevels(); persist(); }
  setMuted(m: boolean) { set({ muted: m }); this.applyLevels(); }
  setPadVol(i: number, v: number) { const a = st().padVol.slice(); a[i] = clamp(v, 0, 1.5); set({ padVol: a }); this.applyLevels(); persist(); }
  setPadMute(i: number, m: boolean) { const a = st().padMute.slice(); a[i] = m; set({ padMute: a }); this.applyLevels(); }

  // ───────────── playing ─────────────
  onHit(cb: HitListener) { this.listeners.add(cb); return () => { this.listeners.delete(cb); }; }

  /** The deck the drums follow when LOCK is on. */
  lockDeck() {
    const s = st().lock;
    if (!this.built) return null;
    const A = dj.decks.A, B = dj.decks.B;
    if (s.deck !== 'auto') return dj.decks[s.deck];
    const pl = [A, B].filter((d) => d.playing && d.grid);
    if (!pl.length) return null;
    return pl.length === 1 ? pl[0] : (dj.audible('A') >= dj.audible('B') ? A : B);
  }
  /** Time to start a hand-played hit. Normally "now". With LOCK on it is nudged onto the deck's beat grid, but never by more than 45 ms. */
  private when(): number {
    const now = this.ctx.currentTime, lock = st().lock;
    if (!lock.on) return now;
    const d = this.lockDeck(), g = d?.grid;
    if (!d || !g || !d.playing) return now;
    const stepFile = beatLen(g) / lock.div, k = (d.getPos() - g.downbeat) / stepFile, frac = k - Math.floor(k);
    if (frac < 0.5) return now;                       // just after a grid line: it is already as close as it can be
    const wait = ((1 - frac) * stepFile) / Math.max(0.1, d.rate);
    return wait <= 0.045 ? now + wait : now;
  }

  /** Hit a pad. `at` = audio-clock time (sequencer); hand-played hits leave it out and start immediately. */
  hit(pad: number, vel = 0.9, at?: number) {
    if (!this.built) this.ensure();
    const ctx = this.ctx, voice = PADS[pad];
    if (ctx.state !== 'running') void ctx.resume();
    const b = this.customBuf[pad] ?? this.buf(st().kit, voice);
    const now = ctx.currentTime;
    const t = Math.max(now, at ?? this.when());
    const g = ctx.createGain();
    g.gain.value = 0.15 + 0.85 * clamp(vel, 0, 1);
    const src = ctx.createBufferSource(); src.buffer = b;
    src.connect(g); g.connect(this.pads[pad]);
    // a pad is monophonic: hitting it again lets the previous hit go out quickly instead of piling up
    this.release(pad, t);
    if (voice === 'chat') this.release(PADS.indexOf('ohat'), t);   // closed hat chokes the open hat
    src.start(t);
    const a: Active = { src, g };
    this.active[pad] = a;
    src.onended = () => { if (this.active[pad] === a) this.active[pad] = null; try { g.disconnect(); } catch { /* gone */ } };
    if (at === undefined) {
      for (const f of this.listeners) f(pad, vel);
      if (st().seq.rec && st().seq.playing) this.record(pad, vel, t);
    } else {
      const ms = Math.max(0, (t - now) * 1000);
      setTimeout(() => { for (const f of this.listeners) f(pad, vel); }, ms);
    }
  }
  private release(pad: number, t: number) {
    const a = this.active[pad]; if (!a) return;
    a.g.gain.cancelScheduledValues(t);
    a.g.gain.setTargetAtTime(0, t, 0.006);
    try { a.src.stop(t + 0.05); } catch { /* already stopped */ }
  }

  // ───────────── keyboard ─────────────
  claims(e: KeyboardEvent): boolean {
    const s = st();
    return s.open && s.keysOn && !e.ctrlKey && !e.metaKey && !e.altKey && (s.keymap.includes(e.code) || e.code === 'Backquote');
  }
  private installKeys() {
    if (this.keysInstalled) return;
    this.keysInstalled = true;
    window.addEventListener('keydown', (e) => {
      const s = st();
      if (!s.open || !s.keysOn || typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (s.learn !== null) {
        e.preventDefault(); e.stopPropagation();
        if (e.code === 'Escape') { set({ learn: null }); return; }
        const km = s.keymap.map((c, i) => (c === e.code && i !== s.learn ? '' : c)); km[s.learn] = e.code;
        set({ keymap: km, learn: null }); persist();
        return;
      }
      if (e.code === 'Backquote') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) this.setMuted(!s.muted); return; }
      const pad = s.keymap.indexOf(e.code);
      if (pad < 0) return;
      e.preventDefault(); e.stopPropagation(); // no browser shortcut, page scroll or app shortcut (like H = history) while performing
      if (e.repeat) return;               // holding a key does not machine-gun; every separate press registers
      this.hit(pad, e.shiftKey ? 0.5 : 0.95);
    }, { capture: true });
  }

  // ───────────── pattern / sequencer ─────────────
  toggleStep(pad: number, step: number) {
    const p = st().pattern.map((r) => r.slice()); p[pad][step] = p[pad][step] > 0 ? 0 : 0.9;
    set({ pattern: p });
  }
  clearPattern() { set({ pattern: emptyPattern() }); }
  setSeq(p: Partial<Seq>) { set({ seq: { ...st().seq, ...p } }); persist(); }
  setLock(p: Partial<Lock>) { set({ lock: { ...st().lock, ...p } }); persist(); }

  startSeq() {
    this.ensure();
    if (st().seq.playing) return;
    void this.ctx.resume();
    this.idx = 0; this.nextTime = this.ctx.currentTime + 0.06; this.lastN = null; this.queue = [];
    set({ seq: { ...st().seq, playing: true } });
    this.stopTick = startTicker(() => this.schedule(), 25);
  }
  stopSeq() {
    this.stopTick?.(); this.stopTick = null; this.queue = [];
    set({ seq: { ...st().seq, playing: false, rec: false } });
  }
  toggleRec() {
    const s = st().seq;
    if (s.rec) { set({ seq: { ...s, rec: false } }); return; }
    set({ seq: { ...s, rec: true } });
    if (!s.playing) this.startSeq();
  }
  private record(pad: number, vel: number, t: number) {
    let best = -1, bd = Infinity;
    for (const q of this.queue) { const d = Math.abs(q.t - t); if (d < bd) { bd = d; best = q.idx; } }
    if (best < 0) return;
    const p = st().pattern.map((r) => r.slice()); p[pad][best] = Math.max(0.3, vel);
    set({ pattern: p });
  }
  private step(idx: number, t: number) {
    const p = st().pattern;
    for (let pad = 0; pad < PAD_COUNT; pad++) { const v = p[pad][idx]; if (v > 0) this.hit(pad, v, t); }
    this.queue.push({ t, idx });
    const old = this.ctx.currentTime - 0.6;
    while (this.queue.length && this.queue[0].t < old) this.queue.shift();
  }
  private schedule() {
    const s = st(), ctx = this.ctx, horizon = ctx.currentTime + 0.14, steps = s.seq.steps;
    const d = s.lock.on ? this.lockDeck() : null, g = d?.grid;
    if (d && g && d.playing) {
      // locked: steps are 16ths of the deck's own beat grid, so the pattern follows its tempo and stays on its bars
      const stepFile = beatLen(g) / 4, rate = Math.max(0.1, d.rate), pos = d.getPos();
      if (!this.wasSynced || this.lastN === null) this.lastN = Math.ceil((pos - g.downbeat) / stepFile - 0.001) - 1;
      this.wasSynced = true;
      for (let guard = 0; guard < 8; guard++) {
        const n: number = (this.lastN as number) + 1;
        const swing = n % 2 ? s.seq.swing * 0.5 * stepFile : 0;
        const t = ctx.currentTime + (g.downbeat + n * stepFile + swing - d.getPos()) / rate;
        if (t >= horizon) break;
        this.lastN = n;
        if (t >= ctx.currentTime - 0.01) this.step(((n % steps) + steps) % steps, Math.max(t, ctx.currentTime));
      }
      return;
    }
    if (this.wasSynced) { this.wasSynced = false; this.nextTime = ctx.currentTime + 0.06; }
    const stepDur = 60 / s.seq.bpm / 4;
    for (let guard = 0; guard < 8 && this.nextTime < horizon; guard++) {
      this.step(this.idx, this.nextTime + (this.idx % 2 ? s.seq.swing * 0.5 * stepDur : 0));
      this.nextTime += stepDur; this.idx = (this.idx + 1) % steps;
    }
  }
  /** Step the playhead is on right now (-1 when stopped), read by the pattern view every frame. */
  currentStep(): number {
    if (!this.built || !st().seq.playing) return -1;
    const now = this.ctx.currentTime; let cur = -1;
    for (const q of this.queue) if (q.t <= now) cur = q.idx;
    return cur;
  }
  deckBpm(): number { const d = this.lockDeck(); return d?.grid ? d.bpm : 0; }

  // ───────────── saved patterns ─────────────
  saveSlot(name: string) {
    const s = st();
    const slot: Slot = { id: String(Date.now()), name: name.trim() || `Pattern ${s.slots.length + 1}`, steps: s.seq.steps, bpm: s.seq.bpm, swing: s.seq.swing, kit: s.kit, pattern: s.pattern.map((r) => r.slice()) };
    const slots = [...s.slots, slot].slice(-12);
    set({ slots }); try { localStorage.setItem(SLOTS, JSON.stringify(slots)); } catch { /* full */ }
  }
  loadSlot(id: string) {
    const sl = st().slots.find((x) => x.id === id); if (!sl) return;
    const p = emptyPattern(); sl.pattern.forEach((r, i) => r.forEach((v, j) => { if (p[i] && j < 32) p[i][j] = v; }));
    set({ pattern: p, seq: { ...st().seq, steps: sl.steps, bpm: sl.bpm, swing: sl.swing } });
    if (sl.kit !== st().kit) void this.setKit(sl.kit);
  }
  deleteSlot(id: string) { const slots = st().slots.filter((x) => x.id !== id); set({ slots }); try { localStorage.setItem(SLOTS, JSON.stringify(slots)); } catch { /* full */ } }
  setOpen(open: boolean) { if (open) this.ensure(); set({ open }); }
}

export const drums = new DrumMachine();
export { KITS };
