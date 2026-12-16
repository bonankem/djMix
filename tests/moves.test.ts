import { planTransition, matchPitchOct, matchPitch, vibeOf } from '../src/audio/dj/autoplan';
import { MOVES, chooseMove, moveWeights, overlapGains, overlapStrips, vary, glideSeconds, ride, scoreFactor, leadBeats, tailSeconds, isCutMove, type MoveCtx, type MoveId } from '../src/audio/dj/moves';
import type { Analysis } from '../src/types';

let fails = 0;
const ok = (c: boolean, m: string) => { if (!c) { fails++; console.error('FAIL:', m); } else console.log('ok  ', m); };
const an = (bpm: number, dur: number, over: Partial<Analysis> = {}): Analysis => ({
  version: 1, duration: dur, bpm, beatConfidence: 0.8, firstBeat: 0.35, downbeat: 0.35, camelot: '8A', keyName: 'Am', keyConfidence: 0.7, energy: 0.5, loudnessDb: -14, peak: 0.9,
  normGain: 1, trimStart: 0.35, trimEnd: dur, introEnd: 15, outroStart: dur - 30, energyCurve: [], bassCurve: [], vocalCurve: [], vocalness: 0.2, peaks: [], ...over,
} as Analysis);
let seed = 11; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

const base: MoveCtx = { beatMatch: true, grids: true, gap: 0.02, keyDist: 1, clash: 0, energyDelta: 0, vibeEnergy: 0.55, vibeId: 'balanced', style: 'standard', fxFree: true, last: null, score: {}, forced: 'auto' };
const W = (o: Partial<MoveCtx>) => moveWeights({ ...base, ...o });

// ── choosing ──
ok(MOVES.length === 6, 'six transition moves');
ok(chooseMove({ ...base, forced: 'echo' }, rng).move === 'echo', 'a forced move is honoured');
ok(chooseMove({ ...base, forced: 'echo', fxFree: false }, rng).move !== 'echo', 'echo is refused while the DJ has an effect on');
ok(chooseMove({ ...base, forced: 'dropswap', grids: false }, rng).move !== 'dropswap', 'drop swap needs beat grids');
const fit = W({}), clash = W({ keyDist: 4 }), nomatch = W({ beatMatch: false, gap: 0.2 });
ok(fit.blend > fit.echo && fit.blend > fit.filter, 'songs that fit: the bass-swap blend leads');
ok(clash.blend < fit.blend * 0.2 && clash.echo > fit.echo && clash.filter > fit.filter, 'clashing keys: overlap is avoided, echo and filter rise');
ok(nomatch.echo > nomatch.blend && nomatch.filter > nomatch.blend, 'no beat-match: echo-out and filter sweep beat a plain overlap');
ok(W({ fxFree: false }).echo === 0 && W({ fxFree: false }).wash === 0, 'no echo or wash weight while the effects are in use');
ok(W({}).dropswap === 0 && W({ entryKind: 'drop' }).dropswap > 0, 'drop swap only into a drop or a bigger section');
ok(W({ entryKind: 'drop', vibeId: 'vibes', vibeEnergy: 0.3 }).dropswap < W({ entryKind: 'drop', vibeId: 'club', vibeEnergy: 0.78 }).dropswap, 'drop swap suits the club more than a chill set');
ok(W({ vibeId: 'vibes', vibeEnergy: 0.3 }).wash > W({ vibeId: 'club', vibeEnergy: 0.78 }).wash, 'reverb wash suits chill sets');
ok(W({ style: 'smooth' }).brake === 0, 'no spin-back in a smooth set');
const cutW = W({ style: 'cut' }); ok(cutW.blend > 0 && Object.entries(cutW).every(([k, v]) => k === 'blend' || v === 0), 'hard-cut style uses no tricks');
ok(W({ last: 'blend' }).blend < fit.blend, 'the same move is not repeated back to back');
ok(W({ score: { echo: 3 } }).echo > fit.echo && W({ score: { echo: -3 } }).echo < fit.echo && scoreFactor(-3) >= 0.3, 'thumbs up / down bias the choice');
const seen = new Set<MoveId>(); for (let i = 0; i < 400; i++) seen.add(chooseMove({ ...base, beatMatch: i % 2 === 0, entryKind: 'drop', vibeId: 'club', vibeEnergy: 0.78, last: null }, rng).move);
ok(seen.size >= 5, 'the draw really varies the moves (' + [...seen].join(',') + ')');

