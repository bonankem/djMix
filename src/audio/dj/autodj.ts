import { create } from 'zustand';
import { prioritizeAnalysis, useStore } from '../../store/useStore';
import { useView } from '../../store/useView';
import { dj, type DeckUnit } from './engine';
import { beatLen } from './grid';
import { LIVE_THRESHOLD, otherDeck, type DeckId } from './safe';
import { usePlays } from './plays';
import { chooseShape, choosePlayLen, planTransition, rankCandidates, vibeOf, energyTargetFor, type DeckView, type EntryKind, type LengthId, type Pick, type Plan, type Shape, type StyleId, type VibeId } from './autoplan';
import { startTicker } from './ticker';
import { MixPerformer } from './perform';
import { playScopeLabel, playScopePath, scopedTracks, usePlayScope } from '../../store/usePlayScope';
import { inFolder } from '../../lib/library';
import { MOVE_LABEL, glideEase, glideSeconds, type MoveChoice, type MoveId } from './moves';
import { lengthBias, profileOf } from './intel';

/**
 * Auto-DJ: the operator of the two decks. While it is ON it finds the playing deck, picks the next song, loads it onto the
 * idle deck, plans a hand-over at a musical boundary, starts the incoming deck beat-matched, moves the crossfader and
 * the bass EQs, and then does it all again. Everything it does goes through the same DeckUnit / DJEngine calls as the
 * on-screen controls, and every status line below describes an operation that is really under way.
 *
 * Switching it OFF only stops it deciding: nothing is paused, cut or muted, and the decks are the DJ's immediately.
 * It owns no hidden timers: the ticker, the async loads (guarded by `gen`) and the mix automation all end in `release()`.
 */

export type Stage =
  | 'off' | 'starting' | 'selecting' | 'loading' | 'preparing' | 'ready' | 'waiting' | 'transition' | 'mixing' | 'complete' | 'holding' | 'blocked';

export interface LogItem { at: number; text: string }
interface AutoState {
  on: boolean;
  /** decisions are suspended (a mix already under way still finishes) */
  paused: boolean;
  stage: Stage;
  action: string;
  active: DeckId | null;
  incoming: DeckId | null;
  currentId: string | null;
  nextId: string | null;
  nextLocked: boolean;
  reason: string;
  candidates: Pick[];
  plan: Plan | null;
  vibe: VibeId;
  /** energy target 0..1 for the next choices */
  energy: number;
  style: StyleId;
  /** which transition trick to use: 'auto' picks one from the two songs */
  move: MoveChoice;
  /** the trick used by the transition that is under way or was last performed, and the DJ's rating of it (thumbs) */
  lastMix: { move: MoveId; at: number; rated: 0 | 1 | -1 } | null;
  /** thumbs-up / thumbs-down totals per trick (-3..3): they bias future choices */
  scores: Partial<Record<MoveId, number>>;
  /** how long songs play before the hand-over */
  length: LengthId;
  log: LogItem[];
}

const PREFS = 'afterbeat.autodj';
function prefs(): Pick2 {
  try { return { vibe: 'balanced', energy: 0.55, style: 'auto', length: 'auto', move: 'auto', ...JSON.parse(localStorage.getItem(PREFS) || '{}') }; } catch { return { vibe: 'balanced', energy: 0.55, style: 'auto', length: 'auto', move: 'auto' }; }
}
type Pick2 = { vibe: VibeId; energy: number; style: StyleId; length: LengthId; move: MoveChoice };
const SCORES = 'afterbeat.autodj.moves';
function loadScores(): Partial<Record<MoveId, number>> { try { return JSON.parse(localStorage.getItem(SCORES) || '{}'); } catch { return {}; } }

const base = (): AutoState => ({ on: false, paused: false, stage: 'off', action: '', active: null, incoming: null, currentId: null, nextId: null, nextLocked: false, reason: '', candidates: [], plan: null, log: [], lastMix: null, scores: loadScores(), ...prefs() });
export const useAutoDJ = create<AutoState>(() => base());

const patch = (p: Partial<AutoState>) => {
  const cur = useAutoDJ.getState() as unknown as Record<string, unknown>;
  for (const k of Object.keys(p)) if (cur[k] !== (p as Record<string, unknown>)[k]) { useAutoDJ.setState(p); return; }
};
const st = () => useAutoDJ.getState();
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const title = (id: string | null) => { const t = id ? useStore.getState().tracks[id] : null; return t ? (t.artist ? `${t.title} – ${t.artist}` : t.title || t.fileName) : '—'; };
const side = (d: DeckId) => (d === 'A' ? 0 : 1);
const viewOf = (d: DeckUnit): DeckView => ({ analysis: d.analysis, dur: d.dur, rate: d.rate, pos: d.getPos() });

interface Mix { t0: number; perf: MixPerformer; out: DeckUnit; inc: DeckUnit; plan: Plan }
interface Glide { deck: DeckUnit; from: number; t0: number; dur: number; last: number }

