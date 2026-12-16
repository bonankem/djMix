/**
 * Transition "moves": the different ways a DJ actually gets from one song to the next. Pure functions (no audio, no DOM), unit-tested.
 *
 *   blend     bass-swap blend: volume, EQ and tempo ride together; the classic move for songs that fit
 *   filter    filter sweep: the outgoing song is high-passed away while the incoming one opens from a low-pass
 *   echo      echo-out: cut the outgoing song on a bar line and let a beat-synced echo trail off; the new song drops in
 *   wash      reverb wash: the outgoing song washes out into a hall tail; the new song comes in on the downbeat
 *   dropswap  breakdown into drop: the outgoing song thins out under a riser, then the new song's drop lands on the downbeat
 *   brake     turntable spin-back: the outgoing song winds down while the new one starts on the beat
 *
 * `chooseMove` weighs them from what the two songs really are (tempo gap, key distance, vocals, energy, vibe), so a clashing pair
 * gets an echo-out or a filter sweep instead of a long overlap.
 */
export type MoveId = 'blend' | 'filter' | 'echo' | 'wash' | 'dropswap' | 'brake';
export type MoveChoice = 'auto' | MoveId;

export const MOVES: { id: MoveId; label: string; blurb: string }[] = [
  { id: 'blend', label: 'Bass-swap blend', blurb: 'Long overlap with a staggered EQ and a bass swap on the phrase' },
  { id: 'filter', label: 'Filter sweep', blurb: 'High-pass the old song away while the new one opens from a low-pass' },
  { id: 'echo', label: 'Echo out', blurb: 'Cut on a bar line and let a beat-synced echo trail off' },
  { id: 'wash', label: 'Reverb wash', blurb: 'The old song washes out into a hall tail' },
  { id: 'dropswap', label: 'Drop swap', blurb: 'Riser, then the new song hits on the downbeat' },
  { id: 'brake', label: 'Spin-back', blurb: 'The old song winds down as the new one starts on the beat' },
];
export const MOVE_LABEL: Record<MoveId, string> = Object.fromEntries(MOVES.map((m) => [m.id, m.label])) as Record<MoveId, string>;

/** Cut moves: the outgoing song plays alone, is cut on a bar line, and the incoming song starts there (no long overlap). */
export const CUT_MOVES: ReadonlySet<MoveId> = new Set<MoveId>(['echo', 'wash', 'dropswap', 'brake']);
export const isCutMove = (m: MoveId): boolean => CUT_MOVES.has(m);
/** Moves that need the deck effect slots (echo, reverb, filter inserts). */
export const FX_MOVES: ReadonlySet<MoveId> = new Set<MoveId>(['echo', 'wash']);

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const smooth = (x: number): number => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

// ───────────── choosing a move ─────────────
export interface MoveCtx {
  /** both tempos fit within the pitch range (octave folding included) */
  beatMatch: boolean;
  /** both songs have a reliable beat grid */
  grids: boolean;
  /** tempo gap as a fraction (0.04 = 4 %), null when unknown */
  gap: number | null;
  /** Camelot distance, null when a key is unknown */
  keyDist: number | null;
  /** 0..1: vocals on vocals */
  clash: number;
  /** incoming energy minus outgoing energy, -1..1 */
  energyDelta: number;
  /** 0..1 target energy of the vibe */
  vibeEnergy: number;
  vibeId: string;
  style: 'smooth' | 'standard' | 'quick' | 'cut';
  /** where the new song comes in */
  entryKind?: string;
  /** neither deck has an effect switched on by the DJ (echo / wash would overwrite them) */
  fxFree: boolean;
  last: MoveId | null;
  /** thumbs-up / thumbs-down totals, -3..3 */
  score: Partial<Record<MoveId, number>>;
  forced: MoveChoice;
}

export const scoreFactor = (s = 0): number => clamp(1 + 0.3 * clamp(s, -3, 3), 0.3, 2);

