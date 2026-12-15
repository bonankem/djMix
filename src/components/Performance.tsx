import { engine, useStore } from '../store/useStore';
import { useView } from '../store/useView';
import { setAutopilot } from '../lib/autopilot';
import { studio } from '../audio/studio/studio';
import { DRUM_KEYS } from '../hooks';

/** Header switch. Works from any screen and carries on from what is playing: it is not another mode. */
export function AutopilotButton() {
  const on = useView((s) => s.autopilot);
  return (
    <button onClick={() => void setAutopilot(!on)} aria-pressed={on} title={on ? 'Autopilot is flying: click to take back control' : 'Autopilot: Auto DJ carries on from what is playing, hands-free'}
      className={`flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-[13px] font-semibold ring-1 transition active:scale-95 ${on ? 'bg-lime text-ink-950 ring-transparent' : 'text-white/85 ring-white/20 hover:bg-white/10'}`}>
      <span className={`h-2 w-2 rounded-full ${on ? 'animate-pulse bg-ink-950' : 'bg-white/40'}`} />Autopilot
    </button>
  );
}

/** Compact header chip while Autopilot is flying on the Decks screen: what is playing, skip, and take over. */
export function AutopilotBar() {
  const on = useView((s) => s.autopilot);
  const view = useView((s) => s.view);
  const track = useStore((s) => (s.currentId ? s.tracks[s.currentId] : undefined));
  if (!on || view !== 'auto') return null; // on the Decks screen the Auto-DJ panel shows everything
  return (
    <div className="hidden min-w-0 max-w-[340px] items-center gap-2 rounded-full bg-lime/10 py-1 pl-3 pr-1 ring-1 ring-lime/40 lg:flex" role="status">
      <span className="min-w-0 truncate text-[12.5px]"><b className="mr-1.5 text-[10.5px] uppercase tracking-wider text-lime">Auto</b>{track?.title ?? 'Starting…'}</span>
      <button onClick={() => void engine.next()} className="h-7 shrink-0 rounded-full px-2.5 text-[12px] ring-1 ring-white/15 hover:bg-white/10">Next</button>
    </div>
  );
}

/** Keys 1-5 (or tap) play drums over whatever is playing. */
export function DrumStrip() {
  return (
    <div className="fixed bottom-4 left-4 z-30 hidden gap-1.5 rounded-2xl bg-ink-900/90 p-1.5 ring-1 ring-white/10 backdrop-blur-xl sm:flex" role="group" aria-label="Drums: keys 1 to 5">
      {DRUM_KEYS.map((d) => (
        <button key={d.key} onPointerDown={(e) => { e.preventDefault(); studio.hitNow(d.voice); }} aria-keyshortcuts={d.key}
          className="flex h-12 w-14 flex-col items-center justify-center rounded-xl bg-white/[0.06] text-[10.5px] text-white/80 transition active:scale-90 active:bg-lime active:text-ink-950">
          <span className="font-mono text-[15px] font-bold">{d.key}</span>{d.label}
        </button>
      ))}
    </div>
  );
}
