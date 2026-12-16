/**
 * Real-browser test of the Auto-DJ transition moves (blend, filter sweep, echo-out, reverb wash, drop swap, spin-back).
 * NOT part of `npm test`.
 *
 *   npm run build && npx vite preview --port 4179 &
 *   PW_DIR=<folder whose node_modules has playwright-core> URL=http://localhost:4179/ node tests/e2e/transitions.e2e.mjs
 *
 * It synthesises four songs with a real kick / hat / bass / pad (so the analyser finds a beat grid), loads them, switches Auto-DJ on
 * with each move forced in turn and watches the real master output while the move plays: the move must run, the audience must never
 * hear a long silence, and afterwards every EQ, filter, effect slot and crossfader gain must be back where it was.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

const req = createRequire(join(process.env.PW_DIR ?? process.cwd(), 'x.js'));
const { chromium } = req('playwright-core');
const URL = process.env.URL ?? 'http://localhost:4179/';
const EXE = process.env.BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const MOVES = (process.argv[2] ?? 'blend,filter,echo,wash,dropswap,brake').split(',');
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('unhandledRejection', (e) => { console.log('UNHANDLED:', e?.stack ?? e); process.exit(2); });

const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const errors = [];
const T0 = Date.now(), tt = () => ((Date.now() - T0) / 1000).toFixed(1) + 's';
page.on('pageerror', (e) => { errors.push(e.message); console.log(`  [pageerror @${tt()}]`, e.message.split('\n')[0]); });
page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.log('  [console.error]', m.text().slice(0, 200)); } });
await page.goto(URL);
await page.waitForFunction(() => window.__afterbeat?.state().hydrated, null, { timeout: 30000 });

// ── synthesise songs in the page ──
const SONGS = [['Alpha Sun', 124, 220], ['Bravo Moon', 126, 247], ['Charlie Star', 100, 196], ['Delta Rain', 128, 262]];
console.log(`  [step @${tt()}] importing`);
await page.evaluate(async (songs) => {
  const wav = (bpm, f0, secs = 110, rate = 22050) => {
    const n = secs * rate, pcm = new Int16Array(n), beat = 60 / bpm;
    for (let i = 0; i < n; i++) {
      const t = i / rate, bt = t % beat, bar = Math.floor(t / (beat * 4));
      const breakdown = t > 40 && t < 52;
      let s = 0;
      if (!breakdown) s += Math.sin(2 * Math.PI * (45 + 110 * Math.exp(-bt * 40)) * bt) * Math.exp(-bt * 7) * 0.7;          // kick
      const ob = (t + beat / 2) % beat;
      s += (Math.random() * 2 - 1) * Math.exp(-ob * 70) * 0.16;                                                              // off-beat hat
      s += Math.sin(2 * Math.PI * (f0 / 2) * t) * 0.18 * (bar % 2 ? 1 : 0.8);                                                // bass
      s += (Math.sin(2 * Math.PI * f0 * 2 * t) + Math.sin(2 * Math.PI * f0 * 2.5 * t)) * 0.06;                                // pad
      pcm[i] = Math.max(-1, Math.min(1, s)) * 30000;
    }
    const b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, str) => [...str].forEach((c, k) => v.setUint8(o + k, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    new Int16Array(b, 44).set(pcm);
    return b;
  };
  const files = songs.map(([name, bpm, f]) => new File([wav(bpm, f)], `${name}.wav`, { type: 'audio/wav', lastModified: 1700000000000 }));
  await window.__afterbeat.state().importFiles(files);
}, SONGS);
await page.waitForFunction((n) => Object.values(window.__afterbeat.state().tracks).filter((t) => t.analysis).length >= n, SONGS.length, { timeout: 180000 });
const info = await page.evaluate(() => Object.values(window.__afterbeat.state().tracks).map((t) => ({ id: t.id, title: t.title, bpm: Math.round(t.analysis.bpm * 10) / 10, conf: Math.round(t.analysis.beatConfidence * 100) / 100, key: t.analysis.camelot })));
console.log('  analysed:', JSON.stringify(info));
check('every song has a usable beat grid', info.every((t) => t.conf >= 0.3 && t.bpm > 0));
const byTitle = (n) => info.find((t) => t.title.includes(n)) ?? info.find((t) => t.title.toLowerCase().includes(n.toLowerCase()));

// ── monitor the real master output ──
await page.evaluate(() => {
  const m = (window.__mon = { s: [], max: 0, t0: 0 });
  setInterval(() => { const l = window.__afterbeat.dj.masterLevels(); m.s.push([performance.now(), Math.max(l.l, l.r)]); if (m.s.length > 4000) m.s.shift(); }, 20);
});

async function runMove(move, fromTitle, toTitle) {
  console.log(`  [step @${tt()}] set up ${fromTitle} -> ${toTitle}`);
  const A = await byTitle(fromTitle), B = await byTitle(toTitle);
  await page.evaluate(async ({ a, b, move }) => {
    const { dj, autodj } = window.__afterbeat;
    if (autodj.isOn()) autodj.stop();
    dj.ensure(); await dj.resume();
    dj.deck('A').clear(); dj.deck('B').clear();
    dj.setCrossfader(0, false); dj.deck('A').setFader(1); dj.deck('B').setFader(1);
    await dj.load('A', a);
    const d = dj.deck('A'); d.seek(Math.max(0, d.cue), { fx: false }); d.seek(20, { fx: false, exact: true }); d.play();
    autodj.setLength('snip'); autodj.setStyle(move === 'blend' || move === 'filter' ? 'smooth' : 'standard'); autodj.setMove(move);
    await autodj.start();
    autodj.setNext(b, true);
  }, { a: A.id, b: B.id, move });
  console.log(`  [step @${tt()}] auto-dj started, waiting for the mix`);
  // wait for the mix to start, sampling what is happening
  const t0 = Date.now();
  await page.waitForFunction(() => window.__afterbeat.autodj.mixProgress() !== null, null, { timeout: 120000, polling: 100 });
  const started = await page.evaluate(() => {
    const { dj, autodj } = window.__afterbeat, s = window.__afterbeat.state; window.__mon.mark = performance.now();
    return { move: autodj.mixMove(), x: dj.x, plan: JSON.parse(JSON.stringify(window.__plan ?? null)) };
  });
  const trace = [];
  const t1 = Date.now();
  while (Date.now() - t1 < 60000) {
    const r = await page.evaluate(() => {
      const { dj, autodj } = window.__afterbeat, A = dj.decks.A, B = dj.decks.B, p = autodj.mixProgress();
      return { p, mv: autodj.mixMove(), x: dj.x, gA: dj.audible('A'), gB: dj.audible('B'), pA: A.playing, pB: B.playing, loA: A.eq.lo, loB: B.eq.lo, fA: A.filt, fB: B.filt, rA: A.rate, rB: B.rate, fxA: A.fxs.map((f) => f.on), fxB: B.fxs.map((f) => f.on), mix: dj.mixGainsActive };
    });
    trace.push({ t: Date.now() - t1, ...r });
    if (r.p === null) break;
    await sleep(120);
  }
  console.log(`  [step @${tt()}] mix over`);
  await sleep(400);
  const end = await page.evaluate(({ mark }) => {
    const { dj, autodj } = window.__afterbeat, A = dj.decks.A, B = dj.decks.B;
    const lv = window.__mon.s.filter(([t]) => t >= mark);
    // longest run of near-silence on the master while a deck is supposed to be playing
    let run = 0, worst = 0, last = null;
    for (const [t, v] of lv) { if (v < 0.01) { run += last ? t - last : 20; worst = Math.max(worst, run); } else run = 0; last = t; }
    return {
      stage: window.__afterbeat.autodj ? undefined : undefined, worstSilenceMs: Math.round(worst), samples: lv.length, peak: Math.max(0, ...lv.map((x) => x[1])),
      state: { mixGains: dj.mixGainsActive, eqA: A.eq, eqB: B.eq, filtA: A.filt, filtB: B.filt, fxA: A.fxs.map((f) => [f.type, f.on]), fxB: B.fxs.map((f) => [f.type, f.on]), playA: A.playing, playB: B.playing, x: dj.x, audA: dj.audible('A'), audB: dj.audible('B'), pitchB: B.pitch },
      lastMix: window.__afterbeat.autodj ? null : null,
    };
  }, { mark: await page.evaluate(() => window.__mon.mark) });
  const s = end.state;
  const lastMix = await page.evaluate(() => { const st = document.querySelector('[aria-label="Auto-DJ"]'); return st ? st.textContent.slice(0, 200) : ''; });
  const moves = new Set(trace.map((r) => r.mv).filter(Boolean));
  check(`${move}: the forced move ran`, moves.has(move), [...moves].join(','));
  check(`${move}: the transition finished and Deck B took over`, s.playB && !s.playA && s.audB > 0.9 && s.audA < 0.05, `playA=${s.playA} playB=${s.playB} audA=${s.audA.toFixed(2)} audB=${s.audB.toFixed(2)}`);
  check(`${move}: no long silence on the main output`, end.worstSilenceMs < 250 && end.peak > 0.05, `worst quiet gap ${end.worstSilenceMs} ms over ${end.samples} samples, peak ${end.peak.toFixed(2)}`);
  check(`${move}: every knob, filter, effect and gain put back`, !s.mixGains && Math.abs(s.eqA.lo) + Math.abs(s.eqB.lo) + Math.abs(s.eqA.mid) + Math.abs(s.eqB.mid) + Math.abs(s.eqA.hi) + Math.abs(s.eqB.hi) < 1e-6 && s.filtA === 0 && s.filtB === 0 && s.fxA.every(([, on]) => !on) && s.fxB.every(([, on]) => !on) && s.fxA[0][0] === 'echo' && s.fxA[1][0] === 'filter', JSON.stringify({ g: s.mixGains, eqA: s.eqA, eqB: s.eqB, fA: s.filtA, fB: s.filtB, fxA: s.fxA }));
  const peakOverlap = Math.max(0, ...trace.map((r) => Math.min(r.gA, r.gB)));
  if (move === 'blend' || move === 'filter') check(`${move}: both songs really overlapped`, peakOverlap > 0.5, `max shared level ${peakOverlap.toFixed(2)}`);
  if (move === 'blend') { const dA = trace.find((r) => r.p > 0.2 && r.p < 0.4); check('blend: incoming bass held back early, handed over by the end', !!dA && dA.loB < -0.5, JSON.stringify(dA && { loA: dA.loA, loB: dA.loB })); }
  if (move === 'filter') check('filter: filters moved during the sweep', trace.some((r) => r.fA > 0.3) && trace.some((r) => r.fB < -0.3), `maxHP=${Math.max(...trace.map((r) => r.fA)).toFixed(2)} minLP=${Math.min(...trace.map((r) => r.fB)).toFixed(2)}`);
  if (move === 'echo' || move === 'wash') check(`${move}: effects switched on for the tail, then off`, trace.some((r) => r.fxA.some(Boolean)), `${trace.filter((r) => r.fxA.some(Boolean)).length} samples with the effect on`);
  console.log(`  ${move}: ${trace.length} samples over ${(trace.at(-1)?.t ?? 0) / 1000}s; rates B ${trace[0]?.rB.toFixed(3)} → ${trace.at(-1)?.rB.toFixed(3)}`);
  void lastMix; void started; void t0;
  await page.evaluate(() => window.__afterbeat.autodj.stop());
}

for (const m of MOVES) {
  console.log(`\n── ${m} ──`);
  const to = m === 'dropswap' ? 'Delta' : m === 'echo' || m === 'wash' ? 'Charlie' : 'Bravo';
  await runMove(m, 'Alpha', to);
}
check('no page errors or console errors during all moves', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall transition checks passed');
process.exit(failed ? 1 : 0);
