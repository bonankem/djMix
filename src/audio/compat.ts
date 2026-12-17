import type { Analysis, TrackRecord } from '../types';
import { CURVE_STEP, genreOf } from '../types';
import { camelotDistance } from './camelot';

/**
 * Compatibility of candidate B as the track that follows A (0-100). Every component is computed from the stored audio
 * analysis (or the file's tags, for genre); a component with no data is left out and the remaining weights are
 * renormalised, so unknown data never inflates or deflates a score by pretending to be something.
 *
 * Ranking ("best overall") additionally scales by transition-window quality, so a 90 % track that has nowhere
 * clean to enter can rank below an 86 % track with a perfect window.
 */

export type CompatId = 'bpm' | 'key' | 'energy' | 'window' | 'vocal' | 'grid' | 'genre' | 'loudness';
export interface CompatPart { id: CompatId; label: string; score: number | null; note: string; weight: number }
export interface Compat {
  trackId: string;
  /** 0-100, or null when either track has not been analysed yet */
  total: number | null;
  /** total scaled by transition-window quality; used to pick the best next track */
  rank: number;
  parts: CompatPart[];
  band: 'excellent' | 'strong' | 'possible' | 'poor' | 'unknown';
  summary: string;
  /** Tempo adjustment the engine would apply to B (percent), after half/double-time normalisation. */
  tempoShiftPct: number | null;
  /** seconds of usable overlap between A's outro and B's intro */
  windowSec: number | null;
}

export const BAND_RANGES = { excellent: 85, strong: 70, possible: 50 } as const;
export function bandOf(total: number | null): Compat['band'] {
  if (total === null) return 'unknown';
  return total >= BAND_RANGES.excellent ? 'excellent' : total >= BAND_RANGES.strong ? 'strong' : total >= BAND_RANGES.possible ? 'possible' : 'poor';
}

const clamp = (x: number, a = 0, b = 100) => Math.min(b, Math.max(a, x));
const WEIGHTS: Record<CompatId, number> = { bpm: 0.22, key: 0.18, energy: 0.14, window: 0.14, vocal: 0.10, grid: 0.10, genre: 0.07, loudness: 0.05 };

const hasBeat = (a?: Analysis) => !!a && a.bpm > 0 && a.beatConfidence >= 0.3;

/** Smallest relative tempo gap after allowing half / double time. */
export function tempoGapPct(a: Analysis, b: Analysis): number {
  let best = Infinity;
  for (const o of [1, 2, 0.5]) best = Math.min(best, Math.abs((b.bpm * o) / a.bpm - 1));
  return best;
}

function bpmScore(gap: number): number {
  // the engine tempo-matches up to ±8 %: 0 % → 100, 8 % → 55, beyond that falls away quickly
  return gap <= 0.08 ? clamp(100 - gap * 560) : clamp(55 - (gap - 0.08) * 400);
}

function keyScore(d: number): number {
  return [100, 90, 68, 42, 22, 12, 8][d] ?? 5;
}

/** Energy progression: a gentle rise is ideal; big jumps or drops cost points. */
function energyScore(delta: number): number {
  const off = delta - 0.08;
  return clamp(100 - (off >= 0 ? off * 150 : -off * 190));
}

function windowScore(sec: number): number {
  if (sec >= 24) return 100;
  if (sec >= 16) return 85 + ((sec - 16) / 8) * 15;
  if (sec >= 8) return 60 + ((sec - 8) / 8) * 25;
  if (sec >= 4) return 35 + ((sec - 4) / 4) * 25;
  return clamp(sec * 8);
}

function meanCurve(c: number[], from: number, to: number): number | null {
  const i0 = Math.max(0, Math.floor(from / CURVE_STEP)), i1 = Math.min(c.length, Math.ceil(to / CURVE_STEP));
  if (i1 - i0 < 2) return null;
  let s = 0;
  for (let i = i0; i < i1; i++) s += c[i];
  return s / (i1 - i0);
}

