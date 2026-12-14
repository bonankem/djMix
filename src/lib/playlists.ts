import { useLibrary, type Playlist } from '../store/useLibrary';
import { idb, safe } from './db';

/** Playlists only hold song ids: a song can be in any number of them without a second copy of the audio. */
const save = () => void safe(idb.put('kv', useLibrary.getState().playlists, 'playlists'));
const set = (fn: (p: Playlist[]) => Playlist[]) => { useLibrary.setState((s) => ({ playlists: fn(s.playlists) })); save(); };

export function createPlaylist(name: string, ids: string[] = []): string | null {
  const n = name.trim();
  if (!n) return null;
  const existing = useLibrary.getState().playlists.find((p) => p.name.toLowerCase() === n.toLowerCase());
  if (existing) { addToPlaylist(existing.id, ids); return existing.id; }
  const id = 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  set((p) => [...p, { id, name: n, trackIds: [...new Set(ids)] }]);
  return id;
}
export function addToPlaylist(id: string, ids: string[]) {
  set((p) => p.map((x) => (x.id === id ? { ...x, trackIds: [...new Set([...x.trackIds, ...ids])] } : x)));
}
export function removeFromPlaylist(id: string, ids: string[]) {
  const drop = new Set(ids);
  set((p) => p.map((x) => (x.id === id ? { ...x, trackIds: x.trackIds.filter((t) => !drop.has(t)) } : x)));
}
export function renamePlaylist(id: string, name: string) {
  const n = name.trim();
  if (n) set((p) => p.map((x) => (x.id === id ? { ...x, name: n } : x)));
}
export function deletePlaylist(id: string) { set((p) => p.filter((x) => x.id !== id)); }
/** Library entries removed elsewhere should disappear from playlists too. */
export function pruneFromPlaylists(ids: string[]) {
  const drop = new Set(ids);
  if (useLibrary.getState().playlists.some((p) => p.trackIds.some((t) => drop.has(t)))) set((p) => p.map((x) => ({ ...x, trackIds: x.trackIds.filter((t) => !drop.has(t)) })));
}
