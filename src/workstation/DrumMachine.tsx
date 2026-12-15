import { memo, useEffect, useRef, useState } from 'react';
import { DEFAULT_KEYS, KITS, PADS, PAD_COUNT, drums, keyLabel, padName, useDrums } from '../audio/dj/drums';
import { Btn, Knob, useFrame } from './controls';

/** On-screen layout: keyboard-like, cymbals and hand percussion on top, kit drums below (indices into PADS). */
const LAYOUT = [8, 9, 12, 13, 11, 7, 10, 0, 1, 2, 3, 4, 5, 6];
const HUE = (i: number) => ['#ff5a4d', '#ffb340', '#ffd84d', '#ffe77a', '#ffe77a', '#6fd0ff', '#6fd0ff', '#d2b0ff', '#ffcf5f', '#ffcf5f', '#7ee6a5', '#7ee6a5', '#ff9a52', '#ff9a52'][i];

const Pad = memo(function Pad({ i, reg }: { i: number; reg: (i: number, el: HTMLButtonElement | null) => void }) {
  const code = useDrums((s) => s.keymap[i]), vol = useDrums((s) => s.padVol[i]), mute = useDrums((s) => s.padMute[i]);
  const sel = useDrums((s) => s.sel === i), custom = useDrums((s) => s.custom[i]), learn = useDrums((s) => s.learn === i);
  const c = HUE(i);
  const down = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button === 2) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect(), s = useDrums.getState();
    let v = 0.9;
    if ((e.pointerType === 'pen' || e.pointerType === 'touch') && e.pressure > 0 && e.pressure !== 0.5) v = 0.3 + 0.7 * e.pressure;
    else if (s.velMode === 'position') v = 0.35 + 0.65 * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    drums.hit(i, v);
  };
  return (
    <button
      ref={(el) => reg(i, el)} type="button" onPointerDown={down} onContextMenu={(e) => { e.preventDefault(); useDrums.setState({ sel: i }); }}
      onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); drums.hit(i, 0.9); } }}
      aria-label={`${padName(i)} pad, key ${keyLabel(code)}`} title={`${padName(i)}: key ${keyLabel(code)}. Click lower on the pad for a harder hit. Right-click to edit this pad.`}
      className={`relative flex min-h-[58px] touch-none select-none flex-col items-center justify-center rounded-lg border-2 text-white outline-none transition-[border-color] focus-visible:ring-2 focus-visible:ring-white ${sel ? 'border-white/70' : 'border-white/10'} ${mute ? 'opacity-40' : ''}`}
      style={{ background: `linear-gradient(180deg, ${c}26, ${c}0d)`, boxShadow: `inset 0 -3px 0 ${c}55` }}
    >
      <span className="absolute left-1.5 top-1 rounded bg-black/40 px-1.5 font-mono text-[13px] font-bold" style={{ color: c }}>{learn ? '…' : keyLabel(code)}</span>
      {custom && <span className="absolute right-1.5 top-1 max-w-[60%] truncate text-[9.5px] text-white/50" title={custom}>{custom}</span>}
      <span className="text-[13px] font-extrabold tracking-wide" style={{ color: c }}>{padName(i)}</span>
      {mute && <span className="text-[10px] font-bold text-red-300">MUTED</span>}
      <span className="absolute inset-x-2 bottom-1 h-[3px] rounded bg-white/10"><span className="block h-full rounded" style={{ width: `${Math.min(100, vol * 66)}%`, background: c }} /></span>
    </button>
  );
});

function Pads() {
  const els = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => drums.onHit((pad, vel) => {
    const el = els.current[pad]; if (!el) return;
    el.animate([{ filter: `brightness(${1.6 + vel})`, transform: 'scale(0.955)', backgroundColor: HUE(pad) + '66' }, { filter: 'brightness(1)', transform: 'scale(1)', backgroundColor: HUE(pad) + '00' }], { duration: 170, easing: 'ease-out' });
  }), []);
  const reg = (i: number, el: HTMLButtonElement | null) => { els.current[i] = el; };
  return (
    <div className="grid h-full min-h-0 grid-cols-7 grid-rows-2 gap-2" role="group" aria-label="Drum pads">
      {LAYOUT.map((i) => <Pad key={i} i={i} reg={reg} />)}
    </div>
  );
}

