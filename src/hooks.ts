import { useEffect } from 'react';
import { engine, useStore } from './store/useStore';
import { useView } from './store/useView';
import { studio } from './audio/studio/studio';
import type { Voice } from './audio/studio/drumLogic';

/** Number keys play drums, on any screen, instantly. */
export const DRUM_KEYS: { key: string; voice: Voice; label: string }[] = [
  { key: '1', voice: 'kick', label: 'Kick' }, { key: '2', voice: 'snare', label: 'Snare' }, { key: '3', voice: 'clap', label: 'Clap' },
  { key: '4', voice: 'chat', label: 'Hi-hat' }, { key: '5', voice: 'ohat', label: 'Open hat' },
];

/** Auto-DJ studio drums (number keys). Off on the Decks screen, where the number keys are hot cues. */
export function useDrumKeys(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const el = e.target as HTMLElement;
      if (el.closest('input[type="text"], input[type="search"], input[type="number"], textarea, select, [contenteditable]')) return;
      const d = DRUM_KEYS.find((k) => k.key === e.key);
      if (d) { e.preventDefault(); studio.hitNow(d.voice); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [enabled]);
}

export function useHotkeys(toggles: { settings: () => void; history: () => void }) {
  useEffect(() => {
    let prevVol = 0.85;
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const inField = el.closest('input[type="text"], input[type="search"], textarea, select, [contenteditable]');
      if (inField) return;
      const onButton = !!el.closest('button, [role="switch"], [role="radio"]');
      const onRange = el.matches('input[type="range"]');
      const st = useStore.getState();
      // transport keys belong to the Auto-DJ player only; the Decks screen has its own keys (see Workstation)
      if (useView.getState().view !== 'auto' && ![',', 'h', 'H'].includes(e.key)) return;
      switch (e.key) {
        case ' ':
          if (onButton) return; // native activation handles it
          e.preventDefault(); engine.toggle(); break;
        case 'ArrowRight': case 'n': case 'N':
          if (onRange) return;
          e.preventDefault(); void engine.next(); break;
        case 'ArrowLeft': case 'p': case 'P':
          if (onRange) return;
          e.preventDefault(); void engine.prev(); break;
        case 'ArrowUp': case 'ArrowDown':
          if (onRange) return;
          e.preventDefault();
          st.updateSettings({ volume: Math.min(1, Math.max(0, st.settings.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05))) });
          break;
        case 'm': case 'M':
          if (st.settings.volume > 0) { prevVol = st.settings.volume; st.updateSettings({ volume: 0 }); } else st.updateSettings({ volume: prevVol || 0.85 });
          break;
        case 's': case 'S': st.shuffle(); st.notify('Upcoming tracks shuffled.'); break;
        case 'a': case 'A': st.autoArrange(); break;
        case 'h': case 'H': toggles.history(); break;
        case ',': toggles.settings(); break;
        default:
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [toggles]);
}

/** Lock-screen / media-key integration. */
export function useMediaSession() {
  const track = useStore((s) => (s.currentId ? s.tracks[s.currentId] : undefined));
  const status = useStore((s) => s.snapshot.status);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({ title: track.title, artist: track.artist || 'DUMMY BEAT', album: track.album || 'DUMMY BEAT session', artwork: track.artwork ? [{ src: track.artwork, sizes: '360x360', type: 'image/jpeg' }] : [] })
      : null;
  }, [track?.id, track?.title, track?.artist, track?.artwork]);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = status === 'playing' ? 'playing' : 'paused';
    const set = (a: MediaSessionAction, f: () => void) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* unsupported */ } };
    set('play', () => void engine.play());
    set('pause', () => engine.pause());
    set('nexttrack', () => void engine.next());
    set('previoustrack', () => void engine.prev());
  }, [status]);
}
