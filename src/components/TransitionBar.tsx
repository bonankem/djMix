import { useStore } from '../store/useStore';
import { READINESS_TEXT, type Readiness } from '../audio/countdown';
import type { TInfo } from './useTransition';

const CHIP: Record<Readiness, string> = {
  idle: 'hidden', analysing: 'bg-white/10 text-white/70 ring-white/15', preparing: 'bg-sky-400/15 text-sky-300 ring-sky-300/30',
  ready: 'bg-lime/15 text-lime ring-lime/30', zone: 'bg-[#22c55e] text-black ring-transparent animate-pulse', mixing: 'bg-lime text-ink-950 ring-transparent', complete: 'bg-white/10 text-white/80 ring-white/20',
};
const HINT: Record<Readiness, string> = {
  idle: '', analysing: 'Analysing the current or next track…', preparing: 'Loading the next track onto the idle deck…', ready: 'Next track is prepared.',
  zone: 'A great moment to mix in the next track.', mixing: 'Transition in progress.', complete: 'Transition finished.',
};

/** Transition status + a minimal live countdown (can be turned off in Settings). */
export function TransitionBar({ info }: { info: TInfo }) {
  const show = useStore((s) => s.settings.countdowns);
  const { status, count } = info;
  if (status === 'idle' && !count.length) return null;
  return (
    <div className="flex min-h-[28px] flex-wrap items-center gap-x-3 gap-y-1" role="status" aria-live="off">
      {status !== 'idle' && <span title={HINT[status]} className={`rounded-full px-2.5 py-1 text-[10.5px] font-bold tracking-[0.14em] ring-1 ${CHIP[status]}`}>{READINESS_TEXT[status]}</span>}
      {show && count.slice(0, 2).map((c, i) => <span key={c.id} className={`font-mono text-[12px] tabular-nums ${i === 0 ? 'text-white/85' : 'text-white/60'}`}>{c.text}</span>)}
    </div>
  );
}
