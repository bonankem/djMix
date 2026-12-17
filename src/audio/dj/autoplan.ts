import type { Analysis, TrackRecord } from '../../types';
import { CURVE_STEP, genreOf } from '../../types';
import { detectCues } from '../cues';
import { affinity, lengthBias, playableAsSong, profileOf, vocalClash, type Era, type Family, type Mood } from './intel';
import { rankNext } from '../autopick';
import { camelotDistance } from '../camelot';
import { barBeat, beatLen, gridOf, type Grid } from './grid';
import { exitScore } from '../zones';
import { chooseMove, isCutMove, leadBeats, tailSeconds, vary, MOVE_LABEL, type MoveChoice, type MoveId, type Variation } from './moves';

/**
 * Auto-DJ decision making as pure functions (no audio, no DOM): which track follows, and how and when the hand-over
 * happens. Everything here is computed from the stored analysis and tags; nothing is made up. Unit-tested.
 */

// ───────────── personalities ─────────────
export type VibeId = 'balanced' | 'smooth' | 'party' | 'afrobeats' | 'amapiano' | 'throwback' | 'club' | 'vibes' | 'hiphop' | 'rnb';
export type StyleId = 'auto' | 'smooth' | 'standard' | 'quick' | 'cut';
export type ResolvedStyle = Exclude<StyleId, 'auto'>;

export interface Vibe {
  id: VibeId; label: string; blurb: string;
  /** default energy target 0..1 */
  energy: number;
  /** tag words looked for in genre, album, title, artist and file name */
  keywords: string[];
  /** genre families (from tags, keywords and known artists) that belong to this vibe, best first */
  families?: Family[];
  eras?: Era[];
  moods?: Mood[];
  /** preferred tempo window, when the genre has one */
  bpm?: [number, number];
  /** the energy target rises and falls over the set instead of staying flat */
  wave: boolean;
  style: StyleId;
}

export const VIBES: Vibe[] = [
  { id: 'balanced', label: 'Balanced party', blurb: 'Mixed crowd: gentle build and release, close keys and tempos.', energy: 0.55, keywords: [], moods: ['party', 'neutral'], wave: true, style: 'auto' },
  { id: 'smooth', label: 'Smooth & gradual', blurb: 'Low drama: similar energy, long blends.', energy: 0.4, keywords: [], moods: ['chill', 'romantic'], families: ['rnb', 'soul', 'afrobeats', 'house'], wave: false, style: 'smooth' },
  { id: 'party', label: 'Energetic party', blurb: 'High energy, short punchy mixes.', energy: 0.78, keywords: [], moods: ['party', 'hype'], wave: false, style: 'quick' },
  { id: 'afrobeats', label: 'Afrobeats', blurb: 'Afrobeats, afropop, naija and related tags; mid tempo.', energy: 0.62, keywords: ['afro', 'naija', 'nigeria', 'highlife', 'afrobeat', 'afropop', 'dancehall'], families: ['afrobeats', 'highlife', 'dancehall', 'afrohouse', 'amapiano'], moods: ['party'], bpm: [90, 122], wave: true, style: 'standard' },
  { id: 'amapiano', label: 'Amapiano', blurb: 'Amapiano and piano-house tags; the 108-118 BPM groove.', energy: 0.6, keywords: ['amapiano', 'piano', 'log drum', 'south africa', 'gqom', 'house'], families: ['amapiano', 'afrohouse', 'kwaito', 'gqom', 'house'], moods: ['party', 'chill'], bpm: [106, 120], wave: true, style: 'standard' },
  { id: 'throwback', label: 'Throwback', blurb: 'Older favourites: 80s, 90s, 2000s, classic and retro tags.', energy: 0.6, keywords: ['throwback', 'classic', 'oldschool', 'old school', 'retro', '80s', '90s', '00s', '2000', 'disco', 'funk', 'soul', 'motown'], families: ['disco', 'funk', 'soul', 'rnb', 'pop', 'hiphop'], eras: ['70s', '80s', '90s', '00s'], moods: ['party', 'romantic'], wave: true, style: 'standard' },
  { id: 'club', label: 'Club vibes', blurb: 'Club floor: house, dance, EDM, pop and trap; 118-132 BPM, high energy, tight mixes.', energy: 0.78, keywords: ['club', 'house', 'edm', 'dance', 'remix', 'electro', 'techno', 'deep house'], families: ['house', 'dance', 'techno', 'afrohouse', 'pop', 'trap', 'reggaeton'], moods: ['party', 'hype'], bpm: [118, 132], wave: true, style: 'quick' },
  { id: 'vibes', label: 'Vibes (chill)', blurb: 'Laid-back lounge mood: R&B, soul, slow afro and chill tags; low energy, long gentle blends.', energy: 0.32, keywords: ['chill', 'vibes', 'vibe', 'lounge', 'slow', 'smooth', 'mellow', 'acoustic', 'love'], families: ['rnb', 'soul', 'afrobeats', 'jazz', 'reggae'], moods: ['chill', 'romantic'], bpm: [70, 105], wave: false, style: 'smooth' },
  { id: 'hiphop', label: 'Hip-hop', blurb: 'Hip-hop, rap and trap; mid tempo, punchy transitions.', energy: 0.68, keywords: ['hip hop', 'hip-hop', 'hiphop', 'rap', 'trap', 'drill'], families: ['hiphop', 'trap', 'rnb'], moods: ['party', 'hype'], wave: true, style: 'quick' },
  { id: 'rnb', label: 'R&B / Soul', blurb: 'R&B and soul slow jams.', energy: 0.42, keywords: ['r&b', 'rnb', 'soul', 'slow jam'], families: ['rnb', 'soul'], moods: ['romantic', 'chill'], wave: false, style: 'smooth' },
];
export const vibeOf = (id: VibeId): Vibe => VIBES.find((v) => v.id === id) ?? VIBES[0];

