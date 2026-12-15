import { useStore } from '../store/useStore';
import { fmtTime } from '../lib/format';

const KIND: Record<string, string> = { beatmatched: 'Beatmatched', crossfade: 'Crossfade', skip: 'Skip', cut: 'Quick fade' };

export function HistoryPanel() {
  const transitions = useStore((s) => s.transitions);
  const tracks = useStore((s) => s.tracks);
  if (!transitions.length) {
    return <p className="rounded-2xl bg-white/[0.03] p-5 text-sm leading-relaxed text-white/50 ring-1 ring-white/[0.06]">No transitions yet. Press play — every mix DUMMY BEAT performs is logged here with how it was done.</p>;
  }
  return (
    <ol className="space-y-2">
      {[...transitions].reverse().map((t) => (
        <li key={t.id} className="rounded-2xl bg-white/[0.03] p-3.5 ring-1 ring-white/[0.06]">
          <div className="flex items-center justify-between text-[11px] text-white/60">
            <span className={`rounded-full px-2 py-0.5 font-medium ${t.kind === 'beatmatched' ? 'bg-lime/12 text-lime' : 'bg-white/[0.07] text-white/65'}`}>{KIND[t.kind] ?? t.kind}</span>
            <span className="font-mono">session {fmtTime(t.at)} · {t.seconds.toFixed(1)}s</span>
          </div>
          <div className="mt-2 text-sm">
            <span className="text-white/60">{tracks[t.fromId]?.title ?? 'Removed track'}</span>
            <span className="mx-2 text-lime">→</span>
            <span className="font-medium">{tracks[t.toId]?.title ?? 'Removed track'}</span>
          </div>
          <p className="mt-1 text-xs text-white/60">{t.note}</p>
        </li>
      ))}
    </ol>
  );
}
