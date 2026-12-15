import { create } from 'zustand';

export type View = 'decks' | 'auto';
export interface DeckSlot { id: string | null; playing: boolean; loaded: boolean; name: string; pos?: number; dur?: number; rate?: number }
export interface DeckState { ready: boolean; x: number; A: DeckSlot; B: DeckSlot }

const EMPTY: DeckSlot = { id: null, playing: false, loaded: false, name: '' };
const KEY = 'afterbeat.view';

interface ViewState {
  /** The two-deck console is the default screen; "auto" is the hands-free Auto-DJ player. */
  view: View;
  setView(v: View): void;
  /** Autopilot: Auto DJ keeps the music going from wherever you are (any screen). */
  autopilot: boolean;
  decks: DeckState;
  setDecks(d: DeckState): void;
}

function initial(): View {
  try { return localStorage.getItem(KEY) === 'auto' ? 'auto' : 'decks'; } catch { return 'decks'; }
}

export const useView = create<ViewState>((set) => ({
  view: initial(),
  autopilot: false,
  setView: (view) => { try { localStorage.setItem(KEY, view); } catch { /* private mode */ } set({ view }); },
  decks: { ready: false, x: 0.5, A: EMPTY, B: EMPTY },
  setDecks: (decks) => set({ decks }),
}));

/**
 * The track the "next song" recommendations are measured against: whatever the audience hears right now.
 * Decks view → the playing deck on the louder side of the crossfader; Auto-DJ view → the engine's current track.
 */
export function referenceId(view: View, d: DeckState, currentId: string | null): string | null {
  if (view === 'auto') return currentId;
  const gA = Math.cos((d.x * Math.PI) / 2), gB = Math.sin((d.x * Math.PI) / 2);
  const cand = [{ s: d.A, g: gA }, { s: d.B, g: gB }].filter((c) => c.s.id);
  if (!cand.length) return currentId;
  const playing = cand.filter((c) => c.s.playing);
  const pool = playing.length ? playing : cand;
  return pool.sort((a, b) => b.g - a.g)[0].s.id;
}