const clamp = (x: number, a = 0, b = 100) => Math.min(b, Math.max(a, x));

/** The energy the set should be at for the n-th song. */
export function energyTargetFor(vibe: Vibe, base: number, n: number): number {
  return clamp(base + (vibe.wave ? 0.1 * Math.sin(n * 0.6) : 0), 0.05, 0.95);
}

// ───────────── choosing the next track ─────────────
export interface Pick { id: string; score: number; reason: string; vibeMatch: boolean }


/** How well a track suits the chosen personality (0-100) and whether it carries one of the personality's tags. */
export function vibeFit(t: TrackRecord, vibe: Vibe, energy: number): { score: number; tagged: boolean; why: string } {
  const a = t.analysis, p = profileOf(t);
  let sum = 0, w = 0, tagged = false, why = '';
  const tagWanted = !!(vibe.families?.length || vibe.eras?.length || vibe.keywords.length);
  if (tagWanted) {
    let tag = 0;
    const fi = vibe.families ? p.families.findIndex((f) => vibe.families!.includes(f)) : -1;
    if (fi >= 0) { tag = fi === 0 ? 100 : 80; tagged = true; why = `${p.families[fi]} (${p.evidence[0] ?? 'tags'})`; }
    if (vibe.eras && p.era && vibe.eras.includes(p.era)) { tag = Math.max(tag, 90); tagged = true; why = why || `${p.era} era`; }
    if (!tagged) {
      const h = `${genreOf(t)} ${t.album} ${t.title} ${t.artist} ${t.fileName}`.toLowerCase();
      const k = vibe.keywords.find((x) => h.includes(x));
      if (k) { tag = 70; tagged = true; why = `keyword "${k}"`; }
    }
    sum += tag * 0.42; w += 0.42;
  }
  if (vibe.moods?.length) { sum += (vibe.moods.includes(p.mood) ? 100 : p.mood === 'neutral' ? 55 : 25) * 0.1; w += 0.1; }
  if (a) { sum += clamp(100 - (Math.abs(a.energy - energy) / 0.5) * 100) * 0.33; w += 0.33; }
  if (a && vibe.bpm && a.bpm > 0) {
    const [lo, hi] = vibe.bpm;
    const d = a.bpm < lo ? lo - a.bpm : a.bpm > hi ? a.bpm - hi : 0;
    sum += clamp(100 - d * 5) * 0.2; w += 0.2;
  }
  return { score: w ? sum / w : 50, tagged, why };
}

export interface RankOptions { history: string[]; exclude: ReadonlySet<string>; vibe: Vibe; energy: number; limit?: number; plays?: Record<string, number> }