class AutoDJ {
  private gen = 0;
  private stopTick: (() => void) | null = null;
  private busy = false;
  private mix: Mix | null = null;
  /** the DJ started the next deck by hand while the other was playing: Auto-DJ fades the old deck out for them */
  private takeover: { out: DeckUnit; inc: DeckUnit; t0: number; dur: number } | null = null;
  private yielded = '';
  /** when each deck last went from stopped to playing (so a press on the next deck is noticed as it happens) */
  private playSince: Record<DeckId, number> = { A: 0, B: 0 };
  private wasPlaying: Record<DeckId, boolean> = { A: false, B: false };
  private glide: Glide | null = null;
  private history: string[] = [];
  private failed = new Set<string>();
  private skipped = new Set<string>();
  private failStreak = 0;
  private retryAt = 0;
  private count = 0;
  private skipReq = false;
  private claimed: DeckId | null = null;
  private prepSince = 0;
  private prepFor = '';
  private planKey = '';
  private reselectAt = 0;
  /** a genre/vibe switch is under way: hand over soon, blended smoothly, entering the new song at its start */
  private switching = false;
  /** where the song on air came in and how long it is meant to play (null = to its end) */
  private onAir: { deck: DeckId; trackId: string | null; entryPos: number; playLen: number | null; kind: EntryKind } | null = null;
  /** the entry / length chosen for the song being prepared */
  private shape: { trackId: string; withGrid: boolean; shape: Shape } | null = null;
  private lastKind: EntryKind | null = null;
  /** the deck Auto-DJ is holding with a loop because the next song was not ready in time */
  private holding: DeckUnit | null = null;

  isOn() { return st().on; }
  isMixing() { return !!this.mix; }

  // ───────────── logging / status ─────────────
  private say(text: string, stage?: Stage) {
    patch({ action: text, ...(stage ? { stage } : {}) });
  }
  private note(text: string) {
    const log = [...st().log, { at: Date.now(), text }].slice(-7);
    useAutoDJ.setState({ log });
  }

  // ───────────── switching on / off ─────────────
  async start(): Promise<void> {
    if (st().on) return;
    const tracks = Object.values(useStore.getState().tracks).filter((t) => t.status !== 'error');
    const d = dj.deck('A');
    if (!tracks.length && !d.loaded && !dj.deck('B').loaded) { useStore.getState().notify('Add some songs to the library first: Auto-DJ needs music to play.', 'error'); return; }
    dj.ensure();
    void dj.resume();
    this.gen++;
    this.onAir = null; this.shape = null; this.lastKind = null;
    this.history = []; this.failed.clear(); this.skipped.clear(); this.failStreak = 0; this.retryAt = 0; this.count = 0; this.skipReq = false; this.claimed = null;
    this.mix = null; this.glide = null; this.busy = false; this.planKey = ''; this.takeover = null; this.yielded = '';
    useAutoDJ.setState({ ...base(), ...prefsOnly(), on: true, stage: 'starting', action: 'Auto-DJ is taking over the decks…', log: [] });
    useView.setState({ autopilot: true });
    dj.onUserCrossfade = () => this.onUserCrossfade();
    this.stopTick?.();
    this.stopTick = startTicker(() => this.tick(), 50);
    this.note('Auto-DJ switched on');
  }

  /** Stop deciding and hand the decks back. Music keeps playing exactly as it is. */
  stop(): void {
    this.switching = false;
    if (!st().on) return;
    const wasMixing = !!this.mix;
    this.release();
    useStore.getState().notify(wasMixing
      ? 'Auto-DJ off. A transition was in progress, so both decks keep playing as they are: the decks and crossfader are yours.'
      : 'Auto-DJ off. The music keeps playing and the decks are yours.');
  }

  private release() {
    this.gen++;
    this.stopTick?.(); this.stopTick = null;
    if (dj.onUserCrossfade) dj.onUserCrossfade = null;
    const m = this.mix;
    if (m) m.perf.abort();
    if (this.holding?.loop.on) this.holding.exitLoop();
    this.holding = null;
    if (this.takeover) { dj.setMixGains(null); this.takeover = null; }
    this.mix = null; this.glide = null; this.busy = false; this.skipReq = false; this.claimed = null; this.planKey = '';
    useAutoDJ.setState({ ...base(), ...prefsOnly(), on: false, stage: 'off', action: '', log: st().log });
    useView.setState({ autopilot: false });
  }

  pause(): void {
    if (!st().on || st().paused) return;
    patch({ paused: true });
    this.say(this.mix ? 'Paused: finishing the transition already under way, then holding.' : 'Paused: Auto-DJ is holding. Nothing will be loaded or mixed.', 'holding');
    this.note('Paused');
  }
  resume(): void {
    if (!st().on || !st().paused) return;
    patch({ paused: false });
    this.say('Resuming…', 'starting');
    this.note('Resumed');
  }

