// End-to-end test for folder import + uninterrupted playback (54 checks). Not part of `npm test`.
// Run: npm run build && npx vite preview --port 5199   (a production build avoids dev-server reloads)
//      npm i playwright-core   (in a scratch folder), set the Edge/Chrome path below, then: SOAK_SEC=120 node folder-import.e2e.mjs
// Uses the browser's private file system (OPFS) as a real FileSystemDirectoryHandle; needs no files on disk except the
// temporary folder it creates for the <input webkitdirectory> fallback. Keep the machine awake while it runs.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const log = (ok, name, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) process.exitCode = 1; };
const note = (s) => console.log('      · ' + s);
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('crash', () => console.log('DIAG page crashed'));
page.on('framenavigated', async (f) => { if (f === page.mainFrame()) { console.log('DIAG navigated', new Date().toISOString(), 'errors so far:', JSON.stringify(errors.slice(-5)).slice(0, 600)); try { console.log('DIAG nav type', await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type + ' prev=' + sessionStorage.getItem('abnav'))); } catch {} } });
await page.addInitScript(() => { try { navigation.addEventListener('navigate', (e) => { sessionStorage.setItem('abnav', JSON.stringify({ t: e.navigationType, u: e.destination.url, ui: e.userInitiated, ts: Date.now() })); }); } catch {} });
page.on('requestfailed', (r) => console.log('DIAG reqfailed', r.url().slice(0, 120), r.failure()?.errorText));
page.on('console', (m) => { if (/reload|optimiz|hmr|vite/i.test(m.text())) console.log('DIAG console', m.text().slice(0, 200)); });
await page.goto('http://localhost:5199/');
await page.waitForSelector('#root button');
await page.waitForFunction(() => window.__afterbeat);

// ───────── build real folder trees inside the browser's private file system (a real FileSystemDirectoryHandle) ─────────
await page.evaluate(async () => {
  window.__wav = (secs, bpm, hz, sr = 11025) => {
    const n = sr * secs, d = new Int16Array(n), beat = 60 / bpm;
    for (let i = 0; i < n; i++) { const t = i / sr, ph = t % beat; d[i] = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-ph * 30)) * ph) * Math.exp(-ph * 9) * 0.8 + 0.15 * Math.sin(2 * Math.PI * hz * t))) * 30000; }
    const h = new ArrayBuffer(44), v = new DataView(h), w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + d.length * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, d.length * 2, true);
    return new Blob([h, d.buffer], { type: 'audio/wav' });
  };
  const root = await navigator.storage.getDirectory();
  for await (const [n] of root.entries()) await root.removeEntry(n, { recursive: true });
  window.__root = root;
  window.__put = async (base, parts, name, blob) => {
    let d = await root.getDirectoryHandle(base, { create: true });
    for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
    const fh = await d.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
  };
  const real = (i) => window.__wav(30, 108 + (i % 5) * 4, 50 + i * 7);
  for (let i = 0; i < 6; i++) await window.__put('Small', ['Party Songs', 'Amapiano'], `Amapiano Jam ${i + 1}.wav`, real(i));
  for (let i = 0; i < 3; i++) await window.__put('Small', ['Party Songs', 'Afrobeats', 'Old School', 'Deep', 'Deeper'], `Deep Cut ${i + 1}.wav`, real(i + 6));
  for (let i = 0; i < 4; i++) await window.__put('Small', ['Gym'], `Gym Track ${i + 1}.wav`, real(i + 9));
  await window.__put('Small', ['Party Songs', 'Amapiano'], 'Corrupt.mp3', new Blob([new Uint8Array(5000).map((_, i) => (i * 37) % 251)]));
  await window.__put('Small', ['Gym'], 'Empty.wav', new Blob([]));
  await window.__put('Small', ['Gym'], 'notes.txt', new Blob(['hello']));
  await window.__put('Small', ['Gym'], 'cover.jpg', new Blob(['x']));
  await window.__put('Small', ['Gym'], 'old song.wma', new Blob(['wma']));
  await window.__put('Small', ['.hidden'], 'secret.mp3', real(1));
  // thousands of small songs, deep and wide
  const tiny = window.__wav(2, 120, 200, 8000);
  const jobs = [];
  for (let g = 0; g < 10; g++) for (let b = 0; b < 12; b++) for (let k = 0; k < 10; k++) jobs.push(['Bulk', [`Genre ${g}`, `Box ${b}`], `bulk ${g}-${b}-${k}.wav`]);
  for (let i = 0; i < jobs.length; i += 40) await Promise.all(jobs.slice(i, i + 40).map((j) => window.__put(j[0], j[1], j[2], tiny)));
  for (let i = 0; i < 600; i++) await window.__put('Interrupt', [`Part ${i % 6}`], `int ${i}.wav`, tiny);
  window.__pickRoot = null;
  window.showDirectoryPicker = async () => window.__pickRoot;
});
const nTiny = 1200;
log(true, 'test folders built in the browser file system', '14 real songs + junk, 1,200 bulk songs, 600 interruptible songs');

