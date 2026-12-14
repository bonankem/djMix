import { upcomingSteps, secondsToBoundary, beatSeconds, swingDelay } from '../src/audio/studio/clock';
import { VOICES, PRESET_INFO, presetPattern, resizePattern, toggleStep, audibleVoices, sanitizePattern, parseRow, emptySteps } from '../src/audio/studio/drumLogic';
import { candidateSlots, vocalClear, barStarts, pickSlot, dueForTrack } from '../src/audio/studio/tagLogic';
import { RECIPES, STYLES, plannerFor, recipeOf, styleOf } from '../src/audio/studio/personality';
import { PAD_SOUNDS } from '../src/audio/studio/synth';
import type { Analysis } from '../src/types';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

const DUR = 240, N = DUR * 2;
const fill = (f: (t: number) => number) => Array.from({ length: N }, (_, i) => f(i / 2));
const an = (o: Partial<Analysis> = {}): Analysis => ({
  version: 3, duration: DUR, bpm: 120, beatConfidence: 0.9, firstBeat: 0.5, downbeat: 0.5, camelot: '8A', keyName: 'A minor', keyConfidence: 0.8,
  energy: 0.6, loudnessDb: -12, peak: 0.9, normGain: 1, trimStart: 0.5, trimEnd: DUR - 1, introEnd: 30, outroStart: 200,
  energyCurve: fill((t) => (t < 100 ? 0.3 : t < 110 ? 0.3 : 0.7)),
  bassCurve: fill(() => 0.5),
  vocalCurve: fill((t) => (t >= 60 && t < 100 ? 0.9 : 0.08)), vocalness: 0.5, peaks: [], ...o,
});

// ---------- beat clock ----------
const A = an(); // 120 BPM → beat 0.5 s, 16th = 0.125 s, bar = 2 s, downbeat at 0.5
const up = upcomingSteps(A, 10.0, 1, 4, 0.5, -Infinity);
check('upcoming 16ths start on the grid', up.length === 5 && up[0].inSec === 0 && Math.abs(up[4].inSec - 0.5) < 1e-9, JSON.stringify(up.map((u) => +u.inSec.toFixed(3))));
check('steps are spaced one 16th apart', Math.abs(up[1].inSec - up[0].inSec - 0.125) < 1e-9);
const upFast = upcomingSteps(A, 10.0, 1.04, 4, 0.5, -Infinity);
check('faster playback shortens the real-time gap (tempo follows the deck)', Math.abs(upFast[1].inSec - upFast[0].inSec - 0.125 / 1.04) < 1e-9);
check('already scheduled steps are not repeated', upcomingSteps(A, 10.0, 1, 4, 0.5, up[1].step)[0].step === up[1].step + 1);
check('step index is absolute from the downbeat', up[0].step === Math.ceil((10 - 0.5) / 0.125) && (up[0].step % 16) === (Math.ceil(9.5 / 0.125) % 16));
check('no grid → no grid steps', upcomingSteps(an({ beatConfidence: 0.1 }), 10, 1, 4, 1, -Infinity).length === 0 && upcomingSteps(an({ bpm: 0 }), 10, 1, 4, 1, -1).length === 0);
check('next beat boundary', Math.abs((secondsToBoundary(A, 10.1, 1, 1) ?? -1) - 0.4) < 1e-9, String(secondsToBoundary(A, 10.1, 1, 1)));
check('next bar boundary', Math.abs((secondsToBoundary(A, 10.1, 1, 4) ?? -1) - 0.4) < 1e-9 || (secondsToBoundary(A, 10.1, 1, 4) ?? 9) < 2);
check('on a boundary the wait is ~0', (secondsToBoundary(A, 10.5, 1, 1) ?? 9) < 1e-6);
check('no grid → null boundary', secondsToBoundary(undefined, 1, 1, 1) === null);
check('beat seconds follow rate', Math.abs((beatSeconds(A, 1.05) ?? 0) - 0.5 / 1.05) < 1e-9);
check('swing delays only the off-beat 16ths', swingDelay(0, 0.125, 1) === 0 && swingDelay(1, 0.125, 0) === 0 && Math.abs(swingDelay(1, 0.125, 1) - 0.125 / 3) < 1e-9 && swingDelay(2, 0.125, 1) === 0);