const outroLen = (a: Analysis) => Math.max(0, a.trimEnd - a.outroStart);
const introLen = (b: Analysis) => Math.max(0, b.introEnd - b.trimStart);

function genreTokens(g: string): string[] {
  return g.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3 && !['and', 'the', 'music'].includes(t));
}
function genreScore(a: string, b: string): number | null {
  const ta = genreTokens(a), tb = genreTokens(b);
  if (!ta.length || !tb.length) return null;
  const shared = ta.some((x) => tb.some((y) => x === y || x.includes(y) || y.includes(x)));
  return shared ? 92 : 45;
}

export function scoreCompat(a: TrackRecord, b: TrackRecord): Compat {
  const A = a.analysis, B = b.analysis;
  const mk = (id: CompatId, label: string, score: number | null, note: string): CompatPart => ({ id, label, score: score === null ? null : Math.round(score), note, weight: WEIGHTS[id] });
  if (!A || !B) {
    return { trackId: b.id, total: null, rank: -1, parts: [], band: 'unknown', summary: b.status === 'error' ? 'Cannot be analysed' : 'Analysing… score appears when analysis finishes', tempoShiftPct: null, windowSec: null };
  }

  const parts: CompatPart[] = [];
  let tempoShiftPct: number | null = null;

  // tempo
  if (hasBeat(A) && hasBeat(B)) {
    const gap = tempoGapPct(A, B);
    tempoShiftPct = Math.round(gap * 1000) / 10;
    parts.push(mk('bpm', 'BPM compatibility', bpmScore(gap), `${A.bpm.toFixed(0)} → ${B.bpm.toFixed(0)} BPM (${tempoShiftPct}% adjustment after half/double-time)`));
  } else parts.push(mk('bpm', 'BPM compatibility', 30, 'One track has no steady beat, so only a plain crossfade is possible'));

  // key
  const kd = camelotDistance(A.camelot, B.camelot);
  parts.push(kd === null ? mk('key', 'Key compatibility', null, 'Key unclear in one of the tracks') : mk('key', 'Key compatibility', keyScore(kd), `${A.camelot} → ${B.camelot} (${['same key', 'adjacent / relative key', '2 steps apart', '3 steps apart'][kd] ?? `${kd} steps apart`})`));

  // energy
  const de = B.energy - A.energy;
  parts.push(mk('energy', 'Energy progression', energyScore(de), `${(A.energy * 100).toFixed(0)} → ${(B.energy * 100).toFixed(0)} (${de >= 0.02 ? 'builds' : de <= -0.02 ? 'cools down' : 'holds steady'})`));

  // transition window: usable overlap between A's outro and B's intro
  const out = outroLen(A), intro = introLen(B);
  const windowSec = Math.min(out, intro);
  parts.push(mk('window', 'Transition window', windowScore(windowSec), `${out.toFixed(0)} s outro meets ${intro.toFixed(0)} s intro → ${windowSec.toFixed(0)} s of overlap`));

  // vocal overlap risk (mid-range proxy, not true vocal detection)
  const aOutStart = out >= 4 ? A.outroStart : Math.max(A.trimStart, A.trimEnd - 16);
  const va = meanCurve(A.vocalCurve, aOutStart, Math.min(A.trimEnd, aOutStart + 16));
  const vb = meanCurve(B.vocalCurve, B.trimStart, Math.min(B.trimEnd, B.trimStart + Math.max(8, Math.min(16, intro))));
  parts.push(va === null || vb === null ? mk('vocal', 'Vocal overlap risk', null, 'Not enough audio to judge') : mk('vocal', 'Vocal overlap risk', 100 - clamp(va * vb * 160), `Outgoing outro mid-range ${(va * 100).toFixed(0)} %, incoming intro ${(vb * 100).toFixed(0)} % (proxy)`));

  // beat grid / phrase alignment
  const conf = Math.min(A.beatConfidence, B.beatConfidence);
  parts.push(hasBeat(A) && hasBeat(B) ? mk('grid', 'Beat grid & phrase alignment', clamp(conf * 115), `Grid confidence ${(A.beatConfidence * 100).toFixed(0)} % / ${(B.beatConfidence * 100).toFixed(0)} %`) : mk('grid', 'Beat grid & phrase alignment', null, 'No reliable beat grid'));

  // genre (file tags)
  const gs = genreScore(genreOf(a), genreOf(b));
  parts.push(gs === null ? mk('genre', 'Genre', null, 'Genre tag missing') : mk('genre', 'Genre', gs, gs > 60 ? `Both tagged “${b.genre}”-like` : `${a.genre} → ${b.genre} (a deliberate genre change)`));

  // loudness
  const dl = Math.abs(A.loudnessDb - B.loudnessDb);
  parts.push(mk('loudness', 'Loudness match', dl <= 1 ? 100 : dl <= 3 ? 100 - (dl - 1) * 5 : dl <= 6 ? 90 - (dl - 3) * 8 : clamp(66 - (dl - 6) * 9), `${A.loudnessDb.toFixed(1)} vs ${B.loudnessDb.toFixed(1)} dB (levels are normalised during the mix)`));

  let wsum = 0, acc = 0;
  for (const p of parts) if (p.score !== null) { wsum += p.weight; acc += p.weight * p.score; }
  let raw = wsum ? acc / wsum : 0;
  // A hard clash cannot be averaged away by everything else being fine: it caps the score.
  const bs = parts.find((p) => p.id === 'bpm')!.score, ks = parts.find((p) => p.id === 'key')!.score;
  if (bs !== null && bs < 25) raw = Math.min(raw, 55);
  if (ks !== null && ks < 25) raw = Math.min(raw, 65);
  const total = Math.round(raw);
  const win = parts.find((p) => p.id === 'window')!.score ?? 50;
  const rank = total * (0.7 + 0.3 * (win / 100));
  const band = bandOf(total);
  return { trackId: b.id, total, rank, parts, band, summary: explain(band, parts, tempoShiftPct), tempoShiftPct, windowSec };
}