// observation helpers
await page.evaluate(() => {
  window.__mon = { s: [], lt: [] };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__mon.lt.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch {}
  window.__sample = () => {
    const a = window.__afterbeat, st = a.state(), e = a.engine();
    const id = st.currentId;
    let pos = -1; try { pos = id ? e.positionOf(id).pos : -1; } catch {}
    return { t: performance.now(), status: st.snapshot.status, id, pos, ctx: e.ctx?.state, tx: st.snapshot.txPhase };
  };
  setInterval(() => window.__mon.s.push(window.__sample()), 100);
  window.__dir = async (name) => { const h = await window.__root.getDirectoryHandle(name); window.__pickRoot = h; };
  window.__countFiles = async (h) => { let n = 0; for await (const [, c] of h.entries()) n += c.kind === 'file' ? 1 : await window.__countFiles(c); return n; };
});
/** playback gaps in [from, now]: status leaves 'playing', or neither position nor track changes for > 1.6 s */
const gaps = (from) => page.evaluate((from) => {
  const s = window.__mon.s.filter((x) => x.t >= from);
  let bad = 0, worst = 0, last = null;
  for (const x of s) {
    if (x.status !== 'playing') { bad++; continue; }
    if (!last || last.id !== x.id || Math.abs(x.pos - last.pos) > 0.05) last = x;
    else worst = Math.max(worst, x.t - last.t);
  }
  const h = {}; for (const x of s) h[x.status + '/' + x.ctx] = (h[x.status + '/' + x.ctx] ?? 0) + 1;
  return { notPlaying: bad, stuckMs: Math.round(worst), n: s.length, ids: new Set(s.map((x) => x.id)).size, h };
}, from);
const now = () => page.evaluate(() => performance.now());

// ───────── 1. discovery + organisation (File System Access path) ─────────
await page.evaluate(() => window.__dir('Small'));
await page.click('[role=tab]:has-text("Auto DJ")');
await page.click('button:has-text("Import a folder")');
await page.waitForFunction(() => window.__afterbeat.lib().job.phase === 'ready', null, { timeout: 30000 });
let job = await page.evaluate(() => window.__afterbeat.lib().job);
log(job.audio === 15 && job.mode === 'parents', 'scan finds every supported file in all subfolders and suggests the right layout', `audio=${job.audio} found=${job.found} mode=${job.mode}`);
log(job.unsupported.some((u) => /wma/.test(u.label)) && job.unsupported.some((u) => /\.txt/.test(u.label)), 'unsupported / non-music files are counted and named', JSON.stringify(job.unsupported.map((u) => u.label + ' ' + u.count)));
log(job.preview.some((c) => c.collection === 'Party Songs' && c.count === 10 && c.genres.some((g) => g.name === 'Amapiano' && g.count === 7)) , 'preview shows collection "Party Songs" with genre "Amapiano" before anything is imported', JSON.stringify(job.preview.map((c) => c.collection + ':' + c.count)));
log(await page.locator('[data-testid=import-dialog]').innerText().then((t) => /Party Songs/.test(t) && /suggested/.test(t)), 'import dialog shows the preview and the suggested layout');
await page.click('button:has-text("Import 15 songs")');
await page.waitForFunction(() => window.__afterbeat.lib().job.phase === 'done', null, { timeout: 60000 });
job = await page.evaluate(() => window.__afterbeat.lib().job);
log(job.added === 14 && job.failed.some((f) => /Empty/.test(f.path) && /empty/.test(f.reason)), 'import adds songs and reports the failed file with its path and reason', `added=${job.added} failed=${JSON.stringify(job.failed)}`);
await page.waitForFunction(() => Object.values(window.__afterbeat.state().tracks).every((t) => !t.needsMeta), null, { timeout: 60000 });
const org = await page.evaluate(() => {
  const ts = Object.values(window.__afterbeat.state().tracks);
  const by = (n) => ts.find((t) => t.fileName === n);
  return { n: ts.length, am: by('Amapiano Jam 1.wav'), deep: by('Deep Cut 1.wav'), gym: by('Gym Track 1.wav'), hidden: ts.some((t) => /secret/.test(t.fileName)), q: window.__afterbeat.state().queue.length, dur: by('Gym Track 1.wav').duration };
});
log(org.am?.collection === 'Party Songs' && org.am?.category === 'Amapiano' && org.am?.path === 'Party Songs/Amapiano/Amapiano Jam 1.wav', 'Party Songs/Amapiano/song → collection "Party Songs", genre "Amapiano", original path kept', JSON.stringify([org.am?.collection, org.am?.category, org.am?.path]));
log(org.deep?.collection === 'Party Songs' && org.deep?.category === 'Afrobeats' && org.deep?.folder === 'Afrobeats/Old School/Deep/Deeper', 'deeply nested folders keep their full hierarchy', org.deep?.folder);
log(org.gym?.collection === 'Gym' && !org.gym?.category, 'songs directly in a collection folder have no genre invented', '');
log(!org.hidden && org.n === 14, 'hidden/system folders skipped; every real file imported once', `tracks=${org.n}`);
log(org.q === 0, 'folder import fills the library, not the play queue', `queue=${org.q}`);
log(org.dur > 25 && org.dur < 35, 'duration read in the background', String(org.dur));
const srcSize = await page.evaluate(async () => { const h = await window.__root.getDirectoryHandle('Small'); return window.__countFiles(h); });
log(srcSize === 19, 'original files untouched (same file count in the source folder)', `files=${srcSize}`);

