import { create } from 'zustand';

/** How many times Auto-DJ has played each song (kept on this device), so songs can be marked PLAYED and not over-used. */
const KEY = 'afterbeat.plays';
const load = (): Record<string, number> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') as Record<string, number>; } catch { return {}; } };

export const usePlays = create<{ n: Record<string, number> }>(() => ({ n: load() }));

export function markPlayed(id: string | null | undefined): void {
  if (!id) return;
  const n = { ...usePlays.getState().n, [id]: (usePlays.getState().n[id] ?? 0) + 1 };
  usePlays.setState({ n });
  try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* private mode */ }
}
export const playCount = (id: string): number => usePlays.getState().n[id] ?? 0;
export function clearPlayed(): void { usePlays.setState({ n: {} }); try { localStorage.removeItem(KEY); } catch { /* private mode */ } }
