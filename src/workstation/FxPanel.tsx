import { dj, DECK_COLOR } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { COMBOS, FXDEF, FX_ORDER, type FxSlotSnap, type FxType } from '../audio/dj/effects';
import type { DeckId } from '../audio/dj/safe';
import { Btn, Knob } from './controls';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const sel = 'h-8 rounded-md border border-white/10 bg-[#1a1f26] px-1.5 text-[11.5px] text-white/85 outline-none focus-visible:ring-2 focus-visible:ring-white/50';

/** One effect slot of one deck: type, on/off, tempo division / mode buttons and the parameters that effect actually has. */
function SlotRow({ id, idx, snap }: { id: DeckId; idx: number; snap: FxSlotSnap }) {
  const color = DECK_COLOR[id];
  const def = FXDEF[snap.type];
  const slot = dj.decks[id].fxs[idx];
  return (
    <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border-l-[3px] px-2 py-1 ${snap.on ? 'bg-emerald-400/[0.09]' : 'bg-white/[0.035]'}`} style={{ borderLeftColor: snap.on ? '#3ddc84' : 'transparent' }} role="group" aria-label={`Deck ${id} effect ${idx + 1}`}>
      <select className={`${sel} w-[104px]`} value={snap.type} aria-label={`Deck ${id} effect ${idx + 1} type`} title={def.hint} onChange={(e) => slot.select(e.target.value as FxType)}>
        {FX_ORDER.map((t) => <option key={t} value={t}>{FXDEF[t].label}</option>)}
      </select>
      <Btn className="!h-8 !min-w-[46px] !px-2 !text-[11.5px]" pressed={snap.on} color={color} onClick={() => slot.toggle()} title={snap.on ? 'Switch this effect off (the tail rings out)' : 'Switch this effect on'}>{snap.on ? 'ON' : 'OFF'}</Btn>
      {def.opt && (
        <div className="flex" role="group" aria-label={`${def.label} setting`}>
          {def.opt[1].map(([label, v]) => (
            <Btn key={label} className="!h-8 !rounded-none !px-1.5 !text-[10.5px] first:!rounded-l-md last:!rounded-r-md" pressed={snap.p[def.opt![0]] === v} color={color} onClick={() => slot.setParam(def.opt![0], v)}>{label}</Btn>
          ))}
        </div>
      )}
      <div className="flex gap-0.5">
        {def.knobs.map(([k, label, min, max]) => (
          <Knob key={k} size={34} label={label} value={snap.p[k] ?? def.defaults[k]} min={min} max={max} def={def.defaults[k]} color={color} format={pct} onChange={(v) => slot.setParam(k, v)} />
        ))}
      </div>
    </div>
  );
}

const EASY_FX: [FxType, string, string][] = [['echo', 'ECHO', 'Repeating echo in time with the beat'], ['reverb', 'REVERB', 'Adds space, like a big room'], ['filter', 'FILTER', 'Muffles the sound; great for build-ups'], ['sweep', 'SWEEP', 'A whoosh of noise that builds up'], ['gate', 'CHOP', 'Chops the sound in time with the beat']];

/** Easy mode: five big effect buttons per deck, one tap on, one tap off. */
function EasyFx({ id }: { id: DeckId }) {
  const s = useDJ((st) => st[id]);
  const color = DECK_COLOR[id];
  const unit = dj.decks[id];
  const can = s.phase === 'ready' && s.playing && !s.braking;
  const slot = s.fx[0];
  return (
    <section aria-label={`Deck ${id} effects`} className="min-w-0 rounded-lg bg-[#12161b] p-2 outline outline-1 -outline-offset-1 outline-white/[0.07]" style={{ borderTop: `2px solid ${color}` }}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-9 text-[12px] font-bold tracking-wider" style={{ color }}>FX {id}</span>
        {EASY_FX.map(([t, label, hint]) => {
          const on = !!slot && slot.on && slot.type === t;
          return (
            <Btn key={t} className="!h-10 flex-1 !px-1 !text-[12px]" pressed={on} color={color} title={hint}
              onClick={() => { const sl = unit.fxs[0]; if (on) { sl.toggle(false); return; } sl.on = false; sl.select(t); sl.toggle(true); }}>{label}</Btn>
          );
        })}
        <Btn className="!h-10 !px-2 !text-[12px]" disabled={!can} onClick={() => unit.brake('brake')} title="The record slows down and stops">BRAKE</Btn>
      </div>
    </section>
  );
}

function DeckFx({ id }: { id: DeckId }) {
  const s = useDJ((st) => st[id]);
  const color = DECK_COLOR[id];
  const unit = dj.decks[id];
  const can = s.phase === 'ready' && s.playing && !s.braking;
  return (
    <section aria-label={`Deck ${id} effects`} className="min-w-0 rounded-lg bg-[#12161b] p-2 outline outline-1 -outline-offset-1 outline-white/[0.07]" style={{ borderTop: `2px solid ${color}` }}>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="w-9 text-[12px] font-bold tracking-wider" style={{ color }}>FX {id}</span>
        <select className={`${sel} w-[96px]`} aria-label={`Deck ${id} effect combinations`} value="" title="Ready-made two-effect combinations for this deck"
          onChange={(e) => { const c = COMBOS[Number(e.target.value)]; if (c) c.slots.forEach(([t, p], k) => { const sl = unit.fxs[k]; sl.on = false; sl.select(t, p); sl.toggle(true); }); }}>
          <option value="">Combos…</option>
          {COMBOS.map((c, i) => <option key={c.name} value={i} title={c.hint}>{c.name}</option>)}
        </select>
        <Btn className="!h-8 !px-2 !text-[11px]" disabled={!can} onClick={() => unit.brake('brake')} title="Turntable brake: the song winds down to a stop. Not a mute.">BRAKE</Btn>
        <select className={`${sel} w-[72px]`} aria-label={`Deck ${id} brake time`} value={s.brakeT} title="How quickly the record stops" onChange={(e) => unit.setBrake({ brakeT: Number(e.target.value) })}>
          <option value={0.6}>fast</option><option value={1.5}>medium</option><option value={3}>slow</option>
        </select>
        <Btn className="!h-8 !px-2 !text-[11px]" disabled={!can} onClick={() => unit.brake('spin')} title="Backspin: the song spins backwards and slows to a stop">BACKSPIN</Btn>
        <select className={`${sel} w-[78px]`} aria-label={`Deck ${id} backspin length`} value={s.spinT} title="How long the record spins backwards" onChange={(e) => unit.setBrake({ spinT: Number(e.target.value) })}>
          <option value={0.6}>short</option><option value={1}>medium</option><option value={2}>long</option>
        </select>
        <label className="flex items-center gap-1 text-[10.5px] font-bold tracking-wider text-white/60" title="After a brake or backspin, start the song again smoothly">
          <input type="checkbox" className="h-3.5 w-3.5 accent-[#3ddc84]" checked={s.resume} onChange={(e) => unit.setBrake({ resume: e.target.checked })} /> RESUME
        </label>
      </div>
      <div className="flex flex-col gap-1">
        {s.fx.map((snap, i) => <SlotRow key={i} id={id} idx={i} snap={snap} />)}
      </div>
    </section>
  );
}

/** Per-deck effects (each deck has its own chain) plus the emergency ALL DRY control between them. */
export function FxPanel() {
  const active = useDJ((s) => s.A.fx.some((f) => f.on) || s.B.fx.some((f) => f.on));
  const easy = useDJ((s) => s.ui.easy);
  const Row = easy ? EasyFx : DeckFx;
  return (
    <div className="grid gap-2 px-2 pb-2 min-[1240px]:grid-cols-[minmax(0,1fr)_minmax(340px,410px)_minmax(0,1fr)]">
      <Row id="A" />
      <section aria-label="Effects bypass" className="flex flex-col items-center justify-center gap-1.5 rounded-lg bg-[#12161b] p-2 outline outline-1 -outline-offset-1 outline-white/[0.07]">
        <Btn className="!h-12 w-full !text-[14px] !font-extrabold tracking-wider" pressed={false} color="#ef4444" onClick={() => dj.fxDry()} title="Emergency: every effect off on both decks, tails cleared (Esc)">ALL DRY · Esc</Btn>
        <div className="text-center text-[11.5px] text-white/60" role="status">{active ? 'Effects are on. Each deck has its own chain: filter → FX 1 → FX 2 → limiter.' : 'All effects off: both decks play dry.'}</div>
        <div className="text-center text-[10.5px] text-white/45">Keys: <kbd className="rounded border border-white/20 bg-white/10 px-1 font-mono">W</kbd> Deck A FX 1 · <kbd className="rounded border border-white/20 bg-white/10 px-1 font-mono">I</kbd> Deck B FX 1</div>
      </section>
      <Row id="B" />
    </div>
  );
}