function explain(band: Compat['band'], parts: CompatPart[], shift: number | null): string {
  const s = (id: CompatId) => parts.find((p) => p.id === id)?.score ?? null;
  const good: string[] = [], bad: string[] = [];
  const k = s('key'), b = s('bpm'), e = s('energy'), w = s('window'), v = s('vocal');
  if (k !== null) (k >= 85 ? good : k < 50 ? bad : []).push(k >= 85 ? 'compatible key' : 'clashing key');
  if (b !== null) (b >= 80 ? good : b < 50 ? bad : []).push(b >= 80 ? (shift !== null && shift < 1.5 ? 'near-identical tempo' : 'close BPM') : 'distant BPM');
  if (e !== null) (e >= 85 ? good : e < 50 ? bad : []).push(e >= 85 ? 'similar energy' : 'big energy jump');
  if (w !== null) (w >= 80 ? good : w < 45 ? bad : []).push(w >= 80 ? 'roomy transition window' : 'short transition window');
  if (v !== null) (v >= 75 ? good : v < 45 ? bad : []).push(v >= 75 ? 'clean instrumental entry' : 'vocals may collide');
  const head = { excellent: 'Excellent match', strong: 'Strong match', possible: 'Possible match', poor: 'Poor match', unknown: '' }[band];
  const g = good.slice(0, 4).join(', '), r = bad.slice(0, 2).join(' and ');
  if (g && r) return `${head} — ${g}; watch for ${r}.`;
  if (g) return `${head} — ${g}.`;
  if (r) return `${head} — ${r}.`;
  return `${head}.`;
}