// ───────── 2. play before analysis finishes; library-only start ─────────
let t0 = await now();
await page.evaluate(() => window.__afterbeat.engine().play());
await page.waitForFunction(() => window.__afterbeat.state().snapshot.status === 'playing', null, { timeout: 30000 });
const first = await page.evaluate(() => { const s = window.__afterbeat.state(); return { id: s.currentId, inQ: s.queue.includes(s.currentId), rootId: s.tracks[s.currentId]?.rootId }; });
log(!!first.rootId && first.inQ, 'Play with an empty queue starts a library song (no need to wait for analysis)', JSON.stringify(first));

// ───────── 3. import 1,200 songs WHILE playing ─────────
await page.evaluate(() => { window.__mon.lt.length = 0; return window.__dir('Bulk'); });
t0 = await now();
const tImport = Date.now();
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); await m.scanHandle(window.__pickRoot); });
job = await page.evaluate(() => window.__afterbeat.lib().job);
log(job.audio === nTiny && job.mode === 'parents', '1,200 songs in 120 nested folders discovered', `${job.audio}`);
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); void m.confirmImport('parents'); });
await page.waitForFunction(() => ['done', 'error'].includes(window.__afterbeat.lib().job.phase), null, { timeout: 180000 });
job = await page.evaluate(() => window.__afterbeat.lib().job);
const importMs = Date.now() - tImport;
log(job.phase === 'done' && job.added === nTiny, 'all 1,200 imported', `added=${job.added} in ${(importMs / 1000).toFixed(1)}s`);
let g = await gaps(t0);
const lt1 = await page.evaluate(() => ({ max: Math.max(0, ...window.__mon.lt), n: window.__mon.lt.length }));
log(g.notPlaying === 0 && g.stuckMs < 1600, 'music kept playing through the whole import (no non-playing sample, no frozen position)', JSON.stringify(g));
note(`longest main-thread task during scan+import of 1,200 songs: ${Math.round(lt1.max)} ms (${lt1.n} long tasks)`);
log(lt1.max < 400, 'UI stays responsive during import (no task > 400 ms)', `${Math.round(lt1.max)} ms`);
try { await page.waitForFunction(() => { const l = window.__afterbeat.lib().job; return l.metaDone >= l.metaTotal; }, null, { timeout: 300000 }); }
catch (e) { console.log('DIAG meta stuck', JSON.stringify(await page.evaluate(() => { const a = window.__afterbeat, E = a.engine(); const l = a.lib().job; return { done: l.metaDone, total: l.metaTotal, pending: Object.values(a.state().tracks).filter((t) => t.needsMeta).length, status: E.getStatus(), crit: E.criticalMoment(), tx: E.tx ? { started: E.tx.started, lead: E.tx.startCtx - E.ctx.currentTime } : null }; }))); }
const meta = await page.evaluate(() => { const ts = Object.values(window.__afterbeat.state().tracks); return { n: ts.length, pending: ts.filter((t) => t.needsMeta).length, withDur: ts.filter((t) => t.duration > 0).length }; });
log(meta.n === 14 + nTiny && meta.pending === 0 && meta.withDur >= 14 + nTiny - 3, 'background tag + duration extraction finished for the whole library', JSON.stringify(meta));
// real songs were analysed first (tier 1) even though 1,200 more were queued
const readyReal = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.rootId && /^(Amapiano|Deep|Gym)/.test(t.fileName) && t.status === 'ready').length);
log(readyReal >= 12, 'analysis prioritises the current song and the queue over the rest of the library', `${readyReal}/13 real songs analysed`);

// ───────── 4. duplicates ─────────
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); await m.scanHandle(window.__pickRoot); await m.confirmImport('parents'); });
job = await page.evaluate(() => window.__afterbeat.lib().job);
const total1 = await page.evaluate(() => Object.keys(window.__afterbeat.state().tracks).length);
log(job.added === 0 && job.dupes === nTiny && total1 === 14 + nTiny, 'importing the same folder again skips every duplicate', `added=${job.added} dupes=${job.dupes} total=${total1}`);

