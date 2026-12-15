/**
 * "Which deck is safe to load into?" A deck is LIVE when it is playing and the audience can actually hear it
 * (channel fader up and crossfader not cutting it). Loading into a live deck would interrupt the music, so every
 * loading shortcut picks a deck that is not live. Pure functions, unit-tested (tests/dj.test.ts).
 */
export const LIVE_THRESHOLD = 0.08;

export interface DeckLevel { loaded: boolean; playing: boolean; /** 0..1: channel fader × crossfader side × master */ audible: number }

export const isLive = (d: DeckLevel): boolean => d.loaded && d.playing && d.audible > LIVE_THRESHOLD;

export type DeckId = 'A' | 'B';
export const otherDeck = (d: DeckId): DeckId => (d === 'A' ? 'B' : 'A');

/**
 * The deck a "load" with no explicit target should go to, or null when both are live.
 * Preference among safe decks: an empty one, then one that is not playing, then the one not loaded last.
 */
export function pickSafeDeck(a: DeckLevel, b: DeckLevel, lastLoaded: DeckId | null): DeckId | null {
  const safe: DeckId[] = [];
  if (!isLive(a)) safe.push('A');
  if (!isLive(b)) safe.push('B');
  if (!safe.length) return null;
  if (safe.length === 1) return safe[0];
  const lv = { A: a, B: b };
  const empty = safe.filter((d) => !lv[d].loaded);
  if (empty.length === 1) return empty[0];
  if (empty.length === 2) return lastLoaded === 'A' ? 'B' : 'A';
  const idle = safe.filter((d) => !lv[d].playing);
  if (idle.length === 1) return idle[0];
  return lastLoaded ? otherDeck(lastLoaded) : 'A';
}

/** Channel contribution to the main output: fader curve × crossfader gain × master. */
export const faderCurve = (v: number): number => Math.pow(Math.min(1, Math.max(0, v)), 1.6);

export type XfCurve = 'smooth' | 'blend' | 'cut';
export function xfGains(x: number, curve: XfCurve): { A: number; B: number } {
  if (curve === 'smooth') return { A: Math.cos((x * Math.PI) / 2), B: Math.sin((x * Math.PI) / 2) };
  if (curve === 'blend') return { A: Math.min(1, 2 * (1 - x)), B: Math.min(1, 2 * x) };
  return { A: x < 0.96 ? 1 : 0, B: x > 0.04 ? 1 : 0 };
}