export function moveWeights(c: MoveCtx): Record<MoveId, number> {
  const w: Record<MoveId, number> = { blend: 0, filter: 0, echo: 0, wash: 0, dropswap: 0, brake: 0 };
  if (c.style === 'cut') { w.blend = 1; return w; }
  const clashKey = c.keyDist !== null && c.keyDist >= 3, closeKey = c.keyDist !== null && c.keyDist <= 1;
  const hot = ['party', 'club', 'hiphop'].includes(c.vibeId), chill = c.vibeEnergy < 0.5 || c.vibeId === 'vibes' || c.vibeId === 'rnb' || c.vibeId === 'smooth';

  // bass-swap blend: the default for songs that fit
  w.blend = c.beatMatch ? 3 : 0.7;
  if (closeKey) w.blend *= 1.4;
  if (clashKey) w.blend *= 0.1;
  if (c.clash > 0.5) w.blend *= 0.5;
  if (c.style === 'smooth') w.blend *= 1.6;

  // filter sweep: works with almost anything, best when the overlap is long or the keys disagree
  w.filter = c.beatMatch ? 1.8 : 1.4;
  if (clashKey) w.filter *= 2.2; else if (c.keyDist === 2) w.filter *= 1.3;
  if (c.style === 'smooth') w.filter *= 1.3;
  if (c.clash > 0.5) w.filter *= 1.2;

  if (c.fxFree) {
    // echo-out: hides a tempo or key gap and works for any energy
    w.echo = 1.3;
    if (!c.beatMatch) w.echo *= 2.6;
    if (clashKey) w.echo *= 2.2;
    if (c.clash > 0.5) w.echo *= 1.7;
    if (c.style === 'quick' || hot) w.echo *= 1.3;
    if (c.style === 'smooth') w.echo *= 0.6;
    // reverb wash: for slow, cooling or chill sets
    w.wash = 0.7;
    if (chill) w.wash *= 2.6;
    if (c.energyDelta < -0.1) w.wash *= 1.8;
    if (!c.beatMatch) w.wash *= 1.5;
    if (hot) w.wash *= 0.4;
  }

  // drop swap: only into a real drop / hot section, with a build
  if (c.grids && (c.entryKind === 'drop' || c.entryKind === 'hot' || c.energyDelta > 0.1) && c.style !== 'smooth') {
    w.dropswap = 2.2;
    if (c.entryKind === 'drop') w.dropswap *= 1.8;
    if (c.energyDelta > 0.1) w.dropswap *= 1.5;
    if (hot) w.dropswap *= 1.5;
    if (chill) w.dropswap *= 0.3;
  }

  // spin-back: short, energetic exits
  if (!chill && c.style !== 'smooth') {
    w.brake = 0.55;
    if (c.style === 'quick') w.brake *= 1.8;
    if (hot) w.brake *= 1.6;
    if (!c.beatMatch) w.brake *= 1.5;
    if (c.vibeId === 'party') w.brake *= 1.4;
  }

  for (const m of Object.keys(w) as MoveId[]) {
    w[m] *= scoreFactor(c.score[m]);
    if (m === c.last) w[m] *= 0.4; // never the same trick twice in a row
  }
  return w;
}

function whyMove(m: MoveId, c: MoveCtx): string {
  const gap = c.gap !== null ? `${(c.gap * 100).toFixed(0)}% tempo gap` : '';
  switch (m) {
    case 'blend': return c.beatMatch ? 'tempos and keys fit' : 'plain overlap';
    case 'filter': return c.keyDist !== null && c.keyDist >= 3 ? 'keys clash, so the old song is filtered away' : c.beatMatch ? 'filter sweep' : `${gap || 'no beat match'}: the filter hides it`;
    case 'echo': return !c.beatMatch ? `${gap || 'no beat match'}: echo covers the gap` : c.keyDist !== null && c.keyDist >= 3 ? 'keys clash: cut and echo out' : c.clash > 0.5 ? 'vocals would overlap: cut and echo out' : 'echo out';
    case 'wash': return c.energyDelta < -0.1 ? 'energy comes down: reverb wash' : 'reverb wash';
    case 'dropswap': return c.entryKind === 'drop' ? 'riser into the next song\'s drop' : 'riser into a bigger section';
    default: return 'quick spin-back';
  }
}

/** Pick the move: the DJ's forced choice when it is possible, otherwise a weighted random draw. */
export function chooseMove(c: MoveCtx, rng: () => number = Math.random): { move: MoveId; why: string } {
  const w = moveWeights(c);
  if (c.forced !== 'auto') {
    const f = c.forced;
    const ok = f === 'blend' || f === 'filter' || (f === 'brake') || ((f === 'echo' || f === 'wash') && c.fxFree) || (f === 'dropswap' && c.grids);
    if (ok) return { move: f, why: 'your choice' };
  }
  const entries = (Object.entries(w) as [MoveId, number][]).filter(([, v]) => v > 0);
  if (!entries.length) return { move: 'blend', why: whyMove('blend', c) };
  const total = entries.reduce((s, [, v]) => s + v, 0);
  let r = rng() * total;
  for (const [m, v] of entries) { r -= v; if (r <= 0) return { move: m, why: whyMove(m, c) }; }
  const m = entries[0][0];
  return { move: m, why: whyMove(m, c) };
}