// ── curves ──
let mono = true, pw = 0, sum = 0, prevO = 2, prevI = -1;
for (const mv of ['blend', 'filter'] as const) for (const long of [true, false]) {
  prevO = 2; prevI = -1;
  for (let i = 0; i <= 200; i++) {
    const u = i / 200, g = overlapGains(mv, u, long);
    if (g.out > prevO + 1e-9 || g.inc < prevI - 1e-9) mono = false;
    prevO = g.out; prevI = g.inc; pw = Math.max(pw, g.out * g.out + g.inc * g.inc); sum = Math.max(sum, g.out + g.inc);
  }
  const a = overlapGains(mv, 0, long), b = overlapGains(mv, 1, long);
  ok(Math.abs(a.out - 1) < 1e-9 && a.inc < 1e-9 && b.out < 1e-9 && Math.abs(b.inc - 1) < 1e-9, `${mv}${long ? ' (long)' : ''}: starts on the outgoing deck, ends on the incoming one`);
}
ok(mono, 'the outgoing volume never rises and the incoming never falls');
ok(pw <= 2.0 && sum <= 1.75, `overlap level stays in check (power ${pw.toFixed(2)}, sum ${sum.toFixed(2)})`);
const v = vary(rng);
const s0 = overlapStrips('blend', 0, v, true), s1 = overlapStrips('blend', 1, v, true), sm = overlapStrips('blend', 0.2, v, true);
ok(s0.inc.lo === -1 && s0.out.lo === 0 && s1.inc.lo === 0 && s1.out.lo === -1, 'bass is held back on the incoming deck and handed over by the end');
ok(sm.inc.lo === -1 && sm.inc.hi > s0.inc.hi && sm.inc.mid > s0.inc.mid, 'highs and mids come in before the bass');
const f0 = overlapStrips('filter', 0, v, true), f1 = overlapStrips('filter', 1, v, true);
ok(f0.out.filt === 0 && f1.out.filt >= 0.8 && f0.inc.filt === -1 && Math.abs(f1.inc.filt) < 1e-9, 'filter sweep: old song high-passed away, new one opens from a low-pass');
ok(v.swapAt >= 0.44 && v.swapAt <= 0.56 && v.depth >= 0.8 && v.depth <= 0.95, 'variation stays in range');
ok(ride(0) === 0 && ride(1) === 1 && ride(0.1) === 0, 'tempo ride starts late and ends at 1');
ok(glideSeconds(0.01) === 6 && glideSeconds(0.08) === 20 && glideSeconds(0.5) === 24, 'bigger tempo changes glide back more slowly');
ok(isCutMove('echo') && !isCutMove('blend') && leadBeats('brake', 'quick') === 0 && leadBeats('dropswap', 'standard') === 8 && tailSeconds('echo', 0.48) >= 2, 'move geometry');

// ── planning with moves ──
const out = { analysis: an(124, 240, { outroStart: 200, trimEnd: 238 }), dur: 240, rate: 1, pos: 100 };
const inc = { analysis: an(126, 200), dur: 200, rate: 1, pos: 0 };
const bl = 60 / 124;
const onPhrase = (t: number) => { const x = (t - 0.35) / (16 * bl); return Math.abs(x - Math.round(x)) < 1e-6; };
const plain = planTransition(out, inc, 0.35, 'standard', vibeOf('balanced'), 100);
ok(plain.move === 'blend' && plain.leadWall === 0 && plain.loopOut === null, 'no move requested: the plain blend, as before');
const echo = planTransition(out, inc, 0.35, 'standard', vibeOf('balanced'), 100, { move: 'echo', rng });
ok(echo.move === 'echo' && Math.abs(echo.leadWall - 4 * bl) < 1e-6, 'echo-out plays one bar alone before the cut');
ok(onPhrase(echo.startPos + echo.leadWall), 'the echo-out cut lands on a phrase boundary');
ok(echo.lenWall >= echo.leadWall + 2 && echo.tailWall >= 2 && !echo.bassSwap, 'echo-out includes the ringing tail and no bass swap');
ok(echo.startPos + echo.leadWall <= 238, 'the cut happens before the track ends');
const drop = planTransition(out, inc, 0.35, 'standard', vibeOf('club'), 100, { move: 'dropswap', rng, entry: { entryPos: 60.35, entryLabel: 'the drop', entryKind: 'drop' } });
ok(drop.move === 'dropswap' && Math.abs(drop.leadWall - 8 * bl) < 1e-6 && onPhrase(drop.startPos + drop.leadWall), 'drop swap builds for two bars and lands on a phrase line');
ok(drop.inPos === 60.35 && /the drop/.test(drop.text), 'the drop swap enters on the drop');
const brake = planTransition(out, inc, 0.35, 'quick', vibeOf('party'), 100, { move: 'brake', rng });
ok(brake.move === 'brake' && brake.leadWall === 0 && onPhrase(brake.startPos), 'spin-back happens on a phrase line with no lead');
const filt = planTransition(out, inc, 0.35, 'standard', vibeOf('balanced'), 100, { move: 'filter', rng });
ok(filt.move === 'filter' && filt.bassSwap && Math.abs(filt.lenFile - 16 * bl) < 1e-6 && onPhrase(filt.startPos), 'filter sweep is a 16-beat overlap with a bass swap on a phrase');
const busy = planTransition(out, inc, 0.35, 'standard', vibeOf('balanced'), 100, { move: 'echo', fxFree: false, rng });
ok(busy.move !== 'echo' && busy.move !== 'wash', 'effects in use: the planner falls back to a move that needs none');
const hard = planTransition(out, inc, 0.35, 'cut', vibeOf('balanced'), 100, { move: 'auto', rng });
ok(hard.move === 'blend' && hard.lenWall < 0.5, 'hard cut stays a hard cut');
for (let i = 0; i < 80; i++) {
  const p = planTransition(out, inc, 0.35, 'auto', vibeOf(i % 2 ? 'club' : 'smooth'), 100 + (i % 5) * 20, { move: 'auto', rng, entry: { entryPos: 60, entryLabel: 'x', entryKind: i % 3 ? 'drop' : 'start' } });
  if (!(p.startPos >= 100 && p.startPos + p.lenFile <= 238 + 1e-6 && Number.isFinite(p.lenWall) && p.lenWall > 0)) { ok(false, `auto plan ${i} is sane (${p.move} start ${p.startPos} len ${p.lenFile})`); break; }
  if (i === 79) ok(true, 'eighty automatic plans all start after now, fit in the track and have a real length');
}