/** Short, real reasons (taken from the two analyses) for choosing `b` after `a`. */
export function explain(a: TrackRecord | null, b: TrackRecord, vibe: Vibe, energy: number, tagged: boolean, why = ''): string {
  const A = a?.analysis, B = b.analysis, bits: string[] = [];
  if (A && B && A.bpm > 0 && B.bpm > 0) {
    const gap = Math.min(...[1, 2, 0.5].map((o) => Math.abs((B.bpm * o) / A.bpm - 1)));
    bits.push(`${A.bpm.toFixed(0)}→${B.bpm.toFixed(0)} BPM${gap < 0.005 ? ' (same tempo)' : ` (${(gap * 100).toFixed(1)}% adjust)`}`);
  } else if (B && B.bpm > 0) bits.push(`${B.bpm.toFixed(0)} BPM`);
  const kd = A && B ? camelotDistance(A.camelot, B.camelot) : null;
  if (A && B && kd !== null) bits.push(`key ${A.camelot}→${B.camelot} (${kd === 0 ? 'same' : kd === 1 ? 'adjacent' : `${kd} steps apart`})`);
  if (A && B) { const d = B.energy - A.energy; bits.push(`energy ${(A.energy * 100).toFixed(0)}→${(B.energy * 100).toFixed(0)} (${d >= 0.03 ? 'builds' : d <= -0.03 ? 'cools' : 'holds'})`); }
  else if (B) bits.push(`energy ${(B.energy * 100).toFixed(0)} vs target ${(energy * 100).toFixed(0)}`);
  const pb = profileOf(b), pa = a ? profileOf(a) : null;
  const g = genreOf(b);
  if (pa && pa.families.length && pb.families.length) { const af = affinity(pa, pb); if (af.note) bits.push(af.note); } else if (g) bits.push(`genre ${g}`);
  if (vibe.families?.length || vibe.keywords.length) bits.push(tagged ? `fits ${vibe.label}${why ? `: ${why}` : ''}` : `no ${vibe.label} tag`);
  const f = pb.flags;
  if (f.extended) bits.push('extended mix: easy to blend'); if (f.intro) bits.push('has a DJ intro'); if (f.radioEdit) bits.push('radio edit: kept short'); if (f.live) bits.push('live version');
  if (a && vocalClash(a.analysis, b.analysis) > 0.5) bits.push('vocals may overlap: short blend');
  if (!bits.length) bits.push('not analysed yet, picked by tags only');
  return bits.join(' · ');
}

/** Candidates for the song after `cur` (or the opening song when `cur` is null), best first. */
/** (RankOptions gains `plays`: how often each song was already played by Auto-DJ) */
export function rankCandidates(cur: TrackRecord | null, tracks: Record<string, TrackRecord>, o: RankOptions): Pick[] {
  const all = Object.values(tracks).filter((t) => t.status !== 'error' && !o.exclude.has(t.id) && (!cur || t.id !== cur.id) && playableAsSong(profileOf(t)));
  const recent = new Set(o.history.slice(-Math.min(10, Math.max(0, all.length - 2))));
  let pool = all.filter((t) => !recent.has(t.id));
  if (!pool.length) pool = all;
  const compat = new Map<string, number>();
  if (cur?.analysis) {
    const rec: Record<string, TrackRecord> = { [cur.id]: cur };
    for (const t of pool) rec[t.id] = t;
    for (const r of rankNext(cur, rec, [], new Set())) compat.set(r.id, r.compat.rank);
  }
  const ctxHasCompat = compat.size > 0;
  const pc = cur ? profileOf(cur) : null;
  const lastFams = o.history.slice(-4).map((id) => tracks[id]).filter(Boolean).map((t) => profileOf(t).primary);
  const lastArtists = new Set(o.history.slice(-3).map((id) => tracks[id]?.artist).filter(Boolean));
  const out: Pick[] = [];
  for (const t of pool) {
    const fit = vibeFit(t, o.vibe, o.energy), p = profileOf(t);
    const aff = pc ? affinity(pc, p) : { score: 55, note: '' };
    const c = compat.get(t.id);
    const tagBias = o.vibe.families?.length || o.vibe.keywords.length;
    let score: number;
    if (ctxHasCompat && c !== undefined) score = (tagBias ? 0.4 : 0.5) * clamp(c) + 0.15 * aff.score + (tagBias ? 0.45 : 0.35) * fit.score;
    else score = 0.2 * aff.score + 0.7 * fit.score;      // nothing to compare against yet (opening song, or analysis unfinished)
    if (cur && cur.artist && t.artist === cur.artist) score -= 8;
    if (t.artist && lastArtists.has(t.artist)) score -= 5;
    if (!tagBias && p.primary && lastFams.length >= 3 && lastFams.every((f) => f === p.primary)) score -= 6; // a long run of one genre: freshen it up
    if (cur?.analysis && t.analysis) score -= 22 * vocalClash(cur.analysis, t.analysis, t.analysis.introEnd > 0 ? 0 : 0);
    const f = p.flags;
    if (f.extended) score += 3; if (f.intro) score += 2; if (f.live && !tagBias) score -= 5; if (f.cover) score -= 3;
    if (f.slowed && o.vibe.id !== 'smooth') score -= 14;
    if (f.instrumental && o.vibe.id === 'party') score -= 3;
    const pl = o.plays?.[t.id] ?? 0;
    if (pl > 0) score -= Math.min(24, 6 + 5 * pl);      // already played: fine to repeat, but everything fresh goes first
    if (!t.analysis) score -= 12; // an analysed track can be beat-matched; prefer it
    out.push({ id: t.id, score, reason: explain(cur, t, o.vibe, o.energy, fit.tagged, fit.why), vibeMatch: fit.tagged });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, o.limit ?? 8);
}

