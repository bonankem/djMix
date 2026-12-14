import type { Analysis } from '../types';
import { CURVE_STEP } from '../types';

/**
 * Where is it a good idea to start leaving this track? Every score here is computed from the stored audio analysis
 * of the outgoing track (and, when known, the incoming one): vocal activity, bass presence, energy, phrase grid,
 * how much song is left and how close the outro is. The transition planner picks its mix point with the same
 * function, so the zones drawn on the timeline are the places the engine itself would choose from.
 */

export type ZoneLevel = 'green' | 'light' | 'orange' | 'red';
export const LEVEL_MIN = { green: 80, light: 65, orange: 45 } as const;
export const levelOf = (score: number): ZoneLevel => (score >= LEVEL_MIN.green ? 'green' : score >= LEVEL_MIN.light ? 'light' : score >= LEVEL_MIN.orange ? 'orange' : 'red');
export const LEVEL_LABEL: Record<ZoneLevel, string> = { green: 'Excellent window', light: 'Good window', orange: 'Possible — take care', red: 'Avoid mixing here' };

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const hasGrid = (a: Analysis): boolean => a.bpm > 0 && a.beatConfidence >= 0.3;

function avg(curve: number[] | undefined, t0: number, t1: number): number {
  if (!curve || !curve.length) return 0;
  const i0 = clamp(Math.floor(t0 / CURVE_STEP), 0, curve.length - 1);
  const i1 = clamp(Math.ceil(t1 / CURVE_STEP), i0 + 1, curve.length);
  let s = 0;
  for (let i = i0; i < i1; i++) s += curve[i];
  return s / (i1 - i0);
}
function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

export interface ExitScore { score: number; good: string[]; bad: string[] }

/**
 * Quality (0-100) of starting a transition out of `A` at media time `t`, with an overlap of `dur` real seconds.
 * `B`/`bStart` (incoming analysis and the point of B that lands on `t`) add the vocal-collision check.
 */
export function exitScore(A: Analysis, t: number, dur: number, rateA: number, B?: Analysis, bStart = 0): ExitScore {
  const good: string[] = [], bad: string[] = [];
  let s = 100;
  const aEnd = Math.min(A.trimEnd, A.duration);
  const span = dur * rateA; // media seconds covered by the overlap

  const room = aEnd - t;
  if (room < span + 0.5) { s -= 70; bad.push(`only ${Math.max(0, room).toFixed(0)} s of song left`); }

  const dist = Math.max(0, A.outroStart - t);
  s -= Math.min(35, (35 * dist) / 60);
  if (dist <= 8) good.push('inside the outro');
  else if (dist > 40) bad.push('far from the outro');

  const gate = Math.min(1, A.vocalness * 3);
  const vA = avg(A.vocalCurve, t, t + span);
  s -= 55 * vA * gate;
  if (vA * gate > 0.3) bad.push('vocals are active here (mid-range proxy)');
  else good.push('no dense vocals');

  const medBass = median(A.bassCurve) || 0.3;
  const bd = Math.max(0, 1 - avg(A.bassCurve, t, t + span) / medBass);
  const bw = t < A.outroStart - 8 ? 1 : 0.3;
  s -= 40 * bd * bw;
  if (bd * bw > 0.4) bad.push('a breakdown with thin bass');

  const medE = median(A.energyCurve) || 0.4;
  if (t < A.outroStart - 8 && avg(A.energyCurve, t, t + span) > 1.25 * medE) { s -= 15; bad.push('the song is at its peak'); }

  if (hasGrid(A)) {
    const p = 60 / A.bpm;
    const near = (beats: number) => { const x = (t - A.downbeat) / (beats * p); return Math.abs(x - Math.round(x)) < 0.02; };
    if (near(32)) { s += 6; good.push('on a 32-beat phrase boundary'); }
    else if (near(16)) { s += 3; good.push('on a phrase boundary'); }
    else { s -= 12; bad.push('off the phrase grid'); }
  } else { s = Math.min(s, 78); bad.push('no reliable beat grid — crossfade only'); }

  if (B) {
    const clash = vA * gate * avg(B.vocalCurve, bStart, bStart + dur) * Math.min(1, B.vocalness * 3);
    s -= 60 * clash;
    if (clash > 0.15) bad.push('vocals would collide with the incoming song');
    else if (vA * gate <= 0.3) good.push('clean handover');
  }

  if (t < 0.3 * A.duration) { s = Math.min(s, 35); bad.push('too early — the song has barely started'); }
  else if (t < 0.55 * A.duration && s > 64) s = 64;

  return { score: clamp(Math.round(s), 0, 100), good, bad };
}

export interface Zone { start: number; end: number; level: ZoneLevel; score: number; good: string[]; bad: string[] }
export interface ZoneMap {
  /** one segment per phrase (16 beats, or 8 s without a grid) */
  segments: Zone[];
  /** best windows, ranked: [0] is the best */
  best: Zone[];
  /** blue zone: a good moment to preview / prepare the next track (ends ~10 s before the best window) */
  prep: { start: number; end: number } | null;
  dur: number;
}

/** Evaluate the whole outgoing track. `dur` = planned overlap (real s); B/bStart as in `exitScore`. */
export function computeZones(A: Analysis, opts: { dur: number; rateA?: number; B?: Analysis; bStart?: number }): ZoneMap {
  const rate = opts.rateA ?? 1;
  const aEnd = Math.min(A.trimEnd, A.duration);
  const segs: Zone[] = [];
  const grid = hasGrid(A);
  const step = grid ? (16 * 60) / A.bpm : 8;
  const anchor = grid ? A.downbeat : A.trimStart;
  let k = Math.floor((A.trimStart - anchor) / step);
  for (let t = anchor + k * step; t < aEnd; t += step) {
    const start = Math.max(t, A.trimStart), end = Math.min(t + step, aEnd);
    if (end - start < 1) continue;
    // score at the segment's phrase start (clamped into the track)
    const e = exitScore(A, Math.max(t, A.trimStart), opts.dur, rate, opts.B, opts.bStart ?? 0);
    segs.push({ start, end, level: levelOf(e.score), score: e.score, good: e.good, bad: e.bad });
  }
  const ranked = segs.filter((z) => z.level === 'green' || z.level === 'light').sort((a, b) => b.score - a.score || b.start - a.start);
  // keep windows that are at least one phrase apart so the ranking offers real alternatives
  const best: Zone[] = [];
  for (const z of ranked) if (best.every((b) => Math.abs(b.start - z.start) >= step * 1.5) && best.length < 3) best.push(z);
  const top = best[0];
  const prep = top && top.start - 32 < top.start - 10 ? { start: Math.max(0, top.start - 32), end: top.start - 10 } : null;
  return { segments: segs, best, prep: prep && prep.end > prep.start ? prep : null, dur: opts.dur };
}

export function zoneAt(map: ZoneMap, t: number): Zone | null {
  return map.segments.find((z) => t >= z.start && t < z.end) ?? null;
}
