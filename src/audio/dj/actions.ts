import { create } from 'zustand';
import { useStore } from '../../store/useStore';
import { useView } from '../../store/useView';
import { hashString, isAudioFile } from '../../lib/format';
import { dj } from './engine';
import { isLive, type DeckId } from './safe';
import type { LoadTarget } from './store';

/** What the rest of the app calls to drive the deck workstation (library, Autopilot, drag & drop). */

export const deckIsLive = (id: DeckId): boolean => { const d = dj.deck(id); return isLive({ loaded: d.loaded, playing: d.playing, audible: dj.audible(id) }); };

/** A load that would interrupt a live deck waits here for the DJ to confirm (shown in the library toolbar). */
export const useLoadPrompt = create<{ pending: { trackId: string; deck: DeckId | null } | null; set(p: { trackId: string; deck: DeckId | null } | null): void }>((set) => ({
  pending: null,
  set: (pending) => set({ pending }),
}));

/** Load a track onto a specific deck right now, without asking (explicit choice). */
export async function loadOnDeck(deck: DeckId, trackId: string): Promise<boolean> {
  useLoadPrompt.getState().set(null);
  useView.getState().setView('decks');
  return dj.load(deck, trackId);
}

/**
 * Load from the library. `auto` picks the deck that is not live. An explicit deck that is live (playing and audible)
 * is not replaced until the DJ confirms, so a double-click can never cut the music the audience is hearing.
 */
export async function requestLoad(trackId: string, target: LoadTarget): Promise<void> {
  const st = useStore.getState();
  const t = st.tracks[trackId];
  if (!t) return;
  if (t.status === 'error') { st.notify(t.error ?? 'That track cannot be played.', 'error'); return; }
  const deck = target === 'auto' ? dj.safeDeck() : target;
  if (!deck) { useLoadPrompt.getState().set({ trackId, deck: null }); return; }
  if (deckIsLive(deck)) { useLoadPrompt.getState().set({ trackId, deck }); return; }
  await loadOnDeck(deck, trackId);
}

/** Pause both decks (Autopilot takes over from them). */
export const pauseDecks = (): void => dj.pauseAll();
/** Fade the decks' master out over `secs`, then pause them (volume is restored afterwards). */
export const fadeOutDecks = (secs: number): void => dj.fadeOut(secs);
/** Exact playback position of both decks right now. */
export const deckPositions = (): Promise<{ A: number; B: number } | null> => Promise.resolve(dj.positions());

/** Files dropped on a deck: import into the library (duplicates reuse the existing entry), then load the first onto that deck. */
export async function importAndLoad(files: File[], deck: DeckId): Promise<void> {
  const first = files.find(isAudioFile);
  if (!first) { useStore.getState().notify('Drop audio files (MP3, WAV, M4A, AAC, OGG…) onto a deck.', 'error'); return; }
  await useStore.getState().importFiles(files);
  const id = hashString(`${first.name}|${first.size}|${first.lastModified}`);
  if (useStore.getState().tracks[id]) await loadOnDeck(deck, id);
}

/** Something was dropped on a deck: a library row (drag from the list below) or audio files from the desktop. */
export function handleDeckDrop(dt: DataTransfer, deck: DeckId): void {
  const id = dt.getData('text/afterbeat-track');
  if (id) { void requestLoad(id, deck); return; }
  void importAndLoad([...dt.files], deck);
}