  // ───────────── DJ controls ─────────────
  setVibe(id: VibeId) {
    const v = vibeOf(id);
    patch({ vibe: id, energy: v.energy });
    this.savePrefs(); this.note(`Vibe: ${v.label}`);
    const s = st(), act = s.active ? dj.decks[s.active] : null;
    if (s.on && !this.mix && act?.playing) {
      // Find the closest fitting song right away and bring the hand-over forward (next phrase or so), blended smoothly.
      this.switching = true; this.shape = null; this.planKey = '';
      const pos = act.getPos();
      if (this.onAir) this.onAir.playLen = Math.max(0, pos - this.onAir.entryPos) + 20;
      this.say(`Switching to ${v.label}: finding the closest match…`);
    }
    this.reselect('vibe changed');
  }
  setEnergy(e: number) { patch({ energy: clamp(e, 0.05, 0.95) }); this.savePrefs(); this.reselectAt = performance.now() + 900; }
  setLength(l: LengthId) { patch({ length: l }); this.savePrefs(); this.shape = null; this.onAir = null; this.planKey = ''; this.note(`Song length: ${l}`); }
  setStyle(s: StyleId) { patch({ style: s }); this.savePrefs(); this.planKey = ''; this.note(`Transition style: ${s}`); }
  setMove(m: MoveChoice) { patch({ move: m }); this.savePrefs(); this.planKey = ''; this.note(`Transition move: ${m === 'auto' ? 'chosen for each pair' : MOVE_LABEL[m]}`); }
  /** Thumbs up / down on the transition that just played: it makes that trick more or less likely next time. */
  rateLast(v: 1 | -1) {
    const lm = st().lastMix;
    if (!lm) return;
    const scores = { ...st().scores }, cur = scores[lm.move] ?? 0;
    scores[lm.move] = clamp(cur - lm.rated + (lm.rated === v ? -v : v), -3, 3);
    const rated = lm.rated === v ? 0 : v;
    patch({ scores, lastMix: { ...lm, rated } });
    try { localStorage.setItem(SCORES, JSON.stringify(scores)); } catch { /* private mode */ }
    this.note(`${MOVE_LABEL[lm.move]}: ${rated > 0 ? 'liked' : rated < 0 ? 'disliked' : 'rating cleared'}`);
  }
  private savePrefs() { const s = st(); try { localStorage.setItem(PREFS, JSON.stringify({ vibe: s.vibe, energy: s.energy, style: s.style, length: s.length, move: s.move })); } catch { /* private mode */ } }

  /** Drop the choice for the next song (unless locked) so it is picked again with the new settings. */
  private reselect(why: string) {
    const s = st();
    if (!s.on || s.nextLocked || this.mix || s.stage === 'transition') return;
    if (s.nextId) { this.note(`Re-choosing the next song (${why})`); patch({ nextId: null, reason: '', plan: null }); this.planKey = ''; }
  }

  /** Play only this folder: Auto-DJ starts (or, if it is running, mixes out of the current song at the next bar) and picks only from it. */
  async playFolder(path: string[]) {
    const n = Object.values(useStore.getState().tracks).filter((t) => inFolder(t, path) && t.status !== 'error').length;
    if (!n) { useStore.getState().notify(`No playable songs in “${playScopeLabel(path)}”.`, 'error'); return; }
    usePlayScope.getState().set(path);
    this.skipped.clear();
    if (!st().on) await this.start();
    else if (!this.mix) { patch({ nextId: null, nextLocked: false, reason: '', plan: null }); this.planKey = ''; }
    if (st().on && !this.mix && (dj.decks.A.playing || dj.decks.B.playing)) this.skipCurrent();
    this.note(`Playing only “${playScopeLabel(path)}” (${n} songs)`);
  }
  /** The play scope changed while running: choose the next song again from the new pool (a locked choice is kept). */
  onScopeChanged() { if (st().on && !this.mix) this.reselect('play folder changed'); }

  /** Choose the next song by hand. It is locked: Auto-DJ will not replace it. */
  setNext(id: string, lock = true) {
    const t = useStore.getState().tracks[id];
    if (!t) return;
    if (t.status === 'error') { useStore.getState().notify(t.error ?? 'That track cannot be played.', 'error'); return; }
    if (st().on && id === dj.decks[st().active ?? 'A']?.trackId && dj.decks[st().active ?? 'A'].playing) { useStore.getState().notify('That track is the one playing right now.'); return; }
    this.skipped.delete(id); this.failed.delete(id);
    patch({ nextId: id, nextLocked: lock, reason: lock ? 'Chosen by you' : 'Chosen by you (can be replaced)', plan: null });
    this.planKey = '';
    this.note(`${lock ? 'Locked' : 'Queued'} next: ${title(id)}`);
  }
  lockNext(on: boolean) { if (st().nextId) { patch({ nextLocked: on }); this.note(on ? 'Next track locked' : 'Next track unlocked'); } }

  skipNext() {
    const id = st().nextId;
    if (!id || this.mix) return;
    this.skipped.add(id);
    patch({ nextId: null, nextLocked: false, reason: '', plan: null }); this.planKey = '';
    this.note(`Skipped suggestion: ${title(id)}`);
  }
  /** Move on to the next song now (at the next bar when beats are known), instead of waiting for the planned point. */
  skipCurrent() {
    if (!st().on || this.mix) return;
    this.skipReq = true; this.planKey = '';
    patch({ paused: false });
    this.note('Skip requested');
    this.say('Skipping: preparing the hand-over at the next bar…');
  }

  // ───────────── hooks from the engine ─────────────
  private onUserCrossfade() {
    if (!st().on) return;
    const t = this.takeover;
    if (t) {
      dj.setMixGains(null); this.takeover = null; this.yielded = `${t.out.trackId}|${t.inc.trackId}`;
      this.say('You moved the crossfader, so the mix is yours. Auto-DJ takes over again when one deck stops.', 'holding');
      this.note('Manual crossfader move: automatic switch cancelled');
      return;
    }
    if (!this.mix) return;
    const m = this.mix;
    m.perf.abort();
    this.mix = null;
    patch({ paused: true, plan: null });
    this.say('You moved the crossfader, so Auto-DJ stopped the transition and is holding. Press Resume to continue.', 'holding');
    this.note('Manual crossfader move: transition cancelled, holding');
  }

