import { playScopeLabel, usePlayScope } from '../store/usePlayScope';

/** Shows (and clears) the "play only from this folder" setting. Renders nothing while all music is in play. */
export function PlayScopeChip({ className = '' }: { className?: string }) {
  const path = usePlayScope((s) => s.path), set = usePlayScope((s) => s.set);
  if (!path) return null;
  return (
    <span className={`inline-flex max-w-[360px] items-center gap-1.5 rounded-full bg-lime/15 px-2.5 py-1 text-[12px] font-medium text-lime ring-1 ring-lime/40 ${className}`} title={`Auto-DJ only picks songs from ${playScopeLabel(path)}`}>
      <span aria-hidden="true">📁</span><span className="truncate">Only playing: {playScopeLabel(path)}</span>
      <button type="button" onClick={() => set(null)} aria-label="Play from the whole library again" className="rounded-full px-1 hover:bg-lime/25">✕</button>
    </span>
  );
}