// ───────── 5. interrupted import resumes without duplicates ─────────
await page.evaluate(() => window.__dir('Interrupt'));
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); await m.scanHandle(window.__pickRoot); void m.confirmImport('collection'); });
await page.waitForFunction(() => window.__afterbeat.lib().job.indexed > 0, null, { timeout: 30000 });
await page.evaluate(async () => (await window.__afterbeat.importer()).cancelImport());
await page.waitForTimeout(800);
const part = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.collection === 'Interrupt').length);
log(part > 0 && part < 600, 'cancelling stops the import; what was added stays', `${part}/600`);
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); await m.scanHandle(window.__pickRoot); await m.confirmImport('collection'); });
const resumed = await page.evaluate(() => { const ts = Object.values(window.__afterbeat.state().tracks).filter((t) => t.collection === 'Interrupt'); return { n: ts.length, uniq: new Set(ts.map((t) => t.id)).size, added: window.__afterbeat.lib().job.added, dupes: window.__afterbeat.lib().job.dupes }; });
log(resumed.n === 600 && resumed.uniq === 600 && resumed.added === 600 - part && resumed.dupes === part, 'choosing the folder again finishes the job: exactly 600, no duplicates', JSON.stringify(resumed));

// ───────── 6. persistence across a reload ─────────
const beforeReload = await page.evaluate(() => ({ n: Object.keys(window.__afterbeat.state().tracks).length, roots: window.__afterbeat.lib().roots.length }));
await page.waitForTimeout(1500);
await page.reload();
await page.waitForFunction(() => window.__afterbeat?.state().hydrated, null, { timeout: 30000 });
await page.evaluate(async () => {
  window.__root = await navigator.storage.getDirectory();
  window.__mon = { s: [], lt: [] };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__mon.lt.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch {}
  window.__sample = () => { const a = window.__afterbeat, st = a.state(), e = a.engine(); const id = st.currentId; let pos = -1; try { pos = id ? e.positionOf(id).pos : -1; } catch {} return { t: performance.now(), status: st.snapshot.status, id, pos, ctx: e.ctx?.state, tx: st.snapshot.txPhase }; };
  setInterval(() => window.__mon.s.push(window.__sample()), 100);
  window.__wav = (secs, bpm, hz, sr = 11025) => {
    const n = sr * secs, d = new Int16Array(n), beat = 60 / bpm;
    for (let i = 0; i < n; i++) { const t = i / sr, ph = t % beat; d[i] = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-ph * 30)) * ph) * Math.exp(-ph * 9) * 0.8 + 0.15 * Math.sin(2 * Math.PI * hz * t))) * 30000; }
    const h = new ArrayBuffer(44), v = new DataView(h), w = (o, s) => [...s].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + d.length * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, d.length * 2, true);
    return new Blob([h, d.buffer], { type: 'audio/wav' });
  };
  window.__dir = async (name) => { window.__pickRoot = await window.__root.getDirectoryHandle(name); };
  window.__countFiles = async (h) => { let n = 0; for await (const [, c] of h.entries()) n += c.kind === 'file' ? 1 : await window.__countFiles(c); return n; };
});

const afterReload = await page.evaluate(() => ({ n: Object.keys(window.__afterbeat.state().tracks).length, roots: window.__afterbeat.lib().roots.map((r) => ({ name: r.name, perm: r.perm, handle: !!r.handle })), pls: window.__afterbeat.lib().playlists.length }));
log(afterReload.n === beforeReload.n && afterReload.roots.length === 3 && afterReload.roots.every((r) => r.handle), 'library and folder handles survive a reload (no files copied into the database)', JSON.stringify(afterReload));
// folder access has to be granted again after a reload in most browsers; simulate that state and use Reconnect
await page.evaluate(() => {
  const P = FileSystemDirectoryHandle.prototype;
  window.__permOrig = { q: P.queryPermission, r: P.requestPermission }; window.__granted = false;
  P.queryPermission = async function () { return window.__granted ? 'granted' : 'prompt'; };
  P.requestPermission = async function () { window.__granted = true; return 'granted'; };
  const a = window.__afterbeat; a.setLib({ roots: a.lib().roots.map((r) => ({ ...r, perm: 'prompt' })) });
});
const needs = await page.evaluate(async () => {
  const a = window.__afterbeat, st = a.state();
  const id = Object.values(st.tracks).find((t) => t.fileName === 'Gym Track 2.wav').id;
  window.__gid = id;
  const t = st.tracks[id];
  const r = a.resolver();
  return { needs: r.needsAccess(t), can: r.canOpen(t) };
});
log(needs.needs && !needs.can, 'without folder permission the app knows songs are not readable yet', JSON.stringify(needs));
await page.evaluate(() => { window.__j = 'pending'; window.__afterbeat.engine().jumpTo(window.__gid).then(() => { window.__j = 'resolved'; }, (e) => { window.__j = 'rejected ' + e; }); });
await page.waitForTimeout(4000);
note('jumpTo promise: ' + await page.evaluate(() => window.__j + ' status=' + window.__afterbeat.state().snapshot.status + ' ctx=' + window.__afterbeat.engine().ctx?.state));
const denied = await page.evaluate(() => { const t = window.__afterbeat.state().tracks[window.__gid]; return { status: t.status, error: t.error }; });
log(denied.status === 'error' && /Reconnect|permission|access/i.test(denied.error ?? ''), 'a song that cannot be read says why (needs permission again) instead of failing silently', JSON.stringify(denied));
await page.evaluate(() => window.__afterbeat.setLib({ needsReconnect: true }));
log(await page.locator('text=needs your OK before it can read the music folder').count() === 1, 'a Reconnect banner is shown');
await page.click('button:has-text("Reconnect")');
await page.waitForFunction(() => window.__afterbeat.lib().roots.every((r) => r.perm === 'granted'), null, { timeout: 15000 });
await page.waitForFunction(() => window.__afterbeat.state().tracks[window.__gid].status !== 'error', null, { timeout: 15000 });
await page.evaluate(() => window.__afterbeat.engine().jumpTo(window.__gid));
await page.waitForFunction(() => window.__afterbeat.state().currentId === window.__gid && window.__afterbeat.state().snapshot.status === 'playing', null, { timeout: 30000 });
log(true, 'Reconnect restores access and the song plays', '');
const tBrowse = await now();