  // ───────────── live read-outs (called every frame by the panel) ─────────────
  countdown(): { secs: number } | null {
    const s = st(), p = s.plan;
    if (!s.on || !p || !s.active || this.mix) return null;
    const a = dj.decks[s.active];
    return { secs: Math.max(0, (p.startPos - a.getPos()) / Math.max(0.1, a.rate)) };
  }
  mixProgress(): number | null { const m = this.mix; return m ? m.perf.progress() : null; }
  /** What the waveforms should draw: the planned (or running) hand-over on both lanes. Times are file seconds. */
  window(): { out: DeckId; inc: DeckId; s: number; e: number; cut: number | null; tail: number; inPos: number; label: string; live: boolean; loop: { s: number; e: number } | null } | null {
    const s = st();
    const m = this.mix, p = m ? m.plan : s.on ? s.plan : null;
    const out = m ? m.out.id : s.active, inc = m ? m.inc.id : s.incoming;
    if (!p || !out || !inc) return null;
    const rate = Math.max(0.1, dj.decks[out].rate), cut = p.leadWall > 0 || p.move === 'brake' ? p.startPos + p.leadWall * rate : null;
    return { out, inc, s: p.startPos, e: cut !== null ? cut + p.tailWall * rate : p.startPos + p.lenFile, cut, tail: p.tailWall * rate, inPos: p.inPos, label: MOVE_LABEL[p.move].toUpperCase(), live: !!m, loop: p.loopOut };
  }
  mixMove(): MoveId | null { return this.mix ? this.mix.plan.move : null; }
  mixDecks(): { from: DeckId; to: DeckId } | null { return this.mix ? { from: this.mix.out.id, to: this.mix.inc.id } : null; }

  // ───────────── the loop (50 ms, on a worker clock; never blocks: loading and decoding are awaited) ─────────────
  private tick() {
    const s = st();
    if (!s.on) return;
    if (dj.holdAuto) return;   // a song request has the room (decks paused on purpose)
    try {
      this.runGlide();
      if (this.mix) { this.stepMix(); return; }
      if (this.takeover) { this.stepTakeover(); return; }
      if (s.paused) return;
      if (this.reselectAt && performance.now() > this.reselectAt) { this.reselectAt = 0; this.reselect('energy changed'); }
      const A = dj.decks.A, B = dj.decks.B;
      const aud = (d: DeckUnit) => dj.audible(d.id);
      for (const d of [A, B]) { if (d.playing && !this.wasPlaying[d.id]) this.playSince[d.id] = performance.now(); this.wasPlaying[d.id] = d.playing; }
      const playing = [A, B].filter((d) => d.playing);
      let act: DeckUnit | null = null;
      if (playing.length === 2) {
        if (this.beginTakeover(A, B)) return;
        const [lo, hi] = aud(A) <= aud(B) ? [A, B] : [B, A];
        if (aud(lo) > LIVE_THRESHOLD) { patch({ active: null }); this.say('Both decks are audible: waiting for your mix to finish before taking over.', 'holding'); return; }
        act = hi;
      } else if (playing.length === 1) act = playing[0];

      if (!act) { this.bootstrap(); return; }
      this.runActive(act);
    } catch (e) {
      console.warn('[afterbeat] auto-dj tick failed', e);
    }
  }

  /** Both decks are playing and audible with no mix of ours: the DJ pressed play on the next deck. Fade the old song out and hand over. */
  private beginTakeover(A: DeckUnit, B: DeckUnit): boolean {
    // only on the moment the DJ presses play on one deck while the other is on air (not for a hold-to-preview CUE)
    const fresh = (d: DeckUnit) => performance.now() - this.playSince[d.id] < 2000 && !(d as unknown as { cuePrev?: boolean }).cuePrev;
    const inc = fresh(B) && !fresh(A) ? B : fresh(A) && !fresh(B) ? A : null;
    if (!inc) return false;
    const out = inc === A ? B : A;
    if (dj.audible(out.id) < 0.25 || out.getPos() >= out.dur - 1) return false;
    if (this.yielded === `${out.trackId}|${inc.trackId}`) return false;
    const rate = Math.max(0.1, out.rate);
    const end = Math.max(1, Math.min(out.dur, out.analysis && out.analysis.trimEnd > 0 ? out.analysis.trimEnd : out.dur));
    const beats = out.grid ? 16 * beatLen(out.grid) / rate : 8;
    const dur = clamp(Math.min(beats, (end - out.getPos()) / rate - 0.3), 1.5, 12);
    this.takeover = { out, inc, t0: performance.now(), dur: dur * 1000 };
    this.claimed = inc.id;
    patch({ stage: 'mixing', active: out.id, incoming: inc.id, currentId: out.trackId, plan: null, action: `Deck ${inc.id} started: switching from Deck ${out.id}` });
    this.say(`You started Deck ${inc.id}, so Auto-DJ is fading out Deck ${out.id} for you.`, 'mixing');
    this.note(`Deck ${inc.id} started by hand: switching from Deck ${out.id} over ${dur.toFixed(0)} s`);
    return true;
  }

