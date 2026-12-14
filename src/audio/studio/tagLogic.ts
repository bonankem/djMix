import type { Analysis } from '../../types';
import { CURVE_STEP } from '../../types';
import { hasGrid } from '../transition';

/** Where an automatic DJ tag may be placed. Pure so it can be tested without audio. */
export type TagMode = 'start' | 'before' | 'between' | 'instrumental' | 'energy';
export const TAG_MODE_LABEL: Record<TagMode, string> = {
  start: 'At the start of the set',
  before: 'Before a new track',
  between: 'In the middle of a transition',
  instrumental: 'Over an instrumental section',
  energy: 'Just before an energy lift',
};

const VOCAL_LIMIT = 0.55; // mean vocal-proxy above this ⇒ a voice is probably singing: don't talk over it

/** Mean of a 0.5 s curve over [t, t+dur]. */
export function curveMean(curve: number[] | undefined, t: number, dur: number): number {
  if (!curve?.length) return 0;
  const a = Math.max(0, Math.floor(t / CURVE_STEP));
  const b = Math.min(curve.length - 1, Math.max(a, Math.ceil((t + dur) / CURVE_STEP)));
  let s = 0;
  for (let i = a; i <= b; i++) s += curve[i];
  return s / (b - a + 1);
}

/** Share of the 0.5 s samples in [t, t+dur] above `limit`. */
export function curveFracAbove(curve: number[] | undefined, t: number, dur: number, limit: number): number {
  if (!curve?.length) return 0;
  const a = Math.max(0, Math.floor(t / CURVE_STEP));
  const b = Math.min(curve.length - 1, Math.max(a, Math.ceil((t + dur) / CURVE_STEP)));
  let n = 0;
  for (let i = a; i <= b; i++) if (curve[i] > limit) n++;
  return n / (b - a + 1);
}

/** True when nothing vocal-looking is expected in [t, t+dur] (at most ~10 % of it may cross the limit).
 *  Unanalysed tracks are never considered clear. */
export function vocalClear(an: Analysis | undefined, t: number, dur: number): boolean {
  if (!an?.vocalCurve?.length) return false;
  const limit = VOCAL_LIMIT * Math.max(0.6, Math.min(1.2, an.vocalness * 1.4 + 0.5));
  return curveFracAbove(an.vocalCurve, t, dur, limit) <= 0.1;
}

/** Bar-aligned candidate start times (media seconds) in (from, to]. Falls back to whole seconds without a grid. */
export function barStarts(an: Analysis, from: number, to: number): number[] {
  const out: number[] = [];
  if (hasGrid(an)) {
    const bar = (60 / an.bpm) * 4;
    const origin = an.downbeat || an.firstBeat;
    for (let k = Math.ceil((from - origin) / bar); origin + k * bar <= to; k++) if (origin + k * bar > from) out.push(origin + k * bar);
  } else for (let t = Math.ceil(from); t <= to; t++) out.push(t);
  return out;
}

export interface SlotQuery {
  an: Analysis | undefined;
  mode: TagMode;
  /** current playhead (media s) */
  pos: number;
  /** tag length (real s) at the current rate */
  dur: number;
  /** planned transition window in the current track, when known */
  window: { start: number; end: number } | null;
  /** how far ahead to look (s) */
  horizon?: number;
}

/** All acceptable start times for a tag (media seconds in the current track), best first. */
export function candidateSlots(q: SlotQuery): number[] {
  const { an, mode, pos, dur, window } = q;
  const horizon = q.horizon ?? 60;
  const limit = window ? window.start - 0.5 : (an?.duration ?? Infinity) - dur - 1;
  switch (mode) {
    case 'start': {
      const t = Math.max(an?.trimStart ?? 0, 0.2);
      return pos < t + 4 ? [Math.max(pos + 0.2, t)] : [];
    }
    case 'before': {
      if (!window) return [];
      const t = window.start - dur - 0.4; // ends just as the next track starts to come in
      return t > pos + 0.3 && vocalClear(an, t, dur) ? [t] : [];
    }
    case 'between': {
      if (!window) return [];
      const t = (window.start + window.end) / 2 - dur / 2; // over the overlap, where two tracks already mask each other
      return t > pos + 0.3 ? [t] : [];
    }
    case 'instrumental': {
      if (!an) return [];
      return barStarts(an, pos + 2, Math.min(pos + horizon, limit))
        .filter((t) => t + dur <= limit && vocalClear(an, t, dur) && curveMean(an.energyCurve, t, dur) > 0.15)
        .sort((a, b) => curveMean(an.vocalCurve, a, dur) - curveMean(an.vocalCurve, b, dur));
    }
    case 'energy': {
      if (!an?.energyCurve?.length) return [];
      const out: { t: number; lift: number }[] = [];
      for (const t of barStarts(an, pos + 2, Math.min(pos + horizon, limit))) {
        const before = curveMean(an.energyCurve, t, dur);
        const after = curveMean(an.energyCurve, t + dur, 8);
        // the tag ends where energy climbs: it announces the lift instead of covering it
        if (after - before > 0.12 && t + dur <= limit && vocalClear(an, t, dur)) out.push({ t, lift: after - before });
      }
      return out.sort((a, b) => b.lift - a.lift).map((x) => x.t);
    }
  }
}

export function pickSlot(cands: number[], random: boolean, rng: () => number = Math.random): number | null {
  if (!cands.length) return null;
  return random ? cands[Math.floor(rng() * cands.length)] : cands[0];
}

/** Play a tag on every Nth track (1 = every track). */
export function dueForTrack(playedSinceTag: number, every: number): boolean {
  return playedSinceTag >= Math.max(1, every);
}
