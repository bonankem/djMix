import { computeZones, exitScore, levelOf, zoneAt } from '../src/audio/zones';
import { detectCues } from '../src/audio/cues';
import { countdowns, readiness, effectivePrep } from '../src/audio/countdown';
import { rankNext } from '../src/audio/autopick';
import type { Analysis, TrackRecord } from '../src/types';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

const DUR = 240, N = DUR * 2;
const fill = (f: (t: number) => number) => Array.from({ length: N }, (_, i) => f(i / 2));
/** Song with known structure: quiet intro to 30 s, vocals 60-120 s, breakdown 140-160 s, outro from 200 s. */
function song(o: Partial<Analysis> = {}): Analysis {
  return {
    version: 3, duration: DUR, bpm: 124, beatConfidence: 0.9, firstBeat: 0.4, downbeat: 0.4, camelot: '8A', keyName: 'A minor', keyConfidence: 0.8,
    energy: 0.6, loudnessDb: -12, peak: 0.9, normGain: 1, trimStart: 0.5, trimEnd: DUR - 1, introEnd: 30, outroStart: 200,
    energyCurve: fill((t) => (t < 30 ? 0.25 : t >= 140 && t < 160 ? 0.3 : t >= 200 ? 0.35 : 0.65)),
    bassCurve: fill((t) => (t < 30 ? 0.15 : t >= 140 && t < 160 ? 0.08 : t >= 200 ? 0.4 : 0.7)),
    vocalCurve: fill((t) => (t >= 60 && t < 120 ? 0.85 : 0.08)), vocalness: 0.5, peaks: [], ...o,
  };
}
const tr = (id: string, a?: Analysis, genre = 'House'): TrackRecord => ({ id, fileName: id, title: id, artist: '', album: '', genre, duration: DUR, mime: '', size: 0, addedAt: 0, analysis: a, status: 'ready', persisted: false });

// ---------- zones ----------
const A = song();
const dur = 15.5; // 32 beats at 124 BPM
const zm = computeZones(A, { dur });
const inVocals = zoneAt(zm, 80)!, inOutro = zoneAt(zm, 205)!, early = zoneAt(zm, 20)!, brk = zoneAt(zm, 144)!;
check('zones cover the track phrase by phrase', zm.segments.length > 20 && zm.segments[0].start < 1, String(zm.segments.length));
check('outro is an excellent window', inOutro.level === 'green', `${inOutro.score}`);
check('dense vocals are avoided', inVocals.level === 'red' || inVocals.level === 'orange', `${inVocals.level} ${inVocals.score}`);
check('the very start is "too early"', early.level === 'red' && early.bad.some((b) => /too early/.test(b)));
check('a breakdown is not green', brk.level !== 'green', `${brk.level} ${brk.score}`);
check('best windows are ranked and lie in the outro region', zm.best.length >= 1 && zm.best[0].start >= 185, zm.best.map((z) => z.start.toFixed(0)).join(','));
check('alternatives are at least a phrase apart', zm.best.every((z, i) => zm.best.every((y, j) => i === j || Math.abs(z.start - y.start) > 10)));
check('blue prepare zone ends before the best window', !!zm.prep && zm.prep.end <= zm.best[0].start - 9, JSON.stringify(zm.prep));
check('without a beat grid nothing can be "excellent"', computeZones(song({ beatConfidence: 0.1 }), { dur: 8 }).segments.every((z) => z.level !== 'green'));
const bInstr = song({ vocalCurve: fill(() => 0.05), vocalness: 0.05 }), bVoc = song({ vocalCurve: fill(() => 0.9), vocalness: 0.9 });
const aVocOutro = song({ vocalCurve: fill((t) => (t >= 195 ? 0.8 : 0.05)), vocalness: 0.5 });
check('vocal collision with the incoming track lowers the score', exitScore(aVocOutro, 205, dur, 1, bVoc, 0.5).score < exitScore(aVocOutro, 205, dur, 1, bInstr, 0.5).score - 10);
check('not enough song left is red', levelOf(exitScore(A, 232, dur, 1).score) === 'red');
check('level thresholds', levelOf(80) === 'green' && levelOf(79) === 'light' && levelOf(65) === 'light' && levelOf(64) === 'orange' && levelOf(45) === 'orange' && levelOf(44) === 'red');