  private stepTakeover() {
    const t = this.takeover!;
    const { out, inc } = t;
    if (!inc.playing) {   // the DJ stopped the new deck again: leave things as they are
      dj.setMixGains(null); this.takeover = null; this.yielded = `${out.trackId}|${inc.trackId}`;
      this.say(`Deck ${inc.id} was stopped, so the switch is cancelled.`, 'holding'); this.note('New deck stopped: switch cancelled');
      return;
    }
    const u = clamp((performance.now() - t.t0) / t.dur, 0, 1);
    if (out.playing && u < 1) {
      const e = u * Math.PI / 2;
      dj.setMixGains({ A: out.id === 'A' ? Math.cos(e) : Math.sin(e), B: out.id === 'B' ? Math.cos(e) : Math.sin(e) });
      dj.setCrossfader(side(out.id) + (side(inc.id) - side(out.id)) * u, false);
      patch({ action: `Switching: Deck ${out.id} → Deck ${inc.id} (${Math.round(u * 100)}%)` });
      return;
    }
    // done: the old deck stops and loads its next song, the new deck is now the one on air
    dj.setMixGains(null);
    dj.setCrossfader(side(inc.id), false);
    if (out.loop.on) out.exitLoop();
    out.pause();
    if (this.holding === out) this.holding = null;
    if (out.trackId) this.history.push(out.trackId);
    this.count++;
    this.takeover = null; this.onAir = null; this.shape = null; this.switching = false; this.planKey = ''; this.claimed = inc.id;
    patch({ stage: 'complete', action: `Switch complete: Deck ${inc.id} is playing ${title(inc.trackId)}`, active: inc.id, incoming: out.id, currentId: inc.trackId, nextId: null, nextLocked: false, reason: '', plan: null, candidates: [] });
    this.note(`Switch complete: now ${title(inc.trackId)}`);
    this.retryAt = 0; this.say(`Deck ${out.id} is loading the next track…`, 'selecting');
  }

  private freeDeck(): DeckId {
    const A = dj.decks.A, B = dj.decks.B;
    if (!A.loaded) return 'A';
    if (!B.loaded) return 'B';
    return useAutoDJ.getState().incoming ?? (A.offset >= A.dur - 0.5 ? 'A' : 'B');
  }

  /** Nothing is playing: start a deck that is ready (the DJ's own loaded track, or the next one), else prepare an opener. */
  private bootstrap() {
    const s = st();
    const prev = s.active ? dj.decks[s.active] : null;
    if (prev && prev.loaded && !prev.playing && prev.offset < prev.dur - 1.5) {
      // the song was stopped part-way (pause or CUE on the deck): that is the DJ's decision, so Auto-DJ holds
      patch({ active: null, paused: true, plan: null });
      this.say(`You stopped Deck ${prev.id}, so Auto-DJ is holding. Press Resume to carry on.`, 'holding');
      this.note(`Deck ${prev.id} stopped by hand: holding`);
      return;
    }
    patch({ active: null });
    const A = dj.decks.A, B = dj.decks.B;
    const ready = [A, B].filter((d) => d.loaded && d.phase === 'ready' && d.offset < d.dur - 1 && !this.history.includes(d.trackId ?? ''));
    const pick = ready.find((d) => d.trackId === s.nextId) ?? ready[0];
    if (pick) {
      if (dj.ctx.state !== 'running') { this.say('The browser is holding the audio: click anywhere on the page to let it play.', 'holding'); void dj.resume(); return; }
      this.claim(pick.id);
      pick.play();
      this.note(`Started Deck ${pick.id}: ${title(pick.trackId)}`);
      this.say(`Deck ${pick.id} started: ${title(pick.trackId)}`, 'starting');
      patch({ active: pick.id, incoming: otherDeck(pick.id), currentId: pick.trackId, nextId: pick.trackId === s.nextId ? null : s.nextId, plan: null, reason: s.nextId === pick.trackId ? '' : s.reason });
      this.planKey = '';
      return;
    }
    void this.prepare(null);
  }

  /** Put the crossfader and the channel fader on this deck's side so the audience hears it. */
  private claim(id: DeckId) {
    const d = dj.decks[id];
    if (this.claimed !== id || dj.audible(id) < 0.5) {
      const want = side(id);
      if (Math.abs(dj.x - want) > 0.02) { dj.setCrossfader(want, false); this.note(`Crossfader moved to Deck ${id}`); }
      if (d.fader < 0.9) { d.setFader(1); this.note(`Deck ${id} channel fader raised`); }
      this.claimed = id;
    }
  }

