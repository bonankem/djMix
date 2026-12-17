import { planTransition, introBlendBeats, settlesAfter, vibeOf } from '../src/audio/dj/autoplan';
import type { Analysis } from '../src/types';

let fails = 0;
const ok = (c: boolean, m: string) => { if (!c) { fails++; console.error('FAIL:', m); } else console.log('ok  ', m); };
const an = (bpm: number, dur: number, over: Partial<Analysis> = {}): Analysis => ({
  version: 1, duration: dur, bpm, beatConfidence: 0.8, firstBeat: 0.35, downbeat: 0.35, camelot: '8A', keyName: 'Am', keyConfidence: 0.7, energy: 0.5, loudnessDb: -14, peak: 0.9,
  normGain: 1, trimStart: 0.35, trimEnd: dur, introEnd: 15, outroStart: dur - 30, energyCurve: [], bassCurve: [], vocalCurve: [], vocalness: 0.2, peaks: [], ...over,
} as Analysis);
const g = (a: Analysis) => ({ bpm: a.bpm, downbeat: a.downbeat });
const bl = 60 / 120;

// ── intro-matched blends ──
const B16 = an(120, 200, { trimStart: 0.35, introEnd: 0.35 + 16 * bl });     // a 16-beat intro
const B32 = an(120, 200, { trimStart: 0.35, introEnd: 0.35 + 32 * bl });
const B8 = an(120, 200, { trimStart: 0.35, introEnd: 0.35 + 8 * bl });
const B60 = an(120, 200, { trimStart: 0.35, introEnd: 0.35 + 60 * bl });
ok(introBlendBeats(B16, g(B16), 0.35, 32) === 16, 'a 16-beat intro gives a 16-beat blend');
ok(introBlendBeats(B32, g(B32), 0.35, 32) === 32, 'a 32-beat intro gives a 32-beat blend');
ok(introBlendBeats(B8, g(B8), 0.35, 32) === 8, 'a short 8-beat intro gives an 8-beat blend');
ok(introBlendBeats(B32, g(B32), 0.35, 16) === 16, 'the style is a ceiling: a long intro never stretches a 16-beat style');
ok(introBlendBeats(B60, g(B60), 0.35, 32) === null, 'an intro far longer than a phrase gives no hint');
ok(introBlendBeats(B32, g(B32), 60, 32) === null, 'entering mid-song (past the intro) gives no hint');
ok(introBlendBeats(B32, null, 0.35, 32) === null && introBlendBeats(undefined, null, 0, 32) === null, 'no beat grid, no hint');

const out = { analysis: an(120, 300), dur: 300, rate: 1, pos: 100 };
const plan = (B: Analysis) => planTransition(out, { analysis: B, dur: 200, rate: 1, pos: 0 }, 0.35, 'smooth', vibeOf('smooth'), 100, { move: 'blend', rng: () => 0.5 });
const p16 = plan(B16), p32 = plan(B32);
ok(p16.beatMatch && Math.abs(p16.lenFile - 16 * bl) < 1e-6 && /intro/.test(p16.text), 'plan: smooth style shortened to the 16-beat intro, and says so');
ok(Math.abs(p32.lenFile - 32 * bl) < 1e-6, 'plan: a 32-beat intro keeps the full smooth blend');

// ── leaving where the song settles ──
const bumpy = an(120, 300, { energyCurve: Array.from({ length: 600 }, (_, i) => (i < 160 ? 0.4 + i / 800 : i < 240 ? 0.9 : 0.3)), bassCurve: Array.from({ length: 600 }, (_, i) => (i < 240 ? 0.7 : 0.2)) });
ok(settlesAfter(bumpy, 120) > 0.4, 'energy and bass falling away after a peak: settles (' + settlesAfter(bumpy, 120).toFixed(2) + ')');
ok(settlesAfter(bumpy, 72) < 0, 'energy rising after this point: does not settle (' + settlesAfter(bumpy, 72).toFixed(2) + ')');
ok(settlesAfter(an(120, 300), 100) === 0, 'no curves, no opinion');

if (fails) throw new Error(`${fails} understanding test(s) failed`);
console.log('\nall understanding tests passed');
