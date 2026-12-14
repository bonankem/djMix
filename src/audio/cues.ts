import type { Analysis } from '../types';
import { CURVE_STEP } from '../types';
import { hasGrid } from './zones';

/**
 * Automatic cue points, all derived from the stored analysis (energy / bass / mid-range curves and the beat grid).
 * Verse and chorus are NOT detected: that needs a model of song structure, so no cue claims to be one.
 */
export type CueKind = 'intro' | 'beat' | 'phrase' | 'vocal' | 'drop' | 'breakdown' | 'instrumental' | 'mixin' | 'outro' | 'custom';
export interface Cue { id: string; t: number; label: string; kind: CueKind; auto: boolean }

export const CUE_COLOR: Record<CueKind, string> = {
  intro: '#8ab4ff', beat: '#8ab4ff', phrase: '#8ab4ff', vocal: '#ff8ad8', drop: '#ff5a5a', breakdown: '#ffb020', instrumental: '#5ad1ff', mixin: '#b6ff3b', outro: '#c9a0ff', custom: '#ffffff',
};

const at = (c: number[], t: number) => c[Math.min(c.length - 1, Math.max(0, Math.round(t / CURVE_STEP)))] ?? 0;
function mean(c: number[], t0: number, t1: number): number {
  const i0 = Math.max(0, Math.floor(t0 / CURVE_STEP)), i1 = Math.min(c.length, Math.ceil(t1 / CURVE_STEP));
  if (i1 <= i0) return 0;
  let s = 0;
  for (let i = i0; i < i1; i++) s += c[i];
  return s / (i1 - i0);
}
function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}
/** Longest run of samples (in [from,to) seconds) satisfying `pred`; returns start/end seconds. */
function longestRun(c: number[], from: number, to: number, pred: (v: number, i: number) => boolean, minSec: number): { s: number; e: number } | null {
  let best: { s: number; e: number } | null = null, run = -1;
  const i0 = Math.max(0, Math.floor(from / CURVE_STEP)), i1 = Math.min(c.length, Math.ceil(to / CURVE_STEP));
  for (let i = i0; i <= i1; i++) {
    const ok = i < i1 && pred(c[i], i);
    if (ok && run < 0) run = i;
    if ((!ok || i === i1) && run >= 0) {
      const s = run * CURVE_STEP, e = i * CURVE_STEP;
      if (e - s >= minSec && (!best || e - s > best.e - best.s)) best = { s, e };
      run = -1;
    }
  }
  return best;
}
/** Snap to the nearest 16-beat phrase boundary when the grid is trustworthy and the boundary is close. */
function snap(a: Analysis, t: number): number {
  if (!hasGrid(a)) return t;
  const step = (16 * 60) / a.bpm;
  const q = a.downbeat + Math.round((t - a.downbeat) / step) * step;
  return Math.abs(q - t) <= step / 2 && q >= 0 && q <= a.duration ? q : t;
}

