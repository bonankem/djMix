import { create } from 'zustand';
import type { TrackRecord } from '../types';
import { inFolder } from '../lib/library';

/**
 * "Play only from this folder": while a folder path is set, every Auto-DJ pick (the Player's smart next / library fallback and
 * the deck workstation's Auto-DJ) is taken from that folder and its sub-folders only. Songs the DJ picks by hand are not affected.
 */
const KEY = 'afterbeat.playScope';
const load = (): string[] | null => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return Array.isArray(v) && v.length ? v.map(String) : null; } catch { return null; } };

interface ScopeState { path: string[] | null; set(path: string[] | null): void }
export const usePlayScope = create<ScopeState>((set) => ({
  path: load(),
  set: (path) => {
    const p = path && path.length ? path : null;
    set({ path: p });
    try { if (p) localStorage.setItem(KEY, JSON.stringify(p)); else localStorage.removeItem(KEY); } catch { /* private mode */ }
  },
}));

export const playScopePath = (): string[] | null => usePlayScope.getState().path;
export const playScopeLabel = (p: string[] | null): string => (p ? p.join(' › ') : '');

/** The tracks Auto-DJ may pick from: everything, or only the chosen folder. */
export function scopedTracks(tracks: Record<string, TrackRecord>, path: string[] | null = playScopePath()): Record<string, TrackRecord> {
  if (!path) return tracks;
  const out: Record<string, TrackRecord> = {};
  for (const k in tracks) if (inFolder(tracks[k], path)) out[k] = tracks[k];
  return out;
}