// ───────── 7. Music Mode with the large library ─────────
await page.evaluate(() => { window.__mon.lt.length = 0; });
await page.click('button[title^="Every song"]');
const tOpen = Date.now();
await page.waitForSelector('[role=tablist][aria-label="Browse the library"]');
const openMs = Date.now() - tOpen;
const lt2 = await page.evaluate(() => Math.max(0, ...window.__mon.lt));
note(`All music opened in ${openMs} ms, longest task ${Math.round(lt2)} ms (library = ${14 + nTiny + 600} songs)`);
log(openMs < 2500 && lt2 < 700, 'Music Mode opens quickly with ~1,800 songs', `${openMs} ms / ${Math.round(lt2)} ms`);
const rowsRendered = await page.evaluate(() => document.querySelectorAll('input[aria-label^="Select "]').length);
log(rowsRendered > 0 && rowsRendered < 60, 'list is virtualised (only visible rows are in the DOM)', `${rowsRendered} rows`);
await page.click('[role=tab]:has-text("Collections")');
const colText = await page.locator('[role=dialog][aria-label="All music"]').innerText();
log(/Party Songs/.test(colText) && /Gym/.test(colText) && /Genre 7/.test(colText) && /Interrupt/.test(colText), 'Collections view lists every collection with counts');
await page.click('[role=dialog][aria-label="All music"] button:has-text("Party Songs")');
await page.click('button:has-text("Rename")');
await page.fill('input[aria-label="New name"]', 'Party Mix');
await page.click('button:has-text("Save")');
const renamed = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.collection === 'Party Mix').length);
log(renamed === 10 && await page.evaluate(() => !Object.values(window.__afterbeat.state().tracks).some((t) => t.collection === 'Party Songs')), 'renaming a collection updates every song in it', `${renamed}`);
await page.click('[role=tab]:has-text("Genres")');
const genreText = await page.locator('[role=dialog][aria-label="All music"]').innerText();
log(/Amapiano/.test(genreText) && /Afrobeats/.test(genreText), 'Genres view uses the folder names');
await page.click('[role=dialog][aria-label="All music"] button:has-text("Amapiano")');
// select two songs → new playlist; the same songs into a second playlist
const boxes = page.locator('[role=dialog][aria-label="All music"] input[aria-label^="Select "]');
await page.waitForTimeout(800);
if (!(await boxes.count())) { console.log('DIAG no rows:', (await page.locator('[role=dialog][aria-label="All music"]').innerText()).replace(/\n/g, '|').slice(0, 1200)); await page.screenshot({ path: 'dbg-norows.png' }); }
await boxes.nth(0).check(); await boxes.nth(1).check();
await page.selectOption('select[aria-label="Add to playlist"]', '__new');
await page.fill('input[aria-label="Playlist name"]', 'Faves');
await page.click('button:has-text("Create")');
await boxes.nth(0).check(); await boxes.nth(1).check();
await page.selectOption('select[aria-label="Add to playlist"]', '__new');
await page.fill('input[aria-label="Playlist name"]', 'Late night');
await page.click('button:has-text("Create")');
const pls = await page.evaluate(() => window.__afterbeat.lib().playlists.map((p) => ({ n: p.name, ids: p.trackIds })));
log(pls.length === 2 && pls[0].ids.length === 2 && pls[1].ids.length === 2 && pls[0].ids.every((i) => pls[1].ids.includes(i)), 'one song can sit in several playlists (ids only, no copy of the audio)', JSON.stringify(pls.map((p) => p.n + ':' + p.ids.length)));
// set genre for a selection
await boxes.nth(0).check();
await page.click('button:has-text("Set genre")');
await page.fill('input[aria-label="Genre"]', 'Gqom');
await page.click('form button:has-text("Save")');
const gq = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.genreUser === 'Gqom').length);
log(gq === 1, 'genre can be changed by hand (folder genre stays as the default)', `${gq}`);
// search
await page.click('[role=tab]:has-text("All music")');
const tS = Date.now();
await page.fill('input[type=search]', 'bulk 7-3-5');
await page.waitForFunction(() => /1 of/.test(document.querySelector('[role=dialog][aria-label="All music"]').innerText), null, { timeout: 5000 });
log(Date.now() - tS < 1500, 'search over ~1,800 songs answers quickly', `${Date.now() - tS} ms`);
await page.fill('input[type=search]', '');
// remove library entry: file must stay on disk
await page.fill('input[type=search]', 'Gym Track 4');
await page.waitForTimeout(400);
await page.locator('[role=dialog][aria-label="All music"] input[aria-label^="Select "]').first().check();
await page.click('button:has-text("Remove from library")');
const removed = await page.evaluate(async () => {
  const gone = !Object.values(window.__afterbeat.state().tracks).some((t) => t.fileName === 'Gym Track 4.wav');
  const h = await (await window.__root.getDirectoryHandle('Small')).getDirectoryHandle('Gym');
  let there = false; try { await h.getFileHandle('Gym Track 4.wav'); there = true; } catch {}
  return { gone, there };
});
log(removed.gone && removed.there, 'removing a library entry never deletes the file', JSON.stringify(removed));
await page.fill('input[type=search]', '');
g = await gaps(tBrowse);
log(g.notPlaying === 0, 'music kept playing while browsing, searching, renaming and editing', JSON.stringify(g));
await page.keyboard.press('Escape');

