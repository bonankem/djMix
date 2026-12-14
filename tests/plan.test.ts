import { planTransition, matchTempo, fadeInGain, fadeOutGain, bFirstDownbeat } from '../src/audio/transition';
import { replanQueue, scoreTransition } from '../src/audio/sequencer';
import type { Analysis, TrackRecord } from '../src/types';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

function an(bpm: number, o: Partial<Analysis> = {}): Analysis {
  const dur = o.duration ?? 240;
  const n = Math.ceil(dur / 0.5);
  return {
    version: 3, duration: dur, bpm, beatConfidence: 0.9, firstBeat: 0.4, downbeat: 0.4, camelot: '8A', keyName: 'A minor', keyConfidence: 0.8,
    energy: 0.6, loudnessDb: -12, peak: 0.9, normGain: 1, trimStart: 0.5, trimEnd: dur - 1, introEnd: 30, outroStart: dur - 40,
    energyCurve: new Array(n).fill(0.6), bassCurve: new Array(n).fill(0.6), vocalCurve: new Array(n).fill(0), vocalness: 0, peaks: [], ...o,
  };
}
const tr = (id: string, a?: Analysis, extra: Partial<TrackRecord> = {}): TrackRecord => ({
  id, fileName: id, title: id, artist: '', album: '', genre: '', duration: a?.duration ?? 240, mime: '', size: 0, addedAt: 0, analysis: a, status: 'ready', persisted: false, ...extra,
});
const base = { fromPos: 10, rateA: 1, personality: 'balanced' as const, tempoMatch: true, eqMix: true, keyAware: true, mode: 'auto' as const };

// tempo matching
check('matchTempo 124→126', matchTempo(126, 124)!.rate > 1.015 && matchTempo(126, 124)!.rate < 1.017);
check('matchTempo rejects 100 vs 128', matchTempo(128, 100) === null);
check('matchTempo half-time 70 vs 140', matchTempo(140, 70)!.octave === 2 && Math.abs(matchTempo(140, 70)!.rate - 1) < 1e-9, 'octave');

// plan is phrase aligned, ends before track ends
const A = tr('a', an(128)), B = tr('b', an(126, { firstBeat: 0.5, downbeat: 0.5 }));
const p = planTransition({ ...base, a: A, b: B });
const period = 60 / 128;
const k = (p.aMixStart - 0.4) / (period * 16);
check('beatmatched plan', p.kind === 'beatmatched' && p.phaseLock, p.note);
check('mix start on 16-beat phrase', Math.abs(k - Math.round(k)) < 1e-6, `k=${k.toFixed(3)} start=${p.aMixStart.toFixed(2)}`);
check('mix completes before end', p.aMixStart + p.duration <= 239 - 0.4, `end=${(p.aMixStart + p.duration).toFixed(1)}`);
check('mix starts in outro region', p.aMixStart >= 240 - 40 - 33 && p.aMixStart <= 240 - 40 + 10, `start=${p.aMixStart.toFixed(1)}`);
check('balanced = 4 bars', Math.abs(p.duration - (16 * 60) / 128) < 0.01, `${p.duration.toFixed(2)}s`);
check('rate matches tempo', Math.abs(p.bRate - 128 / 126) < 1e-6);
const ps = planTransition({ ...base, a: A, b: B, personality: 'smooth' }), pe = planTransition({ ...base, a: A, b: B, personality: 'energetic' });
check('smooth > balanced > energetic', ps.duration > p.duration && p.duration > pe.duration, `${ps.duration.toFixed(1)} ${p.duration.toFixed(1)} ${pe.duration.toFixed(1)}`);

