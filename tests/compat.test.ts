import { bandOf, scoreCompat, scoreLibrary } from '../src/audio/compat';
import type { Analysis, TrackRecord } from '../src/types';

let fail = 0;
const check = (n: string, ok: boolean, i = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  ${i}`); if (!ok) fail++; };

function an(bpm: number, o: Partial<Analysis> = {}): Analysis {
  const dur = o.duration ?? 240, n = Math.ceil(dur / 0.5);
  return {
    version: 3, duration: dur, bpm, beatConfidence: 0.9, firstBeat: 0.4, downbeat: 0.4, camelot: '8A', keyName: 'A minor', keyConfidence: 0.8,
    energy: 0.6, loudnessDb: -12, peak: 0.9, normGain: 1, trimStart: 0.5, trimEnd: dur - 1, introEnd: 32, outroStart: dur - 40,
    energyCurve: new Array(n).fill(0.6), bassCurve: new Array(n).fill(0.6), vocalCurve: new Array(n).fill(0.1), vocalness: 0.1, peaks: [], ...o,
  };
}
const tr = (id: string, a?: Analysis, genre = 'House'): TrackRecord => ({
  id, fileName: id, title: id, artist: '', album: '', genre, duration: a?.duration ?? 240, mime: '', size: 0, addedAt: 0, analysis: a, status: 'ready', persisted: false,
});

const base = tr('base', an(124));
const twin = scoreCompat(base, tr('twin', an(124)));
check('near-identical tracks score excellent', (twin.total ?? 0) >= 85 && twin.band === 'excellent', String(twin.total));

const farBpm = scoreCompat(base, tr('far', an(160)));
check('distant BPM is penalised', (farBpm.parts.find((p) => p.id === 'bpm')!.score ?? 100) < 25 && (farBpm.total ?? 100) <= 55 && farBpm.band !== 'strong', String(farBpm.total));

const half = scoreCompat(tr('a', an(70)), tr('b', an(140)));
check('half/double time counts as matching tempo', half.parts.find((p) => p.id === 'bpm')!.score === 100, String(half.parts[0].score));

const clash = scoreCompat(base, tr('c', an(124, { camelot: '2B' })));
check('clashing key lowers the score', (clash.parts.find((p) => p.id === 'key')!.score ?? 100) < 25 && (clash.total ?? 100) <= 65 && clash.band !== 'excellent', String(clash.total));
const adj = scoreCompat(base, tr('d', an(124, { camelot: '9A' })));
check('adjacent key is good, not perfect', adj.parts.find((p) => p.id === 'key')!.score === 90);

const jump = scoreCompat(base, tr('e', an(124, { energy: 0.98 })));
check('huge energy jump costs points', (jump.parts.find((p) => p.id === 'energy')!.score ?? 100) < 70, String(jump.parts.find((p) => p.id === 'energy')!.score));

const unanalysed = scoreCompat(base, tr('u'));
check('unanalysed track has no score (not a made-up one)', unanalysed.total === null && unanalysed.band === 'unknown');

const noKey = scoreCompat(base, tr('k', an(124, { camelot: null })));
check('missing key is left out, weights renormalised', noKey.parts.find((p) => p.id === 'key')!.score === null && (noKey.total ?? 0) >= 85, String(noKey.total));

const noGenre = scoreCompat(base, tr('g', an(124), ''));
check('missing genre tag is excluded, not penalised', noGenre.parts.find((p) => p.id === 'genre')!.score === null && (noGenre.total ?? 0) >= 85);

const vocal = tr('vv', an(124, { vocalCurve: new Array(480).fill(0.9) }));
const vocalBase = tr('vb', an(124, { vocalCurve: new Array(480).fill(0.9) }));
check('vocals on both sides of the mix are flagged', (scoreCompat(vocalBase, vocal).parts.find((p) => p.id === 'vocal')!.score ?? 100) < 40);

// transition opportunity beats raw compatibility
const noWindow = tr('x', an(124, { introEnd: 2 }));          // ~perfect match but nowhere to enter
const roomy = tr('y', an(138));                               // 11 % tempo gap, plenty of room
const lib = scoreLibrary(base, [base, noWindow, roomy]);
const cx = lib.scores.get('x')!, cy = lib.scores.get('y')!;
check('setup: raw total of the no-window track is higher', (cx.total ?? 0) > (cy.total ?? 0), `${cx.total} vs ${cy.total}`);
check('best overall prefers the track with a real transition window', lib.best.overall === 'y', `${lib.best.overall}`);
check('reference track is never recommended to itself', !lib.scores.has('base'));

check('colour bands', bandOf(90) === 'excellent' && bandOf(85) === 'excellent' && bandOf(84) === 'strong' && bandOf(70) === 'strong' && bandOf(69) === 'possible' && bandOf(50) === 'possible' && bandOf(49) === 'poor');
check('summary is generated from real parts', /Excellent match/.test(twin.summary) && /key/.test(twin.summary), twin.summary);

if (fail) { console.error(`${fail} FAILED`); throw new Error('tests failed'); }