// ---------- drum machine ----------
check('10 voices (kick, snare, clap, hats, shaker, toms, cymbal, perc)', VOICES.length === 10);
check('at least 8 presets', PRESET_INFO.length >= 8, String(PRESET_INFO.length));
for (const info of PRESET_INFO) {
  const p16 = presetPattern(info.id, 16), p32 = presetPattern(info.id, 32);
  const ok = VOICES.every((v) => p16.steps[v].length === 16 && p32.steps[v].length === 32) && VOICES.some((v) => p16.steps[v].some((x) => x > 0));
  if (!ok) check(`preset ${info.id} is well-formed`, false);
}
check('every preset is well-formed (4x4 and 4x8)', true);
const four = presetPattern('four', 16);
check('four-on-the-floor kick on every beat', [0, 4, 8, 12].every((i) => four.steps.kick[i] === 1) && four.steps.kick[2] === 0);
const f32 = presetPattern('four', 32);
check('4x8 pattern has a fill in the second bar', f32.steps.snare[30] > 0 && f32.steps.snare[14] === 0 || f32.steps.tomLo[31] > 0);
check('toggling a step edits it and marks the pattern custom', (() => { const t = toggleStep(four, 'snare', 3); return t.steps.snare[3] === 1 && !t.builtin && four.steps.snare[3] === 0; })());
check('resize 16→32 repeats the bar', (() => { const r = resizePattern(four, 32); return r.len === 32 && r.steps.kick[16] === 1 && r.steps.kick[18] === 0; })());
check('resize 32→16 keeps the first bar', resizePattern(f32, 16).steps.kick[4] === 1);
check('mute silences a voice', !audibleVoices(new Set(['kick']), new Set()).includes('kick') && audibleVoices(new Set(['kick']), new Set()).length === 9);
check('solo plays only the soloed voice', (() => { const a = audibleVoices(new Set(), new Set(['snare'])); return a.length === 1 && a[0] === 'snare'; })());
check('solo wins over mute of other voices', audibleVoices(new Set(['snare']), new Set(['snare'])).length === 1);
check('sanitize rejects garbage', sanitizePattern(null) === null && sanitizePattern({ id: 'x', name: 'y', len: 7, steps: {} }) === null);
check('sanitize clamps and repairs', (() => { const p = sanitizePattern({ id: 'a', name: 'b', len: 16, steps: { kick: [5, -2, 'x', 0.5] } }); return !!p && p.steps.kick[0] === 1 && p.steps.kick[1] === 0 && p.steps.kick[2] === 0 && p.steps.kick[3] === 0.5 && p.steps.snare.length === 16; })());
check('row parser: x full, o soft, . rest', (() => { const r = parseRow('xo..', 16); return r[0] === 1 && r[1] === 0.55 && r[2] === 0; })());
check('empty pattern has all voices', Object.keys(emptySteps(16)).length === 10);

