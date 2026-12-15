import { dj, DECK_COLOR } from '../audio/dj/engine';
import { useDJ, type DeckSnap } from '../audio/dj/store';
import { output, useOutput } from '../audio/output';
import type { DeckId, XfCurve } from '../audio/dj/safe';
import { HeadphonesIcon } from '../components/Icons';
import { Btn, Knob, Meter, Slider } from './controls';

const dbText = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
const eqText = (v: number) => (v <= -0.995 ? 'cut' : `${v > 0 ? '+' : ''}${(v >= 0 ? v * 6 : v * 26).toFixed(0)} dB`);

function Strip({ id, s, easy }: { id: DeckId; s: DeckSnap; easy: boolean }) {
  const unit = dj.decks[id];
  const color = DECK_COLOR[id];
  const eq = [['hi', 'HI'], ['mid', 'MID'], ['lo', 'LOW']] as const;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-md bg-[#0e1217] p-2 ring-1 ring-white/[0.06]" style={{ borderTop: `2px solid ${color}` }} role="group" aria-label={`Channel ${id}`}>
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-extrabold" style={{ color }}>CH {id}</span>
        {s.live && <span className="rounded bg-red-500 px-1 text-[9.5px] font-bold text-white">LIVE</span>}
      </div>
      <div className="flex gap-1.5">
        <div className="grid grid-cols-2 gap-x-0.5 gap-y-1">
          {!easy && <Knob label="TRIM" size={38} value={s.trimDb} min={-12} max={12} def={0} color={color} format={dbText} onChange={(v) => unit.setTrimDb(v)} title="Gain / trim (auto-set from the track's loudness; double-click to zero)" />}
          <Knob label="FILTER" size={38} value={s.filt} min={-1} max={1} def={0} color={color} format={(v) => (Math.abs(v) < 0.03 ? 'off' : v < 0 ? 'low-pass' : 'high-pass')} onChange={(v) => unit.setFilter(v)} title="Filter sweep: left = muffled (low-pass), right = thin (high-pass)" />
          {!easy && eq.map(([b, l]) => (
            <Knob key={b} size={38} label={l} value={s.eq[b]} min={-1} max={1} def={0} color={color} format={eqText} onChange={(v) => unit.setEq(b, v)} />
          ))}
          {!easy && <button
            type="button" aria-pressed={s.pfl} onClick={() => unit.setPfl(!s.pfl)}
            title="CUE: listen to this channel in your headphones, before its fader"
            className="mx-auto mt-0.5 flex h-[38px] w-[38px] flex-col items-center justify-center gap-0.5 rounded-md border text-[10px] font-bold transition-colors"
            style={s.pfl ? { background: '#ffa629', color: '#1a1000', borderColor: 'transparent' } : { background: '#1a1f26', color: 'rgba(255,255,255,.8)', borderColor: 'rgba(255,255,255,.12)' }}
          ><HeadphonesIcon size={14} />CUE</button>}
        </div>
        <div className="flex flex-1 justify-center gap-1.5" aria-label={`Channel ${id} volume`}>
          <Meter read={() => unit.level()} height={132} />
          <Slider label={`Channel ${id} volume`} vertical length={132} value={s.fader} def={1} color={color} onChange={(v) => unit.setFader(v)} format={(v) => `${Math.round(v * 100)}%`} />
        </div>
      </div>
      {!easy && <div className="grid grid-cols-3 gap-1" role="group" aria-label={`Channel ${id} EQ kills`}>
        {eq.map(([b, l]) => (
          <Btn key={b} className="!h-8 !px-0 !text-[11px]" pressed={s.kill[b]} color="#ef4444" onClick={() => unit.toggleKill(b)} title={`Kill ${l}: silence this band`}>{l === 'LOW' ? 'LO' : l} ✕</Btn>
        ))}
      </div>}
    </div>
  );
}

