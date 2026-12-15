import { ANALYSIS_VERSION, type TrackRecord } from '../types';
import { bindSessionFile, engine, hasSessionFile, runAnalysis, setBlobResolver, FOLDER_ACCESS, useStore } from '../store/useStore';
import { EMPTY_JOB, useLibrary, type Failure, type Playlist, type Root } from '../store/useLibrary';
import { idb, safe } from './db';
import { hashString, titleFromFileName } from './format';
import { classifyPath, kindOf, previewOrg, suggestMode, type ReadMode } from './folderOrg';
import { probeDuration, readMetadata, resizeArtwork } from './metadata';
import { readTags } from './metaClient';
import { nextChunkSize } from './pacing';

/**
 * Folder import. Discovery, indexing, tag reading, analysis and library updates are separate stages that never touch
 * the audio engine. Original files are only ever *read*: nothing is copied (when the browser lets us keep a folder
 * handle), moved, renamed or written.
 *
 * Persistence, honestly:
 *  - Chromium browsers (Chrome, Edge) can remember the folder (File System Access API). After a reload the browser
 *    asks once to allow access again; until then the library is browsable but songs can't be read.
 *  - Other browsers only give us the files for the current session (<input webkitdirectory>). The library entries stay,
 *    and choosing the same folder again reconnects them without importing anything twice.
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const yieldUi = () => new Promise<void>((r) => setTimeout(r, 0));
const MAX_DEPTH = 60;
const IGNORED_DIR = /^(\.|\$|System Volume Information$|@eaDir$)/i;
const lib = () => useLibrary.getState();
const setJob = (p: Partial<ReturnType<typeof useLibrary.getState>['job']>) => useLibrary.getState().setJob(p);

type DirHandle = FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]>; queryPermission?(o: { mode: 'read' }): Promise<PermissionState>; requestPermission?(o: { mode: 'read' }): Promise<PermissionState> };

export interface ScanFile { name: string; dirs: string[]; handle?: FileSystemFileHandle; file?: File }
export interface Scan { rootName: string; handle?: DirHandle; files: ScanFile[]; unreadable: Failure[]; otherExt: Map<string, number>; unsupportedAudio: Map<string, number>; ignored: number; found: number }

let scan: Scan | null = null;
let cancelFlag = false;
export const currentScan = () => scan;

// ───────────────────────── discovery ─────────────────────────
const extOf = (n: string) => (/\.([^.]+)$/.exec(n)?.[1] ?? '').toLowerCase();
const emptyScan = (rootName: string, handle?: DirHandle): Scan => ({ rootName, handle, files: [], unreadable: [], otherExt: new Map(), unsupportedAudio: new Map(), ignored: 0, found: 0 });

function tally(sc: Scan, name: string): boolean {
  sc.found++;
  const k = kindOf(name);
  if (k === 'audio') return true;
  const e = '.' + (extOf(name) || 'none');
  if (k === 'ignored') sc.ignored++;
  else if (k === 'unsupported-audio') sc.unsupportedAudio.set(e, (sc.unsupportedAudio.get(e) ?? 0) + 1);
  else sc.otherExt.set(e, (sc.otherExt.get(e) ?? 0) + 1);
  return false;
}

function finishScan(sc: Scan) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  sc.files.sort((a, b) => collator.compare(a.dirs.join('/'), b.dirs.join('/')) || collator.compare(a.name, b.name));
  scan = sc;
  const suggested = suggestMode(sc.files.map((f) => f.dirs.length));
  const unsupported = [
    ...[...sc.unsupportedAudio.entries()].map(([e, count]) => ({ label: `${e} (audio format browsers can't play)`, count })),
    ...[...sc.otherExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([e, count]) => ({ label: `${e} (not music)`, count })),
  ];
  setJob({
    phase: 'ready', rootName: sc.rootName, found: sc.found, audio: sc.files.length, unsupported, suggested, mode: suggested,
    preview: previewOrg(sc.rootName, sc.files.map((f) => f.dirs), suggested), failed: sc.unreadable.slice(0, 200),
    message: sc.files.length ? '' : 'No supported music files were found in that folder.',
  });
}

/** Walk a folder handle (any depth) without reading any file contents. */
export async function scanHandle(handle: DirHandle): Promise<void> {
  cancelFlag = false;
  setJob({ ...EMPTY_JOB, phase: 'scanning', rootName: handle.name, startedAt: Date.now() });
  const sc = emptyScan(handle.name, handle);
  const stack: { dir: DirHandle; dirs: string[] }[] = [{ dir: handle, dirs: [] }];
  let n = 0;
  while (stack.length) {
    const { dir, dirs } = stack.pop()!;
    if (dirs.length > MAX_DEPTH) { sc.unreadable.push({ path: dirs.join('/'), reason: 'folder nesting is too deep' }); continue; }
    try {
      for await (const [name, h] of dir.entries()) {
        if (cancelFlag) { setJob({ phase: 'cancelled', message: 'Scan cancelled.' }); return; }
        if (h.kind === 'directory') { if (!IGNORED_DIR.test(name)) stack.push({ dir: h as DirHandle, dirs: [...dirs, name] }); }
        else if (tally(sc, name)) sc.files.push({ name, dirs, handle: h as FileSystemFileHandle });
        if (++n % 250 === 0) { setJob({ found: sc.found, audio: sc.files.length }); await yieldUi(); }
      }
    } catch (e) {
      sc.unreadable.push({ path: dirs.join('/') || handle.name, reason: `could not read this folder (${(e as Error).name || 'error'})` });
    }
  }
  finishScan(sc);
}

