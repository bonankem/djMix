import { create } from 'zustand';
import { cleanDevices, isPresent, previewBlockedReason, sameDevice, type OutDevice, type SinkState } from './outputLogic';

/**
 * Output routing.
 *
 *   Auto-DJ master ─┐
 *   Deck master ────┴→ mainBus ──→ ctx.destination ................ MAIN output  (AudioContext.setSinkId)
 *                        └─ master tap (cue/master mix) ─┐
 *   deck PFL (pre-fader listen) → pfl gain ──────────────┤
 *   private preview ─────────────────────────────────────┴→ cue sum → headphone volume → MediaStreamDestination
 *                                                                          → <audio>.setSinkId  HEADPHONES
 *
 * One AudioContext drives both outputs, so the two paths share a clock. The headphone path adds the latency of the
 * MediaStream/<audio> hop plus whatever the Bluetooth device adds, so a preview is *not* sample-locked to the main
 * output (fine for auditioning, not for beat-matching by ear).
 *
 * Fallback for browsers that cannot pick devices: "split mode" puts the main mix on the LEFT channel and the preview
 * on the RIGHT channel of one stereo output (use with a splitter cable). Both are mono in that mode.
 */

type SinkCtx = AudioContext & { setSinkId?: (id: string) => Promise<void>; outputLatency?: number };
type SinkEl = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

export const caps = {
  mainSink: typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype,
  hpSink: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
  picker: typeof navigator !== 'undefined' && !!navigator.mediaDevices && 'selectAudioOutput' in navigator.mediaDevices,
  secure: typeof window !== 'undefined' ? window.isSecureContext : true,
};

export interface OutState {
  devices: OutDevice[];
  labelsHidden: boolean;
  mainId: string; // 'default' or a device id
  hpId: string; // '' = none
  split: boolean;
  hpVolume: number;
  monitorMain: boolean; // true while any of the main mix is audible in the headphones (cueMix > 0)
  /** Headphone CUE / MASTER blend: 0 = only cued decks and previews, 1 = only the main mix (equal-power in between). */
  cueMix: number;
  mainState: SinkState;
  hpState: SinkState;
  message: string;
  previewId: string | null;
}

const KEY = 'afterbeat.outputs';
function loadSaved(): Partial<OutState> {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}
function persist(s: OutState) {
  try { localStorage.setItem(KEY, JSON.stringify({ mainId: s.mainId, hpId: s.hpId, split: s.split, hpVolume: s.hpVolume, cueMix: s.cueMix })); } catch { /* private mode */ }
}

const saved = typeof localStorage !== 'undefined' ? loadSaved() : {};
export const useOutput = create<OutState>(() => ({
  devices: [], labelsHidden: false,
  mainId: saved.mainId ?? 'default', hpId: saved.hpId ?? '', split: saved.split ?? false,
  hpVolume: saved.hpVolume ?? 0.8, monitorMain: (saved.cueMix ?? (saved.monitorMain ? 0.5 : 0)) > 0, cueMix: saved.cueMix ?? (saved.monitorMain ? 0.5 : 0),
  mainState: 'default', hpState: 'none', message: '', previewId: null,
}));
const get = useOutput.getState;
const set = useOutput.setState;

function friendly(e: unknown): string {
  const n = (e as { name?: string })?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'The browser needs permission to use that device — press “Allow device access”.';
  if (n === 'NotFoundError' || n === 'AbortError') return 'That device was not found. Is it connected?';
  return (e as Error)?.message || 'The output could not be opened.';
}

class OutputManager {
  private ctx: SinkCtx | null = null;
  /** Every engine's master output sums here; this is what reaches the speakers. */
  private mainBus!: GainNode;
  private masterTap!: GainNode;
  private pflGain!: GainNode;
  private pflIn!: GainNode;
  private previewGain!: GainNode;
  private cueSum!: GainNode;
  private hpVol!: GainNode;
  private hpDest!: MediaStreamAudioDestinationNode;
  private hpEl: SinkEl | null = null;
  private sm: GainNode | null = null;
  private sh: GainNode | null = null;
  private merger: ChannelMergerNode | null = null;
  private pv: { el: HTMLAudioElement; url: string; src: MediaElementAudioSourceNode; token: number } | null = null;
  private pToken = 0;
  private onState = () => {
    const c = this.ctx;
    if (c && c.state !== 'running') void c.resume().catch(() => undefined); // device change / OS interruption
  };
  private onSink = () => { void this.refreshDevices().then(() => this.applySinks()); };