// ───────────── the hand-over plan ─────────────
export const MIX_BEATS: Record<Exclude<ResolvedStyle, 'cut'>, number> = { smooth: 32, standard: 16, quick: 8 };
/** blend length (wall seconds) when there is no beat grid to count beats with */
export const MIX_SECS: Record<ResolvedStyle, number> = { smooth: 12, standard: 8, quick: 4, cut: 0.15 };
export const MAX_PITCH = 0.08;

export interface DeckView { analysis?: Analysis; dur: number; /** playback rate (1 + pitch) */ rate: number; /** current position, file seconds */ pos: number }
export interface Plan {
  style: ResolvedStyle;
  /** true when both tempos are within ±8 % and both grids are reliable: tempo and beats are matched */
  beatMatch: boolean;
  bassSwap: boolean;
  /** pitch to apply to the incoming deck (fraction), 0 when not beat-matched */
  pitch: number;
  /** outgoing deck file time at which the blend begins */
  startPos: number;
  /** length of the blend in outgoing file seconds / wall seconds */
  lenFile: number;
  lenWall: number;
  /** where the incoming deck starts, file seconds */
  inPos: number;
  /** how the incoming song enters ("start", "past the intro", "the drop"…) */
  entryLabel: string;
  /** "phrase" | "bar" | "beat" | "time": what the start is aligned to */
  anchor: 'phrase' | 'bar' | 'beat' | 'time';
  /** human description, built only from the numbers above */
  text: string;
  /** which trick carries the hand-over (blend, filter sweep, echo-out, reverb wash, drop swap, spin-back) and why */
  move: MoveId; moveWhy: string;
  /** half / double-time factor applied to the incoming tempo when matching (1, 2 or 0.5) */
  octave: number;
  /** cut moves: seconds the outgoing song plays alone before the hand-over, and seconds the echo / reverb / brake tail rings on after it */
  leadWall: number; tailWall: number;
  /** beats of drums played at the outgoing tempo between a cut and the new song when the tempos are too far apart to match (0 = none) */
  bridgeBeats: number;
  /** the outgoing song's last bars are looped while the blend runs on (file seconds), or null */
  loopOut: { s: number; e: number } | null;
  /** fraction of the tempo gap the outgoing deck takes on during the blend (0 = the incoming deck does all of it) */
  meet: number;
  /** the two keys clash: the incoming mids are held back and the overlap is kept clean */
  keyClash: boolean;
  /** a quiet air-horn on the hand-over (energetic vibes only) */
  horn: boolean;
  /** small random differences in swap point and filter depth */
  vary: Variation;
}

// ───────────── how long a song plays, and where it comes in ─────────────
export type LengthId = 'auto' | 'short' | 'medium' | 'long' | 'full' | 'snip';
export const LENGTHS: [LengthId, string][] = [['auto', 'Length: flexible'], ['short', 'Short (~1 min)'], ['medium', 'Medium (~2 min)'], ['long', 'Long (~3 min)'], ['full', 'Full songs'], ['snip', 'Few seconds (quick hits)']];
export type EntryKind = 'start' | 'skip-intro' | 'drop' | 'vocal' | 'hot';
export interface Shape {
  /** where in the incoming song the DJ comes in, file seconds (on a bar line when there is a grid) */
  entryPos: number; entryKind: EntryKind; entryLabel: string;
  /** how long it is meant to play from there before the next hand-over, seconds; null = play it to its end */
  playLen: number | null;
}

const BASE_PLAY: Record<VibeId, number> = { balanced: 110, smooth: 150, party: 75, afrobeats: 100, amapiano: 125, throwback: 100, club: 80, vibes: 150, hiphop: 95, rnb: 140 };
const LEN_SCALE: Record<LengthId, number> = { auto: 1, short: 0.5, medium: 1, long: 1.6, full: 1, snip: 1 };

const meanEnergy = (a: Analysis, t0: number, t1: number): number => {
  const c = a.energyCurve; if (!c?.length) return a.energy;
  const i0 = Math.max(0, Math.floor(t0 / CURVE_STEP)), i1 = Math.min(c.length, Math.ceil(t1 / CURVE_STEP));
  if (i1 <= i0) return a.energy;
  let sum = 0; for (let i = i0; i < i1; i++) sum += c[i];
  return sum / (i1 - i0);
};
const barSnap = (g: Grid | null, t: number): number => {
  if (!g) return t;
  const bar = beatLen(g) * 4;
  return Math.max(0, g.downbeat + Math.round((t - g.downbeat) / bar) * bar);
};
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** How long this song should play before the hand-over, in seconds (null = to the end). Varies by vibe, energy and chance. */
export function choosePlayLen(vibe: Vibe, energy: number, length: LengthId, rng: () => number, bias = 1): number | null {
  if (length === 'full') return null;
  // quick hits: a few seconds of a song, then on to the next (always in 'snip'; now and then in the high-energy vibes)
  if (length === 'snip' || (length === 'auto' && (vibe.id === 'club' || vibe.id === 'party' || vibe.id === 'hiphop') && rng() < 0.15)) return Math.round(14 + rng() * 16);
  const jitter = 0.7 + rng() * 0.6;                              // ±30 %: no two songs get the same slot
  const hot = 1.25 - 0.6 * clamp(energy * 100, 0, 100) / 100;     // busier set = shorter songs
  return Math.round(clamp(BASE_PLAY[vibe.id] * LEN_SCALE[length] * jitter * hot * bias, 35, 300));
}

