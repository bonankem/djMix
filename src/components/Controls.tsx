import { engine, useStore } from '../store/useStore';
import { NextIcon, PauseIcon, PlayIcon, PrevIcon } from './Icons';

export function PlayButton({ size = 'lg' }: { size?: 'lg' | 'sm' }) {
  const status = useStore((s) => s.snapshot.status);
  const hasTracks = useStore((s) => s.queue.length > 0);
  const playing = status === 'playing';
  const loading = status === 'loading';
  const dim = size === 'lg' ? 'h-[76px] w-[76px] sm:h-[84px] sm:w-[84px]' : 'h-11 w-11';
  return (
    <button
      onClick={() => engine.toggle()}
      disabled={!hasTracks}
      aria-label={playing ? 'Pause' : 'Play'}
      title={playing ? 'Pause (Space)' : 'Play (Space)'}
      className={`${dim} relative grid place-items-center rounded-full bg-lime text-ink-950 transition-transform duration-150 hover:scale-[1.04] active:scale-95 disabled:opacity-40 disabled:hover:scale-100 ${!playing && hasTracks && size === 'lg' ? 'ab-pulse' : ''}`}
      style={{ boxShadow: playing ? '0 8px 36px rgba(182,255,59,0.3)' : undefined }}
    >
      {loading ? (
        <svg className="ab-spin" width={size === 'lg' ? 30 : 20} height={size === 'lg' ? 30 : 20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
      ) : playing ? (
        <PauseIcon size={size === 'lg' ? 34 : 20} />
      ) : (
        <PlayIcon size={size === 'lg' ? 36 : 20} className="translate-x-[2px]" />
      )}
    </button>
  );
}

export function SkipButtons({ size = 24 }: { size?: number }) {
  const hasTracks = useStore((s) => s.queue.length > 0);
  const cls = 'grid h-12 w-12 place-items-center rounded-full text-white/80 transition hover:bg-white/10 hover:text-white active:scale-90 disabled:opacity-30';
  return (
    <>
      <button className={cls} disabled={!hasTracks} onClick={() => void engine.prev()} aria-label="Previous track" title="Previous (←)">
        <PrevIcon size={size} />
      </button>
      <button className={cls} disabled={!hasTracks} onClick={() => void engine.next()} aria-label="Next track" title="Next (→)">
        <NextIcon size={size} />
      </button>
    </>
  );
}