// ───────────── shaping the overlap ─────────────
export interface Variation {
  /** where in the blend the bass changes hands (0..1) */
  swapAt: number;
  /** how far the outgoing filter closes (0..1) */
  depth: number;
}
/** Small random differences, so two similar transitions never sound the same. */
export function vary(rng: () => number): Variation {
  return { swapAt: 0.44 + rng() * 0.12, depth: 0.8 + rng() * 0.15 };
}

export interface Gains { out: number; inc: number }
/** Channel volume of both decks across an overlap (u = 0..1). Both are full for a while, then the old one leaves: a DJ rides the fader like this. */
export function overlapGains(move: 'blend' | 'filter', u: number, long: boolean): Gains {
  u = clamp(u, 0, 1);
  let out: number, inc: number;
  if (!long) {
    out = Math.cos(u * Math.PI * 0.5); inc = Math.sin(u * Math.PI * 0.5);
    const d = 1 - 0.14 * Math.sin(Math.PI * u);
    return { out: out * d, inc: inc * d };
  }
  if (move === 'filter') {
    inc = Math.sin(clamp(u / 0.25, 0, 1) * Math.PI * 0.5);
    out = u < 0.8 ? 1 : Math.cos(((u - 0.8) / 0.2) * Math.PI * 0.5);
  } else {
    inc = Math.sin(clamp(u / 0.45, 0, 1) * Math.PI * 0.5);
    out = u < 0.55 ? 1 : Math.cos(((u - 0.55) / 0.45) * Math.PI * 0.5);
  }
  const d = 1 / (1 + 0.3 * Math.min(inc, out)); // two full-level songs would be louder than one: pull both back a little
  return { out: out * d, inc: inc * d };
}

export interface Strip { lo: number; mid: number; hi: number; filt: number }
/** EQ knobs (-1..1) and filter knob (-1 low-pass .. +1 high-pass) of both decks across an overlap. Mids and highs come in first, the bass changes hands last. */
export function overlapStrips(move: 'blend' | 'filter', u: number, v: Variation, bassSwap: boolean): { out: Strip; inc: Strip } {
  u = clamp(u, 0, 1);
  const k = smooth((u - v.swapAt + 0.05) / 0.1);
  if (move === 'filter') {
    const hp = v.depth * smooth((u - 0.15) / 0.7);
    return {
      out: { lo: 0, mid: 0, hi: 0, filt: hp },
      inc: { lo: bassSwap ? -(1 - smooth((u - (v.swapAt - 0.05)) / 0.1)) : 0, mid: 0, hi: 0, filt: -(1 - smooth(u / 0.7)) },
    };
  }
  return {
    out: { lo: bassSwap ? -k : 0, mid: -0.5 * smooth((u - v.swapAt) / (1 - v.swapAt)), hi: -0.6 * smooth((u - 0.7) / 0.3), filt: 0 },
    inc: { lo: bassSwap ? -(1 - k) : 0, mid: -0.7 * (1 - smooth(u / 0.35)), hi: -0.6 * (1 - smooth(u / 0.25)), filt: 0 },
  };
}

/** Tempo ride across a blend: 0 until about a quarter of the way, 1 near the end. */
export const ride = (u: number): number => smooth((u - 0.25) / 0.6);

/** How far the incoming song's pitch has to move after the blend so it is back at its own tempo: seconds, slower for bigger changes. */
export const glideSeconds = (pitch: number): number => clamp(Math.abs(pitch) * 100 / 0.4, 6, 24);
/** Ease in and out. */
export const glideEase = (p: number): number => smooth(p);

// ───────────── move geometry ─────────────
/** Beats the outgoing song plays alone before a cut move hands over. */
export function leadBeats(m: MoveId, style: 'smooth' | 'standard' | 'quick' | 'cut'): number {
  if (m === 'brake') return 0;
  if (m === 'dropswap') return style === 'quick' ? 4 : 8;
  return 4;
}
/** Seconds the tail of a cut move rings on after the hand-over. */
export function tailSeconds(m: MoveId, beatSec: number): number {
  switch (m) {
    case 'echo': return clamp(6.5 * beatSec, 2, 4.5);
    case 'wash': return 3.4;
    case 'dropswap': return 0.6;
    case 'brake': return 1.1;
    default: return 0;
  }
}
