import type { Analysis } from '../../types';
import { hasGrid } from '../transition';

/**
 * Beat clock helpers (pure). The studio never owns the tempo while a track with a trustworthy beat grid is playing:
 * every drum step / quantised pad is derived from the track's grid and its live playback rate, so it follows the
 * tempo-matching of the Auto-DJ automatically. Media elements are not sample-accurate (position reads jitter by a
 * few ms), so this is "tight enough to groove", not sample-locked.
 */
export interface Upcoming { step: number; inSec: number }

/** Steps (subdivisions of a beat) that start within `horizon` real seconds, counted from the track's downbeat. */
export function upcomingSteps(an: Analysis, pos: number, rate: number, stepsPerBeat: number, horizon: number, afterStep: number): Upcoming[] {
  if (!hasGrid(an) || rate <= 0) return [];
  const stepMedia = 60 / an.bpm / stepsPerBeat;
  const origin = an.downbeat || an.firstBeat;
  let k = Math.ceil((pos - origin) / stepMedia - 1e-6);
  if (k <= afterStep) k = afterStep + 1;
  const out: Upcoming[] = [];
  for (; out.length < 64; k++) {
    const inSec = (origin + k * stepMedia - pos) / rate;
    if (inSec > horizon) break;
    out.push({ step: k, inSec: Math.max(0, inSec) });
  }
  return out;
}

/** Real seconds until the next beat (div = 1) / bar (div = 4) / half-beat (0.5) boundary; null without a usable grid. */
export function secondsToBoundary(an: Analysis | undefined, pos: number, rate: number, beats: number): number | null {
  if (!hasGrid(an) || rate <= 0) return null;
  const len = (60 / an.bpm) * beats;
  const origin = an.downbeat || an.firstBeat;
  const k = Math.ceil((pos - origin) / len - 1e-6);
  return Math.max(0, (origin + k * len - pos) / rate);
}

/** Real seconds per beat at the current playback rate (null without a grid). */
export function beatSeconds(an: Analysis | undefined, rate: number): number | null {
  return hasGrid(an) && rate > 0 ? 60 / an.bpm / rate : null;
}

/** Swing: delay every odd 16th by up to 1/3 of a step. amount 0..1 */
export function swingDelay(step: number, stepSec: number, amount: number): number {
  return step % 2 === 1 ? Math.max(0, Math.min(1, amount)) * stepSec / 3 : 0;
}
