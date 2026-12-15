import { genreOf, type TrackRecord } from '../types';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const COLLATE = (a: string, b: string): number => collator.compare(a, b);

/**
 * Search text per track, built once. Store patches replace the track object, so a WeakMap keyed by the object never
 * serves stale text and frees itself; typing then costs one `includes` per track instead of a rebuild per keystroke.
 */
const hayCache = new WeakMap<TrackRecord, string>();
function haystack(t: TrackRecord): string {
  let h = hayCache.get(t);
  if (h === undefined) {
    const a = t.analysis;
    h = [t.title, t.artist, t.album, genreOf(t), t.collection, t.folder, t.fileName, a?.camelot, a?.keyName, a && a.bpm > 0 ? String(Math.round(a.bpm)) : ''].filter(Boolean).join(' ').toLowerCase();
    hayCache.set(t, h);
  }
  return h;
}

/** Every word of `q` must match the title, artist, album, genre, folder, key, or be within half a BPM of the tempo. */
export function matchesQuery(t: TrackRecord, q: string): boolean {
  if (!q.trim()) return true;
  const h = haystack(t);
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((tok) => {
    if (h.includes(tok)) return true;
    const n = Number(tok);
    return !Number.isNaN(n) && !!t.analysis && t.analysis.bpm > 0 && Math.abs(t.analysis.bpm - n) <= 0.5;
  });
}
