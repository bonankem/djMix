import { useEffect, useRef } from 'react';
import { engine, useStore } from '../store/useStore';
import { WAVE_BUCKETS } from '../types';

/** Waveform overview built from the real decoded peaks. Click or drag to seek. Shows the planned mix window. */
export function Waveform({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const currentId = useStore((s) => s.currentId);
  const track = useStore((s) => (s.currentId ? s.tracks[s.currentId] : undefined));
  const trackRef = useRef(track);
  trackRef.current = track;

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    let raf = 0;
    let w = 0, h = 0;
    const resize = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    const draw = (ts: number) => {
      raf = requestAnimationFrame(draw);
      const tr = trackRef.current;
      ctx.clearRect(0, 0, w, h);
      const mid = h / 2;
      const pk = tr?.analysis?.peaks;
      const info = engine.mixInfo();
      const posInfo = engine.positionOf(tr?.id ?? null);
      const dur = tr?.analysis?.duration ?? posInfo?.duration ?? tr?.duration ?? 0;
      const pos = posInfo?.pos ?? 0;
      const frac = dur > 0 ? Math.min(1, pos / dur) : 0;
      if (!pk) {
        // analysing: show an honest placeholder
        const bars = Math.floor(w / 5);
        for (let i = 0; i < bars; i++) {
          const a = 0.25 + 0.2 * Math.sin(i * 0.5 + ts / 260);
          ctx.fillStyle = 'rgba(255,255,255,0.10)';
          ctx.fillRect(i * 5, mid - (h * a) / 2, 3, h * a);
        }
        return;
      }
      // mix window
      if (info.window && dur > 0 && info.phase !== 'mixing') {
        const x0 = (info.window.start / dur) * w, x1 = Math.min(w, (info.window.end / dur) * w);
        const g = ctx.createLinearGradient(x0, 0, x1, 0);
        g.addColorStop(0, 'rgba(182,255,59,0.06)');
        g.addColorStop(1, 'rgba(182,255,59,0.22)');
        ctx.fillStyle = g;
        ctx.fillRect(x0, 0, Math.max(2, x1 - x0), h);
        ctx.fillStyle = 'rgba(182,255,59,0.8)';
        ctx.fillRect(x0, 0, 1.5, h);
      }
      const step = 4, bw = 2.4;
      const n = Math.floor(w / step);
      for (let i = 0; i < n; i++) {
        const a = Math.floor((i / n) * WAVE_BUCKETS), b = Math.max(a + 1, Math.floor(((i + 1) / n) * WAVE_BUCKETS));
        let m = 0;
        for (let j = a; j < b; j++) m = Math.max(m, pk[j] ?? 0);
        const hh = Math.max(2, Math.pow(m, 0.8) * (h - 6));
        const x = i * step;
        const played = x / w <= frac;
        ctx.fillStyle = played ? '#b6ff3b' : 'rgba(255,255,255,0.22)';
        ctx.beginPath();
        ctx.roundRect(x, mid - hh / 2, bw, hh, 1.2);
        ctx.fill();
      }
      // playhead
      ctx.fillStyle = '#fff';
      ctx.fillRect(frac * w - 0.75, 2, 1.5, h - 4);
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [currentId]);

  const seekFromEvent = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const tr = trackRef.current;
    if (!tr) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dur = tr.analysis?.duration ?? tr.duration;
    engine.seek(((e.clientX - r.left) / r.width) * dur);
  };

  return (
    <canvas
      ref={ref}
      className={`w-full touch-none cursor-pointer ${className}`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seekFromEvent(e); }}
      onPointerMove={(e) => { if (e.buttons) seekFromEvent(e); }}
      role="slider"
      aria-label="Track position"
    />
  );
}
