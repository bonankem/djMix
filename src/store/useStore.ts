import { create } from 'zustand';
import { ANALYSIS_VERSION, type Settings, type TrackRecord, type TransitionRecord } from '../types';
import { AutoDJEngine, type EngineHost, type EngineSnapshot } from '../audio/engine';
import { replanQueue, shuffleTail } from '../audio/sequencer';
import { analyseFile } from '../audio/analysis/analyze';
import { idb, safe } from '../lib/db';
import { hashString, isAudioFile, titleFromFileName } from '../lib/format';
import { probeDuration, readMetadata, resizeArtwork } from '../lib/metadata';
import { output } from '../audio/output';
import { useLibrary } from './useLibrary';
import { playScopePath, scopedTracks, usePlayScope, playScopeLabel } from './usePlayScope';
import { inFolder } from '../lib/library';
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
  /** Bulk library edits used by folder import and Music Mode (one state update, one storage transaction). */
  addTracks(recs: TrackRecord[]): void;
  patchTracks(p: Record<string, Partial<TrackRecord>>): void;
  removeTracks(ids: string[]): void;
  moveTrack(id: string, toIndex: number): void;
  toggleLock(id: string): void;
  lockNext(id: string): void;
  shuffle(): void;
  autoArrange(): void;
  playNow(id: string): void;
  /** Play only the songs of this folder (and its sub-folders): sets the play scope, queues them and starts the first. */
  playFolder(path: string[]): void;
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
    const lib = await import('../lib/importer');
    await lib.initLibrary();
    const [rows, settings, session] = await Promise.all([
      safe(idb.getAll<TrackRecord>('tracks')),
      safe(idb.get<Settings>('kv', 'settings')),
      safe(idb.get<{ queue: string[]; locked: string[]; currentId: string | null; transitions: TransitionRecord[] }>('kv', 'session')),
    ]);
    const tracks: Record<string, TrackRecord> = {};
    for (const r of rows ?? []) {
      // a file that wasn't stored can't play after a reload, unless it belongs to an imported folder (it comes back when the folder is reconnected)
      if (!r.persisted && !r.rootId) { void safe(idb.delete('tracks', r.id)); continue; }
      const needs = !r.analysis || r.analysis.version !== ANALYSIS_VERSION;
      let status = r.status === 'analysing' ? 'queued' : r.status;
      if (needs && status !== 'error' && !r.error) status = 'queued';
      tracks[r.id] = { ...r, status };
    }
    const q = (session?.queue ?? []).filter((id) => tracks[id]);
    const inQ = new Set(q);
    for (const id of Object.keys(tracks)) if (!inQ.has(id) && !tracks[id].rootId) q.push(id); // folder-library songs stay in the library, not in the play queue
    set({
      tracks, queue: q, locked: (session?.locked ?? []).filter((id) => tracks[id]),
      currentId: session?.currentId && tracks[session.currentId] ? session.currentId : null,
      transitions: session?.transitions ?? [], customCues,
      settings: { ...DEFAULT_SETTINGS, ...(settings ?? {}) },
      hydrated: true,
    });
    engine.setVolume(get().settings.volume);
    void runAnalysis();
    void lib.resumeMeta();
  },

  // ───────────── import ─────────────
  async importFiles(files) {
    const audio = files.filter(isAudioFile);
    const skipped = files.length - audio.length;
    if (!audio.length) { get().notify('No audio files found. DUMMY BEAT plays MP3, WAV, M4A, AAC and OGG.', 'error'); return; }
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

  addTracks(recs) {
    if (!recs.length) return;
    const tracks = { ...get().tracks };
    for (const r of recs) tracks[r.id] = r;
    set({ tracks });
    void safe(idb.putMany('tracks', recs));
  },

  patchTracks(p) {
    const ids = Object.keys(p);
    if (!ids.length) return;
    const tracks = { ...get().tracks };
    const out: TrackRecord[] = [];
    for (const id of ids) { const t = tracks[id]; if (!t) continue; const n = { ...t, ...p[id] }; tracks[id] = n; out.push(n); }
    set({ tracks });
    void safe(idb.putMany('tracks', out));
  },

  /** Remove library entries. The audio files on your disk are never touched. */
  removeTracks(ids) {
    const s = get();
    const gone = new Set(ids.filter((id) => s.tracks[id]));
    if (!gone.size) return;
    const playing = s.currentId && gone.has(s.currentId) ? s.currentId : null;
    const tracks = { ...s.tracks };
    for (const id of gone) { delete tracks[id]; fileMap.delete(id); }
    set({
      tracks, queue: s.queue.filter((x) => !gone.has(x)), locked: s.locked.filter((x) => !gone.has(x)),
      currentId: playing ? null : s.currentId, history: s.history.filter((x) => !gone.has(x)),
    });
    void safe(idb.deleteMany('tracks', [...gone]));
    void safe(idb.deleteMany('files', [...gone]));
    if (playing) {
      let successor: TrackRecord | null = null;
      for (const id of s.queue.slice(s.queue.indexOf(playing) + 1)) { const t = tracks[id]; if (t && t.status !== 'error') { successor = t; break; } }
      if (!successor) successor = libraryFallback(playing); // removing the playing song from a library-driven set shouldn't end the music
      engine.onRemoved(playing, successor);
    } else for (const id of gone) engine.onRemoved(id, null);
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
    // library songs live outside the queue until they are asked for: slot it in right after the current track
    if (!get().queue.includes(id) && get().tracks[id]) placeNext(id);
    void engine.jumpTo(id);
  },

  playFolder(path) {
    const s = get();
    const ids = Object.values(s.tracks).filter((t) => inFolder(t, path) && t.status !== 'error' && hasSource(t))
      .sort((a, b) => COLLATE_FILES.compare(a.fileName, b.fileName)).map((t) => t.id);
    if (!ids.length) { get().notify(`No playable songs in “${playScopeLabel(path)}”.`, 'error'); return; }
    usePlayScope.getState().set(path);
    // the play queue becomes this folder (Auto DJ orders it when it is on); the first song starts now
    const q = s.settings.autoDj ? replanQueue(ids, ids[0], new Set(), s.tracks, { keyAware: s.settings.keyAware, recent: s.history }) : ids;
    set({ queue: q, locked: [] });
    commitQueue();
    void engine.jumpTo(q[0]);
    get().notify(`Playing only “${playScopeLabel(path)}”: ${ids.length} song${ids.length === 1 ? '' : 's'}.`);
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

const COLLATE_FILES = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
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
  // a library with songs that haven't been in this set yet: let Auto DJ pull fresh ones instead of repeating the queue
  const inQ = new Set(s.queue);
  const scope = playScopePath();
  for (const k in s.tracks) { const t = s.tracks[k]; if (t.rootId && !inQ.has(t.id) && t.status !== 'error' && hasSource(t) && (!scope || inFolder(t, scope))) return; }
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
  const ranked = rankNext(cur, scopedTracks(s.tracks), s.history, skippedFor.get(cur.id));
  const best = ranked[0];
  if (!best || best.id === nextId) return;
  const nextRank = nextId && s.tracks[nextId] ? scoreCompat(cur, s.tracks[nextId]).rank : -1;
  if (best.compat.rank < nextRank + 3) return;
  placeNext(best.id);
}

/**
 * Nothing playable left in the queue (e.g. the set was started from a library song). Rather than going silent, pick
 * the best analysed library track — or any readable one — and slot it in. Never throws: it is on the playback path.
 */
function libraryFallback(curId: string): TrackRecord | null {
  try {
    const s = useStore.getState();
    if (!s.settings.autoDj) return null;
    const cur = s.tracks[curId];
    const recent = new Set(s.history.slice(-30));
    const scope = playScopePath();
    let pick: TrackRecord | undefined;
    // a damaged analysis must not take the ranking down with it: fall through to a plain pick
    try {
      const top = cur?.analysis ? rankNext(cur, scopedTracks(s.tracks), s.history, skippedFor.get(cur.id))[0] : undefined;
      if (top && s.tracks[top.id]?.status !== 'error') pick = s.tracks[top.id];
    } catch (e) { console.warn('[afterbeat] ranking failed, using a plain pick', e); }
    // anything readable beats silence: first avoid recently played songs, then (small library) allow repeats
    for (const avoidRecent of [true, false]) {
      if (pick) break;
      for (const k in s.tracks) {
        const t = s.tracks[k];
        if (t.id === curId || t.status === 'error' || (avoidRecent && recent.has(t.id)) || !hasSource(t) || (scope && !inFolder(t, scope))) continue;
        pick = t; if (t.analysis) break;
      }
    }
    if (!pick) return null;
    placeNext(pick.id);
    return pick;
  } catch { return null; }
}

export function placeNext(id: string) {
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
  const ranked = rankNext(cur, scopedTracks(s.tracks), s.history, ex);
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
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A file is analysable when its bytes can be read right now (session file, stored copy, or an authorised folder). */
function hasSource(t: TrackRecord): boolean {
  if (fileMap.has(t.id) || t.persisted) return true;
  return !!(t.rootId && blobResolver && !blobResolver.needsAccess(t) && blobResolver.canOpen(t));
}

/**
 * What to analyse next. Tier 1 = what is playing / about to play (queue order). Tier 2 = the rest of the library,
 * only while background analysis isn't paused. Playback never waits for tier 2.
 */
/**
 * Background work list. It is built once per pass (oldest import first) and walked with a cursor, instead of scanning the
 * whole library for every song; with 20,000 songs that scan alone used to cost seconds of main-thread time per pass.
 */
let bgList: string[] = [];
let bgPos = 0;
function nextBackground(s: State): TrackRecord | null {
  for (let pass = 0; pass < 2; pass++) {
    while (bgPos < bgList.length) { const t = s.tracks[bgList[bgPos++]]; if (t && t.status === 'queued' && hasSource(t)) return t; }
    if (pass === 0) {
      bgList = Object.values(s.tracks).filter((t) => t.status === 'queued' && hasSource(t)).sort((a, b) => a.addedAt - b.addedAt).map((t) => t.id);
      bgPos = 0;
    }
  }
  return null;
}
/** Tracks the user just put on a deck: analysed before everything else so the beat grid shows up quickly. */
const urgent: string[] = [];
export function prioritizeAnalysis(id: string): void {
  const t = useStore.getState().tracks[id];
  if (!t || t.analysis || t.status === 'error') return;
  if (!urgent.includes(id)) urgent.unshift(id);
  void runAnalysis();
}

function pickForAnalysis(): { id: string; tier: 1 | 2 } | null {
  const s = useStore.getState();
  const ok = (id: string) => { const t = s.tracks[id]; return !!t && t.status === 'queued' && hasSource(t); };
  while (urgent.length) { if (ok(urgent[0])) return { id: urgent[0], tier: 1 }; urgent.shift(); }
  if (s.currentId && ok(s.currentId)) return { id: s.currentId, tier: 1 };
  const at = s.currentId ? s.queue.indexOf(s.currentId) : -1;
  for (let i = at + 1; i < s.queue.length; i++) if (ok(s.queue[i])) return { id: s.queue[i], tier: 1 };
  if (useLibrary.getState().bgPaused) return null;
  const t = nextBackground(s);
  return t ? { id: t.id, tier: 2 } : null;
}

export async function runAnalysis() {
  if (analysing) return;
  analysing = true;
  bgList = []; bgPos = 0;
  let sinceRank = 0;
  // Background results are written in batches: one store update (and one storage transaction) per half second instead of
  // two per song, so an open library list is not re-filtered and re-scored ten times a second while a folder is analysed.
  const buffer: Record<string, Partial<TrackRecord>> = {};
  let lastFlush = 0;
  const flush = () => {
    lastFlush = performance.now();
    const ids = Object.keys(buffer);
    if (ids.length) { const p = { ...buffer }; for (const k of ids) delete buffer[k]; useStore.getState().patchTracks(p); }
    const all = Object.values(useStore.getState().tracks);
    useStore.setState({ analysis: { total: all.filter((t) => t.status === 'queued' || t.status === 'analysing' || t.analysis).length, done: all.filter((t) => t.analysis && t.status !== 'queued').length } });
  };
  try {
    for (;;) {
      const pick = pickForAnalysis();
      if (performance.now() - lastFlush > 500 || !pick) flush();
      if (!pick) break;
      const id = pick.id;
      const bg = pick.tier === 2;
      if (bg) {
        // background work waits for quiet moments: never while a mix is happening or loading, and breathes between files
        while (engine.criticalMoment()) await sleep(700);
        await sleep(120);
        if (useLibrary.getState().bgPaused) continue;
      } else { flush(); updateTrack(id, { status: 'analysing', error: undefined }); }
      const put = (patch: Partial<TrackRecord>) => { if (bg) buffer[id] = patch; else updateTrack(id, patch); };
      try {
        const blob = await getBlob(id);
        if (!blob) throw new Error(blobResolver?.needsAccess(useStore.getState().tracks[id]) ? FOLDER_ACCESS : 'File not available');
        const { analysis, duration } = await analyseFile(id, blob);
        if (!useStore.getState().tracks[id]) continue;
        put({ analysis, duration, status: 'ready' });
      } catch (e) {
        const m = (e as Error).message;
        if (!useStore.getState().tracks[id]) continue;
        if (m === 'TOO_LONG') put({ status: 'ready', error: 'Too long to analyse — plays with simple crossfades' });
        else put({ status: 'error', error: m });
      }
      // keep the live plan fresh as results arrive (cheap), without waiting for the whole library
      if (pick.tier === 1 || ++sinceRank >= 6) { if (bg) flush(); sinceRank = 0; try { arrange(false); smartPick(); } catch { /* recommendations must never break analysis */ } }
    }
  } finally {
    flush();
    analysing = false;
    const s = useStore.getState();
    useStore.setState({ analysis: { total: 0, done: 0 } });
    try { if (Object.values(s.tracks).some((t) => t.analysis)) arrange(false); smartPick(); } catch { /* ignore */ }
    // songs added at the very end of a pass must not be left waiting for the next import
    if (pickForAnalysis()) void runAnalysis();
  }
}

/** Set by the folder importer: opens a file from a remembered folder (File System Access API). */
export interface BlobResolver { open(t: TrackRecord): Promise<File | null>; needsAccess(t?: TrackRecord): boolean; canOpen(t: TrackRecord): boolean }
let blobResolver: BlobResolver | null = null;
export const setBlobResolver = (r: BlobResolver) => { blobResolver = r; };
/** Marker stored in `TrackRecord.error` while a track only waits for folder permission. */
/** Shown to the user as-is, and also the marker Reconnect looks for to re-queue affected songs. */
export const FOLDER_ACCESS = 'Needs folder permission again. Press Reconnect to play it.';
/**
 * "Does the library have any songs?" for components that re-run their selector on every store update. A `for…in` over a
 * 20,000-key object is O(n) every time; remembering one known id makes the common case O(1).
 */
let knownTrack: string | null = null;
export function hasAnyTrack(s: { queue: string[]; tracks: Record<string, unknown> }): boolean {
  if (s.queue.length > 0) return true;
  if (knownTrack !== null && s.tracks[knownTrack] !== undefined) return true;
  for (const k in s.tracks) { knownTrack = k; return true; }
  knownTrack = null;
  return false;
}
export const bindSessionFile = (id: string, f: File) => { fileMap.set(id, f); };
export const hasSessionFile = (id: string) => fileMap.has(id);

export async function getBlob(id: string): Promise<Blob | null> {
  const f = fileMap.get(id);
  if (f) return f;
  const t = useStore.getState().tracks[id];
  if (t?.rootId && blobResolver) {
    try { const file = await blobResolver.open(t); if (file) return file; } catch { /* fall through to stored copy */ }
  }
  const b = await safe(idb.get<Blob>('files', id));
  return b ?? null;
}

// "Recently played": stamped when a track becomes current; saved in small batches
const playedBuffer = new Set<string>();
let playedTimer: number | null = null;
function markPlayed(id: string) {
  const now = Date.now();
  const t = useStore.getState().tracks[id];
  if (!t) return;
  useStore.setState({ tracks: { ...useStore.getState().tracks, [id]: { ...t, lastPlayed: now } } });
  playedBuffer.add(id);
  if (playedTimer) return;
  playedTimer = window.setTimeout(() => {
    playedTimer = null;
    const all = useStore.getState().tracks;
    const recs = [...playedBuffer].map((x) => all[x]).filter(Boolean);
    playedBuffer.clear();
    void safe(idb.putMany('tracks', recs));
  }, 4000);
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
  peekNext(id, quiet) {
    const s = useStore.getState();
    const idx = s.queue.indexOf(id);
    for (let i = idx + 1; i < s.queue.length; i++) {
      const t = s.tracks[s.queue[i]];
      if (t && t.status !== 'error') return t;
    }
    return quiet ? null : libraryFallback(id);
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
    // empty queue, full library: start from the best-looking library song (analysed first, readable only)
    let any: TrackRecord | null = null;
    for (const k in s.tracks) {
      const t = s.tracks[k];
      if (t.status === 'error' || !hasSource(t)) continue;
      if (t.analysis) return t;
      any = any ?? t;
    }
    return any;
  },
  getSettings: () => useStore.getState().settings,
  onCurrent(id) {
    useStore.setState((s) => ({ currentId: id, history: id && s.history[s.history.length - 1] !== id ? [...s.history.slice(-300), id] : s.history }));
    if (id) markPlayed(id);
    if (id && useStore.getState().tracks[id]?.rootId) void import('../lib/importer').then((m) => m.upgradeArtwork(id)).catch(() => undefined);
    // a library song that was started directly joins the queue so "what comes next" has a place to live
    if (id && !useStore.getState().queue.includes(id)) useStore.setState((s) => ({ queue: [...s.queue, id] }));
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
    const gated = blobResolver?.needsAccess(t);
    if (gated) msg = 'The music folder needs permission again. Use Reconnect to bring it back.';
    updateTrack(id, { status: 'error', error: gated ? FOLDER_ACCESS : msg });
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
    setQueue: (queue: string[]) => useStore.setState({ queue }),
    lib: () => useLibrary.getState(),
    setLib: (p: Partial<ReturnType<typeof useLibrary.getState>>) => useLibrary.setState(p),
    importer: () => import('../lib/importer'),
    resolver: () => blobResolver,
    setResolver: setBlobResolver,
    getBlob,
  };
}