/**
 * Decide where in the incoming song the DJ comes in and how long it will play. Not always the beginning: songs may start
 * past the intro, at the drop, at the first vocal or at their most energetic stretch, chosen by the vibe and the energy
 * target (and never the same kind twice in a row). Everything is taken from the analysis; with no analysis the song simply starts.
 */
export function chooseShape(a: Analysis | undefined, dur: number, vibe: Vibe, energy: number, length: LengthId, lastKind: EntryKind | null, rng: () => number, track?: TrackRecord, calm = false): Shape {
  const prof = track ? profileOf(track) : null;
  const playLen = choosePlayLen(vibe, energy, length, rng, prof ? lengthBias(prof) : 1);
  const natural = (): Shape => ({ entryPos: a ? barSnap(gridOf(a), Math.max(0, a.trimStart)) : 0, entryKind: 'start', entryLabel: 'the start', playLen });
  if (!a || dur < 90 || calm) return natural();   // calm: a genre switch comes in at the song's own start, the least jarring place
  const g = gridOf(a);
  const room = (t: number) => dur - t >= Math.max(50, (playLen ?? 0) * 0.5);   // enough song left to play
  const opts: { shape: Shape; w: number }[] = [];
  const hi = clamp(energy - 0.5, -0.5, 0.5);
  const addOpt = (pos: number, kind: EntryKind, label: string, w: number) => {
    if (!(pos >= 0) || !room(pos) || w <= 0) return;
    opts.push({ shape: { entryPos: barSnap(g, pos), entryKind: kind, entryLabel: label, playLen }, w: w * (kind === lastKind ? 0.35 : 1) });
  };
  const nat = natural();
  const snip = length === 'snip';
  opts.push({ shape: nat, w: (snip ? 0.5 : 1) * (vibe.id === 'smooth' ? 5 : vibe.id === 'party' ? 1.5 : 3) * (lastKind === 'start' ? 0.35 : 1) * (prof?.flags.intro ? 1.7 : 1) * (prof?.flags.radioEdit ? 0.7 : 1) });
  if (a.introEnd - a.trimStart > 10) addOpt(a.introEnd, 'skip-intro', 'past the intro', (vibe.id === 'smooth' ? 1.5 : 2.5) * (prof?.flags.extended ? 1.5 : 1));
  for (const c of detectCues(a)) {
    if (c.kind === 'drop') addOpt(c.t, 'drop', 'the drop', 1.5 + 4 * Math.max(0, hi + 0.15) + (vibe.id === 'party' ? 1.5 : 0));
    if (c.kind === 'vocal') addOpt(c.t, 'vocal', 'the first vocal', 1.2);
  }
  // the most energetic stretch (about 24 s) away from the very start and the last minute
  const lo = a.trimStart + 20, hiT = dur - 60;
  if (hiT > lo + 10 && a.energyCurve?.length) {
    let best = -1, bt = 0;
    for (let t = lo; t <= hiT; t += 4) { const m = meanEnergy(a, t, t + 24); if (m > best) { best = m; bt = t; } }
    if (best >= 0) addOpt(bt, 'hot', 'its high-energy section', 1.2 + 3 * Math.max(0, hi + 0.2));
  }
  // a few more random bars from the energetic parts of the song: extra variety, never the same spot twice
  if (hiT > lo + 10 && a.energyCurve?.length) {
    const good: number[] = [];
    for (let t = lo; t <= hiT; t += 8) if (meanEnergy(a, t, t + 16) >= a.energy * 0.95) good.push(t);
    for (let k = 0; k < 2 && good.length; k++) addOpt(good.splice(Math.floor(rng() * good.length), 1)[0], 'hot', 'an energetic part', 1 + 2 * Math.max(0, hi + 0.2));
  }
  if (snip) for (const o of opts) if (o.shape.entryKind !== 'start') o.w *= 2;
  const total = opts.reduce((x, o) => x + o.w, 0);
  let r = rng() * total;
  for (const o of opts) { r -= o.w; if (r <= 0) return o.shape; }
  return opts[0].shape;
}

