import { useRef } from 'react';
import { useStore } from '../store/useStore';
import { barBeatText, dj, DECK_COLOR, HOT_COLORS, type DeckUnit } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { PITCH_RANGES } from '../audio/dj/grid';
import { handleDeckDrop } from '../audio/dj/actions';
import type { DeckId } from '../audio/dj/safe';
import { Btn, Slider, mmss, useFrame } from './controls';
import { useCanvasSize } from './Waveforms';

const LOOP_SIZES = [0.5, 1, 2, 4, 8, 16];
const fmtLoop = (b: number) => (b < 1 ? '½' : String(b));

/** Full-track overview: click or drag to jump anywhere. Shows the position, cues, memory cues and the loop. */
function Overview({ unit }: { unit: DeckUnit }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const cache = useRef<{ key: unknown; w: number; h: number; img: HTMLCanvasElement | null }>({ key: null, w: 0, h: 0, img: null });
  const color = DECK_COLOR[unit.id];
  const lastSig = useRef('');
  const size = useCanvasSize(cv);
  useFrame(() => {
    const c = cv.current;
    if (!c) return;
    const W = size.current.w, H = size.current.h;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    // nothing moved since the last frame (paused, same size, same cues/loop): skip the redraw
    const sig = `${pw}|${ph}|${unit.loaded}|${unit.wave ? 1 : 0}|${Math.round((unit.getPos() / (unit.dur || 1)) * pw)}|${unit.loop.on}|${unit.loop.s}|${unit.loop.e}|${unit.cue}|${unit.mem.length}|${unit.hot.map((h) => (h ? h.t : '')).join(',')}`;
    if (sig === lastSig.current) return;
    lastSig.current = sig;
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#090c10'; g.fillRect(0, 0, pw, ph);
    const wave = unit.wave;
    if (!wave || !unit.loaded) return;
    const ch = cache.current;
    if (ch.key !== wave || ch.w !== pw || ch.h !== ph) {
      const off = document.createElement('canvas'); off.width = pw; off.height = ph;
      const o = off.getContext('2d')!;
      const mid = ph / 2;
      for (let x = 0; x < pw; x++) {
        const i0 = Math.floor((x / pw) * wave.n), i1 = Math.max(i0 + 1, Math.ceil(((x + 1) / pw) * wave.n));
        let p = 0, l = 0;
        for (let i = i0; i < i1 && i < wave.n; i++) { if (wave.peak[i] > p) p = wave.peak[i]; if (wave.lo[i] > l) l = wave.lo[i]; }
        o.fillStyle = 'rgba(255,255,255,.4)'; o.fillRect(x, mid - p * mid * 0.92, 1, Math.max(1, p * mid * 1.84));
        o.fillStyle = color; o.fillRect(x, mid - l * mid * 0.92, 1, Math.max(1, l * mid * 1.84));
      }
      cache.current = { key: wave, w: pw, h: ph, img: off };
    }
    g.drawImage(cache.current.img!, 0, 0);
    const dur = unit.dur, X = (t: number) => (t / dur) * pw;
    const pos = unit.getPos();
    g.fillStyle = 'rgba(6,8,11,.5)'; g.fillRect(0, 0, X(pos), ph);
    if (dur > 60) { g.fillStyle = 'rgba(255,166,41,.9)'; g.fillRect(X(dur - 30), ph - 3 * dpr, pw - X(dur - 30), 3 * dpr); } // last 30 s
    if (unit.loop.e > unit.loop.s) { g.fillStyle = unit.loop.on ? 'rgba(61,220,132,.45)' : 'rgba(255,255,255,.15)'; g.fillRect(X(unit.loop.s), 0, Math.max(2, X(unit.loop.e) - X(unit.loop.s)), ph); }
    unit.hot.forEach((h, i) => { if (h) { g.fillStyle = HOT_COLORS[i]; g.fillRect(X(h.t) - dpr, 0, 2 * dpr, ph); } });
    g.fillStyle = '#ffa629'; g.fillRect(X(unit.cue) - dpr, 0, 2 * dpr, ph);
    g.fillStyle = '#fff'; for (const t of unit.mem) g.fillRect(X(t) - dpr, ph - 6 * dpr, 2 * dpr, 6 * dpr);
    g.fillStyle = '#fff'; g.fillRect(X(pos) - dpr, 0, 2 * dpr, ph);
  });
  const seek = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!unit.loaded) return;
    const r = e.currentTarget.getBoundingClientRect();
    unit.seek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * unit.dur);
  };
  return (
    <canvas
      ref={cv} className="block h-[38px] w-full cursor-pointer touch-none rounded-sm" aria-label={`Deck ${unit.id} track overview. Click to jump.`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e); }}
    />
  );
}

