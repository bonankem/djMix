import { create } from 'zustand';
import { dj, type DeckUnit } from './engine';
import { entrance, useEntrance } from './entrance';
import { getBlob, useStore } from '../../store/useStore';

/**
 * Song requests: search the library and play a song on its own player, outside the two decks.
 * Playing one takes the room: the live music fades out and (by default) is paused where it is, then the request fades in.
 * When the request is stopped, or ends, the request fades out and the live music comes back from the same spot.
 * Auto-DJ stands still while a request has the room.
 */
const KEY = 'afterbeat.request';
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export interface RequestState {
  trackId: string | null;
  name: string;
  artist: string;
  duration: number;
  /** the request has the room (it is playing, or paused by the DJ with the live music still held back) */
  active: boolean;
  /** the request itself is sounding right now */
  playing: boolean;
  loading: boolean;
  error: string;
  /** true: the live music is paused while the request plays; false: it keeps running silently */
  pauseLive: boolean;
  fade: number;
  recent: { trackId: string; name: string; artist: string }[];
}

const saved = (): { pauseLive?: boolean; fade?: number; recent?: RequestState['recent'] } => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
export const useRequest = create<RequestState>(() => {
  const v = saved();
  return { trackId: null, name: '', artist: '', duration: 0, active: false, playing: false, loading: false, error: '', pauseLive: v.pauseLive ?? true, fade: v.fade ?? 1.2, recent: Array.isArray(v.recent) ? v.recent.slice(0, 8) : [] };
});
const set = (p: Partial<RequestState>) => useRequest.setState(p);
const persist = () => { const s = useRequest.getState(); try { localStorage.setItem(KEY, JSON.stringify({ pauseLive: s.pauseLive, fade: s.fade, recent: s.recent })); } catch { /* private mode */ } };

class Requests {
  private buf: AudioBuffer | null = null;
  private cache = new Map<string, AudioBuffer>();
  private src: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private t0 = 0;
  private offset = 0;
  private token = 0;
  private held: DeckUnit[] = [];      // decks that were playing when the request took the room
  private pausedLive = false;
  private pauseTimer = 0;

  getPos(): number {
    if (!this.buf) return 0;
    return clamp(this.src ? this.offset + (dj.ctx.currentTime - this.t0) : this.offset, 0, this.buf.duration);
  }

  setPauseLive(on: boolean) { if (!useRequest.getState().active) { set({ pauseLive: on }); persist(); } }
  setFade(f: number) { set({ fade: clamp(f, 0.3, 4) }); persist(); }

  /** Play a library song as a request, from its beginning. */
  async play(trackId: string): Promise<boolean> {
    dj.ensure(); void dj.resume();
    const tr = useStore.getState().tracks[trackId];
    if (!tr) { set({ error: 'That song is not in the library any more.' }); return false; }
    const token = ++this.token;
    const name = tr.title || tr.fileName;
    this.stopSrc(true);
    set({ trackId, name, artist: tr.artist, duration: 0, loading: true, error: '', playing: false });
    try {
      let buf = this.cache.get(trackId) ?? null;
      if (!buf) {
        const blob = await getBlob(trackId);
        if (token !== this.token) return false;
        if (!blob) { set({ loading: false, error: `“${name}”: the file is no longer available. Re-import it to play it.` }); return false; }
        buf = await dj.ctx.decodeAudioData(await blob.arrayBuffer());
        if (token !== this.token) return false;
        this.cache.set(trackId, buf);
        if (this.cache.size > 5) this.cache.delete(this.cache.keys().next().value as string);
      }
      this.buf = buf; this.offset = 0;
      if (!useRequest.getState().active) this.takeRoom();
      this.startSrc();
      const rec = [{ trackId, name, artist: tr.artist }, ...useRequest.getState().recent.filter((r) => r.trackId !== trackId)].slice(0, 8);
      set({ duration: buf.duration, loading: false, active: true, playing: true, recent: rec });
      persist();
      return true;
    } catch {
      if (token === this.token) set({ loading: false, error: `“${name}” could not be decoded by your browser.` });
      return false;
    }
  }

  /** pause / resume the request itself (the live music stays held back) */
  toggle() {
    const s = useRequest.getState();
    if (!s.active || !this.buf) return;
    if (s.playing) { this.offset = this.getPos(); this.stopSrc(false); set({ playing: false }); }
    else { if (this.offset >= this.buf.duration - 0.1) this.offset = 0; this.startSrc(); set({ playing: true }); }
  }

  seek(t: number) {
    if (!this.buf || !useRequest.getState().active) return;
    this.offset = clamp(t, 0, Math.max(0, this.buf.duration - 0.2));
    if (useRequest.getState().playing) { this.stopSrc(true); this.startSrc(); }
  }

  /** the request fades out and the live music comes back */
  backToLive() {
    if (!useRequest.getState().active) return;
    this.token++;
    this.stopSrc(false);
    this.giveRoomBack();
    set({ active: false, playing: false, loading: false });
  }

  // ───────────── internals ─────────────
  private startSrc() {
    if (!this.buf) return;
    const ctx = dj.ctx, now = ctx.currentTime, fade = useRequest.getState().fade;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = this.buf;
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(1, now + Math.min(fade, 0.6) + (this.pausedLive || this.held.length ? fade * 0.4 : 0));
    src.connect(g); g.connect(dj.master);
    src.start(now, clamp(this.offset, 0, Math.max(0, this.buf.duration - 0.05)));
    this.t0 = now; this.src = src; this.gain = g;
    src.onended = () => { if (this.src === src) { this.src = null; this.gain = null; this.backToLive(); } };   // the song finished: live music returns
  }

  private stopSrc(quick: boolean) {
    const src = this.src, g = this.gain;
    if (!src || !g) return;
    this.src = null; this.gain = null; src.onended = null;
    const now = dj.ctx.currentTime, fade = quick ? 0.04 : Math.min(useRequest.getState().fade, 1.5);
    g.gain.cancelScheduledValues(now); g.gain.setValueAtTime(g.gain.value, now); g.gain.linearRampToValueAtTime(0, now + fade);
    window.setTimeout(() => { try { src.stop(); src.disconnect(); g.disconnect(); } catch { /* gone */ } }, fade * 1000 + 80);
  }

  private bus(to: number, secs: number) {
    const g = dj.deckBus.gain, now = dj.ctx.currentTime;
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(to, now + Math.max(0.02, secs));
  }

  private takeRoom() {
    if (useEntrance.getState().playing) entrance.stop(true);
    const { pauseLive, fade } = useRequest.getState();
    this.held = [dj.decks.A, dj.decks.B].filter((d) => d.playing);
    this.pausedLive = pauseLive && this.held.length > 0;
    this.bus(0, fade);
    if (this.pausedLive) {
      dj.holdAuto = true;
      clearTimeout(this.pauseTimer);
      const held = this.held;
      this.pauseTimer = window.setTimeout(() => { for (const d of held) d.pause(); }, fade * 1000 + 60);   // paused once they are silent: they resume from this very spot
    }
  }

  private giveRoomBack() {
    const fade = useRequest.getState().fade;
    clearTimeout(this.pauseTimer);
    if (this.pausedLive) {
      for (const d of this.held) if (!d.playing) d.play();
      dj.holdAuto = false;
    }
    this.held = []; this.pausedLive = false;
    this.bus(1, fade);
  }
}

export const requests = new Requests();
