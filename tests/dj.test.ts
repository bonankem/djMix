import { planTransition, rankCandidates, vibeOf, matchPitch, VIBES, chooseShape, choosePlayLen } from '../src/audio/dj/autoplan';
import { marksBetween, phaseDiff, beatLoop, rangeFor, snapToBeat } from '../src/audio/dj/grid';
import { pickSafeDeck, isLive, xfGains } from '../src/audio/dj/safe';
import { affinity, lengthBias, playableAsSong, profileOf, vocalClash } from '../src/audio/dj/intel';
import type { Analysis, TrackRecord } from '../src/types';

let fails = 0;
const ok = (c: boolean, m: string) => { if (!c) { fails++; console.error('FAIL:', m); } else console.log('ok  ', m); };

const an = (bpm: number, dur: number, over: Partial<Analysis> = {}): Analysis => ({
  version: 1, duration: dur, bpm, beatConfidence: 0.8, firstBeat: 0.35, downbeat: 0.35, camelot: '8A', keyName: 'Am', keyConfidence: 0.7, energy: 0.5, loudnessDb: -14, peak: 0.9,
  normGain: 1, trimStart: 0.35, trimEnd: dur, introEnd: 15, outroStart: dur - 30, energyCurve: [], bassCurve: [], vocalCurve: [], vocalness: 0.2, peaks: [], ...over,
} as Analysis);
const rec = (id: string, a?: Analysis, genre = '', artist = id): TrackRecord => ({ id, fileName: id + '.mp3', title: id, artist, album: '', genre, duration: a?.duration ?? 200, mime: 'audio/mpeg', size: 1, addedAt: 0, analysis: a, status: a ? 'ready' : 'queued', persisted: true } as TrackRecord);

// grid maths
const g = { bpm: 120, downbeat: 0.5 };
ok(marksBetween(g, 0, 4).filter((m) => m.kind === 'phrase').length === 1, 'one 16-beat phrase mark in 4 s at 120 BPM');
ok(Math.abs(snapToBeat(g, 1.02) - 1.0) < 1e-9, 'snap to nearest beat');
ok(Math.abs(beatLoop(g, 1.0, 4).e - 3.0) < 1e-9, '4-beat loop = 2 s at 120 BPM');
ok(Math.abs(phaseDiff(g, 1.0, g, 1.1) + 0.2) < 1e-9, 'phase difference is in beats');
ok(rangeFor(0.07) === 0.08 && rangeFor(0.3) === 0.5, 'pitch range selection');
ok(xfGains(0, 'smooth').A === 1 && Math.abs(xfGains(0.5, 'smooth').A - xfGains(0.5, 'smooth').B) < 1e-9, 'crossfader curve');
const live = { loaded: true, playing: true, audible: 1 }, idle = { loaded: true, playing: false, audible: 0 };
ok(isLive(live) && !isLive(idle) && pickSafeDeck(live, idle, null) === 'B', 'safe deck is the one that is not live');

// transition plan: 124 -> 126 BPM, outgoing 200 s track at position 100 s
const out = { analysis: an(124, 200), dur: 200, rate: 1, pos: 100 };
const inc = { analysis: an(126, 180), dur: 180, rate: 1, pos: 0 };
const p = planTransition(out, inc, 0.35, 'standard', vibeOf('balanced'));
ok(p.beatMatch && Math.abs(p.pitch - (124 / 126 - 1)) < 1e-6, 'incoming tempo is matched to the outgoing deck');
ok(p.startPos > 100 && p.startPos + p.lenFile <= 200, 'blend starts later and finishes inside the track');
ok(p.anchor === 'phrase', 'start is on a phrase boundary');
const beats = (p.startPos - 0.35) / (60 / 124);
ok(Math.abs(beats / 16 - Math.round(beats / 16)) < 1e-6, 'phrase boundary is on the 16-beat grid');
ok(Math.abs(p.lenFile - 16 * (60 / 124)) < 1e-6, 'standard blend lasts 16 beats');
ok(p.bassSwap, 'beat-matched blend swaps the bass');

