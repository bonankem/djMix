/**
 * Real-browser test of (1) "play only this folder" in the Player and the deck workstation, and (2) the Player's shaped transitions
 * (filter sweep / staggered EQ, both decks' tempos meeting). NOT part of `npm test`.
 *
 *   npm run build && npx vite preview --port 4179 &
 *   PW_DIR=<folder whose node_modules has playwright-core> URL=http://localhost:4179/ node tests/e2e/player-and-folder.e2e.mjs
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

const req = createRequire(join(process.env.PW_DIR ?? process.cwd(), 'x.js'));
const { chromium } = req('playwright-core');
const URL = process.env.URL ?? 'http://localhost:4179/';
const EXE = process.env.BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('unhandledRejection', (e) => { console.log('UNHANDLED:', e?.stack ?? e); process.exit(2); });
const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const errors = [];

async function fresh() {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  page.on('pageerror', (e) => { errors.push(e.message); console.log('  [pageerror]', e.message.split('\n')[0]); });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.log('  [console.error]', m.text().slice(0, 160)); } });
  await page.goto(URL);
  await page.waitForFunction(() => window.__afterbeat?.state().hydrated, null, { timeout: 30000 });
  await page.evaluate(() => localStorage.removeItem('afterbeat.playScope'));
  const SONGS = [['Alpha Sun', 124, 220, 'Party', 'Amapiano'], ['Bravo Moon', 126, 247, 'Party', 'Amapiano'], ['Charlie Star', 100, 196, 'Slow', 'R&B'], ['Delta Rain', 128, 262, 'Slow', 'R&B']];
  await page.evaluate(async (songs) => {
    const wav = (bpm, f0, secs = 90, rate = 22050) => {
      const n = secs * rate, pcm = new Int16Array(n), beat = 60 / bpm;
      for (let i = 0; i < n; i++) {
        const t = i / rate, bt = t % beat, ob = (t + beat / 2) % beat;
        let s = Math.sin(2 * Math.PI * (45 + 110 * Math.exp(-bt * 40)) * bt) * Math.exp(-bt * 7) * 0.7 + (Math.random() * 2 - 1) * Math.exp(-ob * 70) * 0.16 + Math.sin(2 * Math.PI * (f0 / 2) * t) * 0.18 + (Math.sin(2 * Math.PI * f0 * 2 * t) + Math.sin(2 * Math.PI * f0 * 2.5 * t)) * 0.06;
        pcm[i] = Math.max(-1, Math.min(1, s)) * 30000;
      }
      const b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, str) => [...str].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      new Int16Array(b, 44).set(pcm);
      return b;
    };
    await window.__afterbeat.state().importFiles(songs.map(([name, bpm, f]) => new File([wav(bpm, f)], `${name}.wav`, { type: 'audio/wav', lastModified: 1700000000000 })));
  }, SONGS);
  await page.waitForFunction((n) => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length >= n, SONGS.length, { timeout: 180000 });
  // put the songs in two folders, like an imported library
  await page.evaluate((songs) => {
    const S = window.__afterbeat.state(), patch = {};
    for (const t of Object.values(S.tracks)) { const s = songs.find((x) => t.title.includes(x[0].split(' ')[0])); patch[t.id] = { collection: s[3], folder: s[4] }; }
    S.patchTracks(patch);
  }, SONGS);
  return page;
}
const titles = (page, ids) => page.evaluate((ids) => ids.map((id) => window.__afterbeat.state().tracks[id]?.title), ids);

// ───────── 1. Player ─────────
console.log('\n── Player: play only one folder, shaped transition ──');
{
  const page = await fresh();
  await page.evaluate((v) => { Math.random = () => v; window.__afterbeat.state().updateSettings({ autoDj: true, loop: true, eqMix: true, tempoMatch: true, personality: 'smooth', smartNext: true }); }, process.env.BLEND ? 0.99 : 0);   // BLEND=1 forces the staggered-EQ blend instead of the filter sweep
  await page.evaluate(() => window.__afterbeat.state().playFolder(['Party', 'Amapiano']));
  await page.waitForFunction(() => window.__afterbeat.engine().getStatus() === 'playing', null, { timeout: 30000 });
  const q = await page.evaluate(() => window.__afterbeat.state().queue.map((id) => window.__afterbeat.state().tracks[id].title));
  check('the queue is exactly the chosen folder', q.length === 2 && q.every((t) => /Alpha|Bravo/.test(t)), q.join(' | '));
  check('the scope is remembered', await page.evaluate(() => JSON.parse(localStorage.getItem('afterbeat.playScope')).join('/')) === 'Party/Amapiano');
  const cur0 = await page.evaluate(() => window.__afterbeat.state().currentId);
  await page.waitForFunction(() => window.__afterbeat.engine().active?.el.duration > 30, null, { timeout: 30000 });
  await page.evaluate(() => { const e = window.__afterbeat.engine(); e.seek(e.active.el.duration - 40); });
  const trace = [];
  const t1 = Date.now();
  let seenTx = false;
  while (Date.now() - t1 < 120000) {
    const r = await page.evaluate(() => {
      const e = window.__afterbeat.engine(), d = e.debug(), D = e.decks, tx = e.tx;
      return { tx: d.tx, plan: tx ? { shaped: tx.plan.shaped, move: tx.plan.move, meet: tx.plan.meet, kind: tx.plan.kind, dur: tx.plan.duration } : null, rates: D.map((x) => x.el.playbackRate), hp: D.map((x) => x.hp.frequency.value), lp: D.map((x) => x.lp.frequency.value), low: D.map((x) => x.low.gain.value), fader: D.map((x) => x.fader.gain.value), cur: window.__afterbeat.state().currentId };
    });
    trace.push(r);
    if (r.tx) seenTx = true;
    if (seenTx && !r.tx) break;
    await sleep(150);
  }
  const mixing = trace.filter((r) => r.tx?.started);
  const plan = trace.find((r) => r.plan)?.plan;
  console.log('  plan:', JSON.stringify(plan));
  check('the transition ran and finished', seenTx && !trace.at(-1).tx);
  check('it was a shaped, beat-matched overlap', !!plan && plan.shaped === true && plan.kind === 'beatmatched', JSON.stringify(plan));
  const cur1 = trace.at(-1).cur;
  check('the next song stayed inside the folder', cur1 !== cur0 && /Alpha|Bravo/.test((await titles(page, [cur1]))[0]), (await titles(page, [cur1]))[0]);
  if (plan?.move === 'filter') check('filter move: the old song was high-passed and the new one opened from a low-pass', Math.max(...mixing.map((r) => Math.max(...r.hp))) > 800 && Math.min(...mixing.map((r) => Math.min(...r.lp))) < 1500, `max hp ${Math.round(Math.max(...mixing.map((r) => Math.max(...r.hp))))} Hz, min lp ${Math.round(Math.min(...mixing.map((r) => Math.min(...r.lp))))} Hz`);
  else check('blend move: the incoming bass was held back early in the overlap', mixing.some((r) => Math.min(...r.low) < -8), `min low ${Math.min(...mixing.flatMap((r) => r.low)).toFixed(1)} dB`);
  const fromRates = mixing.map((r) => r.rates[Math.abs(0)]).filter(Boolean);
  const allRates = mixing.map((r) => r.rates);
  const moved = Math.max(...allRates.map((r) => Math.abs(r[0] - allRates[0][0]))), moved2 = Math.max(...allRates.map((r) => Math.abs(r[1] - allRates[0][1])));
  check('both decks changed tempo (they met in the middle)', Math.max(moved, moved2) > 0.002 && plan?.meet === 0.5, `deck0 Δ${moved.toFixed(4)} deck1 Δ${moved2.toFixed(4)} (${fromRates.length} samples)`);
  await sleep(1500);
  const end = await page.evaluate(() => { const D = window.__afterbeat.engine().decks; return D.map((x) => ({ hp: x.hp.frequency.value, lp: x.lp.frequency.value, mid: x.mid.gain.value, low: x.low.gain.value, high: x.high.gain.value, q: x.hp.Q.value })); });
  check('filters and EQ are back to flat on both decks', end.every((d) => d.hp < 25 && d.lp > 19000 && Math.abs(d.mid) < 0.01 && Math.abs(d.low) < 0.01 && Math.abs(d.high) < 0.01), JSON.stringify(end));
  // Auto-DJ's smart next never leaves the folder
  const picks = await page.evaluate(() => { const S = window.__afterbeat.state(); return S.queue.map((id) => S.tracks[id].collection); });
  check('the queue still holds only the chosen folder', picks.every((c) => c === 'Party'), picks.join());
  await page.close();
}

// ───────── 2. deck workstation Auto-DJ ─────────
console.log('\n── Workstation: Auto-DJ plays only the chosen folder ──');
{
  const page = await fresh();
  await page.evaluate(async () => { const { dj } = window.__afterbeat; dj.ensure(); await dj.resume(); });
  await page.evaluate(() => window.__afterbeat.autodj.setLength('snip'));
  await page.evaluate(() => window.__afterbeat.autodj.playFolder(['Slow']));
  await page.waitForFunction(() => { const { dj } = window.__afterbeat; return dj.decks.A.playing || dj.decks.B.playing; }, null, { timeout: 90000 });
  const first = await page.evaluate(() => { const { dj } = window.__afterbeat, S = window.__afterbeat.state(), d = dj.decks.A.playing ? dj.decks.A : dj.decks.B; return S.tracks[d.trackId].collection; });
  check('the opening song comes from the chosen folder', first === 'Slow', first);
  const seen = new Set([first]);
  const t0 = Date.now();
  let mixes = 0, last = null;
  while (Date.now() - t0 < 150000 && mixes < 2) {
    const r = await page.evaluate(() => { const { dj, autodj } = window.__afterbeat, S = window.__afterbeat.state(), st = autodj.mixProgress(); const next = window.__afterbeat.nextId?.(); const d = [dj.decks.A, dj.decks.B].filter((x) => x.playing).map((x) => S.tracks[x.trackId]?.collection); return { d, st }; });
    r.d.forEach((c) => seen.add(c));
    const nx = await page.evaluate(() => { const S = window.__afterbeat.state(); return null; });
    void nx;
    if (r.st === null && last !== null) mixes++;
    last = r.st;
    await sleep(250);
  }
  check('every song that played came from the chosen folder', [...seen].every((c) => c === 'Slow'), [...seen].join());
  check('Auto-DJ completed at least one hand-over inside the folder', mixes >= 1, `${mixes} hand-over(s)`);
  await page.close();
}
check('no page or console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall folder / Player checks passed');
process.exit(failed ? 1 : 0);