  state = get;

  /** Build the shared routing on `ctx` (idempotent). Engines then connect their master to `mainInput`. */
  init(ctx: AudioContext) {
    if (this.ctx === ctx && this.mainBus) return;
    this.detach();
    this.ctx = ctx as SinkCtx;
    this.mainBus = ctx.createGain();
    this.masterTap = ctx.createGain();
    this.pflIn = ctx.createGain();
    this.pflGain = ctx.createGain();
    this.previewGain = ctx.createGain();
    this.cueSum = ctx.createGain();
    this.hpVol = ctx.createGain(); this.hpVol.gain.value = get().hpVolume;
    this.applyCueMix(false);
    this.mainBus.connect(this.masterTap); this.masterTap.connect(this.cueSum);
    this.pflIn.connect(this.pflGain); this.pflGain.connect(this.cueSum);
    this.previewGain.connect(this.cueSum);
    this.cueSum.connect(this.hpVol);
    this.hpDest = ctx.createMediaStreamDestination();
    this.hpVol.connect(this.hpDest);
    const el = new Audio() as SinkEl;
    el.srcObject = this.hpDest.stream;
    this.hpEl = el;
    this.routeMain();
    ctx.addEventListener('statechange', this.onState);
    ctx.addEventListener('sinkchange' as keyof BaseAudioContextEventMap, this.onSink);
    void this.refreshDevices().then(() => this.applySinks());
  }

  /** Auto-DJ compatibility: initialise and feed `end` into the main bus. */
  attach(ctx: AudioContext, end: AudioNode) { this.init(ctx); end.connect(this.mainBus); }
  /** Stop feeding the main bus from `end` (an engine shutting down). The routing itself stays. */
  release(end: AudioNode) { try { end.disconnect(this.mainBus); } catch { /* not connected */ } }
  get mainInput(): GainNode { return this.mainBus; }
  /** Deck pre-fader-listen sends connect here; they reach the headphones only. */
  get pflInput(): GainNode { return this.pflIn; }

  detach() {
    this.stopPreview();
    const c = this.ctx;
    if (c) { c.removeEventListener('statechange', this.onState); c.removeEventListener('sinkchange' as keyof BaseAudioContextEventMap, this.onSink); }
    for (const n of [this.mainBus, this.masterTap, this.pflIn, this.pflGain, this.previewGain, this.cueSum, this.hpVol, this.sm, this.sh, this.merger]) { try { n?.disconnect(); } catch { /* gone */ } }
    if (this.hpEl) { this.hpEl.pause(); this.hpEl.srcObject = null; }
    this.hpEl = null; this.sm = this.sh = null; this.merger = null; this.ctx = null;
  }

  /** Master → system output, or (split mode) master LEFT / preview RIGHT on one stereo output. */
  private routeMain() {
    const ctx = this.ctx, end = this.mainBus;
    if (!ctx || !end) return;
    try { end.disconnect(ctx.destination); } catch { /* not connected */ }
    if (this.sm) { try { end.disconnect(this.sm); } catch { /* */ } }
    if (this.sh) { try { this.hpVol.disconnect(this.sh); } catch { /* */ } }
    if (get().split) {
      if (!this.merger) {
        const mono = () => { const g = ctx.createGain(); g.channelCount = 1; g.channelCountMode = 'explicit'; return g; };
        this.sm = mono(); this.sh = mono();
        this.merger = ctx.createChannelMerger(2);
        this.sm.connect(this.merger, 0, 0); this.sh.connect(this.merger, 0, 1);
        this.merger.connect(ctx.destination);
      }
      end.connect(this.sm!); this.hpVol.connect(this.sh!);
    } else {
      end.connect(ctx.destination);
    }
  }