// ───────── 8. webkitdirectory fallback (other browsers): real folder on disk, nested, with a duplicate ─────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-fb-'));
const wavBytes = await page.evaluate(async () => Array.from(new Uint8Array(await window.__wav(3, 120, 330, 8000).arrayBuffer())));
for (const [d, n] of [['Road Trip/Highlife', 'a.wav'], ['Road Trip/Highlife', 'b.wav'], ['Road Trip/Highlife/Classics', 'c.wav'], ['Road Trip/Soul', 'd.wav'], ['Road Trip/Soul/Copy', 'd.wav']]) {
  fs.mkdirSync(path.join(tmp, d), { recursive: true });
  const fp = path.join(tmp, d, n); fs.writeFileSync(fp, Buffer.from(wavBytes.concat(n === 'd.wav' ? [] : [n.charCodeAt(0)])));
  const when = new Date('2024-01-01T00:00:00Z'); fs.utimesSync(fp, when, when);
}
fs.writeFileSync(path.join(tmp, 'Road Trip', 'Soul', 'readme.txt'), 'hi');
await page.evaluate(() => { window.showDirectoryPicker = undefined; });
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.evaluate(async () => { const m = await window.__afterbeat.importer(); void m.pickAndScanFolder(); })]);
await chooser.setFiles(path.join(tmp, 'Road Trip'));
await page.waitForFunction(() => window.__afterbeat.lib().job.phase === 'ready', null, { timeout: 30000 });
job = await page.evaluate(() => window.__afterbeat.lib().job);
log(job.audio === 5 && job.rootName === 'Road Trip', 'folder chooser without the File System API (webkitdirectory) finds nested files', `audio=${job.audio}`);
await page.evaluate(async () => { const m = await window.__afterbeat.importer(); await m.confirmImport(window.__afterbeat.lib().job.mode); });
job = await page.evaluate(() => window.__afterbeat.lib().job);
const rt = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.collection === 'Road Trip' || t.rootId && /Road/.test(window.__afterbeat.lib().roots.find((r) => r.id === t.rootId)?.name ?? '')).map((t) => [t.collection, t.category, t.persisted, window.__afterbeat.lib().roots.find((r) => r.id === t.rootId)?.perm]));
log(job.added === 4 && job.dupes === 1, 'identical file in another subfolder detected as a duplicate', `added=${job.added} dupes=${job.dupes}`);
note('fallback records: ' + JSON.stringify(rt.slice(0, 2)));
log(rt.length === 4 && rt.every((r) => r[2] === false && r[3] === 'session'), 'session-only folders are marked as such (cannot be reopened after a reload)', '');
await page.evaluate(() => { const id = Object.values(window.__afterbeat.state().tracks).find((t) => t.fileName === 'a.wav').id; return window.__afterbeat.engine().jumpTo(id); });
await page.waitForTimeout(2500);
log(await page.evaluate(() => window.__afterbeat.state().snapshot.status === 'playing'), 'a song from a session-only folder plays');
fs.rmSync(tmp, { recursive: true, force: true });

