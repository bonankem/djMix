import type { Analysis, Personality, TrackRecord } from '../types';
import { camelotDistance } from './camelot';
import { exitScore } from './zones';
import { moveWeights, vary, type Variation } from './dj/moves';

export const MAX_TEMPO_ADJUST = 0.08; // never stretch more than ±8 %

export type PlanMode = 'auto' | 'skip' | 'jump';

export interface TransitionPlan {
  kind: 'beatmatched' | 'crossfade' | 'skip' | 'cut';
  /** Position in the outgoing track (media seconds) where the fade starts. */
  aMixStart: number;
  /** Length of the overlap in real seconds. */
  duration: number;
  /** Position in the incoming track (media seconds) that lands on aMixStart. */
  bStart: number;
  /** Incoming playback rate (pitch is preserved by the media element). */
  bRate: number;
  /** Half/double-time folding applied to the incoming tempo (1, 2 or 0.5). */
  octave: number;
  /** Phase-lock the incoming deck to the outgoing deck's beat grid. */
  phaseLock: boolean;
  /** Swap bass / trim highs during the overlap. */
  eq: boolean;
  keyDistance: number | null;
  note: string;
  /** auto mixes only: which shaped overlap is used ('blend' = staggered-EQ bass swap, 'filter' = filter sweep) */
  move?: 'blend' | 'filter';
  /** the overlap is long enough for the shaped curves (cut-in fader, staggered EQ, filter); false = the classic equal-power fade */
  shaped?: boolean;
  /** fraction of the tempo gap the outgoing deck takes on during the overlap (0 = none) */
  meet?: number;
  vary?: Variation;
}