/** Which transition to use when the DJ left it on "auto", given how well the two tracks match. */
export function resolveStyle(style: StyleId, vibe: Vibe, beatMatch: boolean, tempoGapPct: number | null, outroSec: number): ResolvedStyle {
  const want = style === 'auto' ? vibe.style : style;
  if (want !== 'auto') return want;
  if (!beatMatch) return 'standard';
  if ((tempoGapPct ?? 1) <= 0.04 && outroSec >= 20) return 'smooth';
  if ((tempoGapPct ?? 1) <= 0.08 && outroSec >= 10) return 'standard';
  return 'quick';
}

/**
 * The incoming deck's pitch that makes its tempo equal the outgoing deck's, or null when out of range / no grids.
 * Half- and double-time are tried too (a 70 BPM song under a 140 BPM one): `octave` is the factor applied to the incoming tempo.
 */
export function matchPitchOct(out: DeckView, inc: DeckView): { pitch: number; octave: number } | null {
  const ga = gridOf(out.analysis), gb = gridOf(inc.analysis);
  if (!ga || !gb) return null;
  let best: { pitch: number; octave: number } | null = null;
  for (const octave of [1, 2, 0.5]) {
    const pitch = (ga.bpm * out.rate) / (gb.bpm * octave) - 1;
    if (!best || Math.abs(pitch) < Math.abs(best.pitch) - 1e-9) best = { pitch, octave };
  }
  return best && Math.abs(best.pitch) <= MAX_PITCH + 1e-9 ? best : null;
}
export function matchPitch(out: DeckView, inc: DeckView): number | null { return matchPitchOct(out, inc)?.pitch ?? null; }

export interface PlanOpts {
  /** where the outgoing song came in and how long it should play from there (null = to its end) */
  playing?: { entryPos: number; playLen: number | null };
  /** where the incoming song comes in */
  entry?: { entryPos: number; entryLabel: string; entryKind?: EntryKind };
  /**
   * 'auto' lets the planner pick a move from the two songs; a move id forces it (when it is possible); leaving it out is a plain
   * bass-swap blend, which is what a manual mix and the skip button use.
   */
  move?: MoveChoice;
  /** no effect is on in either deck, so echo / reverb moves may use the effect slots */
  fxFree?: boolean;
  last?: MoveId | null;
  score?: Partial<Record<MoveId, number>>;
  rng?: () => number;
}

/**
 * How a human brings in a song that has an intro: the blend lasts as long as that intro, so the old song is gone and the new
 * one's body (drop, first verse) lands on the same phrase line. Returns the blend length in beats (8, 16 or 32), or null when the
 * incoming song gives no such hint (it enters mid-song, has no measurable intro, or the intro is not a phrase-sized length).
 */
export function introBlendBeats(B: Analysis | undefined, gb: Grid | null, inPos: number, cap: number): number | null {
  if (!B || !gb) return null;
  const bl = beatLen(gb);
  if (inPos > B.trimStart + 8 * bl) return null;            // it comes in past its own intro
  const beats = (B.introEnd - inPos) / bl;
  if (!(beats >= 6 && beats <= 44)) return null;
  const pick = beats >= 24 ? 32 : beats >= 12 ? 16 : 8;
  return Math.min(cap, pick);
}

/** The outgoing song settles after this point (energy or bass falls away): leaving here feels natural, leaving into a rise does not. */
export function settlesAfter(A: Analysis, t: number): number {
  const c = A.energyCurve, b = A.bassCurve;
  if (!c?.length) return 0;
  const m = (x: number[], t0: number, t1: number) => { const i0 = Math.max(0, Math.floor(t0 / CURVE_STEP)), i1 = Math.min(x.length, Math.ceil(t1 / CURVE_STEP)); if (i1 <= i0) return 0; let q = 0; for (let i = i0; i < i1; i++) q += x[i]; return q / (i1 - i0); };
  const before = m(c, t - 8, t), after = m(c, t, t + 8);
  let v = before > 0 ? clamp((before - after) / before, -1, 1) : 0;
  if (b?.length) { const bb = m(b, t - 8, t), ba = m(b, t, t + 8); if (bb > 0) v = 0.6 * v + 0.4 * clamp((bb - ba) / bb, -1, 1); }
  return v;   // > 0 falls away after t, < 0 builds
}

const outroEnergySteady = (a: Analysis, t0: number, t1: number): boolean => {
  if (!a.energyCurve?.length) return false;
  const m = (x: number, y: number) => meanEnergy(a, x, y), mid = (t0 + t1) / 2;
  const first = m(t0, mid), second = m(mid, t1);
  return m(t0, t1) >= 0.7 * a.energy && second >= 0.8 * first;
};

