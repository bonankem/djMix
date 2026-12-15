import { idb, safe } from '../../lib/db';

/** Memory cues (CDJ-style bookmarks): extra positions per track, saved locally, independent of the 8 hot-cue pads. */
let cache: Record<string, number[]> | null = null;
let loading: Promise<void> | null = null;

export function loadMemory(): Promise<void> {
  if (cache) return Promise.resolve();
  loading ??= safe(idb.get<Record<string, number[]>>('kv', 'memcues')).then((v) => { cache = v ?? {}; });
  return loading;
}

export const getMem = (id: string): number[] => (cache?.[id] ?? []).slice();

export function setMem(id: string, list: number[]): void {
  cache ??= {};
  const clean = [...new Set(list.map((t) => Math.round(t * 100) / 100))].sort((a, b) => a - b);
  if (clean.length) cache[id] = clean; else delete cache[id];
  void safe(idb.put('kv', cache, 'memcues'));
}