  private runActive(act: DeckUnit) {
    const s = st();
    const inc = dj.decks[otherDeck(act.id)];
    if (s.active !== act.id || s.currentId !== act.trackId) {
      patch({ active: act.id, incoming: inc.id, currentId: act.trackId });
      this.claim(act.id);
    }
    if (!this.onAir || this.onAir.deck !== act.id || this.onAir.trackId !== act.trackId) {
      // a song Auto-DJ did not bring in itself (the DJ's own, or the opener): it gets a fresh play length from where it is now
      const v = vibeOf(s.vibe);
      this.onAir = { deck: act.id, trackId: act.trackId, entryPos: act.getPos(), playLen: choosePlayLen(v, energyTargetFor(v, s.energy, this.count), s.length, Math.random, lengthBias(profileOf({ ...(useStore.getState().tracks[act.trackId ?? ''] ?? { id: '', title: '', artist: '', album: '', genre: '', fileName: '' }) }))), kind: 'start' };
      this.planKey = '';
      this.note(this.onAir.playLen === null ? 'Plays to the end of the song' : `Plans to play about ${Math.round(this.onAir.playLen)} s of this song`);
    }
    // the incoming deck is not ours to touch while it is audible and playing
    if (inc.playing && dj.audible(inc.id) > LIVE_THRESHOLD) return;

    const prepared = this.isPrepared(inc);
    if (this.holding && (this.holding !== act || !act.loop.on)) this.holding = null;
    if (!prepared && !this.holding && act.grid && !act.loop.on) {
      // the song is running out and the next one is not ready: loop its last bars rather than let it end (the next song takes over from the loop)
      const end = Math.max(1, Math.min(act.dur, act.analysis && act.analysis.trimEnd > 0 ? act.analysis.trimEnd : act.dur));
      const leftWall = (end - act.getPos()) / Math.max(0.1, act.rate);
      if (leftWall < 8 && leftWall > 0.6) {
        act.autoLoop(8); this.holding = act;
        this.note('Next song not ready: holding the current one with an 8-beat loop');
        this.say('The next track is not ready yet, so the current song is held in an 8-beat loop. It will not stop.', 'holding');
      }
    }
    if (!prepared) {
      if (!this.busy && s.nextId && inc.trackId === s.nextId && inc.loaded && inc.phase === 'ready') { this.waitingText(inc); return; } // waiting for the analysis
      if (!this.busy && performance.now() >= this.retryAt) void this.prepare(act.id);
      else if (!this.busy && s.stage !== 'blocked') this.waitingText(inc);
      return;
    }
    // prepared: plan, count down, start
    const fxFree = this.fxFree();
    // the DJ dragged the incoming deck's playhead somewhere: the new song comes in from exactly there
    const placed = !inc.playing && Math.abs(inc.offset - inc.cue) > 0.5 && inc.offset < inc.dur - 2 ? inc.offset : null;
    const key = `${act.trackId}|${inc.trackId}|${s.style}|${s.move}|${s.vibe}|${s.length}|${Math.round(act.rate * 200)}|${inc.analysis ? 1 : 0}|${this.skipReq ? 1 : 0}|${fxFree ? 1 : 0}|${placed === null ? '' : Math.round(placed * 20)}`;
    if (!this.shape || this.shape.trackId !== inc.trackId || this.shape.withGrid !== !!inc.analysis) {
      const v = vibeOf(s.vibe);
      this.shape = { trackId: inc.trackId!, withGrid: !!inc.analysis, shape: chooseShape(inc.analysis, inc.dur, v, energyTargetFor(v, s.energy, this.count), s.length, this.lastKind, Math.random, useStore.getState().tracks[inc.trackId!], this.switching) };
    }
    const pos = act.getPos();
    if (key !== this.planKey || (s.plan && s.plan.startPos < pos + 0.05 * act.rate && s.plan.startPos - pos < -1)) {
      this.planKey = key;
      const sh = this.shape.shape;
      // a skip or a genre switch is a plain, quick blend; otherwise the planner picks a move that suits the two songs
      const move: MoveChoice = this.skipReq || this.switching ? 'blend' : s.move;
      let plan = planTransition(viewOf(act), viewOf(inc), inc.cue, this.switching && s.style === 'auto' ? 'smooth' : s.style, vibeOf(s.vibe), pos, {
        playing: this.onAir ? { entryPos: this.onAir.entryPos, playLen: this.onAir.playLen } : undefined,
        entry: placed !== null ? { entryPos: placed, entryLabel: 'where you placed it', entryKind: sh.entryKind } : { entryPos: sh.entryPos, entryLabel: sh.entryLabel, entryKind: sh.entryKind },
        move, fxFree, last: this.lastMove, score: s.scores,
      });
      if (this.skipReq) plan = this.asap(plan, act);
      patch({ plan });
      this.note(`Plan: ${plan.text}`);
    }
    let plan = st().plan;
    if (!plan) return;
    if (this.holding === act && act.loop.on) { // the song is only still playing because of the loop: hand over right now
      const g = act.grid;
      plan = { ...plan, move: 'blend', moveWhy: '', leadWall: 0, tailWall: 0, bridgeBeats: 0, loopOut: null, meet: 0, horn: false, startPos: pos, lenFile: g ? 8 * beatLen(g) : 4 * act.rate, lenWall: g ? (8 * beatLen(g)) / act.rate : 4, anchor: 'beat', text: `${plan.text} (started from the loop)` };
      patch({ plan });
    }
    const left = (plan.startPos - pos) / Math.max(0.1, act.rate);
    if (dj.ctx.state !== 'running') { this.say('The browser is holding the audio: click anywhere on the page so the transition can run.', 'holding'); void dj.resume(); return; }
    if (left <= 0.06) { this.startMix(act, inc, plan); return; }
    if (left <= 10) this.say(`Waiting for ${plan.anchor === 'phrase' ? 'the phrase boundary' : plan.anchor === 'bar' ? 'the bar line' : 'the transition point'}: Deck ${inc.id} starts in ${left.toFixed(1)} s`, 'waiting');
    else this.say(`Deck ${inc.id} ready: ${title(inc.trackId)}. Transition planned, ${plan.text}.`, 'ready');
  }