// no tempo match (90 vs 128 BPM): plain crossfade, no pitch change
const far = planTransition(out, { analysis: an(90, 180), dur: 180, rate: 1, pos: 0 }, 0, 'auto', vibeOf('balanced'));
ok(!far.beatMatch && far.pitch === 0 && !far.bassSwap, 'distant tempos are not beat-matched');
ok(matchPitch(out, { analysis: an(90, 180), dur: 180, rate: 1, pos: 0 }) === null, 'matchPitch refuses > 8 %');

// nearly finished track: blend fits in what is left
const late = planTransition({ ...out, pos: 196 }, inc, 0.35, 'smooth', vibeOf('smooth'));
ok(late.startPos + late.lenFile <= 200 && late.startPos >= 196, 'a nearly finished track still gets a blend that fits');

// no analysis on the incoming track: safe plain handover
const blind = planTransition(out, { analysis: undefined, dur: 180, rate: 1, pos: 0 }, 0, 'auto', vibeOf('party'));
ok(!blind.beatMatch && blind.startPos + blind.lenFile <= 200, 'unanalysed incoming track gets a plain crossfade');

// choosing the next track
const lib: Record<string, TrackRecord> = {};
for (const t of [rec('cur', an(124, 200)), rec('close', an(125, 200, { energy: 0.55 })), rec('far', an(80, 200, { camelot: '3B', energy: 0.9 })), rec('afro', an(100, 200, { camelot: '9A', energy: 0.6 }), 'Afrobeats'), rec('raw')]) lib[t.id] = t;
const bal = rankCandidates(lib.cur, lib, { history: [], exclude: new Set(), vibe: vibeOf('balanced'), energy: 0.55 });
ok(bal[0].id === 'close', 'balanced: close tempo, adjacent key, similar energy wins');
ok(bal.every((x) => x.id !== 'cur'), 'never picks the playing track');
ok(bal[bal.length - 1].id === 'raw' || bal.findIndex((x) => x.id === 'raw') > bal.findIndex((x) => x.id === 'close'), 'unanalysed tracks rank below analysed ones');
const afro = rankCandidates(lib.cur, lib, { history: [], exclude: new Set(), vibe: vibeOf('afrobeats'), energy: 0.62 });
ok(afro[0].id === 'afro' && afro[0].vibeMatch, 'afrobeats vibe prefers the tagged track');
ok(/124→100 BPM/.test(afro[0].reason) && /Afrobeats/.test(afro[0].reason), 'reason is built from real data');
const ex = rankCandidates(lib.cur, lib, { history: [], exclude: new Set(['close']), vibe: vibeOf('balanced'), energy: 0.55 });
ok(ex.every((x) => x.id !== 'close'), 'excluded (failed / skipped) tracks are never offered');
ok(VIBES.length === 10 && !!vibeOf('club') && !!vibeOf('vibes'), 'ten personalities incl. club and vibes');

