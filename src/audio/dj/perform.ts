import { dj, type DeckUnit } from './engine';
import { beatLen, gridOf, phaseDiff, rangeFor } from './grid';
import type { Plan } from './autoplan';
import { overlapGains, overlapStrips, isCutMove, ride, smooth, type MoveId } from './moves';
import type { FxSlot, FxType } from './effects';

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const side = (d: 'A' | 'B') => (d === 'A' ? 0 : 1);

/**
 * Performs one planned transition on the two decks: the audio half of Auto-DJ's hand-over. The planner (autoplan.ts, pure) decides
 * which move and when; this class turns that into EQ, filter, fader, effect and tempo moves on the audio clock.
 *
 *   overlap moves (blend, filter)   both songs play; mids and highs come in first, the bass changes hands on the phrase, the
 *                                   outgoing deck's tempo and the incoming deck's meet in the middle, and the old song's last
 *                                   bars can be looped so the blend never runs out of track
 *   cut moves (echo, wash, drop swap, spin-back)   the outgoing song plays alone for a bar or two, is cut exactly on a bar line
 *                                   (scheduled on the audio clock, not by a timer) and the new song starts on that same line
 *
 * Nothing here is hidden state: `abort()` and `finish()` put every knob, filter, effect slot and crossfader gain back.
 */
interface Saved { slot: FxSlot; type: FxType; p: Record<string, number> }

export class MixPerformer {
  readonly move: MoveId;
  private readonly cut: boolean;
  private readonly c: AudioContext;
  private readonly t0: number;
  private readonly lenSec: number;
  private readonly x0: number;
  private readonly x1: number;
  private readonly long: boolean;
  private readonly bpmOut0: number;
  private readonly gie: { bpm: number; downbeat: number } | null;
  private readonly go: ReturnType<typeof gridOf>;
  private tCut = 0;
  private tEnter = 0;
  private tFx = 0;
  private scheduled = false;
  private fxOn = false;
  private loopEngaged = false;
  private lastUi = 0;
  private saved: Saved[] = [];
  private done = false;
  private incStarted = false;
  private pumpedK = -Infinity;

  constructor(readonly out: DeckUnit, readonly inc: DeckUnit, readonly plan: Plan) {
    this.move = plan.move;
    this.cut = isCutMove(plan.move);
    this.c = dj.ctx;
    this.x0 = dj.x; this.x1 = side(inc.id);
    this.long = plan.lenWall >= 6;
    this.go = out.grid;
    const gi = inc.grid;
    this.gie = gi ? { bpm: gi.bpm * plan.octave, downbeat: gi.downbeat } : null;
    this.bpmOut0 = this.go ? this.go.bpm * out.rate : 0;
    this.t0 = this.c.currentTime;
    this.lenSec = Math.max(0.12, plan.lenWall);
    this.begin();
  }

  // ───────────── start ─────────────
  private begin() {
    const { out, inc, plan } = this;
    inc.sync = false; out.sync = false;
    inc.setPitch(0);
    if (plan.beatMatch) { inc.setRange(rangeFor(plan.pitch)); inc.setPitch(plan.pitch); }
    if (inc.fader < 0.9) inc.setFader(1);
    let pos = plan.inPos;
    const go = this.go, gie = this.gie;
    if (!this.cut) {
      if (plan.beatMatch && go && gie) pos = Math.max(0, plan.inPos - phaseDiff(gie, plan.inPos, go, out.getPos()) * beatLen(gie));
      inc.setEq('lo', plan.bassSwap ? -1 : 0);
      if (plan.keyClash && this.move !== 'filter') inc.setEq('mid', -0.9);
      inc.seek(pos);
      inc.play();
      this.incStarted = true;
      if (plan.move === 'filter') inc.setFilter(-1);
      dj.setMixGains({ A: out.id === 'A' ? 1 : 0, B: out.id === 'B' ? 1 : 0 });
      return;
    }
    // cut moves: the new song waits for the bar line the outgoing song is cut on
    inc.setEq('lo', 0);
    inc.seek(pos);
    const boundary = plan.startPos + plan.leadWall * out.rate;
    this.tCut = plan.move === 'brake' ? this.c.currentTime : out.timeAt(boundary);
    if (plan.move !== 'brake') this.tCut = Math.max(this.tCut, this.c.currentTime + 0.05);
    const bs = go ? beatLen(go) / Math.max(0.1, out.rate) : 0.5;
    this.tEnter = this.tCut + plan.bridgeBeats * bs;
    this.tFx = this.tCut - bs;
    dj.setMixGains({ A: 1, B: 1 });
    if (plan.move === 'echo' || plan.move === 'wash') this.setupFx(plan.move);
    if (plan.move === 'dropswap') { dj.fireRiser(this.tCut, Math.max(0.5, this.tCut - this.c.currentTime), 0.5); }
  }

