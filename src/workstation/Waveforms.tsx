import { useEffect, useRef } from 'react';
import { useStore } from '../store/useStore';
import { dj, DECK_COLOR, HOT_COLORS, type DeckUnit } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { beatLen, marksBetween, phaseDiff } from '../audio/dj/grid';
import { handleDeckDrop } from '../audio/dj/actions';
import type { DeckId } from '../audio/dj/safe';
import { Btn, useFrame } from './controls';
import { autodj } from '../audio/dj/autodj';

const GAP = 18; // px: shared time ruler between the two lanes
export const ZOOM_MIN = 2, ZOOM_MAX = 120;

function rgb(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}


// ───────────── cached waveform tiles ─────────────
const TILE = 512; // CSS px of waveform per tile
interface TileSet { wave: unknown; key: string; tiles: Map<number, HTMLCanvasElement> }
const tileSets: Partial<Record<DeckId, TileSet>> = {};
function tileSet(id: DeckId, wave: unknown, key: string): TileSet {
  let t = tileSets[id];
  if (!t || t.wave !== wave || t.key !== key) { t = { wave, key, tiles: new Map() }; tileSets[id] = t; }
  return t;
}
/** One tile = TILE px of the scrolling waveform at a fixed scale. Built once, then only drawn (a few drawImage calls per frame). */
function waveTile(ts: TileSet, idx: number, wave: NonNullable<DeckUnit['wave']>, tpp: number, h: number, color: string, dpr: number): HTMLCanvasElement {
  const hit = ts.tiles.get(idx);
  if (hit) { ts.tiles.delete(idx); ts.tiles.set(idx, hit); return hit; } // keep the most recently used last
  if (ts.tiles.size >= 16) ts.tiles.delete(ts.tiles.keys().next().value as number);
  const c = document.createElement('canvas');
  c.width = Math.ceil(TILE * dpr); c.height = Math.ceil(h * dpr);
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const mid = h / 2 + 5, amp = h * 0.4, per = wave.pps;
  const pk = new Path2D(), lo = new Path2D(), md = new Path2D(), hi = new Path2D();
  for (let x = 0; x < TILE; x++) {
    const t0 = (idx * TILE + x) / tpp;
    if (t0 > wave.duration) break;
    const t1 = t0 + 1 / tpp;
    let i0 = Math.floor(t0 * per); const i1 = Math.max(i0 + 1, Math.ceil(t1 * per));
    if (i0 < 0) i0 = 0;
    if (i0 >= wave.n) continue;
    let p = 0, l = 0, m = 0, hh = 0;
    for (let i = i0; i < i1 && i < wave.n; i++) {
      if (wave.peak[i] > p) p = wave.peak[i];
      if (wave.lo[i] > l) l = wave.lo[i];
      if (wave.mid[i] > m) m = wave.mid[i];
      if (wave.hi[i] > hh) hh = wave.hi[i];
    }
    pk.rect(x, mid - p * amp, 1, Math.max(1, p * amp * 2));
    lo.rect(x, mid - l * amp, 1, Math.max(0.5, l * amp * 2));
    md.rect(x, mid - m * amp, 1, Math.max(0.5, m * amp * 2));
    hi.rect(x, mid - hh * amp, 1, Math.max(0.5, hh * amp * 2));
  }
  g.fillStyle = rgb(color, 0.3); g.fill(pk);
  g.fillStyle = rgb(color, 0.95); g.fill(lo);
  g.fillStyle = 'rgba(255,255,255,.55)'; g.fill(md);
  g.fillStyle = 'rgba(255,255,255,.95)'; g.fill(hi);
  ts.tiles.set(idx, c);
  return c;
}

