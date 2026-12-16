import { whoosh } from './skipfx';
import type { Settings, TrackRecord, TransitionRecord } from '../types';
import {
  BASS_CUT_DB, beatPhase, fadeInGain, fadeOutGain, hasGrid, inHighDb, inLowDb, matchTempo, outHighDb, outLowDb,
  phaseError, planTransition, type PlanMode, type TransitionPlan,
} from './transition';
import { overlapGains, overlapStrips, ride } from './dj/moves';
import { output } from './output';
import { sharedContext } from './context';
import { mediaProblem } from './mediaCheck';

/**
 * DUMMY BEAT audio engine.
 *
 * Two "decks", each an HTMLAudioElement streamed into the Web Audio graph. Streaming (instead of decoding whole
 * files into AudioBuffers) keeps memory flat for long playlists, and `preservesPitch` gives pitch-neutral time
 * stretching when the incoming track is tempo-matched.
 *
 *   element → trim (loudness norm) → low shelf → mid peak → high shelf → fader ─┐
 *                                                                               ├→ volume → limiter → analyser → out
 *   element → trim → low → mid → high → fader ─────────────────────────────────┘
 *
 * Fades and EQ moves are scheduled on the audio clock (setValueCurveAtTime), so a transition keeps its shape even
 * when the main thread is busy. Beat alignment is *not* sample-accurate: media elements cannot be scheduled to a
 * sample, so the incoming deck is started a little early and then phase-locked to the outgoing deck by seeking
 * (while still silent) and gentle rate nudges (<= 2 %) once audible.
 */

export type EngineStatus = 'idle' | 'loading' | 'playing' | 'paused';

export interface EngineHost {
  getTrack(id: string): TrackRecord | undefined;
  getBlob(id: string): Promise<Blob | null>;
  /** Track that should follow `id` (respects locks / auto-DJ order / loop). */
  /** `quiet`: read-only (used while rendering): never change the queue to find a successor. */
  peekNext(id: string, quiet?: boolean): TrackRecord | null;
  prevOf(id: string): TrackRecord | null;
  /** Track to start from a stopped state. */
  startTrack(): TrackRecord | null;
  getSettings(): Settings;
  onCurrent(id: string | null): void;
  onTransition(rec: TransitionRecord): void;
  onSnapshot(s: EngineSnapshot): void;
  onTrackError(id: string, msg: string): void;
  onEnded(): void;
}

export interface EngineSnapshot {
  status: EngineStatus;
  txPhase: 'none' | 'armed' | 'mixing';
  nextId: string | null;
  plan: { note: string; kind: TransitionPlan['kind']; duration: number; rate: number } | null;
}

export interface MixInfo {
  phase: 'none' | 'armed' | 'mixing';
  /** seconds until the fade begins (real time), when known */
  secondsToMix: number | null;
  progress: number;
  nextId: string | null;
  plan: TransitionPlan | null;
  /** media-time window of the planned fade in the current track, for the waveform */
  window: { start: number; end: number } | null;
}

interface Deck {
  idx: 0 | 1;
  el: HTMLAudioElement;
  trim: GainNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  /** transparent (20 Hz / 20 kHz) except during a filter-sweep transition */
  hp: BiquadFilterNode;
  lp: BiquadFilterNode;
  fader: GainNode;
  trackId: string | null;
  url: string | null;
  ready: boolean;
  token: number;
  baseRate: number;
}

interface Tx {
  id: number;
  plan: TransitionPlan;
  from: Deck;
  to: Deck;
  fromTrack: TrackRecord;
  toTrack: TrackRecord;
  startCtx: number;
  endCtx: number;
  bStartCtx: number;
  bPlaying: boolean;
  started: boolean;
  committed: boolean;
  seekCooldown: number;
  bRate: number;
  /** tempo meeting: set when the mix starts (rates of both decks then, and the factor they end at) */
  meetBase: { r0: number; b0: number; fEnd: number } | null;
  mode: PlanMode;
  kickTimer: number | null;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const ARM_AHEAD = 5.5; // seconds before the fade at which the incoming deck is prepared
const TICK_MS = 40;
const GLIDE_PER_SEC = 0.0015; // tempo drifts back to the track's natural speed by 0.15 %/s after a mix

export class AutoDJEngine {
  private ctx: AudioContext | null = null;
  private decks: [Deck, Deck] | null = null;
  private volume!: GainNode;
  /** Sum of both deck faders. The studio inserts its effects between this bus and the master volume. */
  private deckBus!: GainNode;
  private fxHold = false;
  private fxTimer: number | null = null;
  /** Called whenever the audio graph is created (graph) or torn down (null). */
  onGraph: ((g: { ctx: AudioContext; deckBus: GainNode; master: GainNode } | null) => void) | null = null;
  private limiter!: DynamicsCompressorNode;
  private analyser!: AnalyserNode;
  private host: EngineHost;

  private status: EngineStatus = 'idle';
  private active: Deck | null = null;
  private tx: Tx | null = null;
  private plan: { forId: string; sig: string; plan: TransitionPlan } | null = null;
  private txCounter = 0;
  private cmd = 0;
  private timer: number | null = null;
  private lastTick = 0;
  private sessionMs = 0;
  private pauseCtx = 0;
  private pauseTimer: number | null = null;
  private lastSnap = '';
  private loadingNext = false;
  private desiredVolume = 0.85;
  readonly stats = { urlsCreated: 0, urlsRevoked: 0 };
  /** Reliability counters (read by tests and the status panel). */
  readonly health = { faults: 0, lastFault: '', stallsRecovered: 0, ctxResumes: 0, incomingRejected: 0, safeMixes: 0 };
  private watch = { pos: -1, at: 0, tries: 0 };
  private unpause = { at: 0, tries: 0 };
  private lastCtxCheck = 0;

  constructor(host: EngineHost) {
    this.host = host;
  }