export function planTransition(out: DeckView, inc: DeckView, incCue: number, style: StyleId, vibe: Vibe, now = out.pos, opts: PlanOpts = {}): Plan {
  const A = out.analysis, B = inc.analysis;
  const ga = gridOf(A), gb = gridOf(B);
  const rng = opts.rng ?? Math.random;
  const oct = matchPitchOct(out, inc);
  const pitch = oct ? oct.pitch : null;
  const octave = oct ? oct.octave : 1;
  const beatMatch = pitch !== null;
  const end = Math.max(0.5, Math.min(out.dur, A && A.trimEnd > 0 ? A.trimEnd : out.dur));
  const outroSec = A ? Math.max(0, A.trimEnd - A.outroStart) : 0;
  const gap = ga && gb ? Math.abs((gb.bpm * 1) / ga.bpm - 1) : null;
  const entryAt = opts.entry ? opts.entry.entryPos : incCue;
  const clash = vocalClash(A, B, entryAt);
  let rs = resolveStyle(style, vibe, beatMatch, pitch === null ? gap : Math.abs(pitch), outroSec);
  // two vocals on top of each other sound wrong: keep the overlap short
  if (clash > 0.75 && rs !== 'cut') rs = 'quick'; else if (clash > 0.5 && rs === 'smooth') rs = 'standard';
  const rate = Math.max(0.1, out.rate);
  const floor = now + 1.5 * rate;           // never start sooner than this: time for the last checks

  // ── which move ──
  const keyDist = A && B ? camelotDistance(A.camelot, B.camelot) : null;
  const pick = chooseMove({
    beatMatch, grids: !!(ga && gb), gap: pitch === null ? gap : Math.abs(pitch), keyDist, clash,
    energyDelta: A && B ? B.energy - A.energy : 0, vibeEnergy: vibe.energy, vibeId: vibe.id, style: rs,
    entryKind: opts.entry?.entryKind, fxFree: opts.fxFree !== false, last: opts.last ?? null, score: opts.score ?? {}, forced: opts.move ?? 'blend',
  }, rng);
  const move: MoveId = rs === 'cut' ? 'blend' : pick.move;
  const cut = isCutMove(move);
  const variation = vary(rng);
  const bl = ga ? beatLen(ga) : 0.5;

  // ── geometry ──
  const lead = cut ? leadBeats(move, rs) * bl : 0;              // outgoing song alone before a cut move hands over (file seconds)
  let lenFile = cut ? lead : rs === 'cut' ? MIX_SECS.cut * rate : beatMatch && ga ? MIX_BEATS[rs] * bl : MIX_SECS[rs] * rate;
  if (!cut && move === 'filter' && rs === 'smooth' && beatMatch && ga) lenFile = 32 * bl;
  // a song with an intro is brought in over that intro, so its first phrase proper arrives as the old song leaves
  let introMatched = false;
  if (!cut && move === 'blend' && rs !== 'cut' && beatMatch && ga && clash <= 0.5) {
    const ib = introBlendBeats(B, gb, opts.entry ? opts.entry.entryPos : incCue, MIX_BEATS[rs]);   // the style stays the ceiling: an intro can shorten a blend, never stretch it
    if (ib !== null) { lenFile = ib * bl; introMatched = true; }
  }
  const tail = cut ? tailSeconds(move, bl / rate) : 0;
  // a wide tempo gap: a bar of drums at the outgoing tempo carries the groove across the cut
  const bridge = cut && (move === 'echo' || move === 'wash') && !beatMatch && !!ga && !!gb && gap !== null && gap > 0.12 ? 4 : 0;
  let latest = end - lenFile - 0.4 * rate;
  let startPos: number, anchor: Plan['anchor'] = 'time';
  const pl = opts.playing;
  const wanted = pl && pl.playLen !== null ? pl.entryPos + pl.playLen : end;

  // loop-out: the outro is shorter than the blend, so loop its last bars (only when they are steady, never a fade-out)
  let loopOut: Plan['loopOut'] = null;
  let loopStart = Infinity;
  if (ga && beatMatch && !cut && rs !== 'cut' && A && wanted > latest + 4 * bl) {
    const bar = 4 * bl, E = ga.downbeat + Math.floor((end - 0.3 * rate - ga.downbeat) / bar) * bar;
    for (const L of [8, 4]) {
      const s = E - L * bl;
      if (s >= floor + 2 * bar && outroEnergySteady(A, s, E)) { loopOut = { s, e: E }; loopStart = s; break; }
    }
    if (loopOut) latest = Math.max(latest, loopStart);
  }

  const target = Math.max(floor, Math.min(latest, wanted));
  const eMean = (t: number) => (A ? meanEnergy(A, t - 8, t) : 0.5);
  if (ga && (beatMatch || cut)) {
    const tries: [number, Plan['anchor']][] = [[16, 'phrase'], [4, 'bar'], [1, 'beat']];
    startPos = floor; let found = false;
    for (const [every, name] of tries) {
      const step = bl * every, k0 = Math.round((target + lead - ga.downbeat) / step);
      const span = every === 16 ? 2 : 1;
      let best = -1, bs = Infinity;
      for (let k = k0 - span; k <= k0 + span; k++) {
        const t = ga.downbeat + k * step - lead;      // the hand-over lands on the grid line; a cut move starts its lead before it
        if (t < floor || t > latest) continue;
        let sc = Math.abs(t - target) / step * 0.9;
        if (every === 16 && A) {
          if (cut) sc += 0.5 * eMean(t + lead) - exitScore(A, t, Math.max(2, (lead / rate) + 1), rate, B, entryAt).score / 70;
          else sc -= exitScore(A, t, Math.max(2, lenFile / rate), rate, B, entryAt).score / 40 + 0.3 * settlesAfter(A, t + lenFile);
        }
        if (sc < bs) { bs = sc; best = t; }
      }
      if (best >= 0) { startPos = best; anchor = name; found = true; break; }
    }
    if (!found) startPos = floor;
  } else startPos = target;
  const needsLoop = !!loopOut && startPos + lenFile > end - 0.4 * rate;
  if (!needsLoop) loopOut = null;
  if (!needsLoop && startPos + lenFile > end) { // the track is nearly over: blend over whatever is left, never longer than the track
    startPos = Math.min(startPos, Math.max(now + 0.25 * rate, end - 2 * rate));
    lenFile = Math.max(0.4 * rate, end - startPos - 0.1 * rate);
    latest = startPos;
  }
  let inPos = opts.entry ? opts.entry.entryPos : incCue;
  if (opts.entry) inPos = Math.max(0, Math.min(inPos, inc.dur - 2));
  else if (gb) { const step = beatLen(gb) * 4; inPos = Math.max(0, gb.downbeat + Math.round((incCue - gb.downbeat) / step) * step); if (inPos > inc.dur - 2) inPos = incCue; }

  const leadWall = lead / rate, bridgeWall = bridge * (bl / rate);
  const lenWall = cut ? leadWall + Math.max(tail, bridgeWall + 0.6) : lenFile / rate;
  const bassSwap = !cut && rs !== 'cut' && (beatMatch || move === 'filter') && lenWall >= (move === 'filter' ? 4 : 6);
  const meet = !cut && beatMatch && pitch !== null && Math.abs(pitch) > 0.012 && rs !== 'cut' && lenWall >= 4 ? 0.5 : 0;
  const horn = cut && ['party', 'club', 'hiphop'].includes(vibe.id) && (move === 'dropswap' || move === 'echo') && rng() < 0.18;
  const bb = ga ? barBeat(ga, startPos + lead) : null;
  const where = bb ? `bar ${bb.bar}${anchor === 'phrase' ? ' (phrase boundary)' : anchor === 'bar' ? ' (bar line)' : ''}` : `${Math.floor(startPos / 60)}:${String(Math.floor(startPos % 60)).padStart(2, '0')}`;
  const bmText = beatMatch ? `, tempo matched${octave !== 1 ? ' (half/double time)' : ''} (${pitch! >= 0 ? '+' : ''}${(pitch! * 100).toFixed(1)}%${meet ? ', meeting in the middle' : ''})` : ', no beat-match';
  const label = MOVE_LABEL[move].toLowerCase();
  const how = rs === 'cut' ? 'hard cut'
    : cut ? `${label}${bridge ? ' + drum bridge' : ''}`
      : `${beatMatch && ga ? `${Math.round(lenFile / bl)}-beat` : `${lenWall.toFixed(0)} s`} ${move === 'filter' ? 'filter sweep' : `${rs} blend`}`;
  const text = `${how}${clash > 0.5 ? ' (kept short: vocals overlap)' : ''}${introMatched ? ' timed to the new song\'s intro' : ''}${bassSwap ? ' with bass swap' : ''}${loopOut ? ', looping the outro' : ''} ${cut ? 'handing over' : 'from'} ${where}${pick.why && move !== 'blend' && opts.move !== undefined ? ` (${pick.why})` : ''}, new song enters at ${opts.entry ? `${fmt(inPos)} (${opts.entry.entryLabel})` : 'the start'}${bmText}`;
  return {
    style: rs, beatMatch, bassSwap, pitch: pitch ?? 0, startPos, lenFile, lenWall, inPos, entryLabel: opts.entry ? `${fmt(inPos)} (${opts.entry.entryLabel})` : 'the start', anchor, text,
    move, moveWhy: pick.why, octave, leadWall, tailWall: tail, bridgeBeats: bridge, loopOut, meet, keyClash: keyDist !== null && keyDist >= 3, horn, vary: variation,
  };
}