  /** Move a planned start to the next bar line right away (used by "Skip"). */
  private asap(plan: Plan, act: DeckUnit): Plan {
    const g = act.grid, rate = Math.max(0.1, act.rate), pos = act.getPos();
    const end = Math.max(1, Math.min(act.dur, act.analysis && act.analysis.trimEnd > 0 ? act.analysis.trimEnd : act.dur));
    const floor = pos + 1.0 * rate;
    let start = floor;
    if (g && plan.beatMatch) { const bar = beatLen(g) * 4; start = g.downbeat + Math.ceil((floor - g.downbeat) / bar) * bar; }
    let len = plan.lenFile;
    if (start + len > end) len = Math.max(0.4 * rate, end - start - 0.1 * rate);
    if (start > end - 0.5 * rate) start = Math.max(pos + 0.2 * rate, end - 1.0 * rate);
    return { ...plan, startPos: start, lenFile: len, lenWall: len / rate, anchor: g && plan.beatMatch ? 'bar' : 'time', text: `skip: ${plan.text.replace(/from .*?(?=,|$)/, 'from the next bar')}` };
  }

  private lastMove: MoveId | null = null;
  /** echo / reverb moves need both decks' effect slots: they are only used while the DJ has none switched on */
  private fxFree(): boolean { return [dj.decks.A, dj.decks.B].every((d) => d.fxs.every((f) => !f.on) && !d.braking && !d.rolling); }

  private isPrepared(inc: DeckUnit): boolean {
    const id = st().nextId;
    if (!id || inc.trackId !== id || !inc.loaded || inc.phase !== 'ready') return false;
    if (inc.analysis) return true;
    // give the analysis a fair chance; without it the hand-over is a plain crossfade
    return performance.now() - this.prepSince > 25000;
  }

  private waitingText(inc: DeckUnit) {
    if (inc.phase === 'ready' && inc.loaded && !inc.analysis && inc.trackId === st().nextId) {
      this.say(`Preparing beat grid: analysing ${title(inc.trackId)} for Deck ${inc.id}…`, 'preparing');
    }
  }

  // ───────────── preparing the next song (async, never touches a live deck) ─────────────
  private async prepare(act: DeckId | null) {
    if (this.busy) return;
    this.busy = true;
    const g = this.gen;
    try {
      const incId = act ? otherDeck(act) : this.freeDeck();
      const dk = dj.decks[incId];
      patch({ incoming: incId });
      if (dk.playing && (dj.audible(incId) > LIVE_THRESHOLD || performance.now() - this.playSince[incId] < 20000)) return;   // never load over a deck the DJ just started

      // a track the DJ loaded onto the idle deck by hand is the new "next": keep it, locked
      let s = st();
      if (act && dk.loaded && dk.phase === 'ready' && dk.trackId && dk.trackId !== s.nextId && !dk.playing && dk.offset < dk.dur - 2 && !this.history.includes(dk.trackId) && useStore.getState().tracks[dk.trackId]) {
        patch({ nextId: dk.trackId, nextLocked: true, reason: `You loaded this on Deck ${incId}`, plan: null });
        this.note(`Using your Deck ${incId} track as next: ${title(dk.trackId)}`);
        s = st();
      }

      if (!s.nextId) {
        this.say('Selecting the next track…', 'selecting');
        await new Promise((r) => setTimeout(r, 0));
        if (g !== this.gen) return;
        const cur = act && dj.decks[act].trackId ? useStore.getState().tracks[dj.decks[act].trackId!] ?? null : null;
        const v = vibeOf(st().vibe);
        const opts = { plays: usePlays.getState().n, history: this.history, exclude: new Set([...this.failed, ...this.skipped]), vibe: v, energy: energyTargetFor(v, st().energy, this.count), limit: 8 };
        const pool = scopedTracks(useStore.getState().tracks);   // "play only this folder" limits what Auto-DJ may pick
        let picks = rankCandidates(cur, pool, opts);
        if (!picks.length && this.skipped.size) { this.skipped.clear(); picks = rankCandidates(cur, pool, { ...opts, exclude: new Set(this.failed) }); }
        if (!picks.length) {
          patch({ candidates: [] });
          const where = playScopePath() ? `the folder “${playScopeLabel(playScopePath())}”` : 'the library';
          this.say(act ? `No other playable track in ${where}. The current song plays on.` : `No playable track found in ${where}.`, 'blocked');
          this.retryAt = performance.now() + 4000;
          return;
        }
        patch({ nextId: picks[0].id, nextLocked: false, reason: picks[0].reason, candidates: picks, plan: null });
        this.note(`Next: ${title(picks[0].id)}`);
        s = st();
      }

      const id = s.nextId!;
      const t = useStore.getState().tracks[id];
      if (!t) { patch({ nextId: null }); return; }
      if (dk.trackId !== id || !dk.loaded || dk.phase !== 'ready') {
        this.say(`Loading Deck ${incId}: ${title(id)}`, 'loading');
        this.note(`Loading Deck ${incId}: ${title(id)}`);
        const ok = await dj.load(incId, id);
        if (g !== this.gen) return;
        if (st().nextId !== id) return; // the choice changed while loading: the next pass follows the new one
        if (!ok) {
          if (dk.trackId && dk.trackId !== id && dk.phase !== 'error') { patch({ nextId: dk.trackId, nextLocked: true, reason: `You loaded this on Deck ${incId}` }); return; }
          this.failed.add(id);
          this.failStreak++;
          const wasLocked = st().nextLocked;
          this.note(`Could not load ${title(id)}`);
          useStore.getState().notify(wasLocked
            ? `The track you locked as next could not be loaded (${title(id)}). Auto-DJ is choosing another; the song playing now is not affected.`
            : `Auto-DJ skipped a track that would not load (${title(id)}). The song playing now is not affected.`, 'error');
          patch({ nextId: null, nextLocked: false, reason: '', plan: null });
          this.retryAt = performance.now() + (this.failStreak > 4 ? 8000 : 300);
          this.say(`Deck ${incId}: that file would not load: choosing another track…`, 'selecting');
          return;
        }
        this.failStreak = 0;
      }
      if (this.prepFor !== id) { this.prepFor = id; this.prepSince = performance.now(); }
      prioritizeAnalysis(id);
      this.say(dj.decks[incId].analysis ? `Deck ${incId} loaded: preparing the beat grid…` : `Preparing beat grid: analysing ${title(id)}…`, 'preparing');
    } catch (e) {
      console.warn('[afterbeat] auto-dj prepare failed', e);
      this.retryAt = performance.now() + 3000;
    } finally {
      if (g === this.gen) this.busy = false;
    }
  }