// ───────────── pattern (secondary) ─────────────
const CELL = 26, LABEL = 92;
function Pattern() {
  const pattern = useDrums((s) => s.pattern), seq = useDrums((s) => s.seq), slots = useDrums((s) => s.slots), lock = useDrums((s) => s.lock);
  const head = useRef<HTMLDivElement>(null);
  const [name, setName] = useState('');
  useFrame(() => {
    const i = drums.currentStep();
    if (head.current) { head.current.style.opacity = i < 0 ? '0' : '1'; head.current.style.transform = `translateX(${LABEL + Math.max(0, i) * CELL}px)`; }
  });
  const locked = lock.on && drums.deckBpm() > 0;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Btn className="!h-8 !px-3" pressed={seq.playing} color="#3ddc84" onClick={() => (seq.playing ? drums.stopSeq() : drums.startSeq())}>{seq.playing ? '■ STOP' : '▶ PLAY'}</Btn>
        <Btn className="!h-8 !px-3" pressed={seq.rec} color="#ef4444" onClick={() => drums.toggleRec()} title="Record what you play on the pads into the pattern, on the beat grid, while it loops">● REC</Btn>
        <label className="flex items-center gap-1 text-[12px] text-white/70">BPM
          <input type="number" min={50} max={220} value={locked ? Math.round(drums.deckBpm()) : seq.bpm} disabled={locked} onChange={(e) => drums.setSeq({ bpm: Math.min(220, Math.max(50, Number(e.target.value) || 120)) })} className="h-8 w-16 rounded border border-white/15 bg-[#161b22] px-1.5 font-mono text-[13px] disabled:opacity-60" aria-label="Pattern tempo" title={locked ? 'Following the deck (LOCK is on)' : 'Pattern tempo'} />
        </label>
        <label className="flex items-center gap-1 text-[12px] text-white/70">Swing
          <input type="range" min={0} max={60} value={Math.round(seq.swing * 100)} onChange={(e) => drums.setSeq({ swing: Number(e.target.value) / 100 })} className="h-1 w-20 accent-[#b6ff3b]" aria-label="Swing" />
          <span className="w-8 font-mono">{Math.round(seq.swing * 100)}%</span>
        </label>
        <select aria-label="Pattern length" value={seq.steps} onChange={(e) => { drums.setSeq({ steps: Number(e.target.value) as 16 | 32 }); e.currentTarget.blur(); }} className="h-8 rounded border border-white/15 bg-[#161b22] px-1.5 text-[12px]">
          <option value={16}>16 steps (1 bar)</option><option value={32}>32 steps (2 bars)</option>
        </select>
        <Btn className="!h-8 !px-2.5 !text-[11px]" onClick={() => drums.clearPattern()}>CLEAR</Btn>
        <span className="ml-auto flex items-center gap-1">
          <select aria-label="Saved patterns" value="" onChange={(e) => { if (e.target.value) drums.loadSlot(e.target.value); e.currentTarget.blur(); }} className="h-8 max-w-[140px] rounded border border-white/15 bg-[#161b22] px-1.5 text-[12px]">
            <option value="">Saved patterns{slots.length ? ` (${slots.length})` : ''}</option>
            {slots.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="name" aria-label="Pattern name" className="h-8 w-24 rounded border border-white/15 bg-[#161b22] px-1.5 text-[12px]" />
          <Btn className="!h-8 !px-2.5 !text-[11px]" onClick={() => { drums.saveSlot(name); setName(''); }}>SAVE</Btn>
          {slots.length > 0 && <Btn className="!h-8 !px-2 !text-[11px]" title="Delete the newest saved pattern" onClick={() => drums.deleteSlot(slots[slots.length - 1].id)}>DEL</Btn>}
        </span>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto rounded-md bg-[#0b0e12] p-1" role="grid" aria-label="Step sequencer">
        <div className="relative" style={{ width: LABEL + seq.steps * CELL }}>
          <div ref={head} className="pointer-events-none absolute top-0 z-10 h-full bg-lime/15" style={{ width: CELL, opacity: 0 }} />
          {PADS.map((_, pad) => (
            <div key={pad} className="flex items-center" style={{ height: 20 }} role="row">
              <span className="truncate pr-1 text-right text-[10.5px] font-bold" style={{ width: LABEL, color: HUE(pad) }}>{padName(pad)}</span>
              {Array.from({ length: seq.steps }, (_, s) => {
                const v = pattern[pad][s];
                return (
                  <button key={s} type="button" role="gridcell" aria-pressed={v > 0} aria-label={`${padName(pad)} step ${s + 1}`} onClick={() => drums.toggleStep(pad, s)}
                    className="h-[18px] rounded-[3px] border border-white/[0.07]" style={{ width: CELL - 2, margin: `0 1px 0 ${s % 4 === 0 && s ? 3 : 0}px`, background: v > 0 ? HUE(pad) : s % 4 === 0 ? '#1d232b' : '#151a20', opacity: v > 0 ? 0.35 + 0.65 * v : 1 }} />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ───────────── controls ─────────────
function Controls() {
  const s = useDrums();
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState('');
  const dbpm = s.lock.on ? drums.deckBpm() : 0;
  const sel = s.sel;
  return (
    <aside className="flex w-[330px] shrink-0 flex-col gap-2 overflow-y-auto rounded-lg bg-[#12161b] p-2 text-[12px] outline outline-1 -outline-offset-1 outline-white/[0.07]" aria-label="Drum controls">
      <div className="flex items-center gap-2">
        <select aria-label="Drum kit" value={s.kit} onChange={(e) => { void drums.setKit(e.target.value as typeof s.kit); e.currentTarget.blur(); }} className="h-9 min-w-0 flex-1 rounded-md border border-white/15 bg-[#161b22] px-2 text-[13px]" title={KITS.find((k) => k.id === s.kit)?.blurb}>
          {KITS.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
        <Knob size={38} label="DRUMS" value={s.master} min={0} max={1.2} def={0.85} color="#ffd84d" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => drums.setMaster(v)} title="Drum volume only: the decks are not affected" />
        <Btn className="!h-9 !px-2.5" pressed={s.muted} color="#ef4444" onClick={() => drums.setMuted(!s.muted)} title="Mute all drums instantly (key: `)">{s.muted ? 'MUTED' : 'MUTE'}</Btn>
      </div>
      {s.loading && <div className="text-[11px] text-amber-200/80">Preparing kit sounds…</div>}

      <div className="flex items-center gap-1" role="group" aria-label="View">
        <Btn className="!h-8 flex-1 !rounded-r-none" pressed={s.mode === 'play'} color="#d9dde3" onClick={() => useDrums.setState({ mode: 'play' })}>PLAY PADS</Btn>
        <Btn className="!h-8 flex-1 !rounded-l-none" pressed={s.mode === 'pattern'} color="#d9dde3" onClick={() => useDrums.setState({ mode: 'pattern' })} title="Optional: step sequencer, record and saved patterns">PATTERN</Btn>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-[#0e1217] p-1.5" role="group" aria-label="Sync to deck">
        <Btn className="!h-8 !px-2.5" pressed={s.lock.on} color="#3ddc84" onClick={() => drums.setLock({ on: !s.lock.on })} title="Lock to the deck's beat: hits are nudged onto its 16ths (never more than 45 ms), and the pattern follows its tempo">{s.lock.on ? 'LOCKED TO' : 'LOCK TO'}</Btn>
        <select aria-label="Deck to follow" value={s.lock.deck} onChange={(e) => { drums.setLock({ deck: e.target.value as 'auto' | 'A' | 'B' }); e.currentTarget.blur(); }} className="h-8 rounded border border-white/15 bg-[#161b22] px-1.5">
          <option value="auto">playing deck</option><option value="A">Deck A</option><option value="B">Deck B</option>
        </select>
        <select aria-label="Grid" value={s.lock.div} onChange={(e) => { drums.setLock({ div: Number(e.target.value) as 1 | 2 | 4 }); e.currentTarget.blur(); }} className="h-8 rounded border border-white/15 bg-[#161b22] px-1.5">
          <option value={4}>1/16</option><option value={2}>1/8</option><option value={1}>1/4</option>
        </select>
        <span className="font-mono text-white/70">{s.lock.on ? (dbpm ? `${dbpm.toFixed(1)} BPM` : 'no beat grid') : 'free'}</span>
      </div>

      <div className="rounded-md bg-[#0e1217] p-1.5" role="group" aria-label="Edit pad">
        <div className="flex items-center gap-1.5">
          <select aria-label="Pad to edit" value={sel} onChange={(e) => { useDrums.setState({ sel: Number(e.target.value) }); e.currentTarget.blur(); }} className="h-8 rounded border border-white/15 bg-[#161b22] px-1.5 font-bold" style={{ color: HUE(sel) }}>
            {Array.from({ length: PAD_COUNT }, (_, i) => <option key={i} value={i}>{padName(i)}</option>)}
          </select>
          <input type="range" min={0} max={1.5} step={0.01} value={s.padVol[sel]} onChange={(e) => drums.setPadVol(sel, Number(e.target.value))} className="h-1 min-w-0 flex-1 accent-[#ffd84d]" aria-label={`${padName(sel)} volume`} title="This pad's volume" />
          <Btn className="!h-8 !px-2" pressed={s.padMute[sel]} color="#ef4444" onClick={() => drums.setPadMute(sel, !s.padMute[sel])}>MUTE</Btn>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Btn className="!h-8 !px-2" pressed={s.learn === sel} color="#2fb8ff" onClick={() => useDrums.setState({ learn: s.learn === sel ? null : sel })} title="Then press the key you want on this pad (Esc cancels)">{s.learn === sel ? 'press a key…' : `KEY ${keyLabel(s.keymap[sel])}`}</Btn>
          <Btn className="!h-8 !px-2" onClick={() => fileRef.current?.click()} title="Replace this pad's sound with a local audio file (kept in this browser)">{s.custom[sel] ? 'CHANGE SAMPLE' : 'LOAD SAMPLE'}</Btn>
          {s.custom[sel] && <Btn className="!h-8 !px-2" onClick={() => drums.resetSample(sel)} title={`Back to the ${s.kit} kit sound`}>RESET</Btn>}
          <Btn className="!h-8 !px-2 !text-[11px]" onClick={() => { useDrums.setState({ keymap: DEFAULT_KEYS.slice() }); }} title="Restore the default keys">DEFAULT KEYS</Btn>
          <input ref={fileRef} type="file" accept="audio/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setMsg((await drums.loadSample(sel, f)) ?? ''); }} />
        </div>
        {msg && <div className="mt-1 text-[11px] text-red-300">{msg}</div>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Btn className="!h-8 !px-2" pressed={s.velMode === 'position'} color="#d9dde3" onClick={() => useDrums.setState({ velMode: s.velMode === 'position' ? 'fixed' : 'position' })} title="Click lower on a pad to hit harder (touch/pen use pressure). Keyboard: hold Shift for a soft hit.">VELOCITY: {s.velMode === 'position' ? 'CLICK POSITION' : 'FIXED'}</Btn>
        <Btn className="!h-8 !px-2" pressed={s.keysOn} color="#3ddc84" onClick={() => useDrums.setState({ keysOn: !s.keysOn })} title="When on, the letter keys play drums and the deck shortcuts that share those letters step aside">KEYS: {s.keysOn ? 'DRUMS' : 'DECKS'}</Btn>
      </div>
      <div className="text-[11px] leading-snug text-white/45">{s.keysOn ? 'Typing in a text box never plays drums. Shift+key = soft hit. ` mutes.' : 'Drum keys are off: the deck shortcuts work as usual.'}</div>
    </aside>
  );
}

export function DrumMachine() {
  const mode = useDrums((s) => s.mode);
  useEffect(() => { drums.setOpen(true); return () => { drums.setOpen(false); }; }, []);
  return (
    <section aria-label="Drum machine" className="flex min-h-0 flex-1 gap-2 bg-[#0b0e12] p-2">
      <div className="min-w-0 flex-1">{mode === 'play' ? <Pads /> : <Pattern />}</div>
      <Controls />
    </section>
  );
}