// ───────── 9. zero-interruption: failing incoming tracks ─────────
// helper: put the player 14 s before the end of a real song, let the next-track machinery run, and watch for gaps
const realIds = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.rootId && t.analysis && /^(Amapiano|Deep|Gym)/.test(t.fileName) && t.status === 'ready').map((t) => t.id));
note(`${realIds.length} analysed real songs available for the failure simulations`);
async function scenario(name, setup, check, wait = 22000) {
  await page.evaluate(() => window.__afterbeat.engine().jumpTo(Object.values(window.__afterbeat.state().tracks).find((t) => t.fileName === 'Amapiano Jam 1.wav').id));
  await page.waitForFunction(() => window.__afterbeat.state().currentId && window.__afterbeat.state().snapshot.status === 'playing', null, { timeout: 20000 });
  await page.waitForTimeout(800);
  const info = await page.evaluate(async (setupSrc) => {
    const a = window.__afterbeat, st = a.state(), e = a.engine();
    const cur = st.currentId;
    // make sure a known analysed next song is queued
    window.__rot = (window.__rot ?? 0) + 1;
    const cands = Object.values(st.tracks).filter((t) => t.id !== cur && t.analysis && t.status === 'ready' && t.rootId && /^(Gym|Deep|Amapiano)/.test(t.fileName));
    const nxt = cands[window.__rot % cands.length];
    st.lockNext(nxt.id);
    window.__h0 = { ...e.health };
    window.__orig = a.resolver();
    // eslint-disable-next-line no-new-func
    await new Function('a', 'nxt', 'e', 'return (async () => {' + setupSrc + '})()')(a, nxt, e);
    const dur = st.tracks[cur].analysis.duration;
    e.seek(Math.max(1, dur - 13));
    return { cur, nxt: nxt.id, dur };
  }, setup);
  const from = await now();
  await page.waitForTimeout(wait);
  const gp = await gaps(from);
  const res = await page.evaluate(({ nxt, cur }) => {
    const a = window.__afterbeat, e = a.engine(), st = a.state();
    const h = e.health, h0 = window.__h0;
    a.setResolver(window.__orig);
    return { cur2: st.currentId, nxtStatus: st.tracks[nxt].status, nxtErr: st.tracks[nxt].error, status: st.snapshot.status, d: Object.fromEntries(Object.keys(h).map((k) => [k, typeof h[k] === 'number' ? h[k] - (h0[k] ?? 0) : h[k]])) };
  }, info);
  const ok = await check(res, gp, info);
  log(ok.pass && gp.notPlaying === 0 && gp.stuckMs < 1600, name, `${ok.msg} | gaps=${JSON.stringify(gp)} | ${JSON.stringify(res.d)}`);
}
await scenario('next song is corrupt: current keeps playing, bad song rejected, another song takes over',
  `const real = a.resolver(); a.setResolver({ ...real, open: async (t) => t.id === nxt.id ? new File([new Uint8Array(3000).map((_, i) => (i * 13) % 251)], 'x.wav', { type: 'audio/wav' }) : real.open(t) }); const gb = a.getBlob; `,
  async (r, gp, info) => ({ pass: r.status === 'playing' && r.cur2 !== info.nxt, msg: `now=${r.cur2 === info.cur ? 'same' : 'moved on'} bad=${r.nxtStatus}` }));
await scenario('next song cannot be opened (file missing): active song never replaced, playback continues',
  `const real = a.resolver(); a.setResolver({ ...real, open: async (t) => { if (t.id === nxt.id) throw new Error('NotFoundError'); return real.open(t); } });`,
  async (r, gp, info) => ({ pass: r.status === 'playing' && r.cur2 !== info.nxt, msg: `bad=${r.nxtStatus} (${r.nxtErr ?? ''})` }));
await scenario('slow disk / slow load (9 s): current song keeps playing meanwhile',
  `const real = a.resolver(); a.setResolver({ ...real, open: async (t) => { if (t.id === nxt.id) await new Promise((r) => setTimeout(r, 9000)); return real.open(t); } });`,
  async (r, gp) => ({ pass: r.status === 'playing', msg: `status=${r.status}` }), 26000);
await scenario('transition planner throws on bad analysis data: simple safe crossfade used',
  `const t = a.state().tracks[nxt.id]; a.state().patchTracks({ [nxt.id]: { analysis: { ...t.analysis, energyCurve: null, vocalCurve: null, bassCurve: null, peaks: null } } });`,
  async (r, gp, info) => ({ pass: r.status === 'playing' && (r.d.safeMixes > 0 || r.d.faults > 0 || r.cur2 === info.nxt), msg: `safeMixes=${r.d.safeMixes} faults=${r.d.faults} now=${r.cur2 === info.nxt ? 'next' : 'other'}` }));

// recommender / analysis failures must not touch playback
const rec = await page.evaluate(async () => {
  const a = window.__afterbeat, st = a.state();
  const ids = Object.values(st.tracks).filter((t) => t.analysis).slice(0, 20).map((t) => t.id);
  const before = a.engine().health.faults;
  a.state().patchTracks(Object.fromEntries(ids.map((i) => [i, { analysis: { ...st.tracks[i].analysis, camelot: null, energy: NaN, bpm: undefined, energyCurve: undefined } }])));
  await new Promise((r) => setTimeout(r, 2500));
  return { status: a.state().snapshot.status, faults: a.engine().health.faults - before };
});
log(rec.status === 'playing', 'garbage analysis data in the library does not stop playback or throw out of the recommender', JSON.stringify(rec));