// ── half / double time ──
const slow = { analysis: an(70, 240), dur: 240, rate: 1, pos: 0 }, fast = { analysis: an(140, 200), dur: 200, rate: 1, pos: 0 };
const o1 = matchPitchOct(slow, fast);
ok(!!o1 && o1.octave === 0.5 && Math.abs(o1.pitch) < 1e-9, '70 BPM under 140 BPM matches in half time');
const o2 = matchPitchOct(fast, slow);
ok(!!o2 && o2.octave === 2 && Math.abs(o2.pitch) < 1e-9, '140 BPM over 70 BPM matches in double time');
ok(matchPitch({ analysis: an(124, 200), dur: 200, rate: 1, pos: 0 }, { analysis: an(90, 180), dur: 180, rate: 1, pos: 0 }) === null, '124 vs 90 BPM still cannot be matched');
const ht = planTransition({ ...slow, pos: 60 }, fast, 0, 'standard', vibeOf('balanced'), 60);
ok(ht.beatMatch && ht.octave === 0.5 && /half\/double time/.test(ht.text), 'a half-time pair is beat-matched instead of falling back to a crossfade');

// ── bridge, tempo meeting, loop-out ──
const wide = planTransition(out, { analysis: an(100, 200), dur: 200, rate: 1, pos: 0 }, 0.35, 'standard', vibeOf('balanced'), 100, { move: 'echo', rng });
ok(wide.move === 'echo' && wide.bridgeBeats === 4 && !wide.beatMatch && wide.lenWall > wide.leadWall + 2, 'a 24 % tempo gap gets a one-bar drum bridge');
ok(echo.bridgeBeats === 0, 'a matched pair needs no drum bridge');
const far = planTransition(out, { analysis: an(131, 200), dur: 200, rate: 1, pos: 0 }, 0.35, 'standard', vibeOf('balanced'), 100);
ok(far.beatMatch && far.meet === 0.5, 'a 5 % tempo gap is split: the outgoing deck takes half');
ok(plain.meet === 0.5 && planTransition(out, { analysis: an(124.4, 200), dur: 200, rate: 1, pos: 0 }, 0.35, 'standard', vibeOf('balanced'), 100).meet === 0, 'tiny gaps are not ridden');
const steadyCurve = new Array(480).fill(0.6);
const fadeCurve = Array.from({ length: 480 }, (_, i) => (i < 360 ? 0.6 : Math.max(0.02, 0.6 - (i - 360) * 0.006)));
const steady = { analysis: an(124, 240, { outroStart: 210, trimEnd: 240, energyCurve: steadyCurve, energy: 0.55 }), dur: 240, rate: 1, pos: 100 };
const fading = { analysis: an(124, 240, { outroStart: 210, trimEnd: 240, energyCurve: fadeCurve, energy: 0.55 }), dur: 240, rate: 1, pos: 100 };
const lo = planTransition(steady, inc, 0.35, 'smooth', vibeOf('smooth'), 100, { playing: { entryPos: 0, playLen: null } });
ok(!!lo.loopOut && lo.loopOut.e <= 240 && lo.loopOut.s < lo.loopOut.e && lo.startPos <= lo.loopOut.s && lo.startPos + lo.lenFile > 239, 'a steady outro is looped so a long blend still gets its full length');
const nlo = planTransition(fading, inc, 0.35, 'smooth', vibeOf('smooth'), 100, { playing: { entryPos: 0, playLen: null } });
ok(nlo.loopOut === null && nlo.startPos + nlo.lenFile <= 240, 'a fading outro is never looped: the blend fits in what is left');

// ── tempo meeting keeps beats together ──
{
  const Tout = 124, Tinc = 131; let worst = 0;
  const p0 = Tout / Tinc - 1;                       // the incoming deck's pitch when it starts, matched to the outgoing tempo
  for (let i = 0; i <= 50; i++) { const u = i / 50, T = Tout + (Tinc - Tout) * 0.5 * ride(u); worst = Math.max(worst, Math.abs(T / Tout - 1), Math.abs(T / Tinc - 1 - p0)); }
  ok(worst < 0.03, `each deck's tempo changes by at most ${(worst * 100).toFixed(1)} % during the blend (the incoming deck alone would have to move ${(Math.abs(p0) * 100).toFixed(1)} % afterwards)`);
}

if (fails) throw new Error(`${fails} move test(s) failed`);
console.log('move tests passed');
