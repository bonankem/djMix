import { useEffect, useMemo, useRef, useState } from 'react';
import { engine, useStore } from '../store/useStore';
import { referenceId, useView } from '../store/useView';
import type { TrackRecord } from '../types';
import { planTransition } from '../audio/transition';
import { computeZones, zoneAt, type ZoneMap } from '../audio/zones';
import { detectCues, effectiveCues, type Cue } from '../audio/cues';
import { countdowns, readiness, type CountItem, type Readiness } from '../audio/countdown';
import { scoreCompat, type Compat } from '../audio/compat';
import { rankNext } from '../audio/autopick';

export interface TInfo {
  track: TrackRecord | null;
  next: TrackRecord | null;
  zones: ZoneMap | null;
  cues: Cue[];
  count: CountItem[];
  status: Readiness;
  compat: Compat | null;
  /** live playback position (media s); call every frame */
  getPos: () => number;
  dur: number;
  /** engine's planned mix window in the current track (Auto DJ view) */
  plan: { start: number; end: number } | null;
}

/**
 * Everything the transition UI needs for the track the audience is hearing: zones, cue points, countdowns, status.
 * Auto DJ view: the engine's current/next track and real playback position.
 * Decks view: the audible deck's track, and the best-ranked successor from the whole library.
 */
export function useTransition(): TInfo {
  const view = useView((s) => s.view);
  const deckState = useView((s) => s.decks);
  const tracks = useStore((s) => s.tracks);
  const queue = useStore((s) => s.queue);
  const currentId = useStore((s) => s.currentId);
  const snapshot = useStore((s) => s.snapshot);
  const settings = useStore((s) => s.settings);
  const history = useStore((s) => s.history);
  const custom = useStore((s) => s.customCues);
  const txCount = useStore((s) => s.transitions.length);
  const [, setTick] = useState(0);
  useEffect(() => { const h = setInterval(() => setTick((t) => t + 1), 250); return () => clearInterval(h); }, []);

  const refId = referenceId(view, deckState, currentId);
  const track = refId ? tracks[refId] ?? null : null;
  const side: 'A' | 'B' | null = view === 'decks' && refId ? (deckState.A.id === refId ? 'A' : deckState.B.id === refId ? 'B' : null) : null;
  const slot = side ? deckState[side] : null;

  // successor: Auto DJ → the engine's / queue's next; Decks → best-ranked track in the whole library
  const nextId = useMemo(() => {
    if (!track) return null;
    if (view === 'auto') {
      if (snapshot.nextId && tracks[snapshot.nextId]) return snapshot.nextId;
      const i = queue.indexOf(track.id);
      for (let k = i + 1; k < queue.length; k++) if (tracks[queue[k]]?.status !== 'error') return queue[k];
      return null;
    }
    if (!track.analysis) return null;
    const other = side === 'A' ? deckState.B : deckState.A;
    if (other.id && tracks[other.id]) return other.id; // already loaded on the other deck
    return rankNext(track, tracks, history)[0]?.id ?? null;
  }, [track, view, snapshot.nextId, queue, tracks, history, side, deckState.A.id, deckState.B.id]);
  const next = nextId ? tracks[nextId] ?? null : null;

  const zones = useMemo(() => {
    const A = track?.analysis;
    if (!track || !A) return null;
    const B = next?.analysis;
    const p = next ? planTransition({ a: track, b: next, fromPos: 0, rateA: 1, personality: settings.personality, tempoMatch: settings.tempoMatch, eqMix: settings.eqMix, keyAware: settings.keyAware, mode: 'auto' }) : null;
    return computeZones(A, { dur: p?.duration ?? 12, B, bStart: p?.bStart ?? 0 });
  }, [track, next, settings.personality, settings.tempoMatch, settings.eqMix, settings.keyAware]);

  const cues = useMemo(() => (track?.analysis ? effectiveCues(detectCues(track.analysis), track ? custom[track.id] : undefined) : []), [track, custom]);
  const compat = useMemo(() => (track && next ? scoreCompat(track, next) : null), [track, next]);

  // live position (interpolated between deck-state messages in Decks view)
  const lastMsg = useRef({ at: performance.now(), pos: 0 });
  if (slot) lastMsg.current = lastMsg.current.pos === (slot.pos ?? 0) ? lastMsg.current : { at: performance.now(), pos: slot.pos ?? 0 };
  const getPos = () => {
    if (view === 'auto') return engine.positionOf(refId)?.pos ?? 0;
    if (!slot) return 0;
    return slot.playing ? lastMsg.current.pos + ((performance.now() - lastMsg.current.at) / 1000) * (slot.rate ?? 1) : slot.pos ?? 0;
  };
  const pos = getPos();
  const dur = track?.analysis?.duration ?? (view === 'auto' ? engine.positionOf(refId)?.duration : slot?.dur) ?? 0;
  const rate = view === 'auto' ? engine.currentRate() : slot?.rate ?? 1;

  const mixInfo = view === 'auto' ? engine.mixInfo() : null;
  const plan = mixInfo?.window ?? null;
  const best = zones?.best[0] ?? null;
  const target = mixInfo?.plan ? mixInfo.plan.aMixStart : best?.start ?? null;
  const other = side === 'A' ? deckState.B : side === 'B' ? deckState.A : null;
  const nextReady = view === 'auto' ? engine.isNextReady() : !!other?.loaded;
  const playing = view === 'auto' ? snapshot.status === 'playing' : !!slot?.playing;
  const mixing = view === 'auto' ? snapshot.txPhase === 'mixing' : deckState.A.playing && deckState.B.playing && deckState.x > 0.1 && deckState.x < 0.9;

  const doneAt = useRef({ n: txCount, t: 0 });
  if (doneAt.current.n !== txCount) doneAt.current = { n: txCount, t: performance.now() };
  const justCompleted = performance.now() - doneAt.current.t < 4000 && !mixing && doneAt.current.t > 0;

  const status = readiness({
    playing, curAnalysed: !!track?.analysis, nextAnalysed: !!next?.analysis, hasNext: !!next, nextReady, mixing, justCompleted,
    inGreen: !!zones && zoneAt(zones, pos)?.level === 'green',
  });
  const count = track?.analysis && playing && !mixing
    ? countdowns({ pos, rate, target, window: best ? { start: best.start, end: best.end } : null, outroStart: track.analysis.outroStart, prep: settings.prep, nextReady })
    : [];

  return { track, next, zones, cues, count, status, compat, getPos, dur, plan };
}
