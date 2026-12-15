import { useRef, useState } from 'react';
import { dj } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { SAMPLE_KEYS, SAMPLE_NAMES } from '../audio/dj/fx';
import { Btn, Knob, mmss, useFrame } from './controls';

/** One compact row: sampler pads, bottom-panel switch and the mix recorder. (The effects have their own per-deck panel.) */
export function PerformanceStrip({ onHelp }: { onHelp: () => void }) {
  const rec = useDJ((s) => s.mixer.recording);
  const easy = useDJ((s) => s.ui.easy);
  const bottom = useDJ((s) => s.ui.bottom), setUi = useDJ((s) => s.setUi);
  const [sv, setSv] = useState(0.7);
  const recT = useRef<HTMLSpanElement>(null);
  const flash = useRef<Record<number, number>>({});
  const [, setTick] = useState(0);
  useFrame(() => { if (recT.current) recT.current.textContent = rec ? mmss(dj.recordingSeconds(), false) : ''; });
  const hit = (i: number) => {
    dj.triggerSample(i);
    flash.current[i] = performance.now();
    setTick((x) => x + 1);
    setTimeout(() => setTick((x) => x + 1), 160);
  };

  return (
    <section aria-label="Sampler and recorder" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-[#12161b] px-3 py-2 outline outline-1 -outline-offset-1 outline-white/[0.07]">
      {/* sampler */}
      <div className="flex items-center gap-2" role="group" aria-label="Sampler pads">
        <span className="w-12 text-[11px] font-bold leading-tight tracking-wider text-white/60">SAMPLER</span>
        <div className="grid grid-cols-8 gap-1">
          {SAMPLE_NAMES.map((n, i) => {
            const on = performance.now() - (flash.current[i] ?? -1e9) < 150;
            return (
              <button
                key={n} type="button" onPointerDown={(e) => { e.preventDefault(); hit(i); }} onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); hit(i); } }}
                title={`${n} (key ${SAMPLE_KEYS[i].toUpperCase()})`} aria-label={`Sample ${n}`}
                className={`flex h-9 w-[58px] flex-col items-center justify-center rounded-md border text-[10px] font-bold leading-none transition-colors ${on ? 'border-transparent bg-amber-300 text-black' : 'border-white/10 bg-[#1a1f26] text-white/85 hover:border-white/30'}`}
              >{n}<span className="mt-0.5 font-mono text-[9.5px] opacity-60">{SAMPLE_KEYS[i].toUpperCase()}</span></button>
            );
          })}
        </div>
        <Knob size={38} label="VOL" value={sv} min={0} max={1.5} def={0.7} color="#ffffff" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => { setSv(v); dj.setSampleVol(v); }} />
      </div>

      <div className="ml-auto flex items-center gap-2">
        {!easy && <div className="flex" role="group" aria-label="Bottom panel">
          <Btn className="!h-9 !rounded-r-none !px-3 !text-[12px]" pressed={bottom === 'library'} color="#d9dde3" onClick={() => setUi({ bottom: 'library' })} title="Show the music library">LIBRARY</Btn>
          <Btn className="!h-9 !rounded-l-none !px-3 !text-[12px]" pressed={bottom === 'drums'} color="#ffd84d" onClick={() => setUi({ bottom: 'drums' })} title="Show the playable drum machine: play it with your keyboard or the pads, over either deck">DRUMS</Btn>
        </div>}
        <Btn className="!h-9 !px-3 !text-[12px]" pressed={rec} color="#ef4444" onClick={() => dj.toggleRecording()} title="Record the main output to a file (saved to your downloads when you stop)">{rec ? '■ STOP' : '● REC'}</Btn>
        <span ref={recT} className="w-10 font-mono text-[12px] text-red-300" />
        <Btn className="!h-9 !px-3 !text-[12px]" onClick={onHelp} title="Keyboard shortcuts">KEYS</Btn>
      </div>
    </section>
  );
}
