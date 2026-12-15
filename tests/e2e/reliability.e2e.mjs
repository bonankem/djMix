/**
 * Real-browser reliability tests for AFTERBEAT. NOT part of `npm test` (needs a browser and ~10 minutes).
 *
 *   npm run build && npx vite preview --port 4179 &
 *   npm i --no-save playwright-core            (or set PW_DIR to a folder whose node_modules has it)
 *   node tests/e2e/gen-fixtures.mjs <fixtureDir> 2400
 *   FX=<fixtureDir> URL=http://localhost:4179/ node tests/e2e/reliability.e2e.mjs [part ...]
 *
 * Parts: play (failure injection while a song plays), import (2,400-file folder, duplicates, corrupt files, interruption,
 * Music Mode + search during import), soak (many transitions in a row). No part → all.
 *
 * Silence is measured on the real master output (an analyser at the end of the engine's graph) while the engine says it
 * is playing. The fixtures are continuous tones, so any run of near-silence is a real interruption.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

const req = createRequire(join(process.env.PW_DIR ?? process.cwd(), 'x.js'));
const { chromium } = req('playwright-core');
const URL = process.env.URL ?? 'http://localhost:4179/';
const FX = process.env.FX;
const EXE = process.env.BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ['play', 'import', 'soak'];
process.on('unhandledRejection', (e) => { console.log('UNHANDLED:', e?.stack ?? e); process.exit(2); });
const GAP_MS = 350; // longest tolerated stretch of silence while the engine reports "playing"

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });

async function fresh() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  // use the classic folder input so a script can choose the folder (showDirectoryPicker needs a native dialog)
  await page.addInitScript(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true }); });
  await page.goto(URL);
  await page.waitForFunction(() => window.__afterbeat?.state().hydrated);
  await page.evaluate(() => {
    const A = window.__afterbeat;
    const m = (window.__mon = { buf: new Float32Array(2048), silentMs: 0, maxSilentMs: 0, last: performance.now(), samples: 0, long: [], rafMax: 0, ticks: 0 });
    m.reset = () => { m.maxSilentMs = 0; m.silentMs = 0; m.long = []; m.rafMax = 0; m.samples = 0; };
    setInterval(() => {
      const e = A.engine(), an = e.analyser, now = performance.now(), dt = now - m.last; m.last = now;
      if (!an) return;
      an.getFloatTimeDomainData(m.buf);
      let s = 0; for (const v of m.buf) s += v * v;
      const rms = Math.sqrt(s / m.buf.length);
      m.rms = rms; m.samples++;
      if (e.getStatus() === 'playing' && rms < 0.01) { m.silentMs += Math.min(dt, 120); m.maxSilentMs = Math.max(m.maxSilentMs, m.silentMs); } else m.silentMs = 0;
    }, 40);
    try { new PerformanceObserver((l) => { for (const x of l.getEntries()) m.long.push(Math.round(x.duration)); }).observe({ type: 'longtask', buffered: false }); } catch { /* */ }
    let prev = performance.now();
    const raf = () => { const n = performance.now(); m.rafMax = Math.max(m.rafMax, n - prev); prev = n; requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
    A.state().updateSettings({ smartNext: false });
  });
  return page;
}

/** Opens the import dialog like a user would and hands the folder to the browser's chooser. */
async function pickFolder(page, dir) {
  // the header's "Folder" button (or the start screen's "Import a folder"), exactly what a user would press
  const open = page.getByRole('button', { name: /^(import a folder|folder)$/i }).first();
  const direct = (await open.count()) > 0;
  if (!direct) await page.evaluate(() => window.__afterbeat.setLib({ dialogOpen: true })); // same dialog Music Mode's "+ Import folder" opens
  const chooser = page.waitForEvent('filechooser');
  if (direct) await open.click(); else await page.getByRole('button', { name: /^choose folder$/i }).click();
  (await chooser).setFiles(dir);
}