// ---------- cues ----------
const cues = detectCues(A);
const get = (k: string) => cues.find((c) => c.id === k);
check('intro cue at the audible start', get('intro')?.t === 0.5);
check('first clean beat and first phrase found', !!get('beat') && !!get('phrase') && get('phrase')!.t >= get('beat')!.t);
check('first vocal found near 60 s', !!get('vocal') && Math.abs(get('vocal')!.t - 60) < 8, String(get('vocal')?.t));
check('first drop found where the low end jumps (30 s)', !!get('drop') && Math.abs(get('drop')!.t - 30) < 8, String(get('drop')?.t));
check('second drop found after the breakdown (160 s)', !!get('drop2') && Math.abs(get('drop2')!.t - 160) < 8, String(get('drop2')?.t));
check('breakdown found near 140 s', !!get('breakdown') && Math.abs(get('breakdown')!.t - 140) < 8, String(get('breakdown')?.t));
check('instrumental section found after the vocals', !!get('instrumental') && get('instrumental')!.t >= 112, String(get('instrumental')?.t));
check('outro cue matches the analysis', get('outro')?.t === 200);
check('cues are time-ordered', cues.every((c, i) => i === 0 || c.t >= cues[i - 1].t));
const inst = detectCues(song({ vocalCurve: fill(() => 0.04), vocalness: 0.04 }));
check('instrumental track gets no vocal/instrumental cues (nothing invented)', !inst.some((c) => c.kind === 'vocal' || c.kind === 'instrumental'));
check('no verse/chorus claims', !cues.some((c) => /chorus|verse/i.test(c.label)));
const flat = detectCues(song({ energyCurve: fill(() => 0.5), bassCurve: fill(() => 0.5), vocalCurve: fill(() => 0.05), vocalness: 0.05 }));
check('a flat track has no drop or breakdown', !flat.some((c) => c.kind === 'drop' || c.kind === 'breakdown'));

// ---------- countdowns ----------
const base = { pos: 50, rate: 1, target: 100, window: { start: 90, end: 120 }, outroStart: 200, prep: 'normal' as const, nextReady: true };
const c1 = countdowns(base);
check('countdowns are real offsets from playback position', c1.map((c) => `${c.id}:${Math.round(c.seconds)}`).join() === 'preview:20,prepare:35,opens:40,outro:150', c1.map((c) => `${c.id}:${Math.round(c.seconds)}`).join());
check('inside the window it counts down to closing', countdowns({ ...base, pos: 100 }).some((c) => c.id === 'closes' && Math.round(c.seconds) === 20));
check('passed events disappear', !countdowns({ ...base, pos: 95 }).some((c) => c.id === 'preview' || c.id === 'prepare' || c.id === 'opens'));
check('playback rate shortens real-time countdowns', Math.round(countdowns({ ...base, rate: 1.05 }).find((c) => c.id === 'outro')!.seconds) === 143);
check('early prep leads further ahead than last-minute', countdowns({ ...base, prep: 'early' })[0].seconds < 5 || countdowns({ ...base, prep: 'early' }).some((c) => c.id === 'preview') !== countdowns({ ...base, prep: 'last' }).some((c) => c.id === 'preview'));
check('automatic prep starts early when the next track is not ready', effectivePrep('auto', false) === 'early' && effectivePrep('auto', true) === 'normal');
const R = { playing: true, curAnalysed: true, nextAnalysed: true, hasNext: true, nextReady: true, inGreen: false, mixing: false, justCompleted: false };
check('readiness: ready', readiness(R) === 'ready');
check('readiness: analysing beats preparing', readiness({ ...R, nextAnalysed: false, nextReady: false }) === 'analysing');
check('readiness: preparing', readiness({ ...R, nextReady: false }) === 'preparing');
check('readiness: green zone open', readiness({ ...R, inGreen: true }) === 'zone');
check('readiness: mixing wins, then complete', readiness({ ...R, mixing: true, inGreen: true }) === 'mixing' && readiness({ ...R, justCompleted: true }) === 'complete');

// ---------- global next-song pick ----------
const lib: Record<string, TrackRecord> = {
  cur: tr('cur', song()), twin: tr('twin', song({ bpm: 125 })), far: tr('far', song({ bpm: 170, camelot: '2B' })), mid: tr('mid', song({ bpm: 128, camelot: '9A' })),
  raw: tr('raw'),
};
const rk = rankNext(lib.cur, lib, []);
check('ranks the whole library, best first, skipping unanalysed', rk[0].id === 'twin' && rk.at(-1)!.id === 'far' && !rk.some((r) => r.id === 'raw' || r.id === 'cur'), rk.map((r) => r.id).join());
check('recently played tracks are avoided', rankNext(lib.cur, lib, ['twin'])[0].id !== 'twin');
check('excluded ("another") tracks are skipped', rankNext(lib.cur, lib, [], new Set(['twin']))[0].id === 'mid');
check('falls back when everything was recent', rankNext(lib.cur, { cur: lib.cur, twin: lib.twin }, ['twin']).length === 1);

if (fail) { console.error(`${fail} FAILED`); throw new Error('tests failed'); }
