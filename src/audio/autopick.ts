import type { TrackRecord } from '../types';
import { scoreLibrary, type Compat } from './compat';

export interface Ranked { id: string; compat: Compat }

/**
 * Rank every eligible track in the whole library (not just the queue) as the successor of `cur`.
 * Recently played tracks are avoided while there are other choices. Ranking uses compat.rank, which already folds
 * in how good the transition window is.
 */
export function rankNext(cur: TrackRecord, tracks: Record<string, TrackRecord>, history: string[], exclude: ReadonlySet<string> = new Set()): Ranked[] {
  const all = Object.values(tracks).filter((t) => t.id !== cur.id && t.status !== 'error');
  const recent = new Set(history.slice(-Math.min(8, Math.max(0, all.length - 2))));
  let pool = all.filter((t) => !recent.has(t.id) && !exclude.has(t.id));
  if (!pool.length) pool = all.filter((t) => !exclude.has(t.id));
  const { scores } = scoreLibrary(cur, pool);
  return pool
    .map((t) => ({ id: t.id, compat: scores.get(t.id)! }))
    .filter((r) => r.compat && r.compat.total !== null)
    .sort((a, b) => b.compat.rank - a.compat.rank);
}
