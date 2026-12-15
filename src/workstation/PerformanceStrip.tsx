import { useRef, useState } from 'react';
import { dj, DECK_COLOR } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { SAMPLE_KEYS, SAMPLE_NAMES, type FxType } from '../audio/dj/fx';
import { Btn, Knob, mmss, useFrame } from './controls';

const FX_TYPES: [FxType, string][] = [['echo', 'ECHO'], ['reverb', 'REVERB'], ['flanger', 'FLANGER']];
const PARAM_LABEL: Record<FxType, string> = { echo: 'TIME', reverb: 'TONE', flanger: 'RATE' };

/** One compact row: effects unit, sampler pads and the mix recorder. Everything here is wired to the audio engine. */
export function PerformanceStrip({ onHelp }: { onHelp: () => void }) {
  const fx = useDJ((s) => s.fx);
  const rec = useDJ((s) => s.mixer.recording);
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
    <section aria-label="Effects, sampler and recorder" className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg bg-[#12161b] px-3 py-2 outline outline-1 -outline-offset-1 outline-white/[0.07]">
      {/* FX */}
      <div className="flex items-center gap-2" role="group" aria-label="Effects unit">
        <span className="w-9 text-[11px] font-bold leading-tight tracking-wider text-white/60">FX</span>
        <div className="flex" role="group" aria-label="Effect type">
          {FX_TYPES.map(([t, l]) => (
            <Btn key={t} className="!h-9 !rounded-none !px-2.5 !text-[11px] first:!rounded-l-md last:!rounded-r-md" pressed={fx.type === t} color="#ffa629" onClick={() => dj.setFx({ type: t })}>{l}</Btn>
          ))}
        </div>
        <Btn className="!h-9 !px-3 !text-[12px]" pressed={fx.on} color="#ffa629" onClick={() => dj.setFx({ on: !fx.on })} title="Switch the effect on or off">{fx.on ? 'FX ON' : 'FX OFF'}</Btn>
        <div className="flex gap-1" role="group" aria-label="Decks sent to the effect">
          {(['A', 'B'] as const).map((d) => <Btn key={d} className="!h-9 !min-w-[34px] !px-0" pressed={fx.assign[d]} color={DECK_COLOR[d]} onClick={() => dj.setFx({ assign: { [d]: !fx.assign[d] } })} title={`Send Deck ${d} through the effect`}>{d}</Btn>)}
        </div>
        <Knob size={38} label={PARAM_LABEL[fx.type]} value={fx.param} min={0} max={1} def={0.5} color="#ffa629" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => dj.setFx({ param: v })} />
        <Knob size={38} label="WET" value={fx.wet} min={0} max={1} def={0.5} color="#ffa629" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => dj.setFx({ wet: v })} />
        <Knob size={38} label="FDBK" value={fx.feedback} min={0} max={0.9} def={0.5} color="#ffa629" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => dj.setFx({ feedback: v })} title="Feedback (echo and flanger)" />
      </div>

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
        <div className="flex" role="group" aria-label="Bottom panel">
          <Btn className="!h-9 !rounded-r-none !px-3 !text-[12px]" pressed={bottom === 'library'} color="#d9dde3" onClick={() => setUi({ bottom: 'library' })} title="Show the music library">LIBRARY</Btn>
          <Btn className="!h-9 !rounded-l-none !px-3 !text-[12px]" pressed={bottom === 'drums'} color="#ffd84d" onClick={() => setUi({ bottom: 'drums' })} title="Show the playable drum machine: play it with your keyboard or the pads, over either deck">DRUMS</Btn>
        </div>
        <Btn className="!h-9 !px-3 !text-[12px]" pressed={rec} color="#ef4444" onClick={() => dj.toggleRecording()} title="Record the main output to a file (saved to your downloads when you stop)">{rec ? '■ STOP' : '● REC'}</Btn>
        <span ref={recT} className="w-10 font-mono text-[12px] text-red-300" />
        <Btn className="!h-9 !px-3 !text-[12px]" onClick={onHelp} title="Keyboard shortcuts">KEYS</Btn>
      </div>
    </section>
  );
}
