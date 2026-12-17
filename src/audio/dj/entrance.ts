import { create } from 'zustand';
import { dj } from './engine';
import { getBlob, useStore } from '../../store/useStore';

/**
 * Entrance song: one specially loaded track on its own player, outside the two decks.
 * Starting it fades the decks' output away (they keep playing, silently, so the music is exactly where it should be)
 * and fades the entrance song in. Pausing it fades the decks back in. Every start begins at the chosen start point.
 */
const KEY = 'afterbeat.entrance';
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export interface EntranceSong { trackId: string; name: string; /** where every play of this song starts, in seconds */ start: number }
export interface EntranceState {
  /** the songs in the dropdown */
  songs: EntranceSong[];
  /** the selected song: the ▶ button plays this one */
  trackId: string | null;
  name: string;
  duration: number;
  /** start point of the selected song */
  start: number;
  /** length of the switch in seconds */
  fade: number;
  playing: boolean;
  loading: boolean;
  error: string;
}

const saved = (): { songs?: EntranceSong[]; trackId?: string | null; start?: number; fade?: number } => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
const initial = (): EntranceState => {
  const v = saved();
  let songs = Array.isArray(v.songs) ? v.songs.filter((x) => x && typeof x.trackId === 'string') : [];
  if (!songs.length && v.trackId) songs = [{ trackId: v.trackId, name: '', start: v.start ?? 0 }];   // the single song saved by the first version
  const cur = songs.find((x) => x.trackId === v.trackId) ?? songs[0] ?? null;
  return { songs, trackId: cur?.trackId ?? null, name: cur?.name ?? '', duration: 0, start: cur?.start ?? 0, fade: v.fade ?? 1.5, playing: false, loading: false, error: '' };
};

export const useEntrance = create<EntranceState>(() => initial());
const set = (p: Partial<EntranceState>) => useEntrance.setState(p);
const persist = () => { const s = useEntrance.getState(); try { localStorage.setItem(KEY, JSON.stringify({ songs: s.songs, trackId: s.trackId, fade: s.fade })); } catch { /* private mode */ } };

class Entrance {
  private buf: AudioBuffer | null = null;
  private src: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private t0 = 0;
  private token = 0;
  private stopTimer = 0;

  /** current position in the entrance song (seconds), 0 when stopped */
  getPos(): number { return this.src ? Math.min(this.buf?.duration ?? 0, useEntrance.getState().start + (dj.ctx.currentTime - this.t0)) : 0; }

  private cache = new Map<string, AudioBuffer>();

  /** add a library track to the dropdown and select it */
  async add(trackId: string): Promise<boolean> {
    const tr = useStore.getState().tracks[trackId];
    if (!tr) { set({ error: 'That track is not in the library any more.' }); return false; }
    const st = useEntrance.getState();
    if (!st.songs.some((x) => x.trackId === trackId)) { set({ songs: [...st.songs, { trackId, name: tr.title || tr.fileName, start: 0 }] }); persist(); }
    return this.select(trackId);
  }

  /** make a song of the dropdown the one the button plays */
  async select(trackId: string): Promise<boolean> {
    dj.ensure();
    const song = useEntrance.getState().songs.find((x) => x.trackId === trackId);
    if (!song) return false;
    this.stop(true);
    const token = ++this.token;
    this.buf = null;
    set({ trackId, name: song.name, start: song.start, duration: 0, loading: true, error: '', playing: false });
    persist();
    try {
      let buf = this.cache.get(trackId) ?? null;
      if (!buf) {
        if (!useStore.getState().tracks[trackId]) { set({ loading: false, error: `“${song.name}” is not in the library any more.` }); return false; }
        const blob = await getBlob(trackId);
        if (token !== this.token) return false;
        if (!blob) { set({ loading: false, error: `“${song.name}”: the file is no longer available. Re-import it to use it.` }); return false; }
        buf = await dj.ctx.decodeAudioData(await blob.arrayBuffer());
        if (token !== this.token) return false;
        this.cache.set(trackId, buf);
      }
      this.buf = buf;
      set({ duration: buf.duration, start: clamp(song.start, 0, Math.max(0, buf.duration - 1)), loading: false });
      return true;
    } catch {
      if (token === this.token) set({ loading: false, error: `“${song.name}” could not be decoded by your browser.` });
      return false;
    }
  }

  remove(trackId: string) {
    const st = useEntrance.getState();
    const songs = st.songs.filter((x) => x.trackId !== trackId);
    this.cache.delete(trackId);
    if (st.trackId !== trackId) { set({ songs }); persist(); return; }
    this.stop(true); this.token++; this.buf = null;
    set({ songs, trackId: null, name: '', duration: 0, start: 0, loading: false });
    persist();
    if (songs[0]) void this.select(songs[0].trackId);
  }

  /** the saved songs are decoded when the screen first needs them */
  async restore() {
    const s = useEntrance.getState();
    if (s.trackId && !this.buf && !s.loading) await this.select(s.trackId);
  }

  setStart(t: number) {
    const st = useEntrance.getState();
    const start = clamp(t, 0, Math.max(0, st.duration - 1));
    set({ start, songs: st.songs.map((x) => (x.trackId === st.trackId ? { ...x, start } : x)) });
    persist();
  }
  setFade(f: number) { set({ fade: clamp(f, 0.3, 6) }); persist(); }
  /** make the point being played now the start point for every later play */
  startHere() { if (this.src) this.setStart(this.getPos()); }

  toggle() { if (useEntrance.getState().playing) this.stop(); else this.play(); }

  play() {
    if (!this.buf || useEntrance.getState().playing) return;
    dj.ensure(); void dj.resume();
    const ctx = dj.ctx, now = ctx.currentTime, fade = useEntrance.getState().fade;
    clearTimeout(this.stopTimer);
    this.killSrc();
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = this.buf; g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(1, now + fade);
    src.connect(g); g.connect(dj.master);
    const start = clamp(useEntrance.getState().start, 0, Math.max(0, this.buf.duration - 0.05));
    src.start(now, start);
    this.t0 = now; this.src = src; this.gain = g;
    src.onended = () => { if (this.src === src) this.stop(); };   // the song ran out: back to the decks
    this.duck(0, fade);
    set({ playing: true });
  }

  /** fade the entrance song out and bring the decks back; the next play starts again at the start point */
  stop(quick = false) {
    const wasPlaying = useEntrance.getState().playing;
    const src = this.src, g = this.gain;
    if (src && g) {
      const ctx = dj.ctx, now = ctx.currentTime, fade = quick ? 0.05 : useEntrance.getState().fade;
      g.gain.cancelScheduledValues(now); g.gain.setValueAtTime(g.gain.value, now); g.gain.linearRampToValueAtTime(0, now + fade);
      src.onended = null;
      this.stopTimer = window.setTimeout(() => { try { src.stop(); src.disconnect(); g.disconnect(); } catch { /* gone */ } }, fade * 1000 + 80);
      this.src = null; this.gain = null;
    }
    if (wasPlaying) { this.duck(1, quick ? 0.05 : useEntrance.getState().fade); set({ playing: false }); }
  }

  private killSrc() {
    if (!this.src) return;
    try { this.src.onended = null; this.src.stop(); this.src.disconnect(); this.gain?.disconnect(); } catch { /* gone */ }
    this.src = null; this.gain = null;
  }

  /** move the decks' bus to `to` (0 = silent, 1 = normal) over `secs` */
  private duck(to: number, secs: number) {
    const g = dj.deckBus.gain, now = dj.ctx.currentTime;
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(to, now + Math.max(0.02, secs));
  }
}

export const entrance = new Entrance();