  // ───────────────────────────── setup ─────────────────────────────
  private init() {
    if (this.ctx) return;
    const ctx = sharedContext(); // shared with the deck workstation: one clock, one output routing
    this.ctx = ctx;
    this.volume = ctx.createGain();
    this.volume.gain.value = this.desiredVolume;
    // Master limiter / clipping protection
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.12;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.82;
    this.deckBus = ctx.createGain();
    this.deckBus.connect(this.volume);
    this.volume.connect(this.limiter).connect(this.analyser);
    output.attach(ctx, this.analyser); // routes the master to the main device (and feeds the headphone monitor)
    const mk = (idx: 0 | 1): Deck => {
      const el = new Audio();
      el.preload = 'auto';
      el.preservesPitch = true;
      (el as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      const src = ctx.createMediaElementSource(el);
      const trim = ctx.createGain();
      const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 180; low.gain.value = 0;
      const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1200; mid.Q.value = 0.7; mid.gain.value = 0;
      const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4200; high.gain.value = 0;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 20; hp.Q.value = 0.7;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 20000; lp.Q.value = 0.7;
      const fader = ctx.createGain(); fader.gain.value = 0;
      src.connect(trim).connect(low).connect(mid).connect(high).connect(hp).connect(lp).connect(fader).connect(this.deckBus);
      const deck: Deck = { idx, el, trim, low, mid, high, hp, lp, fader, trackId: null, url: null, ready: false, token: 0, baseRate: 1 };
      el.addEventListener('error', () => this.onDeckError(deck));
      return deck;
    };
    this.decks = [mk(0), mk(1)];
    this.lastTick = performance.now();
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    this.onGraph?.({ ctx, deckBus: this.deckBus, master: this.volume });
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    if (this.tx?.kickTimer) clearTimeout(this.tx.kickTimer);
    this.tx = null;
    if (this.decks) {
      for (const d of this.decks) {
        this.unload(d);
        try { d.trim.disconnect(); d.low.disconnect(); d.mid.disconnect(); d.high.disconnect(); d.hp.disconnect(); d.lp.disconnect(); d.fader.disconnect(); } catch { /* already disconnected */ }
      }
      output.release(this.analyser);
      this.onGraph?.(null);
      if (this.fxTimer) clearInterval(this.fxTimer);
      this.fxHold = false;
      this.volume.disconnect(); this.limiter.disconnect(); this.analyser.disconnect();
    }
    this.ctx = null; // the context itself is shared with the deck workstation and stays open
    this.decks = null;
    this.active = null;
  }

  // ───────────────────────────── public getters ─────────────────────────────
  getStatus() { return this.status; }
  /** True while a mix is armed soon / running, or a track is loading: background work should wait. */
  criticalMoment(): boolean {
    if (this.status === 'loading') return true;
    if (this.tx) return this.tx.started || this.tx.startCtx - (this.ctx?.currentTime ?? 0) < 8;
    return false;
  }
  /** Only the moments where the main thread matters most: a track is loading or a mix is audibly running. */
  mixingNow(): boolean { return this.status === 'loading' || !!this.tx?.started; }
  /** Chosen output keeps working, no matter what the rest of the app does. For tests. */
  isPlayingAudibly(): boolean {
    const A = this.active;
    return this.status === 'playing' && !!A && !A.el.paused && !A.el.ended && A.el.readyState >= 2;
  }
  /** Current audio graph (null before the first play). */
  graph() { return this.ctx ? { ctx: this.ctx, deckBus: this.deckBus, master: this.volume } : null; }
  /**
   * Studio: drive the audible deck's speed for a brake effect.
   *  - 'tape' / 'vinyl': slow to a stop (pitch falls with speed), then pause. Press play to resume.
   *  - 'brake': slow down then speed back up and carry on.
   *  - 'spinback': browsers cannot play audio backwards, so this drops the speed, jumps back `backBeats` beats on the
   *    grid and resumes. It is an approximation of a backspin, not a true reverse.
   * Refused (false) while a transition is mixing, so it can never corrupt a handover.
   */
  rateFx(kind: 'tape' | 'vinyl' | 'brake' | 'spinback', seconds: number, backBeats = 8): boolean {
    const A = this.active;
    if (!this.ctx || !A || !A.trackId || this.status !== 'playing' || this.fxHold || this.tx?.started) return false;
    const el = A.el, base = A.baseRate;
    const tr = this.host.getTrack(A.trackId);
    this.fxHold = true;
    el.preservesPitch = false;
    (el as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = false;
    const t0 = performance.now();
    const down = kind === 'spinback' ? 0.35 : kind === 'brake' ? seconds * 0.6 : seconds;
    const up = kind === 'brake' ? seconds * 0.4 : 0.15;
    const floor = kind === 'brake' ? 0.3 : 0.0625;
    let phase: 'down' | 'up' = 'down';
    let jumped = false;
    const finish = () => {
      if (this.fxTimer) { clearInterval(this.fxTimer); this.fxTimer = null; }
      el.preservesPitch = true;
      (el as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      el.playbackRate = base;
      this.fxHold = false;
      this.plan = null;
    };
    this.fxTimer = window.setInterval(() => {
      const e = (performance.now() - t0) / 1000;
      if (phase === 'down') {
        const u = clamp(e / down, 0, 1);
        el.playbackRate = Math.max(floor, base * (1 - u * u * (1 - floor / base)));
        if (u >= 1) {
          if (kind === 'tape' || kind === 'vinyl') { finish(); this.pause(); return; }
          if (kind === 'spinback' && !jumped) {
            jumped = true;
            const an = tr?.analysis;
            const back = an && an.bpm > 0 ? (60 / an.bpm) * backBeats : 3;
            el.currentTime = Math.max(an?.trimStart ?? 0, el.currentTime - back);
          }
          phase = 'up';
        }
      } else {
        const u = clamp((e - down) / up, 0, 1);
        el.playbackRate = floor + (base - floor) * u;
        if (u >= 1) finish();
      }
    }, 20);
    return true;
  }
  /** The track that will follow the current one is loaded and decoded on the idle deck. */
  isNextReady(): boolean {
    if (!this.decks || !this.active?.trackId) return false;
    const nxt = this.peek(this.active.trackId, true); // called while rendering: must not touch the queue
    const other = this.decks[1 - this.active.idx];
    return !!nxt && other.trackId === nxt.id && other.ready;
  }
  /** Current playback rate of the audible deck (media seconds per real second). */
  currentRate(): number { return this.active?.el.playbackRate ?? 1; }
  sessionSeconds() { return this.sessionMs / 1000; }
  getAnalyser() { return this.analyser ?? null; }

  /** Playback position of a track that is currently loaded in a deck. */
  positionOf(id: string | null): { pos: number; duration: number } | null {
    if (!id || !this.decks) return null;
    const d = this.decks.find((x) => x.trackId === id && x.ready);
    if (!d) return null;
    const tr = this.host.getTrack(id);
    const dur = tr?.analysis?.duration ?? (isFinite(d.el.duration) ? d.el.duration : tr?.duration ?? 0);
    return { pos: d.el.currentTime, duration: dur };
  }

  mixInfo(): MixInfo {
    const idle: MixInfo = { phase: 'none', secondsToMix: null, progress: 0, nextId: null, plan: null, window: null };
    if (!this.ctx) return idle;
    const now = this.ctx.currentTime;
    if (this.tx) {
      const t = this.tx;
      const u = clamp((now - t.startCtx) / t.plan.duration, 0, 1);
      return {
        phase: t.started ? 'mixing' : 'armed',
        secondsToMix: t.started ? 0 : Math.max(0, t.startCtx - now),
        progress: t.started ? u : 0,
        nextId: t.toTrack.id,
        plan: t.plan,
        window: { start: t.plan.aMixStart, end: t.plan.aMixStart + t.plan.duration * t.from.baseRate },
      };
    }
    if (this.plan && this.active && this.active.trackId) {
      const t = this.active.el.currentTime;
      return {
        phase: 'none',
        secondsToMix: Math.max(0, (this.plan.plan.aMixStart - t) / Math.max(0.5, this.active.baseRate)),
        progress: 0,
        nextId: this.plan.forId,
        plan: this.plan.plan,
        window: { start: this.plan.plan.aMixStart, end: this.plan.plan.aMixStart + this.plan.plan.duration * this.active.baseRate },
      };
    }
    return idle;
  }

  debug() {
    return {
      ctx: this.ctx?.state ?? 'none',
      status: this.status,
      tx: this.tx ? { started: this.tx.started, committed: this.tx.committed, kind: this.tx.plan.kind } : null,
      decks: this.decks?.map((d) => ({
        trackId: d.trackId, hasSrc: !!d.el.getAttribute('src'), paused: d.el.paused, rate: d.el.playbackRate, t: d.el.currentTime,
        fader: d.fader.gain.value, low: d.low.gain.value, ready: d.ready,
      })),
      activeIdx: this.active?.idx ?? null,
      urlsCreated: this.stats.urlsCreated,
      urlsRevoked: this.stats.urlsRevoked,
      limiterReduction: this.limiter?.reduction ?? 0,
    };
  }

  // ───────────────────────────── loading ─────────────────────────────
  private unload(d: Deck) {
    d.token++;
    d.el.pause();
    if (d.el.getAttribute('src') !== null) { d.el.removeAttribute('src'); d.el.load(); }
    if (d.url) { URL.revokeObjectURL(d.url); this.stats.urlsRevoked++; d.url = null; }
    d.trackId = null;
    d.ready = false;
    d.baseRate = 1;
    d.el.playbackRate = 1;
  }

  private resetDeckGains(d: Deck, fader: number) {
    const now = this.ctx!.currentTime;
    for (const p of [d.fader.gain, d.low.gain, d.mid.gain, d.high.gain, d.hp.frequency, d.lp.frequency]) { p.cancelScheduledValues(0); }
    d.hp.frequency.setValueAtTime(20, now); d.lp.frequency.setValueAtTime(20000, now); d.hp.Q.value = 0.7; d.lp.Q.value = 0.7;
    d.fader.gain.setValueAtTime(fader, now);
    d.low.gain.setValueAtTime(0, now); d.mid.gain.setValueAtTime(0, now); d.high.gain.setValueAtTime(0, now);
  }

  private async load(d: Deck, track: TrackRecord): Promise<boolean> {
    if (d.trackId === track.id && d.ready) return true;
    this.unload(d);
    const token = d.token;
    d.trackId = track.id;
    const blob = await this.host.getBlob(track.id);
    if (token !== d.token) return false;
    if (!blob) {
      d.trackId = null;
      this.host.onTrackError(track.id, 'The audio file is no longer available. Re-import it to play.');
      return false;
    }
    d.url = URL.createObjectURL(blob);
    this.stats.urlsCreated++;
    d.el.src = d.url;
    d.el.load();
    const ok = await new Promise<boolean>((resolve) => {
      let done = false;
      const fin = (v: boolean) => {
        if (done) return;
        done = true;
        d.el.removeEventListener('canplay', onOk);
        d.el.removeEventListener('error', onErr);
        clearTimeout(to);
        resolve(v);
      };
      const onOk = () => fin(true);
      const onErr = () => fin(false);
      const to = window.setTimeout(() => fin(false), 25000);
      d.el.addEventListener('canplay', onOk);
      d.el.addEventListener('error', onErr);
      if (d.el.readyState >= 3) fin(true);
    });
    if (token !== d.token) return false;
    if (!ok) {
      this.unload(d);
      this.host.onTrackError(track.id, 'Your browser could not play this file.');
      return false;
    }
    // `canplay` only says the first bytes decode. A file cut short (interrupted copy, drive pulled out) still fires it,
    // so compare with what analysis measured before this deck is ever allowed to become audible.
    const bad = mediaProblem(d.el.duration, track.analysis?.duration || track.duration);
    if (bad) {
      this.unload(d);
      this.health.incomingRejected++;
      this.host.onTrackError(track.id, bad);
      return false;
    }
    d.trim.gain.value = track.analysis?.normGain ?? 1;
    this.resetDeckGains(d, 0);
    d.baseRate = 1;
    d.el.playbackRate = 1;
    d.ready = true;
    return true;
  }

  private onDeckError(d: Deck) {
    // Only act on the deck that is audibly playing; the loader handles its own failures.
    if (this.active === d && d.trackId && d.el.error && d.ready) {
      const id = d.trackId;
      this.host.onTrackError(id, 'Playback failed for this file.');
      const nxt = this.peek(id);
      if (nxt && nxt.id !== id && !this.tx) void this.beginTransitionTo(nxt, 'jump');
    }
  }

  /** Create the audio graph (needs a user gesture to run) without starting playback; used by previews and device tests. */
  async ensureReady(): Promise<void> {
    this.init();
    if (this.ctx!.state !== 'running') await this.ctx!.resume().catch(() => undefined);
  }

  // ───────────────────────────── transport ─────────────────────────────
  async play(): Promise<void> {
    this.init();
    const ctx = this.ctx!;
    if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    if (this.status === 'playing') return;
    if (this.status === 'paused' && this.active) { this.resume(); return; }
    const t = this.host.startTrack();
    if (!t) return;
    await this.startFresh(t, 0);
  }

  toggle() {
    if (this.status === 'playing') this.pause();
    else void this.play();
  }

  private async startFresh(track: TrackRecord, startPosIn: number | (() => number), hops = 0, fadeIn = 0.12, onAudible?: () => void, startRate = 1): Promise<void> {
    this.init();
    const my = ++this.cmd;
    const decks = this.decks!;
    this.abortTx(true);
    this.plan = null;
    // pick the deck that isn't audibly playing
    const d = this.active && this.status === 'playing' ? decks[1 - this.active.idx] : decks[0];
    this.setStatus('loading');
    for (const x of decks) if (x !== d) { this.unload(x); }
    const ok = await this.load(d, track);
    if (my !== this.cmd) return;
    if (!ok) {
      this.host.onTrackError(track.id, 'Skipping — this file could not be played.');
      const nxt = this.peek(track.id);
      // a few skips at most: when the whole library is unreadable (folder access lost) don't walk through all of it
      if (hops < 3 && nxt && nxt.id !== track.id && nxt.status !== 'error') { await this.startFresh(nxt, 0, hops + 1); return; }
      this.active = null;
      this.setStatus('idle');
      return;
    }
    const ctx = this.ctx!;
    // evaluated only now, after loading, so a handoff can compensate for the time the load took
    const startPos = typeof startPosIn === 'function' ? startPosIn() : startPosIn;
    const start = startPos > 0 ? startPos : track.analysis?.trimStart ?? 0;
    d.el.currentTime = start;
    d.baseRate = startRate;
    d.el.playbackRate = startRate;
    this.resetDeckGains(d, 1);
    this.volume.gain.cancelScheduledValues(0);
    this.volume.gain.setValueAtTime(0, ctx.currentTime);
    this.volume.gain.linearRampToValueAtTime(this.desiredVolume, ctx.currentTime + fadeIn);
    try {
      onAudible?.();
      await d.el.play();
    } catch {
      this.setStatus('paused');
      this.active = d;
      this.host.onCurrent(track.id);
      return;
    }
    if (my !== this.cmd) return;
    this.active = d;
    this.setStatus('playing');
    this.host.onCurrent(track.id);
  }

  pause() {
    if (this.status !== 'playing' || !this.ctx) return;
    const ctx = this.ctx;
    this.setStatus('paused');
    const now = ctx.currentTime;
    this.volume.gain.cancelScheduledValues(0);
    this.volume.gain.setValueAtTime(this.volume.gain.value, now);
    this.volume.gain.linearRampToValueAtTime(0, now + 0.06);
    this.pauseCtx = now + 0.07;
    this.pauseTimer = window.setTimeout(() => {
      this.pauseTimer = null;
      if (this.status !== 'paused') return;
      for (const d of this.decks!) if (d.trackId) d.el.pause();
    }, 75);
  }

  private resume() {
    const ctx = this.ctx!;
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = null; }
    const now = ctx.currentTime;
    this.volume.gain.cancelScheduledValues(0);
    this.volume.gain.setValueAtTime(Math.max(0, this.volume.gain.value), now);
    this.volume.gain.linearRampToValueAtTime(this.desiredVolume, now + 0.1);
    const delta = now - this.pauseCtx;
    this.setStatus('playing');
    this.lastTick = performance.now();
    if (this.active) void this.active.el.play().catch(() => undefined);
    const tx = this.tx;
    if (tx) {
      // shift the whole timeline by the time spent paused, then re-schedule the remaining automation
      tx.startCtx += delta; tx.endCtx += delta; tx.bStartCtx += delta;
      if (tx.bPlaying) void tx.to.el.play().catch(() => undefined);
      const u = clamp((now - tx.startCtx) / tx.plan.duration, 0, 1);
      this.applyAutomation(tx, tx.started ? u : 0);
    }
  }

  setVolume(v: number) {
    this.desiredVolume = clamp(v, 0, 1);
    if (!this.ctx || this.status === 'paused') return;
    this.volume.gain.cancelScheduledValues(0);
    this.volume.gain.setTargetAtTime(this.desiredVolume, this.ctx.currentTime, 0.03);
  }

  seek(t: number) {
    if (!this.active || !this.active.trackId) return;
    if (this.tx?.started) return; // current track is mid-transition: ignore scrubbing
    this.abortTx(true);
    const tr = this.host.getTrack(this.active.trackId);
    const dur = tr?.analysis?.duration ?? this.active.el.duration;
    const el = this.active.el, target = clamp(t, 0, Math.max(0, (dur || 0) - 0.5)), from = el.currentTime;
    this.plan = null;
    // hide the jump: the sound dips and a sweep (rising forward, falling back) plays over it while the element moves, then it swells back in
    if (this.ctx && this.status === 'playing' && !el.paused && Math.abs(target - from) > 0.4) {
      const ctx = this.ctx, v = this.volume.gain, now = ctx.currentTime;
      v.cancelScheduledValues(now);
      v.setTargetAtTime(this.desiredVolume * 0.1, now, 0.012);
      whoosh(ctx, this.volume, target > from ? 1 : -1);
      window.setTimeout(() => {
        if (this.active?.el === el) el.currentTime = target;
        const n = ctx.currentTime;
        v.cancelScheduledValues(n); v.setTargetAtTime(this.desiredVolume, n + 0.04, 0.06);
      }, 55);
      return;
    }
    el.currentTime = target;
  }

  async next(): Promise<void> {
    if (!this.decks) { await this.play(); return; }
    const cur = this.active?.trackId ?? this.host.startTrack()?.id;
    if (!cur) return;
    const nxt = this.peek(cur);
    if (!nxt) {
      // nothing left: let the current track be, unless it should stop
      return;
    }
    if (this.status !== 'playing' || !this.active) { await this.startFresh(nxt, 0); return; }
    if (this.tx?.started) { this.completeTxNow(0.45); return; }
    if (this.tx && !this.tx.started && this.tx.toTrack.id === nxt.id) { this.rearmNow(); return; }
    await this.beginTransitionTo(nxt, 'skip');
  }

  async prev(): Promise<void> {
    if (!this.active || !this.active.trackId) {
      const t = this.host.startTrack();
      if (t) await this.startFresh(t, 0);
      return;
    }
    const tr = this.host.getTrack(this.active.trackId);
    const trim = tr?.analysis?.trimStart ?? 0;
    if (this.active.el.currentTime - trim > 3 || this.tx?.started) { this.seek(trim); return; }
    const p = this.host.prevOf(this.active.trackId);
    if (!p) { this.seek(trim); return; }
    await this.jumpTo(p.id);
  }

  /** Ease the playing song's speed back to normal after a handoff from a pitched deck (stops if a mix or a change intervenes). */
  glideRate(to: number, secs: number) {
    const A = this.active;
    if (!A) return;
    const from = A.baseRate, t0 = performance.now(), id = A.trackId;
    const step = () => {
      if (this.active !== A || A.trackId !== id || this.tx || this.status !== 'playing') return;
      const u = Math.min(1, (performance.now() - t0) / (secs * 1000));
      const r = from + (to - from) * u;
      A.baseRate = r; A.el.playbackRate = r;
      if (u < 1) setTimeout(step, 100);
    };
    step();
  }

  /** Start `id` at `pos` seconds (Autopilot taking over from whatever was playing). */
  async playFrom(id: string, pos: number | (() => number), fadeIn = 0.12, onAudible?: () => void, rate = 1): Promise<void> {
    const t = this.host.getTrack(id);
    if (!t) return;
    this.init();
    if (this.ctx!.state !== 'running') await this.ctx!.resume().catch(() => undefined);
    if (this.active) this.pauseHardStop();
    await this.startFresh(t, pos, 0, fadeIn, onAudible, rate);
  }

  async jumpTo(id: string): Promise<void> {
    const t = this.host.getTrack(id);
    if (!t) return;
    this.init();
    if (this.ctx!.state !== 'running') await this.ctx!.resume().catch(() => undefined);
    if (this.status !== 'playing' || !this.active) {
      if (this.status === 'paused' && this.active) this.pauseHardStop();
      await this.startFresh(t, 0);
      return;
    }
    if (this.active.trackId === id) { this.seek(t.analysis?.trimStart ?? 0); return; }
    if (this.tx?.started) this.completeTxNow(0.3);
    await this.beginTransitionTo(t, 'jump');
  }

  private pauseHardStop() {
    for (const d of this.decks ?? []) this.unload(d);
    this.active = null;
    this.tx = null;
  }

  /** The queue changed (removal, reorder, lock, import…). */
  onQueueChanged() {
    const tx = this.tx;
    // Only the automatically planned mix follows queue edits; a skip/jump the user asked for stands.
    if (tx && !tx.started && tx.mode === 'auto') {
      const nxt = this.peek(tx.fromTrack.id);
      if (!nxt || nxt.id !== tx.toTrack.id) this.abortTx(true);
    }
    this.plan = null;
  }

  /** A track was removed from the library. `successor` = what followed it in the queue. */
  onRemoved(id: string, successor: TrackRecord | null) {
    if (!this.decks) return;
    if (this.tx && this.tx.toTrack.id === id) this.abortTx(true);
    else if (this.tx && this.tx.fromTrack.id === id) {
      if (this.tx.started) this.completeTxNow(0.4);
      else this.abortTx(true);
    }
    if (this.tx) { this.plan = null; return; }
    if (this.active?.trackId === id) {
      if (this.status === 'playing' && successor) void this.jumpAfterRemoval(successor);
      else {
        this.cmd++;
        for (const d of this.decks) this.unload(d);
        this.active = null;
        this.plan = null;
        this.setStatus('idle');
        this.host.onCurrent(successor && this.status !== 'idle' ? successor.id : null);
      }
    } else {
      for (const d of this.decks) if (d !== this.active && d.trackId === id) this.unload(d);
    }
    this.plan = null;
  }

  private async jumpAfterRemoval(t: TrackRecord) {
    await this.beginTransitionTo(t, 'jump');
  }

  /** Host lookups can throw (recommendation engine, store). That must never take playback down. */
  private peek(id: string, quiet = false): TrackRecord | null {
    try { return this.host.peekNext(id, quiet); } catch (e) { this.fault('peekNext', e); return null; }
  }
  private fault(where: string, e: unknown) {
    this.health.faults++;
    this.health.lastFault = `${where}: ${String((e as Error)?.message ?? e)}`;
    console.warn('[afterbeat] isolated fault in', where, e);
  }

  private stub(id: string): TrackRecord {
    return { id, fileName: '', title: '', artist: '', album: '', genre: '', duration: 0, mime: '', size: 0, addedAt: 0, status: 'ready', persisted: false };
  }

  // ───────────────────────────── transitions ─────────────────────────────
  private planFor(a: TrackRecord, b: TrackRecord, mode: PlanMode, fromPos: number, rateA: number): TransitionPlan {
    try {
      const s = this.host.getSettings();
      const plan = planTransition({
        a, b, fromPos, rateA, mode, personality: s.personality, tempoMatch: s.tempoMatch, eqMix: s.eqMix, keyAware: s.keyAware, moves: true,
      });
      // damaged analysis data can produce NaN timings that would arm a mix which never starts: refuse those
      const ok = [plan.aMixStart, plan.duration, plan.bStart, plan.bRate, plan.octave].every(Number.isFinite) && plan.duration > 0 && plan.aMixStart >= 0 && plan.bStart >= 0 && plan.bRate > 0.4 && plan.bRate < 2.5;
      if (!ok) throw new Error('planner returned unusable timings');
      return plan;
    } catch (e) {
      this.fault('planTransition', e);
      return this.safePlan(a, b, mode, fromPos);
    }
  }

  /** The simplest mix there is: a plain equal-power crossfade, no tempo or EQ tricks. Used when planning throws. */
  private safePlan(a: TrackRecord, b: TrackRecord, mode: PlanMode, fromPos: number): TransitionPlan {
    const d0 = a.analysis?.duration || a.duration || 0;
    const dur = Number.isFinite(d0) && d0 > 0 ? d0 : 0;
    const secs = mode === 'auto' ? 6 : 2.5;
    const at = mode === 'auto' ? Math.max(fromPos + 0.5, (dur > 0 ? dur : fromPos + 30) - secs - 3) : fromPos + 0.05;
    return { kind: 'crossfade', aMixStart: at, duration: secs, bStart: Number.isFinite(b.analysis?.trimStart) ? b.analysis!.trimStart : 0, bRate: 1, octave: 1, phaseLock: false, eq: false, keyDistance: null, note: 'Safe crossfade (the planner was unavailable)' };
  }

  private planSig(): string {
    const s = this.host.getSettings();
    return `${s.personality}|${s.tempoMatch}|${s.eqMix}|${s.keyAware}`;
  }

  /** Load `track` on the idle deck and start a transition now (skip / jump). */
  private async beginTransitionTo(track: TrackRecord, mode: PlanMode) {
    const A = this.active;
    if (!A || !A.trackId || !this.decks) return;
    const my = ++this.cmd;
    this.abortTx(true);
    const other = this.decks[1 - A.idx];
    // the outgoing track may already be gone from the library (removed while playing): plan from a stub
    const fromTrack = this.host.getTrack(A.trackId) ?? this.stub(A.trackId);
    const ready = other.trackId === track.id && other.ready;
    if (!ready) {
      const ok = await this.load(other, track);
      if (my !== this.cmd) return;
      if (!ok) { this.host.onTrackError(track.id, 'Could not load this track.'); return; }
    }
    if (this.status !== 'playing' || this.active !== A) return;
    const plan = this.planFor(fromTrack, track, mode, A.el.currentTime, A.baseRate);
    this.arm(plan, A, other, fromTrack, track, mode);
  }

  /** Re-time an armed-but-not-started transition so that it starts right now (user pressed Next). */
  private rearmNow() {
    const tx = this.tx;
    if (!tx || tx.started) return;
    const A = tx.from;
    const plan = this.planFor(tx.fromTrack, tx.toTrack, 'skip', A.el.currentTime, A.baseRate);
    const to = tx.to, from = tx.from, ft = tx.fromTrack, tt = tx.toTrack;
    this.abortTx(true);
    this.arm(plan, from, to, ft, tt, 'skip');
  }

  private arm(plan: TransitionPlan, from: Deck, to: Deck, fromTrack: TrackRecord, toTrack: TrackRecord, mode: PlanMode) {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const tA = from.el.currentTime;
    let bRate = plan.bRate;
    if (plan.phaseLock && hasGrid(fromTrack.analysis) && hasGrid(toTrack.analysis)) {
      // use the speed deck A is *actually* running at, which may differ slightly from planning time
      const m = matchTempo(fromTrack.analysis.bpm * from.el.playbackRate, toTrack.analysis!.bpm);
      if (m) bRate = m.rate;
    }
    const dtMix = Math.max(0.03, (plan.aMixStart - tA) / Math.max(0.5, from.el.playbackRate));
    const startCtx = now + dtMix;
    const preroll = plan.phaseLock ? clamp(Math.min(1.5, dtMix - 0.1, plan.bStart / bRate), 0, 1.5) : 0;
    const bStartCtx = startCtx - preroll;
    to.baseRate = bRate;
    to.el.playbackRate = bRate;
    to.el.currentTime = Math.max(0, plan.bStart - preroll * bRate);
    this.resetDeckGains(to, 0);
    const tx: Tx = {
      id: ++this.txCounter, plan, from, to, fromTrack, toTrack, startCtx, endCtx: startCtx + plan.duration, bStartCtx,
      bPlaying: false, started: false, committed: false, seekCooldown: 0, bRate, meetBase: null, mode, kickTimer: null,
    };
    this.tx = tx;
    this.applyAutomation(tx, 0);
    const kick = () => this.kickB(tx);
    tx.kickTimer = window.setTimeout(kick, Math.max(0, (bStartCtx - now) * 1000 - 30));
    this.emitSnapshot();
  }

  private kickB(tx: Tx) {
    if (this.tx !== tx || tx.bPlaying || this.status !== 'playing') return;
    // never hand over to a source that isn't verified: if the incoming deck went bad, keep the current track
    const to = tx.to;
    if (!to.ready || to.el.error || to.el.readyState < 2) {
      this.health.incomingRejected++;
      const bad = tx.toTrack.id;
      this.abortTx(true);
      this.plan = null;
      this.host.onTrackError(bad, 'The next track stopped being playable, so it was skipped.');
      return;
    }
    tx.bPlaying = true;
    void tx.to.el.play().catch(() => this.abortTx(true));
  }

  /** Schedule fader + EQ curves on the audio clock from progress `fromU` of the overlap. */
  private applyAutomation(tx: Tx, fromU: number) {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const dur = tx.plan.duration;
    const rem = (1 - fromU) * dur;
    const t0 = Math.max(tx.startCtx + fromU * dur, now + 0.005);
    const set = (p: AudioParam, f: (u: number) => number) => {
      p.cancelScheduledValues(0);
      p.setValueAtTime(f(fromU), now);
      if (rem < 0.03) { p.setValueAtTime(f(1), now + 0.01); return; }
      const N = clamp(Math.round(rem * 40), 8, 800);
      const c = new Float32Array(N);
      for (let i = 0; i < N; i++) c[i] = f(fromU + ((1 - fromU) * i) / (N - 1));
      p.setValueCurveAtTime(c, t0, Math.max(0.02, tx.startCtx + dur - t0));
    };
    const P = tx.plan;
    if (P.shaped && P.eq && P.vary) {
      // shaped overlap: fader rides with a cut-in curve, mids and highs arrive before the bass, and (filter move) the old song is high-passed away
      const mv = P.move ?? 'blend', long = P.duration >= 6, bass = P.kind === 'beatmatched' || mv === 'filter';
      const G = (u: number) => overlapGains(mv, u, long), S = (u: number) => overlapStrips(mv, u, P.vary!, bass);
      const db = (k: number) => (k >= 0 ? k * 6 : k * 26);
      set(tx.from.fader.gain, (u) => G(u).out); set(tx.to.fader.gain, (u) => G(u).inc);
      set(tx.from.low.gain, (u) => db(S(u).out.lo)); set(tx.to.low.gain, (u) => db(S(u).inc.lo));
      set(tx.from.mid.gain, (u) => db(S(u).out.mid)); set(tx.to.mid.gain, (u) => db(S(u).inc.mid));
      set(tx.from.high.gain, (u) => db(S(u).out.hi)); set(tx.to.high.gain, (u) => db(S(u).inc.hi));
      if (mv === 'filter') {
        tx.from.hp.Q.value = 1.6; tx.to.lp.Q.value = 1.6;
        set(tx.from.hp.frequency, (u) => 20 * Math.pow(400, Math.max(0, S(u).out.filt)));
        set(tx.to.lp.frequency, (u) => 20000 * Math.pow(0.01, Math.max(0, -S(u).inc.filt)));
      }
      return;
    }
    set(tx.from.fader.gain, fadeOutGain);
    set(tx.to.fader.gain, fadeInGain);
    if (tx.plan.eq) {
      set(tx.from.low.gain, outLowDb);
      set(tx.to.low.gain, inLowDb);
      set(tx.from.high.gain, outHighDb);
      set(tx.to.high.gain, inHighDb);
    } else {
      for (const p of [tx.from.low.gain, tx.to.low.gain, tx.from.high.gain, tx.to.high.gain]) { p.cancelScheduledValues(0); p.setValueAtTime(0, now); }
    }
  }

  /** Cancel an armed transition, or (if already audible) fade the incoming deck back out. */
  private abortTx(hard: boolean) {
    const tx = this.tx;
    if (!tx || !this.ctx) return;
    this.tx = null;
    if (tx.kickTimer) clearTimeout(tx.kickTimer);
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const ramp = (p: AudioParam, to: number, secs: number) => {
      const v = p.value;
      p.cancelScheduledValues(0);
      p.setValueAtTime(v, now);
      p.linearRampToValueAtTime(to, now + secs);
    };
    if (!tx.started || hard) {
      const audible = tx.started;
      const secs = audible ? 0.45 : 0.01;
      ramp(tx.from.fader.gain, 1, secs); ramp(tx.from.low.gain, 0, secs); ramp(tx.from.high.gain, 0, secs); ramp(tx.from.mid.gain, 0, secs);
      ramp(tx.to.fader.gain, 0, secs); ramp(tx.to.low.gain, 0, secs); ramp(tx.to.high.gain, 0, secs); ramp(tx.to.mid.gain, 0, secs);
      ramp(tx.from.hp.frequency, 20, secs); ramp(tx.from.lp.frequency, 20000, secs); ramp(tx.to.hp.frequency, 20, secs); ramp(tx.to.lp.frequency, 20000, secs);
      if (tx.meetBase) tx.from.el.playbackRate = tx.from.baseRate;
      const to = tx.to;
      const tok = to.token;
      window.setTimeout(() => { if (to.token === tok && this.active !== to) { to.el.pause(); } }, secs * 1000 + 60);
      if (tx.committed) this.host.onCurrent(tx.fromTrack.id);
    }
    this.emitSnapshot();
  }

  /** Finish the running transition quickly (skip during a mix, removal of the outgoing track). */
  private completeTxNow(secs: number) {
    const tx = this.tx;
    if (!tx || !this.ctx) return;
    const now = this.ctx.currentTime;
    const ramp = (p: AudioParam, to: number) => { const v = p.value; p.cancelScheduledValues(0); p.setValueAtTime(v, now); p.linearRampToValueAtTime(to, now + secs); };
    ramp(tx.from.fader.gain, 0); ramp(tx.to.fader.gain, 1);
    ramp(tx.from.low.gain, 0); ramp(tx.to.low.gain, 0); ramp(tx.from.high.gain, 0); ramp(tx.to.high.gain, 0); ramp(tx.from.mid.gain, 0); ramp(tx.to.mid.gain, 0);
    ramp(tx.from.hp.frequency, 20); ramp(tx.from.lp.frequency, 20000); ramp(tx.to.hp.frequency, 20); ramp(tx.to.lp.frequency, 20000);
    if (!tx.bPlaying) this.kickB(tx);
    tx.startCtx = now;
    tx.endCtx = now + secs;
    tx.plan = { ...tx.plan, duration: secs, meet: 0, shaped: false };
    tx.meetBase = null;
    tx.started = true;
    tx.mode = 'skip';
    if (!tx.committed) this.commit(tx);
  }

  private finishTx(tx: Tx) {
    if (this.tx !== tx) return;
    const ctx = this.ctx!;
    if (!tx.committed) this.commit(tx);
    this.tx = null;
    this.unload(tx.from);
    tx.to.baseRate = tx.bRate;                       // after a tempo meeting the new song carries on (and glides back) from where it is
    this.resetDeckGains(tx.to, 1);
    tx.to.el.playbackRate = tx.to.baseRate;
    this.active = tx.to;
    void ctx;
    this.plan = null;
    this.emitSnapshot();
  }

  private commit(tx: Tx) {
    tx.committed = true;
    const kind: TransitionRecord['kind'] = tx.mode === 'skip' && tx.plan.kind !== 'skip' ? 'skip' : tx.plan.kind;
    this.host.onCurrent(tx.toTrack.id);
    this.host.onTransition({
      id: `${Date.now()}-${tx.id}`,
      at: this.sessionSeconds(),
      fromId: tx.fromTrack.id,
      toId: tx.toTrack.id,
      kind,
      seconds: tx.plan.duration,
      rate: tx.bRate,
      note: tx.plan.note,
    });
  }

  // ───────────────────────────── scheduler tick ─────────────────────────────
  private tick() {
    const nowMs = performance.now();
    const dt = (nowMs - this.lastTick) / 1000;
    this.lastTick = nowMs;
    if (this.status !== 'playing' || !this.ctx || !this.decks) return;
    this.sessionMs += dt * 1000;
    const A = this.active;
    if (!A || !A.trackId) return;
    if (this.fxHold) return; // a studio brake / spin owns the deck's speed
    try { this.watchdog(A); } catch (e) { this.fault('watchdog', e); }
    try {
      if (this.tx) { this.tickTx(this.tx, this.ctx.currentTime); return; }
      this.tickIdle(A, dt);
    } catch (e) {
      // whatever went wrong in planning / preparing the next track, the audible deck keeps playing
      this.fault('tick', e);
      if (this.tx && !this.tx.started) this.abortTx(true);
    }
  }

  /**
   * Playback health: wake a suspended AudioContext and rescue a stalled deck.
   * A stall = the audible element should be advancing but its clock has not moved for 3 s.
   */
  private watchdog(A: Deck) {
    const ctx = this.ctx!;
    const nowMs = performance.now();
    if (ctx.state !== 'running' && nowMs - this.lastCtxCheck > 1000) {
      this.lastCtxCheck = nowMs;
      void ctx.resume().then(() => { if (ctx.state === 'running') this.health.ctxResumes++; }).catch(() => undefined);
    }
    const el = A.el;
    if (!A.ready || el.ended || this.tx?.started) { this.watch.pos = -1; return; }
    if (el.paused) {
      // The engine says "playing" but the element is paused: the system did it (audio focus taken by a call, a headset
      // or media key, the browser). Ask it to play again a few times; if it keeps refusing, show the truth.
      this.watch.pos = -1;
      if (nowMs - this.unpause.at < 1200) return;
      this.unpause.at = nowMs;
      if (++this.unpause.tries <= 4) {
        void el.play().then(() => { this.health.stallsRecovered++; this.unpause.tries = 0; }).catch(() => undefined);
      } else {
        this.unpause.tries = 0;
        this.fault('external-pause', new Error('the system keeps pausing the audio; showing it as paused'));
        this.pause();
      }
      return;
    }
    this.unpause.tries = 0;
    if (this.watch.pos < 0 || Math.abs(el.currentTime - this.watch.pos) > 0.05 * Math.max(0.1, el.playbackRate)) {
      this.watch = { pos: el.currentTime, at: nowMs, tries: 0 };
      return;
    }
    const stalledFor = nowMs - this.watch.at;
    if (stalledFor < 3000 || ctx.state !== 'running') return;
    this.watch.at = nowMs; // one attempt per 3 s
    this.watch.tries++;
    if (this.watch.tries === 1) { void el.play().catch(() => undefined); return; }
    // second attempt: re-attach the same source at the same spot (no new decoding of anything else)
    if (A.url && this.watch.tries <= 3) {
      const t = el.currentTime, rate = A.baseRate;
      el.src = A.url; el.load();
      const onReady = () => { el.removeEventListener('canplay', onReady); try { el.currentTime = t; el.playbackRate = rate; } catch { /* ignore */ } void el.play().catch(() => undefined); this.health.stallsRecovered++; };
      el.addEventListener('canplay', onReady);
    }
  }

  private tickIdle(A: Deck, dt: number) {
    const ctx = this.ctx!;
    const t = A.el.currentTime;
    const dur = isFinite(A.el.duration) ? A.el.duration : Infinity;
    const track = this.host.getTrack(A.trackId!);
    if (!track) return;
    const nxt = this.peek(A.trackId!);
    void ctx;
    const other = this.decks![1 - A.idx];

    if (A.el.ended || (isFinite(dur) && t >= dur - 0.04)) { this.handleEnded(A, nxt); return; }
    if (!nxt) {
      if (other.trackId) this.unload(other);
      if (this.plan) { this.plan = null; this.emitSnapshot(); }
      return;
    }
    // keep the next track loaded and ready on the idle deck
    if (other.trackId !== nxt.id) {
      if (!this.loadingNext) {
        this.loadingNext = true;
        void this.load(other, nxt).finally(() => { this.loadingNext = false; });
      }
      return;
    }
    if (!other.ready) return;

    // plan (predict the A speed at mix time because tempo drifts back to 1.0)
    const sig = this.planSig();
    if (!this.plan || this.plan.forId !== nxt.id || this.plan.sig !== sig || this.plan.plan.aMixStart < t + 2.5) {
      const predicted = this.glided(A.baseRate, Math.max(0, (this.plan?.plan.aMixStart ?? t + 30) - t));
      const plan = this.planFor(track, nxt, 'auto', t, predicted);
      this.plan = { forId: nxt.id, sig, plan };
      this.emitSnapshot();
    }
    const plan = this.plan.plan;
    const dtMix = (plan.aMixStart - t) / Math.max(0.5, A.el.playbackRate);

    // tempo drifts back toward the track's natural speed (inaudible, pitch-neutral)
    if (A.baseRate !== 1 && dtMix > 12) {
      A.baseRate = this.glided(A.baseRate, dt);
      A.el.playbackRate = A.baseRate;
    }
    if (dtMix <= ARM_AHEAD) {
      try { this.arm(plan, A, other, track, nxt, 'auto'); }
      catch (e) {
        this.fault('arm', e);
        this.abortTx(true);
        try { this.health.safeMixes++; this.arm(this.safePlan(track, nxt, 'auto', t), A, other, track, nxt, 'auto'); }
        catch (e2) { this.fault('arm-fallback', e2); this.abortTx(true); this.plan = { forId: nxt.id, sig: '', plan: { ...plan, aMixStart: Infinity } }; }
      }
    }
    void ctx;
  }

  private glided(rate: number, seconds: number): number {
    const step = GLIDE_PER_SEC * seconds;
    return rate > 1 ? Math.max(1, rate - step) : Math.min(1, rate + step);
  }

  private tickTx(tx: Tx, now: number) {
    // safety net: the outgoing track ran out before the mix ever began (bad timings, stalled load…) → don't go silent
    if (!tx.started) {
      const A = tx.from, d = isFinite(A.el.duration) ? A.el.duration : Infinity;
      const scheduledLater = !Number.isFinite(tx.startCtx) || tx.startCtx > now + 0.05; // a mix due right now is about to start: leave it
      if (scheduledLater && (A.el.ended || (isFinite(d) && A.el.currentTime >= d - 0.04) || !Number.isFinite(tx.startCtx))) {
        this.fault('stale-tx', new Error('armed transition never started'));
        this.abortTx(true);
        this.handleEnded(A, this.peek(A.trackId!));
        return;
      }
    }
    const u = clamp((now - tx.startCtx) / tx.plan.duration, 0, 1);
    if (!tx.bPlaying && now >= tx.bStartCtx - 0.03) this.kickB(tx);
    if (!tx.started && now >= tx.startCtx) { tx.started = true; this.emitSnapshot(); }
    if (tx.started && !tx.committed && u >= 0.5) this.commit(tx);

    // tempo meeting: both decks ride to a point between the two tempos, so neither has to move the whole gap
    if (tx.plan.meet && tx.started && tx.plan.phaseLock) {
      const An0 = tx.fromTrack.analysis, Bn0 = tx.toTrack.analysis;
      if (!tx.meetBase && hasGrid(An0) && hasGrid(Bn0)) {
        const r0 = tx.from.el.playbackRate, T0 = An0.bpm * r0, bN = Bn0.bpm * tx.plan.octave;
        tx.meetBase = { r0, b0: tx.bRate, fEnd: (T0 + tx.plan.meet * (bN - T0)) / T0 };
      }
      const mb = tx.meetBase;
      if (mb) { const f = 1 + (mb.fEnd - 1) * ride(u); tx.from.el.playbackRate = mb.r0 * f; tx.bRate = mb.b0 * f; }
    }
    // phase lock the incoming deck to the outgoing deck's beat grid
    if (tx.plan.phaseLock && tx.bPlaying) {
      const An = tx.fromTrack.analysis, Bn = tx.toTrack.analysis;
      const b = tx.to.el;
      if (hasGrid(An) && hasGrid(Bn) && !b.seeking && !b.paused && b.readyState >= 3 && b.currentTime > 0) {
        const e = phaseError(beatPhase(An, tx.from.el.currentTime, 1), beatPhase(Bn, b.currentTime, tx.plan.octave));
        const periodB = 60 / (Bn.bpm * tx.plan.octave);
        if (u < 0.08 && Math.abs(e) > 0.06 && now > tx.seekCooldown) {
          // still (nearly) silent: a seek is inaudible, so fix large offsets right away
          b.currentTime = Math.max(0, b.currentTime - e * periodB);
          tx.seekCooldown = now + 0.6;
        } else if (now > tx.seekCooldown) {
          const adj = clamp(-0.18 * e, -0.02, 0.02);
          b.playbackRate = tx.bRate * (1 + adj);
        }
      }
    }
    // outgoing deck ran out early, or the incoming deck stalled
    const aEnded = tx.from.el.ended || (isFinite(tx.from.el.duration) && tx.from.el.currentTime >= tx.from.el.duration - 0.03);
    if (now >= tx.endCtx || (tx.started && aEnded)) this.finishTx(tx);
  }

  private handleEnded(A: Deck, nxt: TrackRecord | null) {
    if (this.tx) {
      // a mix that is really under way covers the end of A; one that never started would leave silence: drop it
      if (this.tx.started) return;
      this.fault('stale-tx', new Error('track ended before its armed transition started'));
      this.abortTx(true);
    }
    if (nxt && nxt.status !== 'error') {
      // the plan didn't get the chance to run (e.g. very short track or late load): move on without a gap
      void this.beginTransitionTo(nxt, 'jump');
      return;
    }
    const tr = this.host.getTrack(A.trackId!);
    A.el.pause();
    A.el.currentTime = tr?.analysis?.trimStart ?? 0;
    this.setStatus('paused');
    this.host.onEnded();
  }

  // ───────────────────────────── state out ─────────────────────────────
  private setStatus(s: EngineStatus, force = false) {
    if (this.status === s && !force) return;
    this.status = s;
    this.emitSnapshot();
  }

  private emitSnapshot() {
    const snap: EngineSnapshot = {
      status: this.status,
      txPhase: this.tx ? (this.tx.started ? 'mixing' : 'armed') : 'none',
      nextId: this.tx?.toTrack.id ?? this.plan?.forId ?? null,
      plan: (() => {
        const p = this.tx?.plan ?? this.plan?.plan;
        return p ? { note: p.note, kind: p.kind, duration: p.duration, rate: this.tx?.bRate ?? p.bRate } : null;
      })(),
    };
    const key = JSON.stringify(snap);
    if (key === this.lastSnap) return;
    this.lastSnap = key;
    this.host.onSnapshot(snap);
  }
}

export { BASS_CUT_DB };