  // ───────────── devices ─────────────
  async refreshDevices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const outs = all.filter((d) => d.kind === 'audiooutput');
      set({ devices: cleanDevices(outs), labelsHidden: outs.length > 0 && outs.every((d) => !d.label) });
    } catch { set({ devices: [] }); }
  }

  /** Apply the chosen devices; report disconnects/reconnects. */
  async applySinks() {
    if (!this.ctx) return;
    const before = get();
    await this.applyMain();
    await this.applyHp();
    this.syncHpEl();
    const after = get();
    const wasOk = (s: SinkState) => s === 'ok' || s === 'default';
    let msg = '';
    if (wasOk(before.mainState) && after.mainState === 'missing') msg = 'The main speaker disconnected. Music keeps playing on the system default output until it returns.';
    else if (before.mainState === 'missing' && after.mainState === 'ok') msg = 'Main speaker reconnected.';
    if (before.hpState === 'ok' && after.hpState === 'missing') { msg = (msg ? msg + ' ' : '') + 'Headphones disconnected — preview stopped.'; this.stopPreview(); }
    else if (before.hpState === 'missing' && after.hpState === 'ok') msg = (msg ? msg + ' ' : '') + 'Headphones reconnected.';
    if (msg) set({ message: msg });
  }

  private async applyMain() {
    const s = get(), ctx = this.ctx;
    if (!ctx) return;
    if (!caps.mainSink || !ctx.setSinkId) { set({ mainState: s.mainId === 'default' ? 'default' : 'unsupported' }); return; }
    const present = isPresent(s.mainId, s.devices);
    try {
      await ctx.setSinkId(present && s.mainId !== 'default' ? s.mainId : '');
      set({ mainState: s.mainId === 'default' ? 'default' : present ? 'ok' : 'missing' });
    } catch (e) { set({ mainState: 'error', message: friendly(e) }); }
  }

  private async applyHp() {
    const s = get(), el = this.hpEl;
    if (!el) return;
    if (!s.hpId) { set({ hpState: 'none' }); return; }
    if (!caps.hpSink || !el.setSinkId) { set({ hpState: 'unsupported' }); return; }
    if (!isPresent(s.hpId, s.devices)) { set({ hpState: 'missing' }); return; }
    if (sameDevice(s.mainId, s.hpId)) { set({ hpState: 'same' }); return; }
    try { await el.setSinkId(s.hpId); set({ hpState: 'ok' }); }
    catch (e) { set({ hpState: 'error', message: friendly(e) }); }
  }

  /** The headphone <audio> element only plays when a valid second device is selected, so nothing leaks to the default device. */
  private syncHpEl() {
    const el = this.hpEl, s = get();
    if (!el) return;
    if (!s.split && s.hpId && s.hpState === 'ok') void el.play().catch(() => undefined);
    else el.pause();
  }

  async setDevice(kind: 'main' | 'hp', id: string) {
    set(kind === 'main' ? { mainId: id || 'default' } : { hpId: id });
    persist(get());
    this.stopPreview();
    await this.applySinks();
  }

  async setSplit(on: boolean) {
    this.stopPreview();
    set({ split: on });
    persist(get());
    this.routeMain();
    this.syncHpEl();
  }

  /** Ask for access to output devices. Uses the output picker where it exists, else a momentary mic grant (only reveals names). */
  async grantAccess(kind: 'main' | 'hp') {
    try {
      if (caps.picker) {
        const d = await (navigator.mediaDevices as unknown as { selectAudioOutput(): Promise<MediaDeviceInfo> }).selectAudioOutput();
        await this.refreshDevices();
        await this.setDevice(kind, d.deviceId);
        return;
      }
      const st = await navigator.mediaDevices.getUserMedia({ audio: true });
      st.getTracks().forEach((t) => t.stop()); // permission only: nothing is recorded
      await this.refreshDevices();
      await this.applySinks();
    } catch (e) { set({ message: friendly(e) }); }
  }

  setHpVolume(v: number) {
    set({ hpVolume: v });
    persist(get());
    if (this.ctx && this.hpVol) this.hpVol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
  }

  /** Equal-power blend between "cue only" (0) and "main mix only" (1) in the headphones. */
  setCueMix(v: number) {
    const m = Math.min(1, Math.max(0, v));
    set({ cueMix: m, monitorMain: m > 0 });
    persist(get());
    this.applyCueMix(true);
  }

  setMonitorMain(on: boolean) { this.setCueMix(on ? 0.5 : 0); }

  private applyCueMix(smooth: boolean) {
    if (!this.ctx || !this.masterTap) return;
    const m = get().cueMix, t = this.ctx.currentTime;
    const a = Math.sin((m * Math.PI) / 2), b = Math.cos((m * Math.PI) / 2);
    if (smooth) { this.masterTap.gain.setTargetAtTime(a, t, 0.02); this.pflGain.gain.setTargetAtTime(b, t, 0.02); }
    else { this.masterTap.gain.value = a; this.pflGain.gain.value = b; }
  }

  blockedReason(): string | null {
    const s = get();
    return previewBlockedReason({ split: s.split, hpId: s.hpId, hpState: s.hpState, hpSinkSupported: caps.hpSink });
  }

  latencyMs(): number | null {
    const l = this.ctx?.outputLatency;
    return l && l > 0 ? Math.round(l * 1000) : null;
  }

  // ───────────── private preview ─────────────
  async startPreview(id: string, blob: Blob, startAt: number): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return false;
    const why = this.blockedReason();
    if (why) { set({ message: why }); return false; }
    this.stopPreview();
    const token = ++this.pToken;
    const el = new Audio();
    el.preload = 'auto';
    const url = URL.createObjectURL(blob);
    el.src = url;
    const src = ctx.createMediaElementSource(el);
    src.connect(this.previewGain);
    const cleanup = () => { try { el.pause(); src.disconnect(); } catch { /* */ } URL.revokeObjectURL(url); };
    try {
      await new Promise<void>((res, rej) => {
        el.addEventListener('loadedmetadata', () => res(), { once: true });
        el.addEventListener('error', () => rej(new Error('This file could not be read for preview.')), { once: true });
      });
      if (token !== this.pToken) { cleanup(); return false; }
      if (ctx.state !== 'running') await ctx.resume();
      el.currentTime = Math.max(0, Math.min(startAt, Math.max(0, (el.duration || 0) - 1)));
      await el.play();
    } catch (e) { cleanup(); set({ message: (e as Error).message }); return false; }
    if (token !== this.pToken) { cleanup(); return false; }
    this.pv = { el, url, src, token };
    el.addEventListener('ended', () => { if (this.pv?.token === token) this.stopPreview(); });
    set({ previewId: id });
    return true;
  }

  stopPreview() {
    this.pToken++;
    const p = this.pv;
    this.pv = null;
    if (p) { try { p.el.pause(); p.src.disconnect(); } catch { /* */ } URL.revokeObjectURL(p.url); }
    if (get().previewId !== null) set({ previewId: null });
  }

  previewPosition(): { pos: number; duration: number } | null {
    const p = this.pv;
    return p ? { pos: p.el.currentTime, duration: p.el.duration || 0 } : null;
  }

  /** Short tone to prove which physical output is which. */
  testTone(target: 'main' | 'hp'): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.mainBus) return false;
    if (target === 'hp') { const why = this.blockedReason(); if (why) { set({ message: why }); return false; } }
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = target === 'main' ? 440 : 660;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.18, t + 0.03); g.gain.setValueAtTime(0.18, t + 0.45); g.gain.linearRampToValueAtTime(0, t + 0.6);
    o.connect(g);
    g.connect(target === 'main' ? this.mainBus : this.previewGain);
    o.start(t); o.stop(t + 0.65);
    o.onended = () => { try { o.disconnect(); g.disconnect(); } catch { /* */ } };
    return true;
  }
}

export const output = new OutputManager();

if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
  // Bluetooth devices connecting / disconnecting
  navigator.mediaDevices.addEventListener('devicechange', () => { void output.refreshDevices().then(() => output.applySinks()); });
}