/** The spinning platter: turns with the song (33⅓ rpm × tempo; backwards in a backspin). Drag the middle to scratch, the outer ring to nudge the speed. */
function Platter({ unit, size }: { unit: DeckUnit; size: number }) {
  const spin = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'scratch' | 'bend'; a: number } | null>(null);
  const color = DECK_COLOR[unit.id];
  let last = '';
  useFrame(() => {
    const el = spin.current;
    if (!el) return;
    const deg = ((unit.getPos() * 200) % 360).toFixed(1);   // 200°/s = 33⅓ rpm; follows the real playhead, so scratches and brakes show
    if (deg !== last) { last = deg; el.style.transform = `rotate(${deg}deg)`; }
  });
  const angle = (e: React.PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2); };
  const end = () => { const d = drag.current; drag.current = null; if (!d) return; if (d.mode === 'scratch') unit.scratchEnd(); else unit.setBend(0); };
  return (
    <div
      role="img" aria-label={`Deck ${unit.id} platter. Drag the middle to scratch, the outer ring to nudge the speed.`} title="Spinning platter: drag the middle to scratch, drag the outer ring to speed up or slow down"
      className="relative shrink-0 cursor-grab touch-none rounded-full active:cursor-grabbing"
      style={{ width: size, height: size, background: 'radial-gradient(circle,#222 0 18%,#101114 19% 70%,#1b1d24 71% 80%,#0c0d10 81%)', border: '3px solid #2d3140', boxShadow: '0 0 0 2px #000,0 0 18px #0008' }}
      onPointerDown={(e) => {
        if (!unit.loaded) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const r = e.currentTarget.getBoundingClientRect();
        const d = Math.hypot(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2) / (r.width / 2);
        drag.current = { mode: d > 0.8 ? 'bend' : 'scratch', a: angle(e) };
        if (drag.current.mode === 'scratch') unit.scratchStart();
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const a = angle(e);
        let da = a - d.a; if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
        d.a = a;
        if (d.mode === 'scratch') unit.scratchMove((da / (2 * Math.PI)) * 1.8);
        else unit.setBend(Math.max(-0.3, Math.min(0.3, da * 2)));
      }}
      onPointerUp={end} onPointerCancel={end}
    >
      <div ref={spin} className="absolute inset-0 rounded-full">
        <span className="absolute left-1/2 top-[6%] h-[18%] w-1 -translate-x-1/2 rounded-sm" style={{ background: color }} />
        <span className="absolute inset-[36%] rounded-full opacity-85" style={{ background: color }} />
      </div>
      <span className="pointer-events-none absolute inset-0 rounded-full border-[10px] border-white/[0.06]" />
    </div>
  );
}

