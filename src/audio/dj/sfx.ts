import { create } from 'zustand';
import { dj } from './engine';
import { useStore } from '../../store/useStore';

/**
 * DJ sound-effect buttons (air horn, rewind, siren…). Each button holds one audio file the user picked; the file is kept on this
 * device (IndexedDB) and plays the instant the button is pressed, over everything, including the entrance song.
 */
export interface SfxButton { id: string; label: string; /** name of the chosen file, '' while the button has no sound yet */ file: string }
interface SfxState { buttons: SfxButton[]; /** ids of buttons whose sound is being decoded */ busy: string[] }

const KEY = 'afterbeat.sfx';
const DB = 'afterbeat-sfx', STORE = 'files';

const load = (): SfxButton[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null') as SfxButton[] | null;
    if (Array.isArray(v) && v.length) return v.filter((b) => b && typeof b.id === 'string');
  } catch { /* fall through */ }
  return [{ id: 'airhorn', label: 'AIRHORN', file: '' }];
};
export const useSfx = create<SfxState>(() => ({ buttons: load(), busy: [] }));
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(useSfx.getState().buttons)); } catch { /* private mode */ } };

// ───────────── file storage ─────────────
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function putBlob(id: string, b: Blob) { const d = await db(); await new Promise<void>((res, rej) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(b, id); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); d.close(); }
async function getBlobFor(id: string): Promise<Blob | null> { const d = await db(); const v = await new Promise<Blob | null>((res, rej) => { const q = d.transaction(STORE).objectStore(STORE).get(id); q.onsuccess = () => res((q.result as Blob) ?? null); q.onerror = () => rej(q.error); }); d.close(); return v; }
async function delBlob(id: string) { const d = await db(); await new Promise<void>((res) => { const t = d.transaction(STORE, 'readwrite'); t.objectStore(STORE).delete(id); t.oncomplete = () => res(); t.onerror = () => res(); }); d.close(); }

// ───────────── playing ─────────────
const bufs = new Map<string, AudioBuffer>();
const voices = new Map<string, { src: AudioBufferSourceNode; g: GainNode }>();
const setBusy = (id: string, on: boolean) => useSfx.setState((s) => ({ busy: on ? [...s.busy.filter((x) => x !== id), id] : s.busy.filter((x) => x !== id) }));

async function buffer(id: string): Promise<AudioBuffer | null> {
  const hit = bufs.get(id);
  if (hit) return hit;
  const blob = await getBlobFor(id);
  if (!blob) return null;
  const b = await dj.ctx.decodeAudioData(await blob.arrayBuffer());
  bufs.set(id, b);
  return b;
}

export const sfx = {
  /** Press the button: play its sound now. A second press restarts it. */
  async play(id: string): Promise<void> {
    dj.ensure(); void dj.resume();
    const btn = useSfx.getState().buttons.find((b) => b.id === id);
    if (!btn || !btn.file) return;
    let b = bufs.get(id) ?? null;
    if (!b) {
      setBusy(id, true);
      try { b = await buffer(id); } catch { useStore.getState().notify(`“${btn.label}”: that sound file could not be played. Choose it again.`, 'error'); }
      finally { setBusy(id, false); }
      if (!b) { if (!bufs.has(id)) useStore.getState().notify(`“${btn.label}”: the sound file is missing. Choose it again.`, 'error'); return; }
    }
    const ctx = dj.ctx, now = ctx.currentTime;
    const old = voices.get(id);
    if (old) { try { old.g.gain.cancelScheduledValues(now); old.g.gain.setValueAtTime(old.g.gain.value, now); old.g.gain.linearRampToValueAtTime(0, now + 0.03); old.src.stop(now + 0.05); } catch { /* ended */ } }
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = b; g.gain.value = 1;
    src.connect(g); g.connect(dj.sfxOut);
    src.onended = () => { try { src.disconnect(); g.disconnect(); } catch { /* gone */ } if (voices.get(id)?.src === src) voices.delete(id); };
    voices.set(id, { src, g });
    src.start(now);
  },

  /** Give a button its sound from a file the user picked. */
  async setFile(id: string, file: File): Promise<boolean> {
    dj.ensure();
    setBusy(id, true);
    try {
      const buf = await dj.ctx.decodeAudioData(await file.arrayBuffer());
      await putBlob(id, file);
      bufs.set(id, buf);
      useSfx.setState((s) => ({ buttons: s.buttons.map((b) => (b.id === id ? { ...b, file: file.name } : b)) }));
      save();
      return true;
    } catch {
      useStore.getState().notify('That file could not be read as audio. Try an MP3, WAV, M4A or OGG file.', 'error');
      return false;
    } finally { setBusy(id, false); }
  },

  add(label = 'NEW SOUND'): string {
    const id = `sfx${Date.now().toString(36)}`;
    useSfx.setState((s) => ({ buttons: [...s.buttons, { id, label, file: '' }] }));
    save();
    return id;
  },
  rename(id: string, label: string) { useSfx.setState((s) => ({ buttons: s.buttons.map((b) => (b.id === id ? { ...b, label: label.slice(0, 18) } : b)) })); save(); },
  async remove(id: string) {
    voices.get(id)?.src.stop(); voices.delete(id); bufs.delete(id);
    useSfx.setState((s) => ({ buttons: s.buttons.filter((b) => b.id !== id) }));
    save();
    try { await delBlob(id); } catch { /* nothing stored */ }
  },
};