/** Files from <input webkitdirectory> or a drop: paths come from webkitRelativePath ("Root/Sub/Sub/file.mp3"). */
export function scanFiles(files: File[]): void {
  cancelFlag = false;
  const first = files.find((f) => f.webkitRelativePath)?.webkitRelativePath ?? '';
  const rootName = first.split('/')[0] || 'Music';
  const sc = emptyScan(rootName);
  for (const f of files) {
    const rel = f.webkitRelativePath || f.name;
    const parts = rel.split('/');
    const dirs = parts.length > 1 ? parts.slice(1, -1) : [];
    if (dirs.some((d) => IGNORED_DIR.test(d))) continue;
    if (tally(sc, f.name)) sc.files.push({ name: f.name, dirs, file: f });
  }
  setJob({ ...EMPTY_JOB, phase: 'scanning', rootName, startedAt: Date.now() });
  finishScan(sc);
}

type Picker = { showDirectoryPicker?: (o?: { mode?: 'read'; id?: string }) => Promise<DirHandle> };
export const canPersistFolders = () => typeof (window as unknown as Picker).showDirectoryPicker === 'function';

/** Must be called from a click. Opens the folder chooser (remembered handle where supported). */
export async function pickAndScanFolder(): Promise<void> {
  useLibrary.setState({ dialogOpen: true });
  const w = window as unknown as Picker;
  if (w.showDirectoryPicker) {
    try {
      const h = await w.showDirectoryPicker({ mode: 'read', id: 'afterbeat-music' });
      await scanHandle(h);
    } catch (e) {
      if ((e as Error).name === 'AbortError') { useLibrary.setState({ dialogOpen: false }); return; }
      // blocked (iframe, policy…): fall back to the classic chooser
      await pickViaInput();
    }
    return;
  }
  await pickViaInput();
}

function pickViaInput(): Promise<void> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = () => { const f = Array.from(input.files ?? []); if (f.length) scanFiles(f); else useLibrary.setState({ dialogOpen: false }); resolve(); };
    input.oncancel = () => { useLibrary.setState({ dialogOpen: false }); resolve(); };
    input.click();
  });
}

/** Folders dropped on the window. Uses a remembered handle where the browser provides one. */
export async function scanDropped(dt: DataTransfer): Promise<boolean> {
  const items = Array.from(dt.items ?? []);
  const handles: DirHandle[] = [];
  const entries: unknown[] = [];
  for (const it of items) {
    const any = it as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>; webkitGetAsEntry?: () => { isDirectory: boolean } | null };
    if (any.getAsFileSystemHandle) { try { const h = await any.getAsFileSystemHandle(); if (h?.kind === 'directory') { handles.push(h as DirHandle); continue; } } catch { /* fall back to entries */ } }
    const e = any.webkitGetAsEntry?.();
    if (e?.isDirectory) entries.push(e);
  }
  if (!handles.length && !entries.length) return false;
  useLibrary.setState({ dialogOpen: true });
  if (handles.length) { await scanHandle(handles[0]); return true; }
  const files: File[] = [];
  await walkEntry(entries[0] as Entry, '', files);
  scanFiles(files);
  return true;
}