export function Deck({ id }: { id: DeckId }) {
  const s = useDJ((x) => x[id]);
  const easy = useDJ((x) => x.ui.easy);
  const track = useStore((x) => (s.trackId ? x.tracks[s.trackId] : undefined));
  const unit = dj.decks[id];
  const color = DECK_COLOR[id];
  const elapsed = useRef<HTMLSpanElement>(null), remain = useRef<HTMLSpanElement>(null), bar = useRef<HTMLSpanElement>(null);
  useFrame(() => {
    if (!unit) return;
    const p = unit.getPos();
    if (elapsed.current) elapsed.current.textContent = unit.loaded ? mmss(p) : '–:––.–';
    if (remain.current) remain.current.textContent = unit.loaded ? '−' + mmss(unit.dur - p) : '−–:––.–';
    if (bar.current) bar.current.textContent = unit.loaded ? barBeatText(unit, p) : '–';
  });
  if (!unit) return null;

  const a = track?.analysis;
  const grid = a && a.bpm > 0 && a.beatConfidence >= 0.3;
  const loaded = s.phase === 'ready';
  const busy = s.phase === 'loading' || s.phase === 'decoding';
  const bpm = grid ? (a!.bpm * s.rate).toFixed(2) : null;
  const pct = (s.rate - 1) * 100;
  const loopBeats = grid && s.loop.on ? (s.loop.e - s.loop.s) / (60 / a!.bpm) : 0;

  const chip = s.phase === 'error' ? { t: 'ERROR', c: 'bg-red-950 text-red-200 ring-red-500/40' }
    : busy ? { t: 'LOADING', c: 'bg-amber-400/15 text-amber-200 ring-amber-300/30' }
    : s.live ? { t: '● LIVE', c: 'bg-red-500 text-white ring-red-300/60' }
    : s.playing ? { t: 'CUEING', c: 'bg-sky-400/15 text-sky-200 ring-sky-300/30' }
    : loaded ? { t: 'STANDBY', c: 'bg-white/10 text-white/75 ring-white/10' }
    : { t: 'EMPTY', c: 'bg-white/5 text-white/55 ring-white/10' };

  const pad = (i: number) => {
    const h = s.hot[i], c = HOT_COLORS[i];
    return (
      <button
        key={i} type="button" disabled={!loaded}
        title={h ? `${h.label || 'Cue ' + (i + 1)} · ${mmss(h.t)}  — click to jump, Shift/right-click to delete` : `Pad ${i + 1}: click to set a hot cue at the playhead`}
        onClick={(e) => unit.hotPress(i, e.shiftKey)} onContextMenu={(e) => { e.preventDefault(); unit.hotPress(i, true); }}
        className="group relative flex h-9 min-w-0 items-center justify-center gap-1 overflow-hidden rounded-md border px-1 text-[12px] font-bold transition-colors disabled:opacity-35"
        style={h ? { background: c, borderColor: 'transparent', color: '#06080a' } : { borderColor: 'rgba(255,255,255,.14)', color: 'rgba(255,255,255,.55)', background: '#161b21' }}
      >
        <span>{i + 1}</span>
        {h && <span className="hidden min-w-0 truncate text-[10.5px] font-semibold opacity-80 min-[1500px]:inline">{h.label || ''}</span>}
        {h && <span role="presentation" className="absolute right-0 top-0 hidden h-4 w-4 items-center justify-center rounded-bl bg-black/40 text-[10px] text-white group-hover:flex" onClick={(e) => { e.stopPropagation(); unit.hotPress(i, true); }}>×</span>}
      </button>
    );
  };

  return (
    <section
      aria-label={`Deck ${id}`}
      className={`relative flex min-w-0 flex-col gap-2 rounded-lg border-t-[3px] bg-[#12161b] p-3 ${s.live ? 'outline outline-2 -outline-offset-2 outline-red-500/80' : 'outline outline-1 -outline-offset-1 outline-white/[0.07]'}`}
      style={{ borderTopColor: color, ['--c' as string]: color }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDeckDrop(e.dataTransfer, id); }}
    >
      {/* identity */}
      <div className="flex items-center gap-2.5">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-[22px] font-extrabold text-black" style={{ background: color }}>{id}</div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold tracking-wider ring-1 ${chip.c}`}>{chip.t}</span>
            <span className={`truncate text-[11.5px] font-medium ${s.live ? 'text-red-300' : 'text-emerald-300/90'}`}>{busy ? s.note : s.phase === 'error' ? s.error : s.live ? 'On air — not safe to load' : '✓ Safe to load'}</span>
          </div>
          <div className="mt-0.5 truncate text-[15px] font-semibold leading-tight">{track ? track.title : 'No track loaded'}</div>
          <div className="truncate text-[12px] leading-tight text-white/60">{track ? (track.artist || 'Unknown artist') : 'Pick one in the library below or drop a file here'}</div>
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <div className="font-mono text-[28px] font-semibold leading-none tabular-nums" style={{ color: bpm ? color : 'rgba(255,255,255,.35)' }} title="Tempo now (file tempo × pitch)">{bpm ?? (track && !a ? '···' : '—')}</div>
          <div className="mt-0.5 flex items-center gap-2 text-[11.5px] text-white/60">
            <span>BPM</span>
            <span className="rounded bg-white/10 px-1.5 py-px font-mono text-[11.5px] text-white/85" title={a?.keyName ?? 'Key not detected'}>{a?.camelot ?? '—'}</span>
          </div>
        </div>
      </div>

      <Overview unit={unit} />

      {/* time + grid fixes */}
      <div className="flex items-end justify-between gap-2">
        <div className="flex items-baseline gap-4 font-mono tabular-nums">
          <span ref={elapsed} className="text-[26px] font-semibold leading-none text-white">–:––.–</span>
          <span ref={remain} className="text-[16px] leading-none text-white/60">−–:––.–</span>
          <span className="text-[12px] text-white/60">bar <span ref={bar} className="text-[15px] text-white/85">–</span></span>
          <span className="text-[12px] text-white/60" title="Pitch change from the file's tempo">{pct >= 0 ? '+' : '−'}{Math.abs(pct).toFixed(1)}%</span>
        </div>
        {!easy && <div className="flex items-center gap-1" role="group" aria-label="Beat grid fixes">
          <span className="mr-0.5 hidden text-[10.5px] tracking-wide text-white/50 min-[1450px]:inline">GRID</span>
          <Btn className="!h-8 !min-w-[34px] !px-1.5 !text-[11.5px]" disabled={!grid} onClick={() => unit.gridTool('half')} title="The tempo is detected at double speed: halve it">÷2</Btn>
          <Btn className="!h-8 !min-w-[34px] !px-1.5 !text-[11.5px]" disabled={!grid} onClick={() => unit.gridTool('double')} title="The tempo is detected at half speed: double it">×2</Btn>
          <Btn className="!h-8 !px-2 !text-[11.5px]" disabled={!loaded || !a} onClick={() => unit.gridTool('here')} title="Make the playhead position beat 1 (fixes a shifted beat grid)">BEAT 1 HERE</Btn>
        </div>}
      </div>

      <div className="flex gap-3">
        {/* transport */}
        <div className="flex w-[112px] shrink-0 flex-col gap-1.5">
          <Btn
            className="!h-12 !text-[15px] !text-amber-300" disabled={!loaded} title="CUE: playing → back to the cue point · stopped → set the cue here · hold at the cue point to preview"
            onPointerDown={() => unit.cueDown()} onPointerUp={() => unit.cueUp()} onPointerLeave={() => unit.cueUp()} onPointerCancel={() => unit.cueUp()}
            onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); unit.cueDown(); } }} onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') unit.cueUp(); }}
          >CUE</Btn>
          <button
            type="button" disabled={!loaded} onClick={() => unit.toggle()} aria-pressed={s.playing}
            className="flex h-[60px] items-center justify-center gap-2 rounded-md border text-[16px] font-extrabold tracking-wide transition-colors disabled:opacity-35"
            style={s.playing ? { background: '#3ddc84', color: '#04110a', borderColor: 'transparent' } : { background: '#1c232b', color: '#fff', borderColor: 'rgba(255,255,255,.2)' }}
            title="Play / pause"
          >
            {s.playing ? <><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="1.5" width="4.2" height="13" rx="1" fill="currentColor" /><rect x="9.8" y="1.5" width="4.2" height="13" rx="1" fill="currentColor" /></svg>PAUSE</>
              : <><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.6v12.8a.8.8 0 0 0 1.2.7l10-6.4a.8.8 0 0 0 0-1.4L4.2.9A.8.8 0 0 0 3 1.6Z" fill="currentColor" /></svg>PLAY</>}
          </button>
          <Btn className="!h-10 !text-[13px]" pressed={s.sync} disabled={!loaded} onClick={() => (s.sync ? unit.disengageSync() : unit.engageSync())} title="Match this deck's tempo and beat to the other deck, and keep following it">SYNC</Btn>
          {!easy && <div className="grid grid-cols-2 gap-1.5">
            <Btn className="!h-8 !px-0" disabled={!loaded} title="Hold to slow down briefly (nudge)" onPointerDown={() => unit.setBend(-0.06)} onPointerUp={() => unit.setBend(0)} onPointerLeave={() => unit.setBend(0)} onPointerCancel={() => unit.setBend(0)}>◀ BEND</Btn>
            <Btn className="!h-8 !px-0" disabled={!loaded} title="Hold to speed up briefly (nudge)" onPointerDown={() => unit.setBend(0.06)} onPointerUp={() => unit.setBend(0)} onPointerLeave={() => unit.setBend(0)} onPointerCancel={() => unit.setBend(0)}>BEND ▶</Btn>
          </div>}
        </div>

        <div className="flex shrink-0 items-center"><Platter unit={unit} size={easy ? 120 : 104} /></div>
        {/* cues + loops */}
        {easy ? <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 text-[12.5px] text-white/60"><span><b className="text-white/85">CUE</b> goes back to the start point · <b className="text-white/85">SYNC</b> matches the other deck's beat.</span><span>Click the long wave above to jump to any part of the song.</span></div> : <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="grid grid-cols-4 gap-1.5" role="group" aria-label={`Deck ${id} hot cues`}>{Array.from({ length: 8 }, (_, i) => pad(i))}</div>
          <div className="flex items-center gap-1" role="group" aria-label="Loop">
            <Btn className="!h-9 flex-1 !px-1 !text-[12px]" disabled={!loaded} onClick={() => unit.loopIn()} title="Set loop start at the playhead">IN</Btn>
            <Btn className="!h-9 flex-1 !px-1 !text-[12px]" disabled={!loaded} onClick={() => unit.loopOut()} title="Set loop end and start looping">OUT</Btn>
            <Btn className="!h-9 flex-[1.5] !px-1 !text-[12px]" pressed={s.loop.on} disabled={!loaded || s.loop.e <= s.loop.s} onClick={() => unit.loopToggle()} title="Leave the loop / jump back into the last loop">{s.loop.on ? 'EXIT' : 'RELOOP'}</Btn>
            <Btn className="!h-9 flex-1 !px-1 !text-[12px]" disabled={!loaded || s.loop.e <= s.loop.s} onClick={() => unit.loopScale(0.5)} title="Halve the loop">½</Btn>
            <Btn className="!h-9 flex-1 !px-1 !text-[12px]" disabled={!loaded || s.loop.e <= s.loop.s} onClick={() => unit.loopScale(2)} title="Double the loop">×2</Btn>
          </div>
          <div className="grid grid-cols-6 gap-1" role="group" aria-label="Beat loops">
            {LOOP_SIZES.map((b) => (
              <Btn key={b} className="!h-9 !px-0 !text-[12.5px]" pressed={s.loop.on && Math.abs(loopBeats - b) < 0.02} disabled={!loaded} onClick={() => unit.autoLoop(b)} title={`${b}-beat loop from the nearest beat (press again to leave)`}>{fmtLoop(b)}</Btn>
            ))}
          </div>
          <div className="flex items-center gap-1" role="group" aria-label="Memory cues and jumps">
            <Btn className="!h-8 !min-w-[30px] !px-1.5" disabled={!loaded} onClick={() => unit.memStep(-1)} title="Previous memory cue">◀M</Btn>
            <Btn className="!h-8 flex-1 !px-1 !text-[11.5px]" disabled={!loaded} onClick={() => unit.memAdd()} title="Add (or remove) a memory cue at the playhead">+ MEM{s.mem.length ? ` · ${s.mem.length}` : ''}</Btn>
            <Btn className="!h-8 !min-w-[30px] !px-1.5" disabled={!loaded} onClick={() => unit.memStep(1)} title="Next memory cue">M▶</Btn>
            <span className="mx-0.5 h-5 w-px bg-white/10" />
            {[-16, -4, 4, 16].map((b) => (
              <Btn key={b} className="!h-8 !min-w-[30px] !px-1 !text-[11px]" disabled={!loaded} onClick={() => unit.jump(b)} title={`Jump ${b > 0 ? 'forward' : 'back'} ${Math.abs(b)} beats`}>{b > 0 ? '+' : '−'}{Math.abs(b)}</Btn>
            ))}
          </div>
        </div>}

        {/* pitch */}
        {!easy && <div className="flex w-[62px] shrink-0 flex-col items-center gap-1">
          <Btn className="!h-7 !w-full !px-0 !text-[11px]" disabled={!loaded} onClick={() => unit.setRange(PITCH_RANGES[(PITCH_RANGES.indexOf(s.range as (typeof PITCH_RANGES)[number]) + 1) % PITCH_RANGES.length])} title="Pitch fader range (click to change)">±{Math.round(s.range * 100)}%</Btn>
          <Slider label={`Deck ${id} pitch`} vertical length={118} value={s.range ? s.pitch / s.range : 0} min={-1} max={1} def={0} centre color={color}
            onChange={(v) => unit.setPitch(v * s.range)} format={() => `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`} />
          <Btn className="!h-7 !w-full !px-0 !text-[11px]" disabled={!loaded} onClick={() => unit.setPitch(0)} title="Back to the file's own tempo">RESET</Btn>
        </div>}
      </div>
    </section>
  );
}
