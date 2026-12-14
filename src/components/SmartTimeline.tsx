import { useEffect, useRef, useState } from 'react';
import { WAVE_BUCKETS, type TrackRecord } from '../types';
import { LEVEL_LABEL, type ZoneMap, type ZoneLevel } from '../audio/zones';
import { CUE_COLOR, type Cue } from '../audio/cues';
import { fmtTime } from '../lib/format';

export const LEVEL_COLOR: Record<ZoneLevel, string> = { green: '#22c55e', light: '#86efac', orange: '#fb923c', red: '#ef4444' };
const BLUE = '#38bdf8';
const STRIP = 12, PREP = 5;

interface Info { color: string; title: string; lines: string[] }

/**
 * Waveform + the real transition zones of the track that is playing: green / light green / orange / red segments per
 * phrase, the blue "prepare / preview" band, the ranked best windows, and automatic cue points.
 * Tap or hover a zone or cue to see why. With `editable`, cues can be dragged, double-clicked to delete, added at the
 * playhead, and reset to the automatic ones.
 */
export function SmartTimeline({ track, zones, cues, getPos, dur, plan, height = 84, onSeek, onCuesChange, onResetCues, customised }: {
  track: TrackRecord | null; zones: ZoneMap | null; cues: Cue[]; getPos: () => number; dur: number;
  plan?: { start: number; end: number } | null; height?: number;
  onSeek?: (t: number) => void; onCuesChange?: (c: Cue[]) => void; onResetCues?: () => void; customised?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ track, zones, cues, getPos, dur, plan });
  live.current = { track, zones, cues, getPos, dur, plan };
  const drag = useRef<{ id: string; t: number } | null>(null);
  const hover = useRef<number | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const editable = !!onCuesChange;

  useEffect(() => {
    const cv = ref.current!;
    const g = cv.getContext('2d')!;
    let raf = 0, w = 0, h = 0;
    const resize = () => {
      const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize); ro.observe(cv);
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const { track: tr, zones: zm, cues: cs, getPos: gp, dur: d, plan: pl } = live.current;
      g.clearRect(0, 0, w, h);
      const D = d || tr?.analysis?.duration || 0;
      const pk = tr?.analysis?.peaks;
      const X = (t: number) => (D ? (t / D) * w : 0);
      const mid = (h - STRIP - PREP) / 2 + PREP;
      if (!pk || !D) {
        g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, mid - 1, w, 2);
        g.fillStyle = 'rgba(255,255,255,0.4)'; g.font = '12px Inter, sans-serif';
        g.fillText(tr ? 'Analysing — zones appear when analysis finishes' : 'Nothing playing', 8, mid - 8);
        return;
      }
      const pos = gp(), frac = Math.min(1, pos / D);
      // tint under the waveform for good windows
      if (zm) for (const z of zm.segments) if (z.level === 'green') { g.fillStyle = 'rgba(34,197,94,0.13)'; g.fillRect(X(z.start), PREP, Math.max(1, X(z.end) - X(z.start)), h - STRIP - PREP); }
      if (pl) { g.fillStyle = 'rgba(182,255,59,0.10)'; g.fillRect(X(pl.start), PREP, Math.max(2, X(pl.end) - X(pl.start)), h - STRIP - PREP); g.fillStyle = 'rgba(182,255,59,0.9)'; g.fillRect(X(pl.start), PREP, 1.5, h - STRIP - PREP); }
      // waveform
      const step = 3, n = Math.floor(w / step), ah = h - STRIP - PREP - 6;
      for (let i = 0; i < n; i++) {
        const a = Math.floor((i / n) * WAVE_BUCKETS), b = Math.max(a + 1, Math.floor(((i + 1) / n) * WAVE_BUCKETS));
        let m = 0; for (let j = a; j < b; j++) m = Math.max(m, pk[j] ?? 0);
        const hh = Math.max(2, Math.pow(m, 0.8) * ah), x = i * step;
        g.fillStyle = x / w <= frac ? '#b6ff3b' : 'rgba(255,255,255,0.28)';
        g.fillRect(x, mid - hh / 2, 2, hh);
      }
      if (zm) {
        // zone strip
        for (const z of zm.segments) { g.fillStyle = LEVEL_COLOR[z.level]; g.fillRect(X(z.start), h - STRIP + 2, Math.max(1, X(z.end) - X(z.start) - 1), STRIP - 3); }
        // blue prepare band
        if (zm.prep) { g.fillStyle = BLUE; g.fillRect(X(zm.prep.start), 0, Math.max(2, X(zm.prep.end) - X(zm.prep.start)), PREP - 1); }
        // ranked best windows
        g.font = 'bold 10px Inter, sans-serif'; g.textAlign = 'center';
        zm.best.forEach((z, i) => { const cx = X(z.start) + 7; g.fillStyle = '#0b0d10'; g.beginPath(); g.arc(cx, h - STRIP - 7, 7, 0, 7); g.fill(); g.fillStyle = LEVEL_COLOR[z.level]; g.fillText(String(i + 1), cx, h - STRIP - 3.5); });
        g.textAlign = 'start';
      }
      // cues
      for (const c of cs) {
        const t = drag.current?.id === c.id ? drag.current.t : c.t;
        const x = X(t);
        g.fillStyle = CUE_COLOR[c.kind]; g.globalAlpha = 0.85; g.fillRect(x - 0.5, PREP, 1, h - STRIP - PREP);
        g.globalAlpha = 1; g.beginPath(); g.moveTo(x - 5, PREP); g.lineTo(x + 5, PREP); g.lineTo(x, PREP + 8); g.fill();
      }
      g.fillStyle = '#fff'; g.fillRect(frac * w - 0.75, 0, 1.5, h - STRIP);
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  const tAt = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return Math.max(0, Math.min(live.current.dur || 0, ((e.clientX - r.left) / r.width) * (live.current.dur || 0))); };
  const cueNear = (e: React.PointerEvent): Cue | null => {
    const r = ref.current!.getBoundingClientRect(), D = live.current.dur;
    if (!D) return null;
    let best: Cue | null = null, bd = 9;
    for (const c of live.current.cues) { const d = Math.abs((c.t / D) * r.width - (e.clientX - r.left)); if (d < bd) { bd = d; best = c; } }
    return best;
  };
  const describe = (e: React.PointerEvent) => {
    const { zones: zm, cues: cs } = live.current;
    const c = cueNear(e);
    if (c) { setInfo({ color: CUE_COLOR[c.kind], title: `${c.label} · ${fmtTime(c.t)}`, lines: [c.auto ? 'Detected automatically from the audio analysis.' : 'Your custom cue point.', ...(editable ? ['Drag to move · double-click to delete'] : [])] }); return; }
    const t = tAt(e);
    if (zm?.prep && t >= zm.prep.start && t <= zm.prep.end && e.nativeEvent.offsetY < PREP + 2) { setInfo({ color: BLUE, title: 'Good time to preview or prepare the next track', lines: ['This stretch ends about 10 s before the best transition window.'] }); return; }
    const z = zm?.segments.find((s) => t >= s.start && t < s.end);
    if (!z) { setInfo(null); return; }
    const rank = zm!.best.findIndex((b) => b.start === z.start);
    setInfo({
      color: LEVEL_COLOR[z.level],
      title: `${LEVEL_LABEL[z.level]} · ${fmtTime(z.start)}–${fmtTime(z.end)} · score ${z.score}${rank >= 0 ? ` · best window #${rank + 1}` : ''}`,
      lines: [...z.good.map((x) => `✓ ${x}`), ...z.bad.map((x) => `✗ ${x}`)],
    });
    void cs;
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    describe(e);
    const c = editable ? cueNear(e) : null;
    if (c) { drag.current = { id: c.id, t: c.t }; e.currentTarget.setPointerCapture(e.pointerId); return; }
    if (onSeek && e.nativeEvent.offsetY < live.current.dur * 0 + ref.current!.clientHeight - STRIP) onSeek(tAt(e));
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) { drag.current.t = tAt(e); return; }
    hover.current = e.clientX;
    describe(e);
  };
  const up = () => {
    const d = drag.current; drag.current = null;
    if (d && onCuesChange) onCuesChange(live.current.cues.map((c) => (c.id === d.id ? { ...c, t: Math.round(d.t * 100) / 100, auto: false } : c)));
  };
  const del = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onCuesChange) return;
    const r = ref.current!.getBoundingClientRect(), D = live.current.dur;
    const c = live.current.cues.find((q) => Math.abs((q.t / D) * r.width - (e.clientX - r.left)) < 9);
    if (c) onCuesChange(live.current.cues.filter((q) => q.id !== c.id));
  };

  return (
    <div>
      <canvas ref={ref} style={{ height }} className="w-full touch-none rounded-lg bg-black/30" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { if (!drag.current) setInfo(null); }}
        onDoubleClick={del} onContextMenu={(e) => { e.preventDefault(); del(e); }} role="img" aria-label="Song timeline with transition zones and cue points" />
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-white/60">
        {([['green', 'Excellent'], ['light', 'Good'], ['orange', 'Possible'], ['red', 'Avoid']] as const).map(([k, l]) => <span key={k} className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: LEVEL_COLOR[k] }} />{l}</span>)}
        <span className="flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-sm" style={{ background: BLUE }} />Prepare</span>
        {editable && (
          <span className="ml-auto flex gap-2">
            <button className="-my-2 px-1.5 py-2.5 text-lime hover:underline" onClick={() => onCuesChange!([...live.current.cues, { id: `c${Date.now()}`, t: Math.round(live.current.getPos() * 100) / 100, label: 'Custom cue', kind: 'custom', auto: false }])}>+ Cue at playhead</button>
            {customised && <button className="-my-2 px-1.5 py-2.5 hover:text-white" onClick={onResetCues}>Reset to automatic</button>}
          </span>
        )}
      </div>
      <div className="mt-1 min-h-[34px] text-[11.5px] leading-snug text-white/70" aria-live="polite">
        {info ? (<><div className="font-medium" style={{ color: info.color }}>{info.title}</div>{info.lines.slice(0, 5).map((l, i) => <div key={i} className="text-white/55">{l}</div>)}</>) : <span className="text-white/60">{track?.analysis ? 'Hover or tap the timeline to see why a moment is (or isn’t) a good place to mix.' : ''}</span>}
      </div>
    </div>
  );
}