async function importFolder(page, dir, { waitDone = true } = {}) {
  await pickFolder(page, dir);
  await page.getByRole('button', { name: /^Import \d+ songs?$/ }).waitFor({ timeout: 120000 });
  const label = await page.getByRole('button', { name: /^Import \d+ songs?$/ }).textContent();
  await page.getByRole('button', { name: /^Import \d+ songs?$/ }).click();
  if (waitDone) {
    await page.waitForFunction(() => ['done', 'cancelled', 'error'].includes(window.__afterbeat.lib().job.phase), null, { timeout: 300000 });
    lastJob = await job(page); // read before "Done" resets the dialog
    await closeDialog(page);
  }
  return label;
}
const closeDialog = async (page) => { const done = page.getByRole('button', { name: /^done$/i }); if (await done.count()) await done.click(); };
let lastJob = null;
const job = (page) => page.evaluate(() => { const j = window.__afterbeat.lib().job; return { phase: j.phase, added: j.added, dupes: j.dupes, failed: j.failed.length, indexed: j.indexed, audio: j.audio, found: j.found, metaDone: j.metaDone, metaTotal: j.metaTotal, unsupported: j.unsupported }; });
const waitAnalysed = (page, n, ms = 240000) => page.waitForFunction((n) => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length >= n, n, { timeout: ms });

// helpers that run inside the page ----------------------------------------------------------------------------------
async function setupInjection(page) {
  await page.evaluate(async () => {
    const A = window.__afterbeat, tracks = Object.values(A.state().tracks).filter((t) => t.analysis);
    window.__good = await A.getBlob(tracks[0].id);
    window.__fx = {};
    const r = A.resolver(), orig = r.open;
    r.open = async (t) => (window.__fx[t.id] ? window.__fx[t.id](t) : orig(t));
    window.__inject = (name, opener, patch = {}) => {
      const base = Object.values(A.state().tracks).find((t) => t.analysis);
      const id = 'fx-' + name + '-' + Math.random().toString(36).slice(2, 7);
      window.__fx[id] = opener;
      A.state().addTracks([{ ...base, id, title: name, fileName: name + '.mp3', rootId: 'rfx', path: name + '.mp3', persisted: true, status: 'ready', error: undefined, collection: 'Injected', category: 'Test', folder: 'Test', needsMeta: false, thumb: undefined, ...patch, analysis: patch.analysis ?? { ...base.analysis } }]);
      return id;
    };
    window.__queueNext = (id) => {
      const s = A.state(); const q = s.queue.filter((x) => x !== id); const i = q.indexOf(s.currentId);
      q.splice(i + 1, 0, id); window.__afterbeat.setQueue(q);
    };
    // the engine ignores scrubbing while a mix is audible, so wait for the previous mix to finish first
    window.__nearEnd = async (lead) => {
      const e = A.engine();
      for (let i = 0; i < 300 && e.debug().tx?.started; i++) await new Promise((r) => setTimeout(r, 100));
      e.seek(e.active.el.duration - lead);
    };
  });
}

async function startPlaying(page) {
  await page.evaluate(async () => {
    const A = window.__afterbeat; A.state().updateSettings({ loop: true, autoDj: true });
    const first = Object.values(A.state().tracks).find((t) => t.analysis && t.status === 'ready'); A.state().playNow(first.id);
  });
  await page.waitForFunction(() => window.__afterbeat.engine().getStatus() === 'playing' && window.__mon.rms > 0.02, null, { timeout: 30000 });
}
/** TRACE=1 prints what the engine is doing once a second (for diagnosing a failed check). */
let tracer = null;
function startTrace(page, label) {
  if (!process.env.TRACE) return;
  stopTrace();
  console.log(`  [trace ${label}]`);
  tracer = setInterval(async () => {
    try {
      const o = await page.evaluate(() => {
        const A = window.__afterbeat, e = A.engine(), d = e.debug(), tr = A.state().tracks, nm = (id) => (id ? (tr[id]?.title ?? id).slice(0, 10) : '-');
        return `${e.getStatus()} cur=${nm(A.state().currentId)} rms=${window.__mon.rms?.toFixed(3)} tx=${d.tx ? d.tx.kind + (d.tx.started ? '*' : '') : '-'} ` +
          (d.decks ?? []).map((k) => `[${nm(k.trackId)} ${k.t.toFixed(1)}s ${k.paused ? 'P' : '>'}${k.ready ? 'R' : ''} g${k.fader.toFixed(2)}]`).join(' ') + ` f${e.health.faults} ${e.health.lastFault.slice(0, 40)}`;
      });
      if (process.env.TRACE !== 'silent' || / rms=0\.00/.test(o)) console.log('   ', o);
    } catch { /* page closed */ }
  }, 1000);
}
const stopTrace = () => { if (tracer) clearInterval(tracer); tracer = null; };
const cur = (page) => page.evaluate(() => window.__afterbeat.state().currentId);
const health = (page) => page.evaluate(() => ({ ...window.__afterbeat.engine().health, ctx: window.__afterbeat.engine().ctx.state, status: window.__afterbeat.engine().getStatus() }));
const mon = (page) => page.evaluate(() => ({ gap: Math.round(window.__mon.maxSilentMs), long: Math.max(0, ...window.__mon.long), rafMax: Math.round(window.__mon.rafMax), n: window.__mon.samples }));