  // ───────────── the transition ─────────────
  private startMix(out: DeckUnit, inc: DeckUnit, plan: Plan) {
    this.skipReq = false;
    patch({ stage: 'transition', action: `Transition starting: Deck ${inc.id} comes in`, plan });
    if (dj.audible(out.id) < 0.5) this.claim(out.id);
    const perf = new MixPerformer(out, inc, plan);   // starts the move: EQ, filters, effects, tempo and the incoming deck
    this.mix = { t0: performance.now(), perf, out, inc, plan };
    this.lastMove = plan.move;
    patch({ stage: 'mixing', action: `Mixing (${MOVE_LABEL[plan.move]}): Deck ${out.id} → Deck ${inc.id}`, nextId: st().nextId, lastMix: { move: plan.move, at: Date.now(), rated: 0 } });
    this.note(`Transition started: ${plan.text}`);
  }

  private stepMix() {
    const m = this.mix!;
    // the incoming deck stopped (someone paused it): do not keep fading the audience into silence
    if (m.perf.incStopped()) {
      m.perf.abort();
      this.mix = null;
      patch({ paused: true, plan: null });
      this.say(`Deck ${m.inc.id} was stopped during the transition, so Auto-DJ is holding. Press Resume to continue.`, 'holding');
      this.note('Incoming deck stopped: transition cancelled, holding');
      return;
    }
    m.perf.step();
    if (m.perf.finished()) this.finishMix(m);
    else patch({ action: `Mixing (${MOVE_LABEL[m.plan.move]}): Deck ${m.out.id} → Deck ${m.inc.id} (${Math.round(m.perf.progress() * 100)}%)` });
  }

  private finishMix(m: Mix) {
    const outId = m.out.trackId;
    m.perf.finish();                                 // stops the outgoing deck and puts every knob, filter and effect back
    if (this.holding === m.out) this.holding = null;
    if (outId) this.history.push(outId);
    this.count++;
    const sh = this.shape && this.shape.trackId === m.inc.trackId ? this.shape.shape : null;
    this.onAir = { deck: m.inc.id, trackId: m.inc.trackId, entryPos: m.plan.inPos, playLen: sh ? sh.playLen : null, kind: sh ? sh.entryKind : 'start' };
    this.lastKind = this.onAir.kind; this.shape = null; this.switching = false;
    this.mix = null; this.planKey = ''; this.claimed = m.inc.id;
    if (Math.abs(m.inc.pitch) > 0.002) this.glide = { deck: m.inc, from: m.inc.pitch, t0: performance.now(), dur: glideSeconds(m.inc.pitch) * 1000, last: m.inc.pitch };
    patch({ stage: 'complete', action: `Transition complete: Deck ${m.inc.id} is playing ${title(m.inc.trackId)}`, active: m.inc.id, incoming: m.out.id, currentId: m.inc.trackId, nextId: null, nextLocked: false, reason: '', plan: null, candidates: [] });
    this.note(`Transition complete (${MOVE_LABEL[m.plan.move]}): now ${title(m.inc.trackId)}`);
    this.retryAt = 0; this.say('Preparing the next track…', 'selecting');
  }

  /** After a beat-matched mix, ease the new song back to its own tempo (slower for bigger changes). Stops if the DJ touches the pitch fader. */
  private runGlide() {
    const g = this.glide;
    if (!g) return;
    if (!g.deck.playing || Math.abs(g.deck.pitch - g.last) > 0.0015 || g.deck.sync) { this.glide = null; return; }
    const p = clamp((performance.now() - g.t0) / g.dur, 0, 1);
    const v = g.from * (1 - glideEase(p));
    g.deck.setPitch(v); g.last = v;
    if (p >= 1) { g.deck.setPitch(0); this.glide = null; }
  }
}

const prefsOnly = () => { const p = prefs(); return { vibe: p.vibe, energy: p.energy, style: p.style, length: p.length, move: p.move }; };

export const autodj = new AutoDJ();
usePlayScope.subscribe(() => autodj.onScopeChanged());

// verification hook, next to the read-only one in useStore: lets a real-browser test drive and inspect the decks
if (typeof window !== 'undefined') Object.assign(((window as unknown as { __afterbeat?: object }).__afterbeat ??= {}), { dj, autodj });
