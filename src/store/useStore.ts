import { create } from 'zustand';
import { ANALYSIS_VERSION, type Settings, type TrackRecord, type TransitionRecord } from '../types';
import { AutoDJEngine, type EngineHost, type EngineSnapshot } from '../audio/engine';
import { replanQueue, shuffleTail } from '../audio/sequencer';
import { analyseFile } from '../audio/analysis/analyze';
import { idb, safe } from '../lib/db';
import { hashString, isAudioFile, titleFromFileName } from '../lib/format';
import { probeDuration, readMetadata, resizeArtwork } from '../lib/metadata';
import { output } from '../audio/output';
import { previewStart } from '../audio/outputLogic';
import { rankNext } from '../audio/autopick';
import { scoreCompat } from '../audio/compat';
import type { Cue } from '../audio/cues';

export const DEFAULT_SETTINGS: Settings = {
  personality: 'balanced', tempoMatch: true, eqMix: true, keyAware: true, autoDj: true, volume: 0.85, persistFiles: true, loop: true,
  smartNext: true, countdowns: true, prep: 'auto',
};

export interface Notice { id: number; text: string; kind: 'info' | 'error' }

interface State {
  hydrated: boolean;
  tracks: Record<string, TrackRecord>;
  queue: string[];
  locked: string[];
  currentId: string | null;
  history: string[]; // ids in the order they became current
  transitions: TransitionRecord[];
  settings: Settings;
  snapshot: EngineSnapshot;
  analysis: { total: number; done: number };
  notice: Notice | null;
  importing: number;
  /** user-edited cue points per track (replace the automatic ones) */
  customCues: Record<string, Cue[]>;

  setCustomCues(id: string, cues: Cue[] | null): void;
  hydrate(): Promise<void>;
  importFiles(files: File[]): Promise<void>;
  removeTrack(id: string): void;
  moveTrack(id: string, toIndex: number): void;
  toggleLock(id: string): void;
  lockNext(id: string): void;
  shuffle(): void;
  autoArrange(): void;
  playNow(id: string): void;
  clearLibrary(): Promise<void>;
  updateSettings(p: Partial<Settings>): void;
  notify(text: string, kind?: Notice['kind']): void;
}

const fileMap = new Map<string, File>(); // in-session handles; persisted copies live in IndexedDB
let noticeCounter = 0;