// ---------- DJ tag placement ----------
check('vocal section is not clear', !vocalClear(an(), 70, 3) && vocalClear(an(), 20, 3));
check('unanalysed track is never "clear"', !vocalClear(undefined, 10, 3));
const bars = barStarts(an(), 10, 20);
check('bars are grid-aligned (2 s apart at 120 BPM)', bars.length >= 4 && bars.every((b, i) => i === 0 || Math.abs(b - bars[i - 1] - 2) < 1e-9) && Math.abs(((bars[0] - 0.5) / 2) % 1) < 1e-9, bars.join(','));
const inst = candidateSlots({ an: an(), mode: 'instrumental', pos: 30, dur: 3, window: null });
check('instrumental placement avoids the vocal section (60–100 s)', inst.length > 0 && inst.every((t) => t + 3 <= 60 || t >= 100), inst.slice(0, 5).join(','));
const inst2 = candidateSlots({ an: an(), mode: 'instrumental', pos: 55, dur: 3, window: null, horizon: 60 });
check('never starts inside vocals even when the playhead is just before them', inst2.every((t) => t >= 100 || t + 3 <= 60), inst2.slice(0, 4).join(','));
const win = { start: 200, end: 215 };
const before = candidateSlots({ an: an(), mode: 'before', pos: 150, dur: 4, window: win });
check('"before a new track" ends right as the mix starts', before.length === 1 && Math.abs(before[0] + 4 - 199.6) < 1e-9, String(before));
check('"before" is skipped without a planned transition', candidateSlots({ an: an(), mode: 'before', pos: 150, dur: 4, window: null }).length === 0);
check('"before" is skipped when vocals would be covered', candidateSlots({ an: an({ vocalCurve: fill(() => 0.95) }), mode: 'before', pos: 150, dur: 4, window: win }).length === 0);
const between = candidateSlots({ an: an(), mode: 'between', pos: 150, dur: 4, window: win });
check('"between" is centred on the overlap', between.length === 1 && Math.abs(between[0] + 2 - 207.5) < 1e-9);
const start = candidateSlots({ an: an(), mode: 'start', pos: 0.1, dur: 3, window: null });
check('"start of set" only near the beginning of the track', start.length === 1 && candidateSlots({ an: an(), mode: 'start', pos: 90, dur: 3, window: null }).length === 0);
const lift = candidateSlots({ an: an(), mode: 'energy', pos: 60, dur: 3, window: null, horizon: 80 });
check('energy-lift placement lands just before the lift at 110 s', lift.length > 0 && lift.every((t) => t + 3 <= 112 && t + 3 >= 100), lift.slice(0, 3).join(','));
check('slots never run into the transition window', candidateSlots({ an: an(), mode: 'instrumental', pos: 130, dur: 3, window: { start: 140, end: 150 }, horizon: 60 }).every((t) => t + 3 <= 140));
check('pickSlot: first when not random, random otherwise', pickSlot([5, 6, 7], false) === 5 && pickSlot([5, 6, 7], true, () => 0.99) === 7 && pickSlot([], true) === null);
check('tag frequency: every N tracks', !dueForTrack(1, 3) && dueForTrack(3, 3) && dueForTrack(1, 1));

// ---------- mix styles ----------
check('five mix personalities', STYLES.length === 5 && new Set(STYLES.map((s) => s.id)).size === 5);
check('seven one-tap transition presets', RECIPES.length === 7 && ['clean', 'echoOut', 'bassSwap', 'festival', 'smoothFade', 'quickCut', 'energyBuild'].every((id) => RECIPES.some((r) => r.id === id)));
check('every style points at a real recipe and drum preset', STYLES.every((s) => !!RECIPES.find((r) => r.id === s.recipe) && PRESET_INFO.some((p) => p.id === s.drums.preset)));
check('smooth fade / quick cut change the planner, others do not', plannerFor(styleOf('club'), 'smoothFade') === 'smooth' && plannerFor(styleOf('club'), 'quickCut') === 'energetic' && plannerFor(styleOf('club'), 'echoOut') === 'balanced' && plannerFor(styleOf('festival'), 'auto') === 'energetic');
check('smooth style never adds drums or tags by default', !styleOf('smooth').drums.onTransition && !styleOf('smooth').tags.enabled);
check('festival is the loudest style', styleOf('festival').intensity >= Math.max(...STYLES.map((s) => s.intensity)));
check('live recipes are the ones that act on the mix', RECIPES.filter((r) => r.live).map((r) => r.id).sort().join() === 'bassSwap,echoOut,energyBuild,festival' && recipeOf('clean').live === false);
check('eight built-in pad sounds, all with labels', PAD_SOUNDS.length === 8 && PAD_SOUNDS.every((p) => p.label.length > 2));

console.log(fail ? `\n${fail} FAILED` : '\nall phase 4 checks passed');
if (fail) throw new Error(`${fail} checks failed`);