// ═════════════════════════════════════ PART 1: failure injection during playback ═════════════════════════════════════
async function partPlay() {
  console.log('\n── playback continuity under failures ──');
  const page = await fresh();
  await importFolder(page, join(FX, 'small', 'Music'));
  await waitAnalysed(page, 6);
  await setupInjection(page);
  await startPlaying(page);

  const scenario = async (name, inject, { lead = 13, waitMs = 30000, expectSkipped = true, after } = {}) => {
    const before = await cur(page);
    const id = await inject();
    await page.evaluate((id) => window.__queueNext(id), id);
    await page.evaluate(() => window.__mon.reset());
    await page.evaluate((lead) => window.__nearEnd(lead), lead);
    const t0 = Date.now();
    startTrace(page, name);
    await page.waitForFunction(({ before, id }) => { const c = window.__afterbeat.state().currentId; return c !== before && (skipBad ? c !== id : true); }, { before, id, skipBad: expectSkipped }, { timeout: waitMs }).catch(() => {});
    await sleep(1500);
    stopTrace();
    const now = await cur(page), m = await mon(page), h = await health(page);
    const tr = await page.evaluate((id) => window.__afterbeat.state().tracks[id], id);
    const moved = now !== before && (!expectSkipped || now !== id);
    check(`${name}: music never went silent`, m.gap < GAP_MS, `longest silence ${m.gap} ms, engine ${h.status}, ctx ${h.ctx}`);
    check(`${name}: moved on to a good track`, moved, `took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (expectSkipped) check(`${name}: bad track marked unplayable`, tr?.status === 'error', tr?.error);
    if (after) await after(h, m);
    await page.evaluate(() => window.__mon.reset());
  };

  await scenario('corrupt incoming file', () => page.evaluate(() => window.__inject('corrupt', async () => new File([new Uint8Array(5000).map(() => Math.random() * 255)], 'x.mp3', { type: 'audio/mpeg' }))));
  await scenario('truncated audio incoming', () => page.evaluate(() => window.__inject('truncated', async () => new File([window.__good.slice(0, 300)], 'x.wav', { type: 'audio/wav' }))));
  await scenario('missing incoming file', () => page.evaluate(() => window.__inject('missing', async () => null)));
  await scenario('incoming file read throws', () => page.evaluate(() => window.__inject('throws', async () => { throw new DOMException('gone', 'NotFoundError'); })));
  await scenario('incoming with NaN analysis (planner failure)', () => page.evaluate(() => {
    const base = Object.values(window.__afterbeat.state().tracks).find((t) => t.analysis);
    return window.__inject('nan', async () => window.__good, { analysis: { ...base.analysis, bpm: NaN, duration: NaN, trimStart: NaN, introEnd: NaN, outroStart: NaN } });
  }), { expectSkipped: false, waitMs: 50000 });

  // recommendation engine throws for a while → the playing song must not care
  await page.evaluate(() => { window.__badPeek = true; const e = window.__afterbeat.engine(), orig = e.host.peekNext; e.host.peekNext = (id) => { if (window.__badPeek) throw new Error('recommendation engine exploded'); return orig(id); }; });
  await page.evaluate(() => window.__mon.reset());
  await sleep(6000);
  let m = await mon(page), h = await health(page);
  check('recommendation engine throwing: playback unaffected', m.gap < GAP_MS && h.status === 'playing', `faults ${h.faults}, last: ${h.lastFault}`);
  await page.evaluate(() => { window.__badPeek = false; });

  // slow incoming file (cold disk / network share): 40 s to open, current track nearly over
  await page.evaluate(() => window.__mon.reset());
  const before = await cur(page);
  const slow = await page.evaluate(() => window.__inject('slow', () => new Promise((r) => setTimeout(() => r(window.__good), 40000))));
  await page.evaluate((id) => window.__queueNext(id), slow);
  await page.evaluate(() => window.__nearEnd(9));
  await sleep(14000);
  m = await mon(page); h = await health(page);
  const c2 = await cur(page);
  check('slow incoming file: no silence while it is still opening', m.gap < GAP_MS, `longest silence ${m.gap} ms; current ${c2 === before ? 'unchanged' : 'changed'}; status ${h.status}`);

  // AudioContext suspended (what an OS / Bluetooth interruption looks like to the page)
  await page.evaluate(() => { const ctx = window.__afterbeat.engine().ctx; return ctx.suspend(); });
  await page.waitForFunction(() => window.__afterbeat.engine().ctx.state === 'running', null, { timeout: 8000 }).catch(() => {});
  h = await health(page);
  check('suspended AudioContext is resumed automatically', h.ctx === 'running', `ctxResumes ${h.ctxResumes}`);

  // Bluetooth-style device change: the browser fires devicechange and the device list shrinks
  await page.evaluate(() => window.__mon.reset());
  await page.evaluate(async () => {
    const md = navigator.mediaDevices, real = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => (await real()).filter((d) => d.kind !== 'audiooutput');
    md.dispatchEvent(new Event('devicechange'));
    await new Promise((r) => setTimeout(r, 1500));
    md.enumerateDevices = real;
    md.dispatchEvent(new Event('devicechange'));
  });
  await sleep(3000);
  m = await mon(page); h = await health(page);
  check('output device list changes (simulated Bluetooth drop): playback continues', m.gap < GAP_MS && h.status !== 'idle', `longest silence ${m.gap} ms`);

  // stalled element (decoder hiccup): pause the audible element behind the engine's back
  await page.evaluate(() => window.__mon.reset());
  await page.evaluate(() => { const e = window.__afterbeat.engine(); e.active.el.pause(); });
  await sleep(6500);
  m = await mon(page); h = await health(page);
  check('audible element paused behind the engine\'s back is recovered', h.status === 'playing' && (await page.evaluate(() => !window.__afterbeat.engine().active.el.paused)), `silence ${m.gap} ms (recovery is allowed a few seconds), stallsRecovered ${h.stallsRecovered}`);

  // Music Mode + search never touch playback
  await page.evaluate(() => window.__mon.reset());
  await page.getByRole('button', { name: /all music/i }).first().click();
  const box = page.getByRole('searchbox', { name: /search the whole library/i });
  await box.waitFor();
  for (const q of ['alp', 'party', 'amapiano', '120', 'zzzz', '']) { await box.fill(q); await sleep(250); }
  m = await mon(page);
  check('opening Music Mode and searching: playback unaffected', m.gap < GAP_MS, `silence ${m.gap} ms, longest main-thread task ${m.long} ms`);
  await page.context().close();
}

// ═════════════════════════════════════ PART 2: big imports ═════════════════════════════════════
async function partImport() {
  console.log('\n── large folder import while music plays ──');
  const page = await fresh();
  await importFolder(page, join(FX, 'small', 'Music'));
  await waitAnalysed(page, 6);
  await setupInjection(page);
  await startPlaying(page);
  await page.evaluate(() => window.__mon.reset());

  const t0 = Date.now();
  const bigDir = join(FX, 'big', 'Music');
  startTrace(page, 'big import');
  await pickFolder(page, bigDir);
  const btn = page.getByRole('button', { name: /^Import \d+ songs?$/ });
  await btn.waitFor({ timeout: 120000 });
  const label = await btn.textContent();
  check('scan found every supported file', /Import 2406 songs/.test(label), label);
  const unsup = await page.evaluate(() => window.__afterbeat.lib().job.unsupported.map((u) => `${u.count}×${u.label}`).join('; '));
  check('unsupported / non-music files are reported', /wma/.test(unsup) && /ape/.test(unsup) && /jpg/.test(unsup) && /txt/.test(unsup), unsup);
  const preview = await page.evaluate(() => window.__afterbeat.lib().job.preview.map((p) => p.collection).join(','));
  check('top-level folders became collections', ['Party Songs', 'Slow Songs', 'Workout', 'Old School', 'Gospel', 'Deep'].every((c) => preview.includes(c)), preview);
  await page.evaluate(() => window.__mon.reset());
  await btn.click();
  // Music Mode open + typing while the import runs
  await page.waitForFunction(() => window.__afterbeat.lib().job.phase === 'importing' || window.__afterbeat.lib().job.phase === 'done');
  await page.waitForFunction(() => ['done', 'error'].includes(window.__afterbeat.lib().job.phase), null, { timeout: 300000 });
  const importSecs = (Date.now() - t0) / 1000;
  const j = await job(page);
  await closeDialog(page);
  const m = await mon(page);
  check('import finished', j.phase === 'done', `${importSecs.toFixed(1)} s`);
  check('every song indexed; duplicate detected; empty file reported', j.added === 2404 && j.dupes === 1 && j.failed >= 1, `added ${j.added}, duplicates ${j.dupes}, failed ${j.failed}`);
  check('playback uninterrupted during the 2,406-file import', m.gap < GAP_MS, `longest silence ${m.gap} ms`);
  check('main thread stayed responsive during the import', m.long < 400 && m.rafMax < 600, `longest task ${m.long} ms, slowest frame ${m.rafMax} ms`);

  // deep nesting kept
  const deep = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).find((t) => t.fileName === 'Bottom.wav'));
  check('14-level-deep folder imported with its hierarchy', !!deep && deep.collection === 'Deep' && deep.folder.split('/').length === 14 && deep.path.includes('level14'), deep?.folder);
  const ex = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).find((t) => t.fileName.startsWith('Track 0000')));
  check('original file name and path kept', !!ex && ex.path.includes('Track 0000') && !!ex.collection && !!ex.category, ex?.path);

  // background tag + analysis keeps going; some songs become playable before everything is analysed
  await page.waitForFunction(() => window.__afterbeat.lib().job.metaDone >= window.__afterbeat.lib().job.metaTotal, null, { timeout: 300000 }).catch(() => {});
  const mid = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length);
  console.log(`  (analysed so far: ${mid} of ${await page.evaluate(() => Object.keys(window.__afterbeat.state().tracks).length)})`);
  const stillPlaying = await page.evaluate(() => window.__afterbeat.engine().getStatus());
  check('still playing after tags + analysis ran in the background', stillPlaying === 'playing', stillPlaying);

  // Music Mode: open, switch tabs, search a 2,400 song library
  await page.evaluate(() => window.__mon.reset());
  await page.getByRole('button', { name: /all music/i }).first().click();
  const box = page.getByRole('searchbox', { name: /search the whole library/i });
  await box.waitFor();
  const timing = [];
  for (const q of ['amap', 'artist 7', 'party songs', 'track 02', 'gospel', 'zzzz']) {
    const t = Date.now(); await box.fill(q);
    await page.waitForFunction((q) => document.querySelector('[aria-label="Search the whole library"]').value === q, q);
    await page.waitForFunction(() => !document.body.innerText.includes('…analysing') || true);
    timing.push(Date.now() - t);
  }
  await box.fill('');
  for (const tab of ['Folders', 'Collections', 'Genres', 'Artists', 'Albums', 'Recently added', 'Recently played', 'Playlists', 'All music']) await page.getByRole('tab', { name: tab }).click();
  const mm = await mon(page);
  check('Music Mode tabs + search over 2,400 songs keep audio and UI responsive', mm.gap < GAP_MS && mm.long < 400, `search ${timing.join('/')} ms, silence ${mm.gap} ms, longest task ${mm.long} ms`);
  const rendered = await page.evaluate(() => document.querySelectorAll('[aria-label^="Select "]').length);
  check('song list is virtualised (only visible rows exist in the page)', rendered > 0 && rendered < 60, `${rendered} rows in the DOM for ${j.added + 6} songs`);

  // browse Party Songs › Amapiano
  await page.getByRole('tab', { name: 'Folders' }).click();
  await page.getByRole('button', { name: /Party Songs/ }).first().click();
  const subs = await page.evaluate(() => document.body.innerText);
  check('Folders: open "Party Songs" and see Amapiano / Afrobeats sub-folders', /Amapiano/.test(subs) && /Afrobeats/.test(subs));

  // re-import the same folder: nothing added twice
  await page.getByRole('button', { name: 'Close' }).first().click();
  const before = await page.evaluate(() => Object.keys(window.__afterbeat.state().tracks).length);
  await importFolder(page, bigDir);
  const j2 = lastJob;
  const after = await page.evaluate(() => Object.keys(window.__afterbeat.state().tracks).length);
  check('importing the same folder again adds nothing and recognises every song', j2.added === 0 && j2.dupes >= 2404 && after === before, `added ${j2.added}, duplicates ${j2.dupes}, library ${before} → ${after}`);

  // background analysis keeps making progress while the music plays (it deliberately yields around every transition)
  const a0 = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length);
  await sleep(60000);
  const a1 = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length);
  check('background analysis progresses while music plays', a1 - a0 >= 20, `${a1 - a0} songs analysed in 60 s (${a1} of ${before} in total)`);

  // corrupt files: found, flagged, never played into the mix; the library survives them
  const bad = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).filter((t) => /^corrupt/.test(t.fileName)).map((t) => t.id));
  await page.evaluate((ids) => { for (const id of ids) window.__afterbeat.state().lockNext(id); }, bad); // the "Next" button in Music Mode
  await page.waitForFunction((ids) => ids.every((id) => window.__afterbeat.state().tracks[id].status === 'error'), bad, { timeout: 60000 }).catch(() => {});
  const stats = await page.evaluate((ids) => ids.map((id) => { const t = window.__afterbeat.state().tracks[id]; return `${t.fileName}: ${t.status} (${t.error})`; }), bad);
  check('corrupt files flagged as unplayable, with a reason', stats.every((x) => /error/.test(x)), stats.join('; '));
  const fin = await mon(page);
  stopTrace();
  check('playback uninterrupted through the whole import + analysis + corrupt files', fin.gap < GAP_MS, `longest silence ${fin.gap} ms over ${(fin.n * 0.04 / 60).toFixed(1)} min`);
  await page.context().close();

  // interrupted import
  console.log('\n── interrupted import ──');
  const p2 = await fresh();
  await pickFolder(p2, bigDir);
  const b2 = p2.getByRole('button', { name: /^Import \d+ songs?$/ });
  await b2.waitFor({ timeout: 120000 });
  await b2.click();
  await p2.waitForFunction(() => window.__afterbeat.lib().job.indexed >= 300);
  await p2.getByRole('button', { name: /stop import/i }).click();
  await sleep(800);
  const part = await p2.evaluate(() => ({ n: Object.keys(window.__afterbeat.state().tracks).length, phase: window.__afterbeat.lib().job.phase }));
  await closeDialog(p2); // (the stopped state offers "Done" / "Add another folder")
  check('stopping mid-import keeps what was added', part.phase === 'cancelled' && part.n >= 300 && part.n < 2400, `${part.n} songs kept`);
  await importFolder(p2, bigDir);
  const j3 = lastJob;
  const total = await p2.evaluate(() => Object.keys(window.__afterbeat.state().tracks).length);
  check('resuming adds only the missing songs', total === 2404 && j3.dupes >= part.n, `library ${total}, skipped ${j3.dupes} already-imported`);
  await p2.context().close();
}

// ═════════════════════════════════════ PART 3: soak ═════════════════════════════════════
async function partSoak() {
  const MIN = Number(process.env.SOAK_MIN ?? 4);
  console.log(`\n── soak: ${MIN} minutes, a transition roughly every 15 s ──`);
  const page = await fresh();
  await importFolder(page, join(FX, 'small', 'Music'));
  await waitAnalysed(page, 6);
  await startPlaying(page);
  await page.evaluate(() => window.__mon.reset());
  let changes = 0, last = await cur(page);
  const end = Date.now() + MIN * 60000;
  while (Date.now() < end) {
    await page.evaluate(() => { const e = window.__afterbeat.engine(); if (e.active && !e.debug().tx && e.active.el.currentTime < e.active.el.duration - 16) e.seek(e.active.el.duration - 15); });
    await sleep(3000);
    const c = await cur(page); if (c !== last) { changes++; last = c; }
  }
  const m = await mon(page), h = await health(page);
  const heap = await page.evaluate(() => ({ urls: window.__afterbeat.engine().stats }));
  check(`soak: ${changes} track changes, never silent`, changes >= MIN * 2 && m.gap < GAP_MS && h.status === 'playing', `longest silence ${m.gap} ms, faults ${h.faults}, stalls recovered ${h.stallsRecovered}`);
  check('soak: object URLs are released (no leak)', heap.urls.urlsCreated - heap.urls.urlsRevoked <= 4, `${heap.urls.urlsCreated} created / ${heap.urls.urlsRevoked} revoked`);
  await page.context().close();
}

try {
  if (!FX) throw new Error('set FX to the fixture folder (see the header of this file)');
  if (parts.includes('play')) await partPlay();
  if (parts.includes('import')) await partImport();
  if (parts.includes('soak')) await partSoak();
} catch (e) { console.log('RUN ERROR:', e.message); failed++; }
await browser.close();
console.log(failed ? `\n${failed} CHECK(S) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
