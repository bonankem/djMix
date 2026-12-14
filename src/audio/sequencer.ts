import type { Analysis, TrackRecord } from '../types';
import { genreOf } from '../types';
import { camelotDistance } from './camelot';

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Tempo distance after folding half/double time. 0 = identical tempo, 0.08 = 8 % apart. */
export function tempoGap(a?: Analysis, b?: Analysis): number | null {
  if (!a || !b || a.bpm <= 0 || b.bpm <= 0) return null;
  let best = Infinity;
  for (const k of [1, 2, 0.5]) best = Math.min(best, Math.abs((a.bpm / (b.bpm * k)) - 1));
  return best;
}

/** Target energy for the n-th slot: a gentle wave so a session builds and releases instead of staying flat. */
export function energyTarget(n: number): number {
  return 0.52 + 0.2 * Math.sin(n * 0.55);
}

function genreScore(a: string, b: string): number {
  const x = a.toLowerCase().trim(), y = b.toLowerCase().trim();
  if (!x || !y) return 0.5;
  if (x === y) return 1;
  const wa = new Set(x.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  for (const w of y.split(/[^a-z0-9]+/)) if (w.length > 2 && wa.has(w)) return 0.65;
  return 0.2;
}

export interface ScoreParts { tempo: number; key: number; energy: number; genre: number; total: number }

export function scoreTransition(a: TrackRecord, b: TrackRecord, slot: number, keyAware = true): ScoreParts {
  const A = a.analysis, B = b.analysis;
  const gap = tempoGap(A, B);
  let tempo = 0.5;
  if (gap !== null) tempo = gap < 0.03 ? 1 : gap < 0.08 ? 1 - ((gap - 0.03) / 0.05) * 0.5 : gap < 0.15 ? 0.5 - ((gap - 0.08) / 0.07) * 0.4 : 0.05;
  let key = 0.5;
  if (keyAware) {
    const d = camelotDistance(A?.camelot ?? null, B?.camelot ?? null);
    if (d !== null) key = [1, 0.9, 0.55, 0.25][d] ?? 0;
  }
  let energy = 0.5;
  if (A && B) {
    energy = clamp(0.6 * (1 - Math.abs(A.energy - B.energy) / 0.4) + 0.4 * (1 - Math.abs(B.energy - energyTarget(slot)) / 0.5), 0, 1);
  }
  const genre = genreScore(genreOf(a), genreOf(b));
  const sameArtist = a.artist && a.artist === b.artist ? 0.06 : 0;
  const total = 0.3 * tempo + (keyAware ? 0.25 : 0.1) * key + 0.22 * energy + 0.13 * genre + 0.1 * 0.5 - sameArtist;
  return { tempo, key, energy, genre, total };
}

export interface ReplanOptions {
  keyAware: boolean;
  /** Recently played ids (most recent last). They are avoided when other choices exist. */
  recent?: string[];
}

/**
 * Re-sequence the part of the queue after `currentId`. Locked tracks keep their slot, Auto DJ fills the rest
 * greedily by transition score. Tracks that failed to load are pushed to the end.
 */
export function replanQueue(
  queue: string[],
  currentId: string | null,
  locked: ReadonlySet<string>,
  tracks: Record<string, TrackRecord>,
  opts: ReplanOptions,
): string[] {
  const idx = currentId ? queue.indexOf(currentId) : -1;
  const head = idx >= 0 ? queue.slice(0, idx + 1) : [];
  const tail = queue.slice(idx + 1).filter((id) => tracks[id]);
  const bad = tail.filter((id) => tracks[id].status === 'error' && !locked.has(id));
  const tailOk = tail.filter((id) => !bad.includes(id));
  const recent = new Set((opts.recent ?? []).slice(-8));
  let prev: TrackRecord | null = currentId && tracks[currentId] ? tracks[currentId] : null;
  const pool = tailOk.filter((id) => !locked.has(id));
  const out: string[] = [];

  const pickFirst = (): string => {
    // Open gently, but not on a tempo/key outlier: favour calm tracks that also have strong neighbours.
    const analysed = pool.filter((id) => tracks[id].analysis);
    if (analysed.length === 0) return pool[0];
    if (analysed.length < 3) return analysed.reduce((best, id) => (tracks[id].analysis!.energy < tracks[best].analysis!.energy ? id : best));
    let bestId = analysed[0], bestScore = -Infinity;
    for (const id of analysed) {
      const scores = analysed.filter((o) => o !== id).map((o) => scoreTransition(tracks[id], tracks[o], 0, opts.keyAware).total).sort((x, y) => y - x);
      const neighbours = (scores[0] + (scores[1] ?? scores[0])) / 2;
      const score = 0.4 * (1 - tracks[id].analysis!.energy) + 0.6 * neighbours;
      if (score > bestScore) { bestScore = score; bestId = id; }
    }
    return bestId;
  };

  for (let i = 0; i < tailOk.length; i++) {
    const slotId = tailOk[i];
    if (locked.has(slotId)) { out.push(slotId); prev = tracks[slotId]; continue; }
    if (pool.length === 0) continue;
    let chosen: string;
    if (!prev) chosen = pickFirst();
    else {
      const p = prev;
      let best = -Infinity;
      chosen = pool[0];
      for (const id of pool) {
        let s = scoreTransition(p, tracks[id], head.length + i, opts.keyAware).total;
        if (recent.has(id)) s -= 0.5;
        if (s > best) { best = s; chosen = id; }
      }
    }
    pool.splice(pool.indexOf(chosen), 1);
    out.push(chosen);
    prev = tracks[chosen];
  }
  return [...head, ...out, ...bad];
}

export function shuffleTail(queue: string[], currentId: string | null, locked: ReadonlySet<string>, rnd = Math.random): string[] {
  const idx = currentId ? queue.indexOf(currentId) : -1;
  const head = queue.slice(0, idx + 1);
  const tail = queue.slice(idx + 1);
  const free = tail.filter((id) => !locked.has(id));
  for (let i = free.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [free[i], free[j]] = [free[j], free[i]];
  }
  let k = 0;
  return [...head, ...tail.map((id) => (locked.has(id) ? id : free[k++]))];
}