type Entry = { isFile: boolean; isDirectory: boolean; name: string; file?: (cb: (f: File) => void, err: () => void) => void; createReader?: () => { readEntries: (cb: (e: Entry[]) => void, err: () => void) => void } };
async function walkEntry(e: Entry, prefix: string, out: File[]): Promise<void> {
  if (e.isFile && e.file) {
    const f = await new Promise<File | null>((r) => e.file!(r, () => r(null)));
    if (f) { Object.defineProperty(f, 'webkitRelativePath', { value: prefix + f.name }); out.push(f); }
  } else if (e.isDirectory && e.createReader) {
    const reader = e.createReader();
    for (;;) {
      const batch = await new Promise<Entry[]>((r) => reader.readEntries(r, () => r([])));
      if (!batch.length) break;
      for (const c of batch) await walkEntry(c, prefix + e.name + '/', out);
    }
  }
}

export function setMode(mode: ReadMode) {
  if (!scan) return;
  setJob({ mode, preview: previewOrg(scan.rootName, scan.files.map((f) => f.dirs), mode) });
}

export function cancelImport() {
  cancelFlag = true;
  const ph = lib().job.phase;
  if (ph === 'scanning' || ph === 'ready' || ph === 'importing') setJob({ phase: 'cancelled', message: 'Import stopped. Songs already added stay in your library; choose the folder again to continue.' });
}
export function closeImport() { useLibrary.setState({ dialogOpen: false }); if (['done', 'cancelled', 'error', 'ready', 'scanning'].includes(lib().job.phase)) { if (lib().job.phase !== 'importing') { scan = null; setJob({ ...EMPTY_JOB }); } } }

// ───────────────────────── roots, access, resolver ─────────────────────────
const dirCache = new Map<string, FileSystemDirectoryHandle>();
const persistRoots = () => void safe(idb.put('kv', lib().roots.map((r) => ({ id: r.id, name: r.name, handle: r.handle, mode: r.mode, addedAt: r.addedAt })), 'roots'));
export const persistPlaylists = () => void safe(idb.put('kv', lib().playlists, 'playlists'));

async function permOf(h: DirHandle): Promise<Root['perm']> {
  try { return (await h.queryPermission?.({ mode: 'read' })) === 'granted' ? 'granted' : 'prompt'; } catch { return 'prompt'; }
}

function refreshNeeds() {
  const s = useStore.getState();
  const used = new Set(Object.values(s.tracks).map((t) => t.rootId).filter(Boolean));
  useLibrary.setState({ needsReconnect: lib().roots.some((r) => used.has(r.id) && r.perm !== 'granted' && r.perm !== 'session') });
}

async function openFile(t: TrackRecord): Promise<File | null> {
  const root = lib().roots.find((r) => r.id === t.rootId);
  if (!root?.handle || !t.path) return null;
  if (root.perm !== 'granted') {
    const p = await permOf(root.handle as DirHandle);
    if (p !== 'granted') { return null; }
    useLibrary.setState({ roots: lib().roots.map((r) => (r.id === root.id ? { ...r, perm: 'granted' } : r)) });
    refreshNeeds();
  }
  const parts = t.path.split('/');
  const name = parts.pop()!;
  let dir: FileSystemDirectoryHandle = root.handle;
  let key = root.id;
  for (const seg of parts) {
    key += '/' + seg;
    let next = dirCache.get(key);
    if (!next) { next = await dir.getDirectoryHandle(seg); dirCache.set(key, next); }
    dir = next;
  }
  return (await dir.getFileHandle(name)).getFile();
}

export async function initLibrary(): Promise<void> {
  const [roots, playlists] = await Promise.all([safe(idb.get<Root[]>('kv', 'roots')), safe(idb.get<Playlist[]>('kv', 'playlists'))]);
  const out: Root[] = [];
  for (const r of roots ?? []) out.push({ ...r, perm: r.handle ? await permOf(r.handle as DirHandle) : 'session' });
  useLibrary.setState({ roots: out, playlists: playlists ?? [] });
  setBlobResolver({
    open: openFile,
    needsAccess: (t) => {
      if (!t?.rootId) return false;
      const r = lib().roots.find((x) => x.id === t.rootId);
      return !!r && r.perm !== 'granted' && !hasSessionFile(t.id);
    },
    canOpen: (t) => { const r = lib().roots.find((x) => x.id === t.rootId); return !!r?.handle && r.perm === 'granted'; },
  });
}

/** After a reload: needs a click (browsers only grant folder access from a user gesture). */
export async function reconnect(): Promise<void> {
  const roots = lib().roots.slice();
  for (const r of roots) {
    if (!r.handle || r.perm === 'granted') continue;
    try { r.perm = (await (r.handle as DirHandle).requestPermission?.({ mode: 'read' })) === 'granted' ? 'granted' : 'denied'; } catch { r.perm = 'denied'; }
  }
  useLibrary.setState({ roots });
  const s = useStore.getState();
  const patch: Record<string, Partial<TrackRecord>> = {};
  for (const t of Object.values(s.tracks)) {
    const r = roots.find((x) => x.id === t.rootId);
    if (r?.perm === 'granted' && t.error === FOLDER_ACCESS) patch[t.id] = { status: 'queued', error: undefined };
  }
  s.patchTracks(patch);
  refreshNeeds();
  void runAnalysis();
  void resumeMeta();
}