export type Category = 'overall' | 'bpm' | 'harmonic' | 'energy' | 'vocalSafe' | 'creative';
export const CATEGORY_LABEL: Record<Category, string> = {
  overall: 'Best overall', bpm: 'Best BPM match', harmonic: 'Best harmonic match', energy: 'Best energy progression', vocalSafe: 'Best vocal-safe transition', creative: 'Most creative compatible',
};

/** Score every eligible track against `ref` and pick the best of each category. */
export type LibraryScores = { scores: Map<string, Compat>; best: Partial<Record<Category, string>> };
export function scoreLibrary(ref: TrackRecord, tracks: TrackRecord[]): LibraryScores {
  const scores = new Map<string, Compat>();
  const scored: { t: TrackRecord; c: Compat }[] = [];
  for (const t of tracks) {
    if (t.id === ref.id || t.status === 'error') continue;
    const c = scoreCompat(ref, t);
    scores.set(t.id, c);
    if (c.total !== null) scored.push({ t, c });
  }
  return pickBest(ref, scores, scored);
}

/** Same result as scoreLibrary, but in short slices (about 6 ms) that give the screen a turn in between, so a big library never freezes it. */
export async function scoreLibraryAsync(ref: TrackRecord, tracks: TrackRecord[], cancelled: () => boolean): Promise<LibraryScores | null> {
  const scores = new Map<string, Compat>();
  const scored: { t: TrackRecord; c: Compat }[] = [];
  let i = 0;
  while (i < tracks.length) {
    const stop = performance.now() + 6;
    while (i < tracks.length && performance.now() < stop) {
      const t = tracks[i++];
      if (t.id === ref.id || t.status === 'error') continue;
      const c = scoreCompat(ref, t);
      scores.set(t.id, c);
      if (c.total !== null) scored.push({ t, c });
    }
    await new Promise<void>((r) => setTimeout(r, 0));
    if (cancelled()) return null;
  }
  return pickBest(ref, scores, scored);
}

function pickBest(ref: TrackRecord, scores: Map<string, Compat>, scored: { t: TrackRecord; c: Compat }[]): LibraryScores {
  const part = (c: Compat, id: CompatId) => c.parts.find((p) => p.id === id)?.score ?? -1;
  const pick = (f: (x: { t: TrackRecord; c: Compat }) => number, eligible: (x: { t: TrackRecord; c: Compat }) => boolean = () => true) => {
    let bestId: string | undefined, bestV = -Infinity;
    for (const x of scored) if (eligible(x)) { const v = f(x); if (v > bestV) { bestV = v; bestId = x.t.id; } }
    return bestId;
  };
  const best: Partial<Record<Category, string>> = {};
  best.overall = pick((x) => x.c.rank);
  best.bpm = pick((x) => part(x.c, 'bpm') * 1000 + x.c.rank, (x) => part(x.c, 'bpm') >= 0);
  best.harmonic = pick((x) => part(x.c, 'key') * 1000 + x.c.rank, (x) => part(x.c, 'key') >= 0);
  best.energy = pick((x) => part(x.c, 'energy') * 1000 + x.c.rank);
  best.vocalSafe = pick((x) => part(x.c, 'vocal') * 1000 + x.c.rank, (x) => part(x.c, 'vocal') >= 0);
  // creative: still workable (>= 60) but deliberately different: a harmonic "lift"/relative switch, an energy lift, or a genre change
  const A = ref.analysis;
  best.creative = pick((x) => {
    const B = x.t.analysis!;
    const kd = camelotDistance(A?.camelot ?? null, B.camelot);
    const lift = kd !== null && kd >= 1 && kd <= 2 ? 1 : 0;
    const up = Math.max(0, B.energy - (A?.energy ?? B.energy)) > 0.12 ? 1 : 0;
    const genre = part(x.c, 'genre') >= 0 && part(x.c, 'genre') < 60 ? 1 : 0;
    return (lift + up + genre) * 100 + x.c.rank;
  }, (x) => (x.c.total ?? 0) >= 60 && x.t.id !== best.overall);
  return { scores, best };
}