/** Draw one deck's lane. Time is "wall" time: a track playing 4% fast is drawn 4% compressed, so synced decks line up. */
type Win = NonNullable<ReturnType<typeof autodj.window>>;
function drawLane(g: CanvasRenderingContext2D, d: DeckUnit, y0: number, h: number, W: number, zoom: number, win: Win | null = null, dpr = 1) {
  const color = DECK_COLOR[d.id];
  g.fillStyle = '#090c10'; g.fillRect(0, y0, W, h);
  if (!d.loaded || !d.wave) {
    g.fillStyle = 'rgba(255,255,255,.4)'; g.font = '13px Inter, system-ui, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
    const msg = d.phase === 'loading' || d.phase === 'decoding' ? `Deck ${d.id}: ${d.note || 'loading…'}`
      : d.phase === 'error' ? `Deck ${d.id}: ${d.error}` : `Deck ${d.id} is empty — pick a track in the library, or drop a file here`;
    g.fillText(msg, W / 2, y0 + h / 2);
    g.textAlign = 'left';
    return;
  }
  const wave = d.wave, pos = d.getPos(), rate = d.rate;
  const tpp = W / zoom / rate; // px per second of track
  const X = (t: number) => W / 2 + (t - pos) * tpp;
  const grid = d.grid;

  // waveform: silhouette + bass / mid / high bands, drawn once into small cached tiles and only scrolled here
  const rb = Math.round(rate * 500) / 500;          // the tempo, in 0.2 % steps: a live tempo ease reuses the tiles
  const tppB = W / zoom / rb;
  const tc = tileSet(d.id, wave, `${W}|${h}|${dpr}|${zoom}|${rb}`);
  const tMin = pos - W / 2 / tpp, tMax = pos + W / 2 / tpp;
  const last = Math.floor(wave.duration * tppB / TILE);
  const snap = (x: number) => Math.round(x * dpr) / dpr;
  for (let i = Math.max(0, Math.floor(tMin * tppB / TILE)); i <= Math.min(last, Math.floor(tMax * tppB / TILE)); i++) {
    const x0 = snap(X(i * TILE / tppB)), x1 = snap(X((i + 1) * TILE / tppB));
    g.drawImage(waveTile(tc, i, wave, tppB, h, color, dpr), x0, y0, Math.max(1 / dpr, x1 - x0), h);
  }
  g.fillStyle = 'rgba(6,8,11,.4)'; g.fillRect(0, y0, W / 2, h); // already played

  // start / end of the file
  g.fillStyle = 'rgba(255,255,255,.22)';
  for (const t of [0, wave.duration]) { const x = X(t); if (x > -2 && x < W + 2) g.fillRect(x - 1, y0, 2, h); }

  // beat grid (only when the analysis found a steady beat)
  if (grid) {
    const bl = beatLen(grid), beatPx = bl * tpp;
    const stride = beatPx >= 6 ? 1 : beatPx * 4 >= 6 ? 4 : 16;
    const ta = pos - W / 2 / tpp, tb = pos + W / 2 / tpp;
    g.font = '600 10px "JetBrains Mono", ui-monospace, monospace'; g.textBaseline = 'top';
    const barPx = beatPx * 4;
    for (const m of marksBetween(grid, ta, tb, stride)) {
      const x = Math.round(X(m.t)) + 0.5;
      if (m.kind === 'beat') { g.fillStyle = 'rgba(255,255,255,.15)'; g.fillRect(x, y0, 1, h); }
      else if (m.kind === 'bar') { g.fillStyle = rgb(color, 0.5); g.fillRect(x, y0, 1, h); if (barPx >= 44) { g.fillStyle = 'rgba(255,255,255,.55)'; g.fillText(String(m.bar), x + 4, y0 + h - 14); } }
      else { g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(x - 0.5, y0, 2, h); if (barPx * 4 >= 40 || barPx >= 44) { g.fillStyle = '#fff'; g.fillText(String(m.bar), x + 5, y0 + h - 14); } }
    }
  }

  // loop region
  if (d.loop.e > d.loop.s) {
    const xs = X(d.loop.s), xe = X(d.loop.e);
    if (xe > -50 && xs < W + 50) {
      g.fillStyle = d.loop.on ? 'rgba(61,220,132,.22)' : 'rgba(255,255,255,.06)'; g.fillRect(xs, y0, xe - xs, h);
      g.fillStyle = d.loop.on ? '#3ddc84' : 'rgba(255,255,255,.3)'; g.fillRect(xs - 1, y0, 2, h); g.fillRect(xe - 1, y0, 2, h);
    }
  }

  // Auto-DJ's hand-over: the stretch where the move plays on the outgoing deck (with the tail after a cut), and where the new song comes in
  if (win && win.out === d.id) {
    const xs = X(win.s), xe = X(win.e);
    if (xe > -50 && xs < W + 50) {
      g.fillStyle = win.live ? 'rgba(255,92,92,.22)' : 'rgba(255,166,41,.16)'; g.fillRect(xs, y0, xe - xs, h);
      if (win.cut !== null) { const xc = X(win.cut); g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(xc, y0, xe - xc, h); g.fillStyle = '#fff'; g.fillRect(xc - 1, y0, 2, h); }
      g.fillStyle = win.live ? '#ff5c5c' : '#ffa629'; g.fillRect(xs - 1, y0, 2, h);
      g.font = '700 10px Inter, system-ui, sans-serif'; g.textBaseline = 'middle';
      g.fillStyle = win.live ? '#ff8c8c' : '#ffc36b'; g.fillText(`${win.live ? '● ' : ''}${win.label}`, Math.max(xs + 4, 4), y0 + h - 8);
    }
    if (win.loop) { const a = X(win.loop.s), b = X(win.loop.e); if (b > -50 && a < W + 50) { g.fillStyle = 'rgba(61,220,132,.16)'; g.fillRect(a, y0, b - a, h); g.fillStyle = '#3ddc84'; g.fillText('LOOP-OUT', Math.max(a + 4, 4), y0 + 22); } }
  }
  if (win && win.inc === d.id) {
    const xi = X(win.inPos);
    if (xi > -50 && xi < W + 50) { g.fillStyle = win.live ? '#ff5c5c' : '#ffa629'; g.fillRect(xi - 1, y0, 2, h); g.font = '700 10px Inter, system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText('IN', xi + 4, y0 + h - 8); }
  }

  // markers
  const flag = (t: number, c: string, label: string, line = 0.85) => {
    const x = X(t);
    if (x < -30 || x > W + 30) return;
    g.fillStyle = rgb(c, line); g.fillRect(x - 0.75, y0, 1.5, h);
    g.fillStyle = c; g.fillRect(x, y0, 17, 15);
    g.fillStyle = '#000'; g.font = '700 10px Inter, system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText(label, x + 4, y0 + 8);
  };
  flag(d.cue, '#ffa629', 'C', 0.7);
  d.hot.forEach((h, i) => { if (h) flag(h.t, HOT_COLORS[i], String(i + 1)); });
  g.fillStyle = 'rgba(255,255,255,.9)';
  for (const t of d.mem) {
    const x = X(t);
    if (x < -10 || x > W + 10) continue;
    g.beginPath(); g.moveTo(x - 6, y0 + h); g.lineTo(x + 6, y0 + h); g.lineTo(x, y0 + h - 11); g.closePath(); g.fill();
  }
  g.fillStyle = 'rgba(255,255,255,.1)'; g.fillRect(0, y0 + h - 1, W, 1);
}

/** Canvas size kept up to date by a ResizeObserver, so the frame loop never forces a layout by reading clientWidth. */
export function useCanvasSize(ref: React.RefObject<HTMLElement | null>) {
  const size = useRef({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    size.current = { w: el.clientWidth, h: el.clientHeight };
    const ro = new ResizeObserver(() => { size.current = { w: el.clientWidth, h: el.clientHeight }; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function drawRuler(g: CanvasRenderingContext2D, y0: number, W: number, zoom: number) {
  g.fillStyle = '#0d1116'; g.fillRect(0, y0, W, GAP);
  const pps = W / zoom;
  const steps = [0.5, 1, 2, 5, 10, 20, 30, 60];
  const step = steps.find((s) => s * pps >= 64) ?? 60;
  g.font = '10px "JetBrains Mono", ui-monospace, monospace'; g.textBaseline = 'middle'; g.fillStyle = 'rgba(255,255,255,.5)';
  const k0 = Math.ceil(-W / 2 / pps / step), k1 = Math.floor(W / 2 / pps / step);
  for (let k = k0; k <= k1; k++) {
    const x = Math.round(W / 2 + k * step * pps) + 0.5;
    g.fillRect(x, y0, 1, 5); g.fillRect(x, y0 + GAP - 5, 1, 5);
    const s = k * step;
    g.fillText(s === 0 ? 'NOW' : `${s > 0 ? '+' : ''}${Number.isInteger(s) ? s : s.toFixed(1)}s`, x + 4, y0 + GAP / 2 + 0.5);
  }
}

export function Waveforms() {
  const cv = useRef<HTMLCanvasElement>(null);
  const phase = useRef<HTMLSpanElement>(null);
  const lastSig = useRef('');
  const size = useCanvasSize(cv);
  const compact = useDJ((s) => s.ui.bottom === 'drums');
  const zoom = useDJ((s) => s.ui.zoom);
  const quant = useDJ((s) => s.ui.quant);
  const skipFx = useDJ((s) => s.ui.skipFx !== false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const setUi = useDJ((s) => s.setUi);
  const drag = useRef<{ deck: DeckUnit; x: number; moved: boolean; tpp: number } | null>(null);

  useFrame(() => {
    const c = cv.current;
    if (!c) return;
    const W = size.current.w, H = size.current.h;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    // paused and nothing edited since the last frame: keep the picture, skip the redraw
    const dk = (d: DeckUnit) => `${d.loaded}|${d.getPos().toFixed(3)}|${d.rate}|${d.cue}|${d.loop.on}|${d.loop.s}|${d.loop.e}|${d.hot.length}|${d.mem.length}|${d.grid?.downbeat}|${d.grid?.bpm}`;
    const win = autodj.window();
    const sig = `${win ? `${win.label}|${win.s}|${win.e}|${win.live}|${win.inPos}` : ''}|${W}|${H}|${dpr}|${zoomRef.current}|${dk(dj.decks.A)}|${dk(dj.decks.B)}|${dj.decks.A.hot.map((h) => h?.t ?? '').join()}|${dj.decks.B.hot.map((h) => h?.t ?? '').join()}`;
    if (sig === lastSig.current) return;
    lastSig.current = sig;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const laneH = Math.floor((H - GAP) / 2);
    const z = zoomRef.current;
    g.save(); g.beginPath(); g.rect(0, 0, W, laneH); g.clip(); drawLane(g, dj.decks.A, 0, laneH, W, z, win, dpr); g.restore();
    g.save(); g.beginPath(); g.rect(0, laneH + GAP, W, laneH); g.clip(); drawLane(g, dj.decks.B, laneH + GAP, laneH, W, z, win, dpr); g.restore();
    drawRuler(g, laneH, W, z);
    g.fillStyle = '#fff'; g.fillRect(W / 2 - 1, 0, 2, H);
    g.beginPath(); g.moveTo(W / 2 - 6, 0); g.lineTo(W / 2 + 6, 0); g.lineTo(W / 2, 7); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(W / 2 - 6, H); g.lineTo(W / 2 + 6, H); g.lineTo(W / 2, H - 7); g.closePath(); g.fill();

    const el = phase.current;
    if (el) {
      const A = dj.decks.A, B = dj.decks.B, ga = A.grid, gb = B.grid;
      if (A.loaded && B.loaded && ga && gb) {
        const bpmA = ga.bpm * A.rate, bpmB = gb.bpm * B.rate;
        const ms = phaseDiff(ga, A.getPos(), gb, B.getPos()) * (60000 / bpmA);
        const ok = Math.abs(ms) < 15 && Math.abs(bpmA - bpmB) < 0.15, near = Math.abs(ms) < 45 && Math.abs(bpmA - bpmB) < 0.6;
        el.style.color = ok ? '#4ade80' : near ? '#fbbf24' : '#f87171';
        el.textContent = `${bpmA.toFixed(1)} vs ${bpmB.toFixed(1)} BPM · beats ${ms >= 0 ? 'A +' : 'A −'}${Math.abs(ms).toFixed(0)} ms${ok ? ' · locked' : ''}`;
      } else { el.style.color = 'rgba(255,255,255,.45)'; el.textContent = A.loaded && B.loaded ? 'beat offset: waiting for both beat grids' : 'beat offset: load both decks'; }
    }
  });

  // wheel = zoom (native listener so the page does not scroll)
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const h = (e: WheelEvent) => {
      e.preventDefault();
      const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoomRef.current * (e.deltaY > 0 ? 1.15 : 1 / 1.15)));
      useDJ.getState().setUi({ zoom: Math.round(z * 10) / 10 });
    };
    c.addEventListener('wheel', h, { passive: false });
    return () => c.removeEventListener('wheel', h);
  }, []);

  const laneAt = (e: { clientY: number }): DeckId => {
    const r = cv.current!.getBoundingClientRect();
    return e.clientY - r.top < r.height / 2 ? 'A' : 'B';
  };
  const zoomBy = (f: number) => setUi({ zoom: Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * f)) * 10) / 10 });

  return (
    <section aria-label="Waveforms of both decks" className="relative flex min-h-0 flex-col border-b border-white/10 bg-[#07090c]" style={{ height: compact ? 'clamp(96px, 12vh, 140px)' : 'clamp(130px, 17vh, 200px)' }}>
      <div className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] px-3 text-[11.5px] text-white/60">
        <span className="hidden truncate lg:inline">Both tracks scroll under the white playhead on one shared time scale. Thin line = beat · coloured = bar · bold + number = 16-beat phrase. Drag to scrub, scroll to zoom.</span>
        <span className="lg:hidden">Drag to scrub · scroll to zoom</span>
        <span className="flex shrink-0 items-center gap-2">
          <span ref={phase} className="font-mono text-[11.5px]" aria-live="off" />
          <Btn className="!h-6 !min-w-[26px] !px-1.5 !text-[13px]" onClick={() => zoomBy(1.4)} aria-label="Zoom out" title="Show more time">−</Btn>
          <span className="w-[34px] text-center font-mono text-[11.5px] text-white/80" title="Seconds visible across the lanes">{zoom >= 10 ? Math.round(zoom) : zoom}s</span>
          <Btn className="!h-6 !min-w-[26px] !px-1.5 !text-[13px]" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom in" title="Show less time">+</Btn>
          <Btn className="!h-6 !px-2 !text-[11px]" pressed={skipFx} color="#2fd6ff" onClick={() => useDJ.getState().setUi({ skipFx: !skipFx })} title="Hide skips: when you jump within a playing song, the old and new spots are cross-faded with a sweep, landing in time with the beat">SKIP FX</Btn>
          <Btn className="!h-6 !px-2 !text-[11px]" pressed={quant} onClick={() => { dj.setQuant(!quant); }} title="Snap new cues, loops and cue points to the beat grid">QUANT</Btn>
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <canvas
          ref={cv} className="absolute inset-0 h-full w-full cursor-grab touch-none active:cursor-grabbing"
          onPointerDown={(e) => {
            const d = dj.decks[laneAt(e)];
            if (!d.loaded) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { deck: d, x: e.clientX, moved: false, tpp: e.currentTarget.clientWidth / zoomRef.current / d.rate };
          }}
          onPointerMove={(e) => {
            const s = drag.current;
            if (!s) return;
            if (!s.moved) { if (Math.abs(e.clientX - s.x) < 4) return; s.moved = true; s.deck.scratchStart(); }
            s.deck.scratchMove(-(e.clientX - s.x) / s.tpp);
            s.x = e.clientX;
          }}
          onPointerUp={() => { const s = drag.current; drag.current = null; if (s?.moved) s.deck.scratchEnd(); }}
          onPointerCancel={() => { const s = drag.current; drag.current = null; if (s?.moved) s.deck.scratchEnd(); }}
          onDragOver={(e) => { e.preventDefault(); }}
          onDrop={(e) => { e.preventDefault(); e.stopPropagation(); handleDeckDrop(e.dataTransfer, laneAt(e)); }}
        />
        <div className="pointer-events-none absolute inset-0 grid" style={{ gridTemplateRows: `1fr ${GAP}px 1fr` }}>
          <LaneLabel id="A" />
          <div />
          <LaneLabel id="B" />
        </div>
      </div>
    </section>
  );
}