// incompatible tempo → honest crossfade, rate 1
const C = tr('c', an(90));
const pc = planTransition({ ...base, a: A, b: C });
check('wide tempo gap → plain crossfade', pc.kind === 'crossfade' && pc.bRate === 1 && !pc.phaseLock, pc.note);
// no analysis → plain crossfade
const pn = planTransition({ ...base, a: tr('x'), b: tr('y') });
check('unanalysed → plain crossfade', pn.kind === 'crossfade' && pn.aMixStart > 10, pn.note);
// tempo match off
check('tempo match off respected', planTransition({ ...base, a: A, b: B, tempoMatch: false }).kind === 'crossfade');
// clashing keys shorten the mix
const D = tr('d', an(128, { camelot: '3B' }));
check('clashing keys → shorter', planTransition({ ...base, a: A, b: D, personality: 'smooth' }).duration <= 6, '');
// vocals avoided: put heavy vocals over the natural spot, plan should move earlier/later
const voc = new Array(480).fill(0); for (let i = 380; i < 440; i++) voc[i] = 1;
const V = tr('v', an(128, { vocalCurve: voc, vocalness: 0.5 }));
const pv = planTransition({ ...base, a: V, b: B });
check('avoids vocal section', pv.aMixStart + pv.duration <= 190 || pv.aMixStart >= 220 || pv.aMixStart !== p.aMixStart, `start=${pv.aMixStart.toFixed(1)}`);
// near the end of the track: still produces a valid plan
const pl = planTransition({ ...base, a: A, b: B, fromPos: 236 });
check('late plan valid', pl.aMixStart >= 236 && pl.aMixStart + pl.duration <= 239.6 + 0.5, `start=${pl.aMixStart.toFixed(1)} dur=${pl.duration.toFixed(1)}`);
// skip lands on a beat
const sk = planTransition({ ...base, a: A, b: B, mode: 'skip', fromPos: 33.3 });
const kb = (sk.aMixStart - 0.4) / period;
check('skip on beat', Math.abs(kb - Math.round(kb)) < 1e-6 && sk.aMixStart - 33.3 < 1.6, `lead ${(sk.aMixStart - 33.3).toFixed(2)}s`);
check('bFirstDownbeat', Math.abs(bFirstDownbeat(an(120, { downbeat: 0.3, trimStart: 5 })) % (4 * 0.5) - 0.3) < 1e-6);
// curves
check('equal-power-ish fade', Math.abs(fadeOutGain(0) - 1) < 1e-9 && fadeInGain(0) === 0 && Math.abs(fadeInGain(1) - 1) < 1e-9 && fadeOutGain(1) < 1e-9);
check('overlap level bounded', Math.max(...Array.from({ length: 101 }, (_, i) => fadeInGain(i / 100) + fadeOutGain(i / 100))) < 1.42);

// sequencing
const tracks: Record<string, TrackRecord> = {};
const specs: [string, number, string, number][] = [['a', 124, '8A', 0.4], ['b', 90, '3B', 0.9], ['c', 126, '9A', 0.5], ['d', 128, '8B', 0.6], ['e', 88, '4B', 0.8], ['f', 125, '8A', 0.45]];
for (const [id, bpm, key, e] of specs) tracks[id] = tr(id, an(bpm, { camelot: key, energy: e }));
const q = replanQueue(['a', 'b', 'c', 'd', 'e', 'f'], 'a', new Set(), tracks, { keyAware: true });
check('plan keeps current first, is a permutation', q[0] === 'a' && [...q].sort().join('') === 'abcdef', q.join(''));
check('plan groups compatible tempos', ['f', 'c', 'd'].includes(q[1]) && ['f', 'c', 'd'].includes(q[2]), q.join(''));
const q2 = replanQueue(['a', 'b', 'c', 'd', 'e', 'f'], 'a', new Set(['e']), tracks, { keyAware: true });
check('locked track keeps its slot', q2[4] === 'e', q2.join(''));
check('score prefers close tempo', scoreTransition(tracks.a, tracks.f, 1).total > scoreTransition(tracks.a, tracks.b, 1).total);
const q3 = replanQueue(['a', 'b', 'c'], null, new Set(), { a: tracks.a, b: tracks.b, c: tracks.c }, { keyAware: true });
check('opens with calmest track', q3[0] === 'a', q3.join(''));
const o2: Record<string, TrackRecord> = {
  x: tr('x', an(90, { camelot: '3B', energy: 0.2 })), y: tr('y', an(124, { energy: 0.45 })), z: tr('z', an(126, { camelot: '9A', energy: 0.5 })), w: tr('w', an(125, { energy: 0.55 })),
};
const q4 = replanQueue(['x', 'y', 'z', 'w'], null, new Set(), o2, { keyAware: true });
check('does not open on the tempo outlier, parks it last', q4[0] !== 'x' && q4.at(-1) === 'x', q4.join(''));
if (fail) { console.error(`${fail} FAILED`); throw new Error("tests failed"); }