export function Mixer() {
  const A = useDJ((s) => s.A), B = useDJ((s) => s.B), m = useDJ((s) => s.mixer);
  const easy = useDJ((s) => s.ui.easy);
  const hpVol = useOutput((s) => s.hpVolume), cueMix = useOutput((s) => s.cueMix);
  const hpState = useOutput((s) => (s.split ? 'ok' : s.hpState));
  const hpOk = hpState === 'ok';
  const curves: [XfCurve, string, string][] = [['smooth', 'SMOOTH', 'Equal-power blend'], ['blend', 'BLEND', 'Both decks full volume across the middle'], ['cut', 'CUT', 'Hard cut at the edges (scratch style)']];

  return (
    <section aria-label="Mixer" className="flex min-w-0 flex-col gap-2 rounded-lg bg-[#12161b] p-2.5 outline outline-1 -outline-offset-1 outline-white/[0.07]">
      <div className="flex gap-1.5">
        <Strip id="A" s={A} easy={easy} />
        <div className="flex w-[58px] shrink-0 flex-col items-center gap-1.5 rounded-md bg-[#0e1217] px-1 py-1.5 ring-1 ring-white/[0.06]">
          <span className="text-[11px] font-bold tracking-wider text-white/70">MASTER</span>
          <Knob size={38} label="VOL" value={m.master} min={0} max={1.5} def={0.8} color="#ffffff" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => dj.setMaster(v)} title="Master volume (feeds the limiter and the speakers)" />
          <div className="flex flex-1 items-end gap-1" aria-label="Master level">
            <Meter read={() => dj.masterLevels().l} height={100} width={9} />
            <Meter read={() => dj.masterLevels().r} height={100} width={9} />
          </div>
          <span className="text-[9.5px] text-white/50">L&nbsp;&nbsp;R</span>
        </div>
        <Strip id="B" s={B} easy={easy} />
      </div>

      {/* crossfader */}
      <div className="rounded-md bg-[#0e1217] px-3 py-1.5 ring-1 ring-white/[0.06]">
        <div className="flex items-center justify-center gap-3">
          <span className="text-[12px] font-bold" style={{ color: DECK_COLOR.A }} aria-hidden="true">◀ A</span>
          <Slider label="Crossfader" length={230} value={m.x} def={0.5} centre thumb="tall" color="#fff" onChange={(v) => dj.setCrossfader(v)} format={(v) => (Math.abs(v - 0.5) < 0.02 ? 'centre' : v < 0.5 ? `${Math.round((0.5 - v) * 200)}% to A` : `${Math.round((v - 0.5) * 200)}% to B`)} />
          <span className="text-[12px] font-bold" style={{ color: DECK_COLOR.B }} aria-hidden="true">B ▶</span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2">
          {easy ? <span /> : <div className="flex" role="group" aria-label="Crossfader curve">
            {curves.map(([c, l, t]) => (
              <Btn key={c} className="!h-8 !rounded-none !px-2 !text-[10.5px] first:!rounded-l-md last:!rounded-r-md" pressed={m.curve === c} color="#d9dde3" title={t} onClick={() => dj.setCurve(c)}>{l}</Btn>
            ))}
          </div>}
          <Btn className="!h-8 !px-3 !text-[12px]" pressed={m.autoMix} color="#ffa629" onClick={() => dj.autoMix()} title="Starts the other deck in time (sync) and slides the crossfader across over 8 seconds. Press again to cancel.">{m.autoMix ? 'MIXING… CANCEL' : '⚡ AUTO MIX'}</Btn>
        </div>
      </div>

      {/* headphones */}
      {!easy && <div className="flex items-center gap-2 rounded-md bg-[#0e1217] px-2 py-1.5 ring-1 ring-white/[0.06]" role="group" aria-label="Headphones">
        <HeadphonesIcon size={20} className="shrink-0 text-white/70" />
        <Knob size={38} label="PHONES" value={hpVol} min={0} max={1} def={0.8} color="#ffa629" format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => output.setHpVolume(v)} title="Headphone volume" />
        <Knob size={38} label="CUE◂▸MST" value={cueMix} min={0} max={1} def={0} color="#ffa629" format={(v) => (v < 0.03 ? 'cue only' : v > 0.97 ? 'master only' : `${Math.round(v * 100)}% master`)} onChange={(v) => output.setCueMix(v)} title="Headphone blend: left = only the channels you CUE, right = only the main mix" />
        <button
          type="button" onClick={() => window.dispatchEvent(new Event('afterbeat:open-devices'))}
          className={`min-w-0 flex-1 rounded-md border px-2 py-1 text-left text-[11.5px] leading-tight transition-colors hover:bg-white/[0.06] ${hpOk ? 'border-emerald-400/30 text-emerald-200' : 'border-amber-300/40 text-amber-200'}`}
          title="Choose the headphone and speaker outputs"
        >
          <span className="block font-semibold">{hpOk ? 'Headphones ready' : 'No headphone output'}</span>
          <span className="block truncate text-[10.5px] opacity-80">{hpOk ? 'CUE buttons play to them' : 'Click to choose one — CUE is silent until then'}</span>
        </button>
      </div>}
    </section>
  );
}