// flexible song length and entry point
let seed = 7; const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const bigA = an(124, 240, { introEnd: 30, outroStart: 200, trimEnd: 238, energyCurve: Array.from({ length: 480 }, (_, i) => (i > 300 && i < 360 ? 0.9 : 0.4)) });
const lens = Array.from({ length: 40 }, () => choosePlayLen(vibeOf('balanced'), 0.55, 'auto', rng) as number);
ok(Math.max(...lens) - Math.min(...lens) > 30, 'song lengths vary from song to song');
ok(choosePlayLen(vibeOf('balanced'), 0.55, 'full', rng) === null, 'Full songs plays to the end');
ok(lens.every((l) => l >= 35 && l <= 300), 'song lengths stay within sensible bounds');
const kinds = new Set(Array.from({ length: 60 }, () => chooseShape(bigA, 240, vibeOf('party'), 0.8, 'auto', null, rng).entryKind));
ok(kinds.size >= 3, 'songs enter at different kinds of points, not always the start (' + [...kinds].join(',') + ')');
const sh = Array.from({ length: 60 }, () => chooseShape(bigA, 240, vibeOf('party'), 0.8, 'auto', 'start', rng));
ok(sh.every((x) => x.entryPos >= 0 && 240 - x.entryPos >= 45), 'the entry point always leaves enough song to play');
ok(chooseShape(an(124, 60), 60, vibeOf('party'), 0.8, 'auto', null, rng).entryKind === 'start', 'short songs just start');
const short = planTransition({ analysis: an(124, 240, { outroStart: 200, trimEnd: 238 }), dur: 240, rate: 1, pos: 20 }, inc, 0.35, 'standard', vibeOf('balanced'), 20, { playing: { entryPos: 0.35, playLen: 70 }, entry: { entryPos: 60, entryLabel: 'the drop' } });
ok(short.startPos > 55 && short.startPos < 95, 'hand-over happens after the planned length (' + short.startPos.toFixed(1) + ' s), not at the end of the song');
ok(short.inPos === 60 && /the drop/.test(short.text), 'the incoming song enters where it was told to');
const full = planTransition({ analysis: an(124, 240, { outroStart: 200, trimEnd: 238 }), dur: 240, rate: 1, pos: 20 }, inc, 0.35, 'standard', vibeOf('balanced'), 20, { playing: { entryPos: 0.35, playLen: null } });
ok(full.startPos > 200, 'Full songs hands over near the end');

// music intelligence from keywords, artists and version words
const R = (id: string, title: string, artist: string, genre = '', fileName = id + '.mp3'): TrackRecord => ({ ...rec(id, an(110, 200)), title, artist, genre, fileName });
const kab = profileOf(R('k1', 'Amapiano Anthem', 'Kabza De Small'));
ok(kab.primary === 'amapiano', 'amapiano recognised from a known artist and a keyword (' + kab.primary + ')');
const burna = profileOf(R('b1', 'Last Last', 'Burna Boy'));
ok(burna.primary === 'afrobeats', 'afrobeats recognised from the artist alone');
ok(affinity(burna, kab).score > affinity(burna, profileOf(R('r1', 'Wonderwall', 'Oasis', 'Rock'))).score, 'afrobeats flows into amapiano better than into rock');
ok(profileOf(R('x1', 'Drum Loop 120 bpm', 'Sample Pack')).flags.tool && !playableAsSong(profileOf(R('x1', 'Drum Loop 120 bpm', 'Sample Pack'))), 'loops and tools are never played as songs');
ok(profileOf(R('x2', 'Song (Acapella)', 'A')).flags.acapella, 'acapella version detected');
ok(lengthBias(profileOf(R('x3', 'Track (Extended Mix)', 'A'))) > 1 && lengthBias(profileOf(R('x4', 'Track (Radio Edit)', 'A'))) < 1, 'extended mixes play longer, radio edits shorter');
ok(profileOf(R('x5', 'Smooth Operator', 'Sade (90s throwback)')).era === '90s', 'era read from keywords');
const lib2: Record<string, TrackRecord> = {};
for (const t of [R('cur', 'Last Last', 'Burna Boy', 'Afrobeats'), R('a1', 'Calm Down', 'Rema', 'Afrobeats'), R('a2', 'Rock Anthem', 'Some Band', 'Rock'), R('a3', 'Piano Loop', 'Pack', 'Loops')]) lib2[t.id] = { ...t, analysis: an(100, 200) };
const rk = rankCandidates(lib2.cur, lib2, { history: [], exclude: new Set(), vibe: vibeOf('afrobeats'), energy: 0.6 });
ok(rk.every((x) => x.id !== 'a3'), 'a loop/tool track is never offered as the next song');
ok(rk[0].id === 'a1' && /afrobeats/.test(rk[0].reason), 'next song chosen by genre keywords with a real reason: ' + rk[0].reason);
ok(vocalClash(an(120, 200, { vocalness: 0.8, vocalCurve: new Array(400).fill(0.8) }), an(120, 200, { vocalness: 0.8, vocalCurve: new Array(400).fill(0.8) })) > 0.9, 'two vocal-heavy ends clash');

if (fails) throw new Error(`${fails} dj test(s) failed`);
console.log('dj tests passed');