async function ensureRoot(sc: Scan, mode: ReadMode): Promise<Root> {
  const roots = lib().roots;
  let found: Root | undefined;
  if (sc.handle) {
    for (const r of roots) { try { if (r.handle && (await r.handle.isSameEntry(sc.handle))) { found = r; break; } } catch { /* ignore */ } }
  } else found = roots.find((r) => !r.handle && r.name === sc.rootName);
  if (found) {
    const upd: Root = { ...found, mode, handle: sc.handle ?? found.handle, perm: sc.handle ? 'granted' : found.perm };
    useLibrary.setState({ roots: roots.map((r) => (r.id === found!.id ? upd : r)) });
    persistRoots();
    return upd;
  }
  const root: Root = { id: 'r' + hashString(sc.rootName + Date.now() + Math.random()).slice(0, 10), name: sc.rootName, handle: sc.handle, perm: sc.handle ? 'granted' : 'session', mode, addedAt: Date.now() };
  useLibrary.setState({ roots: [...roots, root] });
  persistRoots();
  return root;
}

// ───────────────────────── import ─────────────────────────
export const trackIdFor = (name: string, size: number, modified: number) => hashString(`${name}|${size}|${modified}`);

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k]); }
  }));
  return out;
}

export async function confirmImport(mode: ReadMode = lib().job.mode): Promise<void> {
  const sc = scan;
  if (!sc || lib().job.phase === 'importing') return;
  cancelFlag = false;
  setJob({ phase: 'importing', mode, indexed: 0, added: 0, dupes: 0, relinked: 0, metaDone: 0, metaTotal: 0, message: '' });
  try {
    const root = await ensureRoot(sc, mode);
    const failed: Failure[] = [...sc.unreadable];
    const seen = new Set<string>();
    // Reading a file's size / modified time can be a blocking disk lookup (files from a plain folder input), so the batch
    // size follows a time budget: each slice of work stays short and the page, and playback control, stay responsive.
    let chunk = 40;
    let added = 0, dupes = 0, relinked = 0, indexed = 0;
    const stamp = Date.now();
    for (let off = 0, nextOff = 0; off < sc.files.length; off = nextOff) {
      if (cancelFlag) return;
      const sliceStart = performance.now();
      const part = sc.files.slice(off, off + chunk);
      nextOff = off + part.length;
      const got = await pool(part, 16, async (sf) => {
        try { return { sf, file: sf.file ?? (await sf.handle!.getFile()) }; }
        catch (e) { failed.push({ path: [...sf.dirs, sf.name].join('/'), reason: `could not be opened (${(e as Error).name || 'error'})` }); return null; }
      });
      const recs: TrackRecord[] = [];
      const patches: Record<string, Partial<TrackRecord>> = {};
      const existing = useStore.getState().tracks;
      for (let i = 0; i < got.length; i++) {
        const g = got[i];
        if (!g) continue;
        const { sf, file } = g;
        const id = trackIdFor(file.name, file.size, file.lastModified);
        const path = [...sf.dirs, sf.name].join('/');
        const org = classifyPath(sc.rootName, sf.dirs, mode);
        if (!file.size) { failed.push({ path, reason: 'the file is empty' }); continue; }
        const ex = existing[id];
        if (seen.has(id)) { dupes++; continue; }
        seen.add(id);
        if (ex) {
          const unavailable = !(hasSessionFile(id) || ex.persisted || (ex.rootId && lib().roots.find((r) => r.id === ex.rootId)?.perm === 'granted'));
          if (!sf.handle || !root.handle) bindSessionFile(id, file);
          if (unavailable || !ex.rootId) {
            patches[id] = { rootId: root.id, path, collection: ex.collection || org.collection, category: ex.category ?? org.category, folder: ex.folder ?? org.folder, ...(ex.error === FOLDER_ACCESS ? { status: 'queued' as const, error: undefined } : {}) };
            if (unavailable) relinked++; else dupes++;
          } else dupes++;
          continue;
        }
        if (!sf.handle || !root.handle) bindSessionFile(id, file);
        const fn = titleFromFileName(file.name);
        recs.push({
          id, fileName: file.name, title: fn.title, artist: fn.artist, album: '', genre: '', duration: 0, mime: file.type, size: file.size,
          addedAt: stamp + off + i, status: 'queued', persisted: !!(sf.handle && root.handle), rootId: root.id, path, collection: org.collection,
          category: org.category, folder: org.folder, fileModified: file.lastModified, needsMeta: true,
        });
      }
      indexed += part.length;
      added += recs.length;
      const st = useStore.getState();
      st.addTracks(recs);
      st.patchTracks(patches);
      setJob({ indexed, added, dupes, relinked, failed: failed.slice(0, 200), metaTotal: lib().job.metaTotal + recs.length });
      for (const r of recs) metaQueue.push(r.id);
      void pumpMeta();
      void runAnalysis();
      chunk = nextChunkSize(chunk, performance.now() - sliceStart);
      await yieldUi();
    }
    refreshNeeds();
    const parts = [`${added} added`];
    if (dupes) parts.push(`${dupes} already in your library`);
    if (relinked) parts.push(`${relinked} reconnected`);
    if (failed.length) parts.push(`${failed.length} problem${failed.length > 1 ? 's' : ''}`);
    setJob({ phase: 'done', message: parts.join(' · ') });
  } catch (e) {
    setJob({ phase: 'error', message: `Import stopped: ${(e as Error).message}` });
  }
}

