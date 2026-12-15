import type { Analysis } from '../../types';

/**
 * Beat-grid maths for the deck workstation. Pure functions: no audio, no DOM, unit-tested (tests/dj.test.ts).
 * A grid is only returned when the analysis found a steady beat (same threshold the rest of DUMMY BEAT uses), so beat,
 * bar and phrase markers are never drawn from a guess.
 */
export interface Grid {
  /** tempo of the file at normal speed */
  bpm: number;
  /** a downbeat (bar 1, beat 1) in file time, seconds */
  downbeat: number;
}

export const MIN_GRID_CONFIDENCE = 0.3;

export function gridOf(a: Analysis | undefined | null): Grid | null {
  if (!a || !(a.bpm > 0) || a.beatConfidence < MIN_GRID_CONFIDENCE) return null;
  return { bpm: a.bpm, downbeat: a.downbeat };
}

export const beatLen = (g: Grid): number => 60 / g.bpm;

/** Fractional beat number counted from the downbeat (0 at the downbeat, negative before it). */
export const beatPos = (g: Grid, t: number): number => (t - g.downbeat) / beatLen(g);

export type MarkKind = 'beat' | 'bar' | 'phrase';
export interface Mark { t: number; kind: MarkKind; /** 1-based bar number, set on bar and phrase marks */ bar?: number }

/** Beat / bar / phrase (16 beats = 4 bars) marks between two file times. Bars are counted from the downbeat. */
export function marksBetween(g: Grid, t0: number, t1: number, stride = 1): Mark[] {
  const out: Mark[] = [];
  const bl = beatLen(g);
  const step = Math.max(1, Math.round(stride));
  let k = Math.ceil(beatPos(g, Math.max(0, t0)) - 1e-9);
  k = Math.ceil(k / step) * step;
  for (; ; k += step) {
    const t = g.downbeat + k * bl;
    if (t > t1) break;
    if (t < 0) continue;
    const m = ((k % 16) + 16) % 16, b4 = ((k % 4) + 4) % 4;
    if (m === 0) out.push({ t, kind: 'phrase', bar: Math.floor(k / 4) + 1 });
    else if (b4 === 0) out.push({ t, kind: 'bar', bar: Math.floor(k / 4) + 1 });
    else out.push({ t, kind: 'beat' });
    if (out.length > 5000) break;
  }
  return out;
}

/** "bar.beat" at time t (both 1-based), or null before the first bar. */
export function barBeat(g: Grid, t: number): { bar: number; beat: number } | null {
  const k = Math.floor(beatPos(g, t) + 1e-9);
  if (k < 0) return null;
  return { bar: Math.floor(k / 4) + 1, beat: (k % 4) + 1 };
}

/** Nearest beat time (file time). */
export function nearestBeat(g: Grid, t: number): number {
  return g.downbeat + Math.round(beatPos(g, t)) * beatLen(g);
}

/** Snap to the nearest beat when it is closer than `maxBeats` of a beat; otherwise return t unchanged. */
export function snapToBeat(g: Grid | null, t: number, maxBeats = 0.35): number {
  if (!g) return t;
  const q = nearestBeat(g, t);
  return q >= 0 && Math.abs(q - t) <= beatLen(g) * maxBeats ? q : t;
}

/** Where a loop of `beats` beats starts and ends when engaged at `t` (start snapped to the nearest beat). */
export function beatLoop(g: Grid, t: number, beats: number): { s: number; e: number } {
  const s = Math.max(0, snapToBeat(g, t, 0.5));
  return { s, e: s + beats * beatLen(g) };
}

/**
 * Phase difference between two playing decks as a fraction of a beat in (-0.5, 0.5].
 * Positive: deck `a` is ahead of deck `b` (its beat has already happened).
 */
export function phaseDiff(ga: Grid, ta: number, gb: Grid, tb: number): number {
  const pa = beatPos(ga, ta), pb = beatPos(gb, tb);
  let d = (pa - Math.floor(pa)) - (pb - Math.floor(pb));
  d -= Math.round(d);
  return d;
}

/** Tempo ratio that makes deck `self` run at the same real tempo as `other` (their pitch rates included). */
export function matchRate(self: Grid, other: Grid, otherRate: number): number {
  return (other.bpm * otherRate) / self.bpm;
}

/** Pitch-fader fraction that reaches `rate` (1 + pitch), unclamped. */
export const pitchFor = (rate: number): number => rate - 1;

/** The smallest of the selectable pitch ranges that can hold `pitch`. */
export const PITCH_RANGES = [0.06, 0.08, 0.1, 0.16, 0.5] as const;
export function rangeFor(pitch: number): number {
  return PITCH_RANGES.find((r) => r >= Math.abs(pitch) - 1e-9) ?? 0.5;
}
