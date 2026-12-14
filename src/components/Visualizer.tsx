import { useEffect, useRef } from 'react';
import { engine, useStore } from '../store/useStore';

/** Live spectrum from the master bus (after the limiter). Falls back to a calm idle line when paused. */
export function Visualizer({ className = '' }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const playing = useStore((s) => s.snapshot.status === 'playing');
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    let raf = 0, w = 0, h = 0;
    const BARS = 56;
    const levels = new Float32Array(BARS);
    const data = new Uint8Array(256);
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
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const an = engine.getAnalyser();
      const live = playingRef.current && an;
      if (live) an.getByteFrequencyData(data);
      ctx.clearRect(0, 0, w, h);
      const gap = 3, bw = Math.max(2, (w - gap * (BARS - 1)) / BARS);
      for (let i = 0; i < BARS; i++) {
        // log-ish mapping so bass doesn't dominate
        const bin = Math.min(255, Math.floor(Math.pow(i / BARS, 1.7) * 200) + 1);
        const target = live ? Math.pow(data[bin] / 255, 1.3) : 0.04;
        levels[i] += (target - levels[i]) * (target > levels[i] ? 0.5 : 0.12);
        const bh = Math.max(2, levels[i] * h);
        const x = i * (bw + gap);
        const g = ctx.createLinearGradient(0, h, 0, h - bh);
        g.addColorStop(0, 'rgba(182,255,59,0.15)');
        g.addColorStop(1, `rgba(182,255,59,${0.35 + levels[i] * 0.6})`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.roundRect(x, h - bh, bw, bh, 2);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);
  return <canvas ref={ref} className={`w-full ${className}`} aria-hidden="true" />;
}
