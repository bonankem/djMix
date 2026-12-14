/** Live countdowns and the transition-readiness status. Everything is real playback position vs. analysed structure. */
export type PrepMode = 'early' | 'normal' | 'last' | 'auto';
export const PREP_LABEL: Record<PrepMode, string> = { early: 'Early', normal: 'Normal', last: 'Last minute', auto: 'Automatic' };
export const LEAD = { early: { preview: 60, prepare: 40 }, normal: { preview: 30, prepare: 15 }, last: { preview: 12, prepare: 6 } } as const;

export interface CountItem { id: 'preview' | 'prepare' | 'opens' | 'closes' | 'outro'; text: string; seconds: number }

export interface CountInput {
  pos: number; // media seconds in the current track
  rate: number; // playback rate (media s per real s)
  /** media time the transition is expected to start (engine plan, else best zone) */
  target: number | null;
  window: { start: number; end: number } | null;
  outroStart: number | null;
  prep: PrepMode;
  nextReady: boolean;
}

export function effectivePrep(p: PrepMode, nextReady: boolean): 'early' | 'normal' | 'last' {
  return p === 'auto' ? (nextReady ? 'normal' : 'early') : p;
}

const secs = (media: number, pos: number, rate: number) => (media - pos) / Math.max(0.5, rate);
const n = (s: number) => Math.max(1, Math.round(s));

/** Upcoming events, soonest first. Events already in the past are not listed. */
export function countdowns(i: CountInput): CountItem[] {
  const out: CountItem[] = [];
  const lead = LEAD[effectivePrep(i.prep, i.nextReady)];
  if (i.target !== null) {
    const sp = secs(i.target - lead.preview, i.pos, i.rate), sq = secs(i.target - lead.prepare, i.pos, i.rate);
    if (sp > 0.5) out.push({ id: 'preview', text: `Preview next in ${n(sp)}s`, seconds: sp });
    if (sq > 0.5) out.push({ id: 'prepare', text: `Prepare next track in ${n(sq)}s`, seconds: sq });
  }
  if (i.window) {
    const so = secs(i.window.start, i.pos, i.rate), sc = secs(i.window.end, i.pos, i.rate);
    if (so > 0.5) out.push({ id: 'opens', text: `Best transition window opens in ${n(so)}s`, seconds: so });
    else if (sc > 0.5) out.push({ id: 'closes', text: `Transition window closes in ${n(sc)}s`, seconds: sc });
  }
  if (i.outroStart !== null) {
    const s = secs(i.outroStart, i.pos, i.rate);
    if (s > 0.5) out.push({ id: 'outro', text: `Outro starts in ${n(s)}s`, seconds: s });
  }
  return out.sort((a, b) => a.seconds - b.seconds);
}

export type Readiness = 'idle' | 'analysing' | 'preparing' | 'ready' | 'zone' | 'mixing' | 'complete';
export const READINESS_TEXT: Record<Readiness, string> = {
  idle: '', analysing: 'ANALYSING', preparing: 'PREPARING', ready: 'READY', zone: 'GREEN ZONE OPEN', mixing: 'MIXING', complete: 'COMPLETE',
};

export function readiness(i: { playing: boolean; curAnalysed: boolean; nextAnalysed: boolean; hasNext: boolean; nextReady: boolean; inGreen: boolean; mixing: boolean; justCompleted: boolean }): Readiness {
  if (i.mixing) return 'mixing';
  if (i.justCompleted) return 'complete';
  if (!i.playing) return 'idle';
  if (!i.curAnalysed || (i.hasNext && !i.nextAnalysed)) return 'analysing';
  if (i.hasNext && !i.nextReady) return 'preparing';
  if (i.inGreen && i.hasNext) return 'zone';
  return i.hasNext ? 'ready' : 'idle';
}
