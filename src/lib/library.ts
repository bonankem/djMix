import { genreOf, type TrackRecord } from '../types';

/** Pure browse / grouping helpers for Music Mode. */
export type BrowseKind = 'all' | 'folders' | 'collections' | 'genres' | 'artists' | 'albums' | 'added' | 'played' | 'playlists';
export interface Group { key: string; label: string; count: number }
export interface Scope { kind: BrowseKind; key: string; path?: string[] }

const UNSORTED = 'Imported files';
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byLabel = (a: Group, b: Group) => collator.compare(a.label, b.label);

export function groupBy(tracks: TrackRecord[], kind: 'collections' | 'genres' | 'artists' | 'albums'): Group[] {
  const m = new Map<string, number>();
  for (const t of tracks) {
    let k = '';
    if (kind === 'collections') k = t.collection || UNSORTED;
    else if (kind === 'genres') k = genreOf(t);
    else if (kind === 'artists') k = t.artist.trim();
    else k = t.album.trim();
    if (!k) k = kind === 'artists' ? 'Unknown artist' : kind === 'albums' ? 'No album' : 'No genre';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].map(([key, count]) => ({ key, label: key, count })).sort(byLabel);
}

/** [collection, ...sub-folders] of a track; individually imported files live under "Imported files". */
export const folderParts = (t: TrackRecord): string[] => (t.collection ? [t.collection, ...(t.folder ? t.folder.split('/').filter(Boolean) : [])] : [UNSORTED]);

/** Is the song in this folder (or one of its sub-folders)? */
export const inFolder = (t: TrackRecord, path: string[]): boolean => { const p = folderParts(t); return p.length >= path.length && path.every((x, i) => p[i] === x); };

/** Folders directly below `path` plus how many songs each holds (recursively), and the songs that sit exactly at `path`. */
export function folderLevel(tracks: TrackRecord[], path: string[]): { folders: Group[]; here: TrackRecord[]; total: number } {
  const m = new Map<string, number>();
  const here: TrackRecord[] = [];
  let total = 0;
  for (const t of tracks) {
    const p = folderParts(t);
    if (p.length < path.length || path.some((s, i) => p[i] !== s)) continue;
    total++;
    if (p.length === path.length) here.push(t);
    else m.set(p[path.length], (m.get(p[path.length]) ?? 0) + 1);
  }
  return { folders: [...m.entries()].map(([key, count]) => ({ key, label: key, count })).sort(byLabel), here, total };
}

/** Tracks a scope selects (everything for 'all'). */
export function inScope(t: TrackRecord, s: Scope | null, playlists: { id: string; trackIds: string[] }[], recent: { added: number }): boolean {
  if (!s || s.kind === 'all') return true;
  switch (s.kind) {
    case 'collections': return (t.collection || UNSORTED) === s.key;
    case 'genres': return (genreOf(t) || 'No genre') === s.key;
    case 'artists': return (t.artist.trim() || 'Unknown artist') === s.key;
    case 'albums': return (t.album.trim() || 'No album') === s.key;
    case 'folders': { const p = folderParts(t); const want = s.path ?? []; return p.length >= want.length && want.every((x, i) => p[i] === x); }
    case 'added': return t.addedAt >= recent.added;
    case 'played': return !!t.lastPlayed;
    case 'playlists': return !!playlists.find((p) => p.id === s.key)?.trackIds.includes(t.id);
  }
}

export const scopeLabel = (s: Scope | null): string => {
  if (!s || s.kind === 'all') return 'All music';
  if (s.kind === 'folders') return (s.path ?? []).join(' › ') || 'Folders';
  if (s.kind === 'added') return 'Recently added';
  if (s.kind === 'played') return 'Recently played';
  return s.key;
};

/** Rename a collection on every track that has it. Returns the patches (id → fields). */
export function renameCollectionPatches(tracks: TrackRecord[], from: string, to: string): Record<string, Partial<TrackRecord>> {
  const out: Record<string, Partial<TrackRecord>> = {};
  const name = to.trim();
  if (!name || name === from) return out;
  for (const t of tracks) if (t.collection === from) out[t.id] = { collection: name };
  return out;
}

export function setGenrePatches(ids: string[], genre: string): Record<string, Partial<TrackRecord>> {
  const out: Record<string, Partial<TrackRecord>> = {};
  for (const id of ids) out[id] = { genreUser: genre.trim() || undefined };
  return out;
}

/** Recently played, newest first. */
export const recentlyPlayed = (tracks: TrackRecord[], n = 200) => tracks.filter((t) => t.lastPlayed).sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)).slice(0, n);