// keep tag reading / duration probing to a few files at a time when a big folder is imported
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 4) await new Promise<void>((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

export const useStore = create<State>((set, get) => ({
  hydrated: false,
  tracks: {},
  queue: [],
  locked: [],
  currentId: null,
  history: [],
  transitions: [],
  settings: DEFAULT_SETTINGS,
  snapshot: { status: 'idle', txPhase: 'none', nextId: null, plan: null },
  analysis: { total: 0, done: 0 },
  notice: null,
  importing: 0,
  customCues: {},

  setCustomCues(id, cues) {
    const next = { ...get().customCues };
    if (cues) next[id] = cues; else delete next[id];
    set({ customCues: next });
    void safe(idb.put('kv', next, 'cues'));
  },

  // ───────────── boot ─────────────
  async hydrate() {
    if (get().hydrated) return;
    const customCues = (await safe(idb.get<Record<string, Cue[]>>('kv', 'cues'))) ?? {};
    const [rows, settings, session] = await Promise.all([
      safe(idb.getAll<TrackRecord>('tracks')),
      safe(idb.get<Settings>('kv', 'settings')),
      safe(idb.get<{ queue: string[]; locked: string[]; currentId: string | null; transitions: TransitionRecord[] }>('kv', 'session')),
    ]);
    const tracks: Record<string, TrackRecord> = {};
    for (const r of rows ?? []) {
      if (!r.persisted) { void safe(idb.delete('tracks', r.id)); continue; } // file wasn't stored → can't play after reload
      const needs = !r.analysis || r.analysis.version !== ANALYSIS_VERSION;
      let status = r.status === 'analysing' ? 'queued' : r.status;
      if (needs && status !== 'error' && !r.error) status = 'queued';
      tracks[r.id] = { ...r, status };
    }
    const q = (session?.queue ?? []).filter((id) => tracks[id]);
    for (const id of Object.keys(tracks)) if (!q.includes(id)) q.push(id);
    set({
      tracks, queue: q, locked: (session?.locked ?? []).filter((id) => tracks[id]),
      currentId: session?.currentId && tracks[session.currentId] ? session.currentId : null,
      transitions: session?.transitions ?? [], customCues,
      settings: { ...DEFAULT_SETTINGS, ...(settings ?? {}) },
      hydrated: true,
    });
    engine.setVolume(get().settings.volume);
    void runAnalysis();
  },

  // ───────────── import ─────────────
  async importFiles(files) {
    const audio = files.filter(isAudioFile);
    const skipped = files.length - audio.length;
    if (!audio.length) { get().notify('No audio files found. AFTERBEAT plays MP3, WAV, M4A, AAC and OGG.', 'error'); return; }
    set((s) => ({ importing: s.importing + audio.length }));
    let dupes = 0;
    for (const f of audio) {
      const id = hashString(`${f.name}|${f.size}|${f.lastModified}`);
      if (get().tracks[id]) { dupes++; set((s) => ({ importing: s.importing - 1 })); continue; }
      fileMap.set(id, f);
      const fn = titleFromFileName(f.name);
      const base: TrackRecord = {
        id, fileName: f.name, title: fn.title, artist: fn.artist, album: '', genre: '', duration: 0, mime: f.type, size: f.size,
        addedAt: Date.now(), status: 'queued', persisted: false,
      };
      set((s) => ({ tracks: { ...s.tracks, [id]: base }, queue: [...s.queue, id] }));
      commitQueue();
      void limited(() => enrich(id, f));
    }
    const msg: string[] = [];
    if (skipped) msg.push(`${skipped} non-audio file${skipped > 1 ? 's' : ''} ignored`);
    if (dupes) msg.push(`${dupes} already in your library`);
    if (msg.length) get().notify(msg.join(' · '));
    void runAnalysis();
  },

  removeTrack(id) {
    const s = get();
    if (!s.tracks[id]) return;
    const idx = s.queue.indexOf(id);
    let successor: TrackRecord | null = null;
    for (let i = idx + 1; i < s.queue.length; i++) { const t = s.tracks[s.queue[i]]; if (t && t.status !== 'error') { successor = t; break; } }
    const tracks = { ...s.tracks };
    delete tracks[id];
    fileMap.delete(id);
    set({
      tracks, queue: s.queue.filter((x) => x !== id), locked: s.locked.filter((x) => x !== id),
      currentId: s.currentId === id ? null : s.currentId, history: s.history.filter((x) => x !== id),
    });
    void safe(idb.delete('tracks', id));
    void safe(idb.delete('files', id));
    engine.onRemoved(id, successor);
    commitQueue();
  },

  moveTrack(id, toIndex) {
    const s = get();
    const from = s.queue.indexOf(id);
    if (from < 0 || from === toIndex) return;
    const q = s.queue.filter((x) => x !== id);
    q.splice(clampIdx(toIndex, q.length), 0, id);
    // a hand-placed track keeps its slot when Auto DJ re-sequences the rest
    set({ queue: q, locked: s.locked.includes(id) ? s.locked : [...s.locked, id] });
    commitQueue();
  },

  toggleLock(id) {
    const s = get();
    set({ locked: s.locked.includes(id) ? s.locked.filter((x) => x !== id) : [...s.locked, id] });
    commitQueue();
  },

  lockNext(id) {
    const s = get();
    const cur = s.currentId ? s.queue.indexOf(s.currentId) : -1;
    const q = s.queue.filter((x) => x !== id);
    const curIdx = s.currentId ? q.indexOf(s.currentId) : -1;
    q.splice(curIdx + 1, 0, id);
    set({ queue: q, locked: s.locked.includes(id) ? s.locked : [...s.locked, id] });
    void cur;
    commitQueue();
    get().notify('Locked as the next track. Auto DJ will plan around it.');
  },

  shuffle() {
    const s = get();
    set({ queue: shuffleTail(s.queue, s.currentId, new Set(s.locked)) });
    commitQueue();
  },

  autoArrange() {
    arrange(true);
    get().notify('Auto DJ re-sequenced the unlocked tracks.');
  },

  playNow(id) {
    void engine.jumpTo(id);
  },

  async clearLibrary() {
    engine.dispose();
    engineRef.current = null;
    fileMap.clear();
    await safe(idb.clear('tracks'));
    await safe(idb.clear('files'));
    await safe(idb.clear('kv'));
    set({ tracks: {}, queue: [], locked: [], currentId: null, history: [], transitions: [], settings: DEFAULT_SETTINGS, analysis: { total: 0, done: 0 },
      snapshot: { status: 'idle', txPhase: 'none', nextId: null, plan: null } });
  },

  updateSettings(p) {
    const settings = { ...get().settings, ...p };
    set({ settings });
    if (p.volume !== undefined) engine.setVolume(p.volume);
    void safe(idb.put('kv', settings, 'settings'));
    if (p.keyAware !== undefined || p.autoDj === true) arrange(false);
  },

  notify(text, kind = 'info') {
    const n = { id: ++noticeCounter, text, kind };
    set({ notice: n });
    setTimeout(() => { if (get().notice?.id === n.id) set({ notice: null }); }, 5200);
  },
}));

function clampIdx(i: number, len: number) { return Math.max(0, Math.min(len, i)); }

// ───────────── queue helpers ─────────────
function arrange(force: boolean) {
  const s = useStore.getState();
  if (!force && !s.settings.autoDj) return;
  if (s.snapshot.txPhase !== 'none') return; // never reshuffle under an active mix
  const next = replanQueue(s.queue, s.currentId, new Set(s.locked), s.tracks, { keyAware: s.settings.keyAware, recent: s.history });
  if (next.join() !== s.queue.join()) { useStore.setState({ queue: next }); commitQueue(); }
}

function maybeRollover() {
  const s = useStore.getState();
  if (!s.settings.loop || !s.currentId || s.queue.length < 2) return;
  if (s.queue[s.queue.length - 1] !== s.currentId) return;
  const others = s.queue.filter((x) => x !== s.currentId && s.tracks[x]);
  const playable = others.filter((x) => s.tracks[x].status !== 'error');
  if (!playable.length) return;
  // start another round: current stays first, Auto DJ orders the rest (locks are released for the new round)
  const q = [s.currentId, ...others];
  const next = s.settings.autoDj
    ? replanQueue(q, s.currentId, new Set(), s.tracks, { keyAware: s.settings.keyAware, recent: s.history })
    : q;
  useStore.setState({ queue: next, locked: [] });
}

// ───────────── live next-track recommendation ─────────────
const skippedFor = new Map<string, Set<string>>(); // per current track: recommendations the user declined

/**
 * Auto DJ looks at the whole library (not just the queue) and slots the best-ranked successor right after the current
 * track — unless the user locked the next slot. A small margin keeps it from flip-flopping between near-equal picks.
 */
function smartPick() {
  const s = useStore.getState();
  if (!s.settings.smartNext || !s.settings.autoDj || !s.currentId) return;
  if (s.snapshot.txPhase !== 'none' || s.snapshot.status !== 'playing') return;
  const cur = s.tracks[s.currentId];
  if (!cur?.analysis) return;
  const idx = s.queue.indexOf(cur.id);
  const nextId = s.queue[idx + 1];
  if (nextId && s.locked.includes(nextId)) return;
  const ranked = rankNext(cur, s.tracks, s.history, skippedFor.get(cur.id));
  const best = ranked[0];
  if (!best || best.id === nextId) return;
  const nextRank = nextId && s.tracks[nextId] ? scoreCompat(cur, s.tracks[nextId]).rank : -1;
  if (best.compat.rank < nextRank + 3) return;
  placeNext(best.id);
}

function placeNext(id: string) {
  const s = useStore.getState();
  const q = s.queue.filter((x) => x !== id);
  const at = s.currentId ? q.indexOf(s.currentId) : -1;
  q.splice(at + 1, 0, id);
  useStore.setState({ queue: q });
  commitQueue();
}

/** "Skip this recommendation": move the next-best track into the next slot (the declined one is not suggested again). */
export function anotherNext(): void {
  const s = useStore.getState();
  if (!s.currentId) return;
  const cur = s.tracks[s.currentId];
  if (!cur?.analysis) { s.notify('Wait for the current track to finish analysing.'); return; }
  const idx = s.queue.indexOf(cur.id);
  const nextId = s.queue[idx + 1];
  const ex = skippedFor.get(cur.id) ?? new Set<string>();
  if (nextId) ex.add(nextId);
  skippedFor.set(cur.id, ex);
  const ranked = rankNext(cur, s.tracks, s.history, ex);
  if (!ranked.length) { s.notify('No other analysed tracks to suggest.'); ex.delete(nextId ?? ''); return; }
  if (nextId && s.locked.includes(nextId)) useStore.setState({ locked: s.locked.filter((x) => x !== nextId) });
  placeNext(ranked[0].id);
}

let persistTimer: number | null = null;
function commitQueue() {
  maybeRollover();
  engine.onQueueChanged();
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = window.setTimeout(persistSession, 400);
}
function persistSession() {
  const s = useStore.getState();
  void safe(idb.put('kv', { queue: s.queue, locked: s.locked, currentId: s.currentId, transitions: s.transitions.slice(-200) }, 'session'));
}

// ───────────── import enrichment & analysis ─────────────
async function enrich(id: string, f: File) {
  const patch: Partial<TrackRecord> = {};
  const [meta, dur] = await Promise.all([readMetadata(f), probeDuration(f)]);
  if (meta.title) patch.title = meta.title;
  if (meta.artist) patch.artist = meta.artist;
  if (meta.album) patch.album = meta.album;
  if (meta.genre) patch.genre = meta.genre;
  if (dur > 0) patch.duration = dur;
  if (meta.picture) patch.artwork = await resizeArtwork(meta.picture);
  if (useStore.getState().settings.persistFiles) {
    const ok = await safe(idb.put('files', f, id).then(() => true));
    patch.persisted = !!ok;
    if (!ok) useStore.getState().notify('Browser storage is full or blocked, so this session will not be restored after a reload.', 'error');
  }
  updateTrack(id, patch);
  useStore.setState((s) => ({ importing: Math.max(0, s.importing - 1) }));
}

function updateTrack(id: string, patch: Partial<TrackRecord>) {
  const s = useStore.getState();
  const t = s.tracks[id];
  if (!t) return;
  const n = { ...t, ...patch };
  useStore.setState({ tracks: { ...s.tracks, [id]: n } });
  void safe(idb.put('tracks', n));
}

let analysing = false;
export async function runAnalysis() {
  if (analysing) return;
  analysing = true;
  try {
    for (;;) {
      const s = useStore.getState();
      // analyse in queue order so what plays soon is ready first
      const id = s.queue.find((x) => s.tracks[x]?.status === 'queued' && (s.tracks[x].persisted || fileMap.has(x)));
      const total = Object.values(s.tracks).filter((t) => t.status === 'queued' || t.status === 'analysing' || t.analysis).length;
      useStore.setState({ analysis: { total, done: Object.values(s.tracks).filter((t) => t.analysis && t.status !== 'queued').length } });
      if (!id) break;
      updateTrack(id, { status: 'analysing', error: undefined });
      try {
        const blob = await getBlob(id);
        if (!blob) throw new Error('File not available');
        const { analysis, duration } = await analyseFile(id, blob);
        if (!useStore.getState().tracks[id]) continue;
        updateTrack(id, { analysis, duration, status: 'ready' });
      } catch (e) {
        const m = (e as Error).message;
        if (!useStore.getState().tracks[id]) continue;
        if (m === 'TOO_LONG') updateTrack(id, { status: 'ready', error: 'Too long to analyse — plays with simple crossfades' });
        else updateTrack(id, { status: 'error', error: m });
      }
    }
  } finally {
    analysing = false;
    const s = useStore.getState();
    useStore.setState({ analysis: { total: 0, done: 0 } });
    if (Object.values(s.tracks).some((t) => t.analysis)) arrange(false);
    smartPick();
  }
}

export async function getBlob(id: string): Promise<Blob | null> {
  const f = fileMap.get(id);
  if (f) return f;
  const b = await safe(idb.get<Blob>('files', id));
  return b ?? null;
}

/**
 * Private preview of a track in the headphones only. `startAt` defaults to the first strong section (measured by the
 * analyser). Pressing it again on the same track stops it. Never reaches the main output.
 */
export async function previewTrack(id: string, startAt?: number): Promise<void> {
  const st = useStore.getState();
  const t = st.tracks[id];
  if (!t) return;
  if (output.state().previewId === id) { output.stopPreview(); return; }
  await engine.ensureReady();
  const why = output.blockedReason();
  if (why) { st.notify(why, 'error'); window.dispatchEvent(new Event('afterbeat:open-devices')); return; }
  const blob = await getBlob(id);
  if (!blob) { st.notify('That file is no longer available. Re-import it to preview.', 'error'); return; }
  const ok = await output.startPreview(id, blob, startAt ?? previewStart(t.analysis, t.duration));
  if (!ok) st.notify(output.state().message || 'Preview could not start.', 'error');
}

// ───────────── engine host ─────────────
const host: EngineHost = {
  getTrack: (id) => useStore.getState().tracks[id],
  getBlob,
  peekNext(id) {
    const s = useStore.getState();
    const idx = s.queue.indexOf(id);
    for (let i = idx + 1; i < s.queue.length; i++) {
      const t = s.tracks[s.queue[i]];
      if (t && t.status !== 'error') return t;
    }
    return null;
  },
  prevOf(id) {
    const s = useStore.getState();
    const idx = s.queue.indexOf(id);
    for (let i = idx - 1; i >= 0; i--) {
      const t = s.tracks[s.queue[i]];
      if (t && t.status !== 'error') return t;
    }
    for (let i = s.history.length - 1; i >= 0; i--) {
      const t = s.tracks[s.history[i]];
      if (t && t.id !== id && t.status !== 'error') return t;
    }
    return null;
  },
  startTrack() {
    const s = useStore.getState();
    const cur = s.currentId ? s.tracks[s.currentId] : undefined;
    if (cur && cur.status !== 'error') return cur;
    for (const id of s.queue) { const t = s.tracks[id]; if (t && t.status !== 'error') return t; }
    return null;
  },
  getSettings: () => useStore.getState().settings,
  onCurrent(id) {
    useStore.setState((s) => ({ currentId: id, history: id && s.history[s.history.length - 1] !== id ? [...s.history.slice(-300), id] : s.history }));
    commitQueue();
    setTimeout(smartPick, 0);
  },
  onTransition(rec) {
    useStore.setState((s) => ({ transitions: [...s.transitions.slice(-199), rec] }));
  },
  onSnapshot(snapshot) {
    useStore.setState({ snapshot });
  },
  onTrackError(id, msg) {
    const t = useStore.getState().tracks[id];
    updateTrack(id, { status: 'error', error: msg });
    if (t) useStore.getState().notify(`${t.title}: ${msg}`, 'error');
  },
  onEnded() { /* queue finished, engine pauses at the top of the last track */ },
};

const engineRef: { current: AutoDJEngine | null } = { current: null };
function getEngine(): AutoDJEngine {
  if (!engineRef.current) engineRef.current = new AutoDJEngine(host);
  return engineRef.current;
}
/** Stable facade so the engine can be re-created after "clear library". */
export const engine = new Proxy({} as AutoDJEngine, {
  get(_t, prop) {
    const e = getEngine();
    const v = (e as unknown as Record<string | symbol, unknown>)[prop];
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(e) : v;
  },
  set(_t, prop, value) {
    (getEngine() as unknown as Record<string | symbol, unknown>)[prop] = value;
    return true;
  },
}) as AutoDJEngine;

// debugging / verification hook (read-only snapshot of engine internals)
if (typeof window !== 'undefined') {
  (window as unknown as { __afterbeat: unknown }).__afterbeat = {
    engine: () => getEngine(),
    debug: () => getEngine().debug(),
    state: () => useStore.getState(),
  };
}