  private setupFx(move: 'echo' | 'wash') {
    const slots = this.out.fxs;
    this.saved = slots.map((slot) => ({ slot, type: slot.type, p: { ...slot.p } }));
    if (move === 'echo') { slots[0].select('echo', { amt: 0.62, fb: 0.58, div: 0.5 }); slots[1].select('filter', { amt: 1, cut: 0.95, res: 0.2, mode: 0 }); }
    else { slots[0].select('reverb', { amt: 0.7, decay: 0.85, mode: 1 }); slots[1].select('filter', { amt: 1, cut: 0.22, res: 0.15, mode: 1 }); }
  }

  // ───────────── running ─────────────
  progress(): number { return clamp((this.c.currentTime - this.t0) / this.lenSec, 0, 1); }
  /** the incoming song should be playing by now and is not (somebody stopped it) */
  incStopped(): boolean {
    if (!this.incStarted) return false;
    return !this.inc.playing && this.c.currentTime - this.t0 > 0.4 && this.c.currentTime > (this.cut ? this.tEnter + 0.4 : 0);
  }
  /** true once the whole move, tails included, has played out */
  finished(): boolean { return this.c.currentTime >= this.t0 + this.lenSec - 0.001; }
  /** state text for the panel */
  label(): string { return this.move; }

  step(): void {
    if (this.done) return;
    const now = this.c.currentTime, p = this.progress();
    const ui = performance.now() - this.lastUi > 60;
    if (ui) this.lastUi = performance.now();
    if (this.cut) this.stepCut(now, ui); else this.stepOverlap(p, ui);
  }

  private stepOverlap(u: number, ui: boolean) {
    const { out, inc, plan } = this;
    const mv = plan.move === 'filter' ? 'filter' : 'blend';
    const g = overlapGains(mv, u, this.long);
    dj.setMixGains({ A: out.id === 'A' ? g.out : g.inc, B: out.id === 'B' ? g.out : g.inc });
    if (plan.loopOut && !this.loopEngaged && out.getPos() >= plan.loopOut.s - 0.005 && out.getPos() < plan.loopOut.e) {
      this.loopEngaged = true; out.setLoop(plan.loopOut.s, plan.loopOut.e);
    }
    this.pump(u, g.out, g.inc);
    if (!ui) return;
    const e = smooth(u);
    dj.setCrossfader(this.x0 + (this.x1 - this.x0) * e, false);
    const s = overlapStrips(mv, u, plan.vary, plan.bassSwap);
    out.setEq('lo', s.out.lo); out.setEq('mid', s.out.mid); out.setEq('hi', s.out.hi);
    inc.setEq('lo', s.inc.lo); inc.setEq('hi', s.inc.hi);
    inc.setEq('mid', plan.keyClash && mv === 'blend' ? -0.9 * (1 - smooth((u - plan.vary.swapAt + 0.05) / 0.1)) : s.inc.mid);
    if (mv === 'filter') { out.setFilter(s.out.filt); inc.setFilter(s.inc.filt); }
    // both tempos ride to a meeting point instead of the incoming song doing all the work
    const go = this.go, gie = this.gie;
    if (plan.meet > 0 && go && gie && this.bpmOut0 > 0) {
      const T = this.bpmOut0 + (gie.bpm - this.bpmOut0) * plan.meet * ride(u);
      const po = T / go.bpm - 1, pi = T / gie.bpm - 1;
      if (Math.abs(po) > out.range) out.setRange(rangeFor(po));
      if (Math.abs(pi) > inc.range) inc.setRange(rangeFor(pi));
      out.setPitch(po); inc.setPitch(pi);
    }
  }

  /** The outgoing song dips a little under every beat of the incoming one while both play: the kicks do not pile up, and it pumps like a side-chain. */
  private pump(u: number, gOut: number, gInc: number) {
    const gi = this.gie, { inc, out } = this;
    if (!gi || !this.plan.beatMatch || !this.plan.bassSwap || u < 0.1 || u > 0.92) return;
    const now = this.c.currentTime, posI = inc.getPos(), bl = beatLen(gi), rate = Math.max(0.1, inc.rate);
    const depth = 1 - 0.2 * Math.min(1, Math.min(gOut, gInc) * 1.6);
    const gain = out.duckN.gain;
    for (let k = Math.ceil((posI - gi.downbeat) / bl - 1e-6); ; k++) {
      const t = now + (gi.downbeat + k * bl - posI) / rate;
      if (t > now + 0.3) break;
      if (k <= this.pumpedK || t < now) continue;
      gain.setValueAtTime(1, t); gain.linearRampToValueAtTime(depth, t + 0.012); gain.setTargetAtTime(1, t + 0.014, 0.06);
      this.pumpedK = k;
    }
  }