// ───────────────────────── background tag / duration extraction ─────────────────────────
const metaQueue: string[] = [];
let pumping = false;

async function fileFor(t: TrackRecord): Promise<File | null> {
  const f = (await import('../store/useStore')).getBlob;
  const b = await f(t.id);
  return b instanceof File ? b : b ? new File([b], t.fileName, { type: t.mime }) : null;
}

async function pumpMeta(): Promise<void> {
  if (pumping) return;
  pumping = true;
  const buffer: Record<string, Partial<TrackRecord>> = {};
  let flushTimer: number | null = null;
  // progress counts a song only once its tags are actually in the library
  const flush = () => { flushTimer = null; const p = { ...buffer }; const n = Object.keys(p).length; for (const k of Object.keys(buffer)) delete buffer[k]; useStore.getState().patchTracks(p); if (n) bump(n); };
  try {
    const worker = async () => {
      for (;;) {
        const id = metaQueue.shift();
        if (!id) return;
        const t = useStore.getState().tracks[id];
        if (!t || !t.needsMeta) { bump(); continue; }
        while (engine.mixingNow()) await sleep(400); // playback first (tag reading itself runs in a worker)
        try {
          const f = await fileFor(t);
          if (!f) { bump(); continue; } // waits for folder access; resumeMeta() retries
          const [m, dur] = await Promise.all([readTags(id, f), probeDuration(f)]);
          const patch: Partial<TrackRecord> = { needsMeta: false };
          if (!m.error) {
            if (m.title) patch.title = m.title;
            if (m.artist) patch.artist = m.artist;
            if (m.album) patch.album = m.album;
            if (m.genre) patch.genre = m.genre;
            if (m.thumb) patch.thumb = m.thumb;
          }
          if (dur > 0) patch.duration = dur;
          buffer[id] = patch;
        } catch { buffer[id] = { needsMeta: false }; }
        if (!flushTimer) flushTimer = window.setTimeout(flush, 300);
        await sleep(8);
      }
    };
    await Promise.all([worker(), worker()]);
    if (flushTimer) clearTimeout(flushTimer);
    flush();
  } finally { pumping = false; if (metaQueue.length) void pumpMeta(); }
}
function bump(n = 1) { setJob({ metaDone: lib().job.metaDone + n }); }

/** Re-queue anything that still lacks tags / duration (after a reload or an interrupted import). */
export async function resumeMeta(): Promise<void> {
  const todo = Object.values(useStore.getState().tracks).filter((t) => t.needsMeta && !metaQueue.includes(t.id));
  if (!todo.length) return;
  setJob({ metaTotal: lib().job.metaTotal + todo.length });
  for (const t of todo) metaQueue.push(t.id);
  void pumpMeta();
}

/** The player shows a large image; list thumbnails are small. Fetch the big one only for what is playing. */
export async function upgradeArtwork(id: string): Promise<void> {
  const t = useStore.getState().tracks[id];
  if (!t || t.artwork || !t.rootId) return;
  try {
    const f = await fileFor(t);
    if (!f) return;
    const m = await readMetadata(f);
    if (!m.picture) return;
    const art = await resizeArtwork(m.picture);
    if (art) useStore.getState().patchTracks({ [id]: { artwork: art } });
  } catch { /* cosmetic only */ }
}

export const ANALYSIS_VERSION_CURRENT = ANALYSIS_VERSION;