export interface PlanInput {
  a: TrackRecord;
  b: TrackRecord;
  fromPos: number;
  rateA: number;
  personality: Personality;
  tempoMatch: boolean;
  eqMix: boolean;
  keyAware: boolean;
  mode: PlanMode;
  /** allow the shaped overlaps (filter sweep, staggered EQ, tempo meeting); off keeps the classic fade */
  moves?: boolean;
  rng?: () => number;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const hasGrid = (an?: Analysis): an is Analysis => !!an && an.bpm > 0 && an.beatConfidence >= 0.3;
const BEATS: Record<Personality, number> = { smooth: 32, balanced: 16, energetic: 8 };
const SECS: Record<Personality, number> = { smooth: 12, balanced: 7, energetic: 3.5 };
const SKIP_SECS: Record<Personality, number> = { smooth: 4, balanced: 3, energetic: 2 };
export const PERSONALITY_BLURB: Record<Personality, string> = {
  smooth: 'Long, gentle blends',
  balanced: 'Natural, phrase-length mixes',
  energetic: 'Short, punchy transitions',
};

/** Octave-fold B's tempo toward A's and compute the rate needed to match (null when impossible). */
export function matchTempo(bpmAEffective: number, bpmB: number): { rate: number; octave: number } | null {
  let best: { rate: number; octave: number } | null = null;
  for (const octave of [1, 2, 0.5]) {
    const rate = bpmAEffective / (bpmB * octave);
    if (!best || Math.abs(rate - 1) < Math.abs(best.rate - 1)) best = { rate, octave };
  }
  return best && Math.abs(best.rate - 1) <= MAX_TEMPO_ADJUST ? best : null;
}

export function bFirstDownbeat(b: Analysis): number {
  const p = 60 / b.bpm;
  const n = Math.max(0, Math.ceil((b.trimStart - b.downbeat - 0.06) / (4 * p)));
  return b.downbeat + n * 4 * p;
}

export function planTransition(inp: PlanInput): TransitionPlan {
  const { a, b, fromPos, rateA, personality, mode } = inp;
  const A = a.analysis, B = b.analysis;
  const aLen = A?.duration ?? a.duration;
  const aEnd = A ? Math.min(A.trimEnd, aLen) : aLen;
  const keyDistance = inp.keyAware ? camelotDistance(A?.camelot ?? null, B?.camelot ?? null) : null;
  const eq = inp.eqMix;

  // ---- tempo compatibility ----
  const gridA = hasGrid(A), gridB = hasGrid(B);
  let match: { rate: number; octave: number } | null = null;
  let tempoNote = '';
  if (inp.tempoMatch && gridA && gridB && mode !== 'jump') {
    match = matchTempo(A!.bpm * rateA, B!.bpm);
    if (!match) tempoNote = `tempo gap too large (${Math.round(A!.bpm)} vs ${Math.round(B!.bpm)} BPM)`;
  } else if (!inp.tempoMatch) tempoNote = 'tempo matching off';
  else if (mode !== 'jump') tempoNote = !gridA || !gridB ? 'no reliable beat grid' : '';

  const bStartPlain = B ? B.trimStart : 0;
  const bStartGrid = match && B ? bFirstDownbeat(B) : bStartPlain;

  const keyNote = keyDistance === null ? '' : keyDistance <= 1 ? 'harmonic' : keyDistance === 2 ? 'keys close' : 'keys clash';

  // ---- jump: user picked a track explicitly ----
  if (mode === 'jump') {
    return { kind: 'cut', aMixStart: fromPos, duration: 1.0, bStart: bStartPlain, bRate: 1, octave: 1, phaseLock: false, eq: false, keyDistance, note: 'Quick fade to your pick' };
  }

  // ---- skip: leave now, but on a beat if we can ----
  if (mode === 'skip') {
    let start = fromPos + 0.9;
    if (gridA) {
      const p = 60 / A!.bpm;
      start = A!.firstBeat + Math.ceil((fromPos + 0.9 - A!.firstBeat) / p) * p;
    }
    start = Math.min(start, Math.max(fromPos + 0.1, aEnd - 0.4));
    const dur = clamp(Math.min(SKIP_SECS[personality], Math.max(0.6, (aEnd - start) / rateA - 0.1)), 0.6, 6);
    const bm = !!match;
    return {
      kind: 'skip', aMixStart: start, duration: dur, bStart: bm ? bStartGrid : bStartPlain, bRate: match ? match.rate : 1, octave: match ? match.octave : 1,
      phaseLock: bm, eq, keyDistance, note: bm ? 'Skip, landed on the beat' : 'Skip with a quick fade',
    };
  }

  // ---- auto: pick duration ----
  const beatmatched = !!match;
  let dur: number;
  if (beatmatched) dur = (BEATS[personality] * 60) / (A!.bpm * rateA);
  else dur = SECS[personality];
  const bLen = B ? Math.max(5, Math.min(B.trimEnd, B.duration) - bStartGrid) : 60;
  dur = Math.min(dur, 0.35 * Math.max(10, aEnd), 0.35 * bLen, 40);
  if (keyDistance !== null && keyDistance >= 3) dur = Math.min(dur, personality === 'smooth' ? 6 : 4.5);
  dur = Math.max(dur, 2);

  const minStart = fromPos + 4;
  let hi = aEnd - dur * rateA - 0.5;
  let start: number;
  if (hi < minStart) {
    // very little track left: take what is there
    start = Math.max(fromPos + 0.8, Math.min(minStart, aEnd - 2.5));
    dur = clamp((aEnd - start) / rateA - 0.4, 1.2, dur);
    hi = start;
  } else {
    const periodA = gridA ? 60 / A!.bpm : 0;
    const outro = A ? A.outroStart : aEnd - 20;
    let lo = Math.max(minStart, Math.min(outro, hi) - (gridA ? 32 * periodA : 20));
    if (aLen * 0.55 < hi) lo = Math.max(lo, aLen * 0.55);
    lo = Math.min(lo, hi);
    const cands: number[] = [];
    if (gridA) {
      for (const beats of [16, 8, 4, 1]) {
        const step = beats * periodA;
        const k0 = Math.ceil((lo - A!.downbeat) / step - 1e-6);
        for (let t = A!.downbeat + k0 * step; t <= hi + 1e-6; t += step) cands.push(t);
        if (cands.length >= 2) break;
      }
    }
    if (cands.length === 0) for (let t = lo; t <= hi; t += 1) cands.push(t);
    if (cands.length === 0) cands.push(hi);
    let bestS = -Infinity;
    start = cands[0];
    for (const c of cands) {
      // same scoring the timeline's zones use (vocals, breakdowns, peaks, phrase grid, room left, outro proximity)
      const s = A ? exitScore(A, c, dur, rateA, B, beatmatched ? bStartGrid : bStartPlain).score : 0;
      if (s > bestS) { bestS = s; start = c; }
    }
  }

  // ── shaped overlap: filter sweep or staggered-EQ blend, and tempo meeting ──
  let move: 'blend' | 'filter' = 'blend';
  let moveText = '';
  if (inp.moves && eq) {
    const w = moveWeights({
      beatMatch: beatmatched, grids: gridA && gridB, gap: match ? Math.abs(match.rate - 1) : null, keyDist: keyDistance, clash: 0,
      energyDelta: A && B ? B.energy - A.energy : 0, vibeEnergy: 0.55, vibeId: 'balanced', style: personality === 'smooth' ? 'smooth' : personality === 'energetic' ? 'quick' : 'standard',
      fxFree: false, last: null, score: {}, forced: 'auto',
    });
    const pf = w.filter / Math.max(1e-6, w.filter + w.blend);
    if (dur >= 4 && (inp.rng ?? Math.random)() < pf) { move = 'filter'; moveText = 'Filter sweep'; }
  }
  const shaped = !!inp.moves && eq && ((move === 'filter' && dur >= 4) || (beatmatched && dur >= 6));
  const meet = shaped && beatmatched && match && Math.abs(match.rate - 1) > 0.012 ? 0.5 : 0;
  const bars = beatmatched ? Math.round(BEATS[personality] / 4) : 0;
  const parts: string[] = [];
  if (beatmatched) {
    const pct = (match!.rate - 1) * 100;
    parts.push(`Beatmatched${match!.octave !== 1 ? ' (half/double time)' : ''}`);
    parts.push(`${Math.abs(pct) < 0.05 ? 'no tempo change' : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}% tempo`}`);
  } else parts.push(`Crossfade${tempoNote ? ` · ${tempoNote}` : ''}`);
  if (keyNote) parts.push(keyNote);
  if (moveText) parts.push(moveText);
  if (meet) parts.push('tempos meet in the middle');
  parts.push(`${dur.toFixed(0)}s${bars ? ` (${Math.round(dur / ((60 / (A!.bpm * rateA)) * 4))} bars)` : ''}`);

  return {
    kind: beatmatched ? 'beatmatched' : 'crossfade',
    aMixStart: start,
    duration: dur,
    bStart: beatmatched ? bStartGrid : bStartPlain,
    bRate: match ? match.rate : 1,
    octave: match ? match.octave : 1,
    phaseLock: beatmatched,
    eq,
    keyDistance,
    note: parts.join(' · '),
    move, shaped, meet, vary: vary(inp.rng ?? Math.random),
  };
}

/** Beat phase in [0,1): fraction of a beat since the last beat, at media time t, using the (octave-folded) tempo. */
export function beatPhase(an: Analysis, t: number, octave = 1): number {
  const p = 60 / (an.bpm * octave);
  const x = (t - an.firstBeat) / p;
  return x - Math.floor(x);
}

/** Smallest signed difference (b - a) between two phases, in beats, in (-0.5, 0.5]. */
export function phaseError(pa: number, pb: number): number {
  let d = pb - pa;
  while (d > 0.5) d -= 1;
  while (d <= -0.5) d += 1;
  return d;
}

// ---- crossfade / EQ curves, u in [0,1] across the overlap ----
const duck = (u: number) => 1 - 0.14 * Math.sin(Math.PI * u); // small dip mid-mix keeps overlap level in check
export const fadeOutGain = (u: number) => Math.cos(u * Math.PI * 0.5) * duck(u);
export const fadeInGain = (u: number) => Math.sin(u * Math.PI * 0.5) * duck(u);
const smoothstep = (x: number) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
export const BASS_CUT_DB = -30;
/** Outgoing bass: hold, then exchange at the middle. Incoming is the mirror image. */
export const outLowDb = (u: number) => BASS_CUT_DB * smoothstep((u - 0.42) / 0.16);
export const inLowDb = (u: number) => BASS_CUT_DB * (1 - smoothstep((u - 0.45) / 0.16));
export const outHighDb = (u: number) => -9 * smoothstep((u - 0.6) / 0.4);
export const inHighDb = (u: number) => -8 * (1 - smoothstep(u / 0.5));