  private stepCut(now: number, ui: boolean) {
    const { out, inc, plan } = this;
    // effects come on one beat before the cut, and the filter keeps closing / opening as the tail rings
    if (!this.fxOn && (plan.move === 'echo' || plan.move === 'wash') && now >= this.tFx) {
      this.fxOn = true; for (const s of out.fxs) s.toggle(true);
    }
    if (ui && plan.move === 'dropswap' && now < this.tCut) out.setFilter(0.85 * smooth((now - this.t0) / Math.max(0.2, this.tCut - this.t0)));
    if (ui && this.fxOn && now > this.tCut && (plan.move === 'echo' || plan.move === 'wash')) {
      const f = clamp((now - this.tCut) / Math.max(0.5, plan.tailWall), 0, 1);
      out.fxs[1].setParam('cut', plan.move === 'echo' ? 0.95 - 0.5 * f : 0.22 + 0.3 * f);
    }
    // a quarter of a second ahead, everything for the hand-over is scheduled on the audio clock
    if (!this.scheduled && now >= (plan.move === 'brake' ? this.tCut - 0.03 : this.tCut - 0.25)) {
      this.scheduled = true;
      if (plan.move === 'echo' || plan.move === 'wash') {
        out.cutSourceAt(this.tCut);
        if (plan.bridgeBeats > 0 && this.bpmOut0 > 0) dj.fireBridge(this.tCut, this.bpmOut0, plan.bridgeBeats, 0.55);
      } else if (plan.move === 'dropswap') {
        out.cutSourceAt(this.tCut, 0.006);
        dj.fireSample(7, 0.55, this.tCut);
        dj.fireSample(5, 0.22, this.tCut);
      } else if (plan.move === 'brake') {
        const keep = { brakeT: out.brakeT, spinT: out.spinT, resume: out.resume };
        out.setBrake({ brakeT: 1.1, spinT: 0.85, resume: false });
        out.brake(Math.random() < 0.5 ? 'spin' : 'brake');
        out.setBrake(keep);
      }
      inc.play(Math.max(this.tEnter, now));
      this.incStarted = true;
      if (plan.horn) dj.fireSample(6, 0.3, this.tEnter);
    }
    if (this.scheduled && ui && now >= this.tEnter) dj.setCrossfader(this.x1, false);
  }

  // ───────────── end ─────────────
  private resetPump() { const g = this.out.duckN.gain, t = this.c.currentTime; g.cancelScheduledValues(t); g.setValueAtTime(1, t); }
  private restoreStrips() {
    this.resetPump();
    for (const d of [this.out, this.inc]) {
      if (d.eq.lo !== 0) d.setEq('lo', 0);
      if (d.eq.mid !== 0) d.setEq('mid', 0);
      if (d.eq.hi !== 0) d.setEq('hi', 0);
      if (d.filt !== 0) d.setFilter(0);
    }
  }
  private restoreFx() {
    if (!this.saved.length) return;
    for (const s of this.saved) { try { s.slot.toggle(false); s.slot.select(s.type, s.p); } catch (e) { console.warn('[afterbeat] restoring effect failed', e); } }
    this.saved = [];
  }

  /** The move played out: the outgoing deck stops and everything is put back. The incoming deck carries on. */
  finish() {
    if (this.done) return;
    this.done = true;
    dj.setMixGains(null);
    dj.setCrossfader(this.x1, false);
    this.out.pause();
    if (this.out.loop.on) this.out.exitLoop();
    this.restoreStrips();
    this.restoreFx();
    if (this.out.pitch !== 0) this.out.setPitch(0);
  }

  /** Stop in the middle (DJ grabbed the crossfader, Auto-DJ switched off, incoming deck stopped): both decks keep playing as they are. */
  abort() {
    if (this.done) return;
    this.done = true;
    const { out } = this;
    dj.setMixGains(null);
    // a cut that is still in the future is called off; one already made cannot be undone
    if (this.cut && this.scheduled && this.c.currentTime < this.tCut) out.uncutSource();
    if (out.loop.on && this.loopEngaged) out.exitLoop();
    this.restoreStrips();
    this.restoreFx();
  }
}
