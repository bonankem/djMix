import { inFolder } from '../src/lib/library';
import { scopedTracks } from '../src/store/usePlayScope';
import { planTransition } from '../src/audio/transition';
import type { Analysis, TrackRecord } from '../src/types';

let fails = 0;
const ok = (c: boolean, m: string) => { if (!c) { fails++; console.error('FAIL:', m); } else console.log('ok  ', m); };
const t = (id: string, collection: string, folder: string): TrackRecord => ({ id, fileName: id + '.mp3', title: id, artist: '', album: '', genre: '', duration: 200, mime: 'audio/mpeg', size: 1, addedAt: 0, status: 'ready', persisted: true, collection, folder } as TrackRecord);
const lib: Record<string, TrackRecord> = {};
for (const x of [t('a', 'Party', 'Amapiano'), t('b', 'Party', 'Amapiano/Vol 2'), t('c', 'Party', 'Afrobeats'), t('d', 'Slow', ''), t('e', '', '')]) lib[x.id] = x;

ok(inFolder(lib.a, ['Party']) && inFolder(lib.a, ['Party', 'Amapiano']) && !inFolder(lib.a, ['Party', 'Afrobeats']), 'a song is in its folder and every parent');
ok(inFolder(lib.b, ['Party', 'Amapiano']), 'sub-folders count as part of the folder');
ok(!inFolder(lib.a, ['Party', 'Amapiano', 'Vol 2']), 'a parent folder song is not in a child folder');
ok(inFolder(lib.e, ['Imported files']), 'individually imported songs live under "Imported files"');
ok(Object.keys(scopedTracks(lib, ['Party', 'Amapiano'])).sort().join() === 'a,b', 'the scope keeps only the chosen folder');
ok(scopedTracks(lib, null) === lib, 'no scope: the whole library, untouched');
ok(Object.keys(scopedTracks(lib, ['Nope'])).length === 0, 'an unknown folder selects nothing');

// the Player's planner: shaped overlaps only when asked, never for skip / jump
const an = (bpm: number, over: Partial<Analysis> = {}): Analysis => ({ version: 1, duration: 240, bpm, beatConfidence: 0.8, firstBeat: 0.35, downbeat: 0.35, camelot: '8A', keyName: 'Am', keyConfidence: 0.7, energy: 0.5, loudnessDb: -14, peak: 0.9, normGain: 1, trimStart: 0.35, trimEnd: 240, introEnd: 15, outroStart: 210, energyCurve: [], bassCurve: [], vocalCurve: [], vocalness: 0.2, peaks: [], ...over } as Analysis);
const rec = (id: string, a: Analysis): TrackRecord => ({ ...t(id, 'x', ''), analysis: a, duration: a.duration });
let seed = 5; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const base = { fromPos: 100, rateA: 1, personality: 'balanced' as const, tempoMatch: true, eqMix: true, keyAware: true, mode: 'auto' as const };
const A = rec('A', an(124)), B = rec('B', an(131)), D = rec('D', an(124, { camelot: '2B' }));
ok(planTransition({ ...base, a: A, b: B }).shaped !== true, 'without the flag the planner is exactly as before (no shaped overlap)');
const p = planTransition({ ...base, a: A, b: B, moves: true, rng });
ok(p.shaped === true && p.meet === 0.5 && !!p.vary, 'beat-matched auto mix: shaped curves and tempo meeting');
ok(planTransition({ ...base, a: A, b: B, moves: true, mode: 'skip' }).shaped !== true && planTransition({ ...base, a: A, b: B, moves: true, mode: 'jump' }).shaped !== true, 'skip and jump keep the quick classic fade');
ok(planTransition({ ...base, a: A, b: B, moves: true, eqMix: false, rng }).shaped !== true, 'EQ mixing off: no shaped overlap');
let filt = 0; for (let i = 0; i < 100; i++) if (planTransition({ ...base, a: A, b: D, moves: true, rng }).move === 'filter') filt++;
let filtFit = 0; for (let i = 0; i < 100; i++) if (planTransition({ ...base, a: A, b: rec('C', an(125)), moves: true, rng }).move === 'filter') filtFit++;
ok(filt > filtFit && filt > 40, `clashing keys use the filter sweep more often (${filt} vs ${filtFit} of 100)`);

if (fails) throw new Error(`${fails} scope test(s) failed`);
console.log('scope tests passed');
