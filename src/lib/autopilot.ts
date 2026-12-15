import { engine, placeNext, useStore } from '../store/useStore';
import { useView, referenceId } from '../store/useView';
import { deckPositions, fadeOutDecks } from '../audio/dj/actions';
import { autodj } from '../audio/dj/autodj';

const FADE = 2.5; // seconds of overlap when Autopilot takes over from a deck

/**
 * Autopilot: not a separate mode. Switch it on from any screen and Auto DJ carries on from what is playing right now
 * (the louder playing deck, or the current Auto DJ song) and keeps choosing and mixing songs until you switch it off.
 */
export async function setAutopilot(on: boolean): Promise<void> {
  // On the Decks screen Autopilot is the deck-driving Auto-DJ (visible panel under the waveforms); the Player screen keeps its own engine.
  if (useView.getState().view === 'decks' || autodj.isOn()) {
    if (on) await autodj.start(); else autodj.stop();
    return;
  }
  const st = useStore.getState();
  if (!on) { useView.setState({ autopilot: false }); engine.pause(); st.notify('Autopilot off. Music paused where it was.'); return; }
  st.updateSettings({ autoDj: true, smartNext: true, loop: true });
  useView.setState({ autopilot: true });
  const d = useView.getState().decks;
  const live = d.ready && (d.A.playing || d.B.playing);
  if (live) {
    const id = referenceId('decks', { ...d, A: { ...d.A, id: d.A.playing ? d.A.id : null }, B: { ...d.B, id: d.B.playing ? d.B.id : null } }, null);
    const slot = id && d.A.id === id ? d.A : d.B;
    if (id && useStore.getState().tracks[id]) {
      if (!useStore.getState().queue.includes(id)) placeNext(id);
      // exact position now; the start position is recomputed after loading so both copies line up during the overlap
      const exact = await deckPositions();
      const p0 = exact ? (slot === d.A ? exact.A : exact.B) : slot.pos ?? 0;
      const t0 = performance.now();
      // keep the deck's tempo (pitch fader) so the two copies stay in step, then ease back to normal speed
      const rate = Math.min(1.5, Math.max(0.5, slot.rate && slot.rate > 0 ? slot.rate : 1));
      let faded = false;
      await engine.playFrom(id, () => p0 + ((performance.now() - t0) / 1000) * rate + 0.05, FADE, () => { faded = true; fadeOutDecks(FADE); }, rate);
      if (faded && Math.abs(rate - 1) > 0.005) engine.glideRate(1, 8);
      if (!faded) {
        // Auto DJ could not open the song: the deck was never faded, so it simply keeps playing
        useView.setState({ autopilot: false });
        st.notify('Autopilot could not take over this song, so the deck keeps playing.', 'error');
        return;
      }
      st.notify('Autopilot on. Crossfading from the deck, hands-free.');
      return;
    }
  }
  // A deck playing something that is not in the library (e.g. a YouTube video) cannot be continued: fade it out as Auto DJ starts
  if (live) fadeOutDecks(FADE);
  if (engine.getStatus() !== 'playing') await engine.play();
  st.notify(live ? 'Autopilot on. The deck fades out and Auto DJ takes over with the next song.' : 'Autopilot on. Auto DJ keeps the music going.');
}