/** Deck letter, title and tempo at the left edge of a lane (DOM text stays crisp and readable). */
function LaneLabel({ id }: { id: DeckId }) {
  const s = useDJ((x) => x[id]);
  const track = useStore((x) => (s.trackId ? x.tracks[s.trackId] : undefined));
  const color = DECK_COLOR[id];
  const a = track?.analysis;
  const bpm = a && a.bpm > 0 && a.beatConfidence >= 0.3 ? (a.bpm * s.rate).toFixed(1) : null;
  const status = s.phase === 'loading' || s.phase === 'decoding' ? null : track ? (!a ? (track.status === 'error' ? 'analysis failed' : 'analysing…') : !bpm ? 'no reliable beat grid' : null) : null;
  return (
    <div className="flex items-start gap-2 p-1.5">
      <span className="flex h-6 w-6 items-center justify-center rounded text-[13px] font-extrabold text-black" style={{ background: color }}>{id}</span>
      {track && (
        <span className="max-w-[46vw] truncate rounded bg-black/65 px-2 py-0.5 text-[12.5px] text-white/90">
          <b className="font-semibold">{track.title}</b>{track.artist ? <span className="text-white/60"> · {track.artist}</span> : null}
          {bpm && <span className="ml-2 font-mono" style={{ color }}>{bpm} BPM</span>}
          {status && <span className="ml-2 text-amber-300">{status}</span>}
        </span>
      )}
      {s.live && <span className="rounded bg-red-500 px-1.5 py-0.5 text-[10.5px] font-bold tracking-wider text-white">LIVE</span>}
    </div>
  );
}