export function detectCues(a: Analysis): Cue[] {
  const out: Cue[] = [];
  const add = (id: string, t: number, label: string, kind: CueKind) => { if (t >= 0 && t <= a.duration) out.push({ id, t: Math.round(t * 100) / 100, label, kind, auto: true }); };
  add('intro', a.trimStart, 'Intro start', 'intro');
  if (hasGrid(a)) {
    const p = 60 / a.bpm;
    const fb = a.firstBeat + Math.max(0, Math.ceil((a.trimStart - a.firstBeat - 0.05) / p)) * p;
    add('beat', fb, 'First clean beat', 'beat');
    const step = 16 * p;
    const ph = a.downbeat + Math.max(0, Math.ceil((a.trimStart - a.downbeat - 0.05) / step)) * step;
    add('phrase', ph, 'First phrase', 'phrase');
  }
  const L = a.vocalCurve, B = a.bassCurve, E = a.energyCurve;
  const hasVocals = a.vocalness > 0.25;
  const medV = median(L), medB = median(B) || 0.3, medE = median(E) || 0.4;
  const end = Math.min(a.trimEnd, a.duration);

  if (hasVocals) {
    const thr = Math.max(0.45, medV * 1.15);
    const run = longestRun(L, a.trimStart, a.outroStart, (v) => v >= thr, 4);
    // first sustained vocal-level section, not the longest
    let first: number | null = null;
    for (let i = Math.floor(a.trimStart / CURVE_STEP); i < Math.min(L.length, Math.floor(a.outroStart / CURVE_STEP)) - 8; i++) {
      let ok = true;
      for (let j = 0; j < 8; j++) if (L[i + j] < thr) { ok = false; break; }
      if (ok) { first = i * CURVE_STEP; break; }
    }
    if (first !== null) add('vocal', snap(a, first), 'First vocal (estimate)', 'vocal');
    void run;
  }

  // drops: low-end/energy jumps after a quieter stretch. Report the first and, if different, a second strong one.
  const win = 8;
  const jumps: { t: number; j: number }[] = [];
  for (let t = Math.max(a.trimStart + win, a.introEnd - 4); t < Math.min(end - win, a.outroStart); t += CURVE_STEP) {
    const before = mean(B, t - win, t) + mean(E, t - win, t), after = mean(B, t, t + win) + mean(E, t, t + win);
    if (mean(B, t - win, t) < 0.88 * medB) jumps.push({ t, j: after - before });
  }
  const bestJump = jumps.reduce((m, x) => Math.max(m, x.j), 0);
  if (bestJump > 0.3) {
    const peaks: { t: number; j: number }[] = [];
    for (const x of jumps.filter((x) => x.j >= 0.7 * bestJump).sort((p, q) => q.j - p.j)) if (peaks.every((p) => Math.abs(p.t - x.t) > 16)) peaks.push(x);
    peaks.sort((p, q) => p.t - q.t);
    peaks.slice(0, 2).forEach((p, i) => add(i === 0 ? 'drop' : 'drop2', snap(a, p.t), peaks.length > 1 ? (i === 0 ? 'First drop' : 'Second drop') : 'Drop', 'drop'));
  }

  // breakdown: sustained thin bass in the body of the track
  const bd = longestRun(B, Math.max(a.introEnd, a.trimStart), a.outroStart, (v, i) => v < 0.5 * medB && (E[i] ?? 0) <= medE, 8);
  if (bd) add('breakdown', snap(a, bd.s), 'Breakdown', 'breakdown');

  // instrumental section in a track that has vocals
  if (hasVocals) {
    const p90 = [...L].sort((x, y) => x - y)[Math.floor(L.length * 0.9)] || 0.5;
    const ins = longestRun(L, Math.max(a.introEnd, a.trimStart), a.outroStart, (v) => v < 0.35 * p90, 12);
    if (ins) add('instrumental', snap(a, ins.s), 'Instrumental section', 'instrumental');
  }

  add('mixin', hasGrid(a) ? Math.max(a.trimStart, a.downbeat + Math.max(0, Math.ceil((a.trimStart - a.downbeat - 0.06) / ((60 / a.bpm) * 4))) * (60 / a.bpm) * 4) : a.trimStart, 'Best mix-in point', 'mixin');
  add('outro', a.outroStart, 'Outro start', 'outro');
  void at;
  return out.sort((x, y) => x.t - y.t);
}

/** Merge: saved (user-edited) cues replace the automatic ones entirely. */
export function effectiveCues(auto: Cue[], saved: Cue[] | undefined): Cue[] {
  return saved ? [...saved].sort((a, b) => a.t - b.t) : auto;
}

const PAD_PRIORITY: CueKind[] = ['mixin', 'drop', 'breakdown', 'vocal', 'outro', 'instrumental', 'phrase', 'beat', 'intro', 'custom'];
/** At most 8 cues for the deck's hot-cue pads: highest-value kinds first, then time-ordered. */
export function padCues(cues: Cue[]): Cue[] {
  return [...cues].sort((a, b) => PAD_PRIORITY.indexOf(a.kind) - PAD_PRIORITY.indexOf(b.kind) || a.t - b.t).slice(0, 8).sort((a, b) => a.t - b.t);
}