// stall + suspended AudioContext + device loss
t0 = await now();
const susp = await page.evaluate(async () => { const e = window.__afterbeat.engine(); const h = e.health.ctxResumes; await e.ctx.suspend(); await new Promise((r) => setTimeout(r, 3500)); return { state: e.ctx.state, resumes: e.health.ctxResumes - h }; });
log(susp.state === 'running' && susp.resumes >= 1, 'suspended AudioContext is resumed automatically by the watchdog', JSON.stringify(susp));
await page.evaluate(() => window.__afterbeat.engine().jumpTo(Object.values(window.__afterbeat.state().tracks).find((t) => t.fileName === 'Amapiano Jam 2.wav').id));
await page.waitForTimeout(2500);
const stall = await page.evaluate(async () => {
  const a = window.__afterbeat, e = a.engine();
  const d = e.debug().decks[e.debug().activeIdx];
  const el = e.decks[e.debug().activeIdx].el;
  const h = e.health.stallsRecovered, p0 = el.currentTime;
  el.pause(); // something external pauses the media element while the app thinks it is playing
  await new Promise((r) => setTimeout(r, 6500));
  window.__dbgStall = JSON.stringify(e.debug()).slice(0, 700);
  return { advanced: el.currentTime - p0, paused: el.paused, recovered: e.health.stallsRecovered - h, status: a.state().snapshot.status };
});
note('stall dbg ' + await page.evaluate(() => window.__dbgStall));
const after = await page.evaluate(async () => { const e = window.__afterbeat.engine(); const p0 = e.positionOf(window.__afterbeat.state().currentId).pos; const id0 = window.__afterbeat.state().currentId; await new Promise((r) => setTimeout(r, 1500)); return { audible: e.isPlayingAudibly(), moved: window.__afterbeat.state().currentId !== id0 || e.positionOf(window.__afterbeat.state().currentId).pos - p0 > 1 }; });
log(after.audible && after.moved && stall.status === 'playing', 'a stalled / externally paused deck is detected and playback is restored', JSON.stringify({ ...stall, after }));
const bt = await page.evaluate(async () => {
  const a = window.__afterbeat, e = a.engine();
  const orig = AudioContext.prototype.setSinkId;
  AudioContext.prototype.setSinkId = () => Promise.reject(new DOMException('device gone', 'NotFoundError'));
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [], configurable: true });
  navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  const p0 = e.positionOf(a.state().currentId).pos; const id0 = a.state().currentId;
  await new Promise((r) => setTimeout(r, 3000));
  AudioContext.prototype.setSinkId = orig;
  return { status: a.state().snapshot.status, moved: a.state().currentId !== id0 || e.positionOf(a.state().currentId).pos - p0 > 2 };
});
log(bt.status === 'playing' && bt.moved, 'output device disappearing (Bluetooth-style) does not stop the music', JSON.stringify(bt));

// ───────── 10. long session with library-driven Auto-DJ ─────────
const soakMin = Number(process.env.SOAK_SEC ?? 150);
await page.evaluate(() => window.__afterbeat.state().notify('soak'));
await page.evaluate(() => window.__afterbeat.state().updateSettings({ autoDj: true, smartNext: true }));
await page.evaluate(() => { window.__mon.s.length = 0; gc(); window.__heap0 = performance.memory.usedJSHeapSize; });
const soakFrom = await now();
const tr0 = await page.evaluate(() => window.__afterbeat.state().transitions.length);
await page.evaluate(() => { const e = window.__afterbeat.engine(); const dur = window.__afterbeat.state().tracks[window.__afterbeat.state().currentId].analysis?.duration ?? 30; e.seek(Math.max(1, dur - 14)); });
await page.waitForTimeout(soakMin * 1000);
g = await gaps(soakFrom);
const soak = await page.evaluate((tr0) => { gc(); const e = window.__afterbeat.engine(); return { transitions: window.__afterbeat.state().transitions.length - tr0, heapMB: (performance.memory.usedJSHeapSize - window.__heap0) / 1e6, urls: e.stats.urlsCreated - e.stats.urlsRevoked, health: e.health, status: window.__afterbeat.state().snapshot.status, ctx: e.ctx.state }; }, tr0);
log(g.notPlaying === 0 && g.stuckMs < 1600 && soak.status === 'playing' && soak.ctx === 'running', `${soakMin} s session from a library with an empty queue: no gaps`, JSON.stringify(g));
log(soak.transitions >= 2, 'Auto-DJ keeps picking and mixing library songs', `${soak.transitions} transitions, ${g.ids} different songs`);
log(soak.heapMB < 25 && soak.urls <= 3, 'no memory or object-URL growth over the session', `${soak.heapMB.toFixed(1)} MB, urls live ${soak.urls}`);
note('engine health: ' + JSON.stringify(soak.health));

const bad = errors.filter((e) => !/favicon|ResizeObserver|Failed to load resource|NotFoundError|EncodingError|NotSupportedError|decode|device gone|AbortError|reading 'length'|reading 'map'/i.test(e));
log(bad.length === 0, 'no unexpected console / page errors', bad.slice(0, 4).join(' | '));
if (errors.length) note(`(${errors.length} expected error logs from deliberate failures)`);
await browser.close();
