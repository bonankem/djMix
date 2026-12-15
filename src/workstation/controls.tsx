import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

// ───────────── one animation loop for every meter / readout / canvas ─────────────
const subs = new Set<(t: number) => void>();
let raf = 0;
function loop(t: number) {
  for (const f of subs) { try { f(t); } catch (e) { console.warn('[afterbeat] frame callback failed', e); } }
  raf = subs.size ? requestAnimationFrame(loop) : 0;
}
/** Run `cb` on every animation frame while the component is mounted. */
export function useFrame(cb: (t: number) => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    const f = (t: number) => ref.current(t);
    subs.add(f);
    if (!raf) raf = requestAnimationFrame(loop);
    return () => { subs.delete(f); };
  }, []);
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// ───────────── knob ─────────────
interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  def: number;
  onChange: (v: number) => void;
  color?: string;
  size?: number;
  format?: (v: number) => string;
  title?: string;
}

/** Rotary control: drag up/down, mouse wheel, arrow keys; double-click resets. */
export function Knob({ label, value, min, max, def, onChange, color = '#b6ff3b', size = 44, format, title }: KnobProps) {
  const [drag, setDrag] = useState(false);
  const start = useRef({ y: 0, v: 0 });
  const span = max - min;
  const frac = clamp((value - min) / span, 0, 1);
  const bipolar = min < 0 && max > 0 && Math.abs(def - (min + max) / 2) < span * 0.01;
  const R = size / 2 - 5, cx = size / 2, cy = size / 2;
  const pt = (f: number) => { const a = ((-225 + 270 * f) * Math.PI) / 180; return [cx + R * Math.cos(a), cy + R * Math.sin(a)] as const; };
  const arc = (f0: number, f1: number) => {
    if (Math.abs(f1 - f0) < 0.002) return '';
    const [x0, y0] = pt(f0), [x1, y1] = pt(f1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 ${Math.abs(f1 - f0) * 270 > 180 ? 1 : 0} ${f1 > f0 ? 1 : 0} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const [px, py] = pt(frac);
  const text = format ? format(value) : String(Math.round(value * 100) / 100);
  return (
    <div className="flex w-[52px] select-none flex-col items-center gap-0.5" title={title ?? `${label}: drag up/down, scroll or use arrow keys. Double-click to reset.`}>
      <div
        role="slider" tabIndex={0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value * 100) / 100} aria-valuetext={text}
        className="relative cursor-ns-resize touch-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        style={{ width: size, height: size }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { y: e.clientY, v: value }; setDrag(true); }}
        onPointerMove={(e) => { if (drag) onChange(clamp(start.current.v + ((start.current.y - e.clientY) / 150) * span, min, max)); }}
        onPointerUp={() => setDrag(false)} onPointerCancel={() => setDrag(false)}
        onWheel={(e) => { e.preventDefault(); onChange(clamp(value - Math.sign(e.deltaY) * span * 0.04, min, max)); }}
        onDoubleClick={() => onChange(def)}
        onKeyDown={(e) => {
          const step = span / (e.shiftKey ? 10 : 50);
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); onChange(clamp(value + step, min, max)); }
          else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); onChange(clamp(value - step, min, max)); }
          else if (e.key === 'Home') { e.preventDefault(); onChange(min); } else if (e.key === 'End') { e.preventDefault(); onChange(max); }
        }}
      >
        <svg width={size} height={size} aria-hidden="true">
          <circle cx={cx} cy={cy} r={size / 2 - 1.5} fill="#1b2027" stroke="#2c333c" />
          <path d={arc(0, 1)} stroke="#2f3742" strokeWidth={3} fill="none" strokeLinecap="round" />
          <path d={bipolar ? arc(0.5, frac) : arc(0, frac)} stroke={color} strokeWidth={3} fill="none" strokeLinecap="round" />
          <line x1={cx} y1={cy} x2={px} y2={py} stroke="#fff" strokeWidth={2} strokeLinecap="round" />
        </svg>
      </div>
      <div className={`h-[14px] w-full truncate text-center font-mono text-[10.5px] leading-[14px] tracking-wide ${drag ? 'text-white' : 'text-white/60'}`}>{drag ? text : label}</div>
    </div>
  );
}

// ───────────── slider (fader / crossfader / pitch) ─────────────
interface SliderProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  def?: number;
  onChange: (v: number) => void;
  vertical?: boolean;
  /** px length along the travel axis */
  length: number;
  color?: string;
  /** draw a centre notch (pitch / crossfader) */
  centre?: boolean;
  format?: (v: number) => string;
  thumb?: 'wide' | 'tall';
}

export function Slider({ label, value, min = 0, max = 1, def = 0, onChange, vertical, length, color = '#b6ff3b', centre, format, thumb = 'wide' }: SliderProps) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const f = clamp((value - min) / (max - min), 0, 1);
  const T = vertical ? 30 : 22; // thumb length along the axis
  const set = (e: React.PointerEvent) => {
    const r = track.current!.getBoundingClientRect();
    const travel = (vertical ? r.height : r.width) - T;
    const p = vertical ? 1 - (e.clientY - r.top - T / 2) / travel : (e.clientX - r.left - T / 2) / travel;
    onChange(min + clamp(p, 0, 1) * (max - min));
  };
  const pos = vertical ? (1 - f) * (length - T) : f * (length - T);
  const style: CSSProperties = vertical ? { height: length, width: 38 } : { width: length, height: 38 };
  return (
    <div
      ref={track} role="slider" tabIndex={0} aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-valuemin={min} aria-valuemax={max}
      aria-valuenow={Math.round(value * 1000) / 1000} aria-valuetext={format ? format(value) : undefined}
      className="relative shrink-0 cursor-pointer touch-none rounded outline-none focus-visible:ring-2 focus-visible:ring-white/60" style={style}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag(true); set(e); }}
      onPointerMove={(e) => { if (drag) set(e); }} onPointerUp={() => setDrag(false)} onPointerCancel={() => setDrag(false)}
      onDoubleClick={() => onChange(def)}
      onKeyDown={(e) => {
        const step = (max - min) / (e.shiftKey ? 10 : 50);
        const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
        if (dir) { e.preventDefault(); e.stopPropagation(); onChange(clamp(value + dir * step, min, max)); }
        else if (e.key === 'Home') onChange(min); else if (e.key === 'End') onChange(max);
      }}
    >
      {/* rail */}
      <div className="absolute rounded-full bg-black/70 ring-1 ring-white/10" style={vertical ? { left: 17, width: 4, top: 4, bottom: 4 } : { top: 17, height: 4, left: 4, right: 4 }} />
      {centre && <div className="absolute bg-white/40" style={vertical ? { left: 10, width: 18, height: 1, top: '50%' } : { top: 10, height: 18, width: 1, left: '50%' }} />}
      {/* thumb */}
      <div
        className={`absolute rounded-[3px] border border-white/30 shadow-[0_2px_6px_rgba(0,0,0,.6)] ${drag ? 'brightness-125' : ''}`}
        style={{
          background: 'linear-gradient(180deg,#4a5260,#2b313b)',
          ...(vertical ? { left: 2, width: 34, height: T, top: pos } : { top: 2, height: 34, width: thumb === 'tall' ? 22 : 26, left: pos + (T - (thumb === 'tall' ? 22 : 26)) / 2 }),
        }}
      >
        <div className="absolute" style={{ background: color, ...(vertical ? { left: 3, right: 3, height: 3, top: '50%', marginTop: -1.5 } : { top: 3, bottom: 3, width: 3, left: '50%', marginLeft: -1.5 }) }} />
      </div>
    </div>
  );
}

// ───────────── level meter ─────────────
/** Draws a peak meter from a 0..1 linear level supplied each frame (attack instant, smooth fall). */
export function Meter({ read, height, width = 10, tall = true }: { read: () => number; height: number; width?: number; tall?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  const hold = useRef<HTMLDivElement>(null);
  const st = useRef({ lvl: 0, pk: 0, pkAt: 0 });
  useFrame((t) => {
    const p = read();
    const db = p > 0.00001 ? 20 * Math.log10(p) : -90;
    const v = clamp((db + 48) / 48, 0, 1);
    const s = st.current;
    s.lvl = v > s.lvl ? v : Math.max(v, s.lvl - 0.025);
    if (v >= s.pk || t - s.pkAt > 900) { s.pk = Math.max(v, s.pk - 0.03); if (v >= s.pk) s.pkAt = t; }
    if (bar.current) bar.current.style.transform = `scaleY(${s.lvl})`;
    if (hold.current) hold.current.style.bottom = `${s.pk * 100}%`;
  });
  return (
    <div className="relative shrink-0 overflow-hidden rounded-[2px] bg-black ring-1 ring-white/10" style={{ width, height }} aria-hidden={tall}>
      <div ref={bar} className="absolute inset-x-0 bottom-0 origin-bottom" style={{ height: '100%', transform: 'scaleY(0)', background: 'linear-gradient(0deg,#27c46a 0,#27c46a 62%,#e8c431 78%,#ee4b4b 94%)' }} />
      <div ref={hold} className="absolute inset-x-0 h-[2px] bg-white/70" style={{ bottom: 0 }} />
    </div>
  );
}

// ───────────── small shared bits ─────────────
export function Btn({ children, className = '', pressed, color, ...rest }: { children: ReactNode; className?: string; pressed?: boolean; color?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-pressed={pressed} style={color ? ({ '--c': color } as CSSProperties) : undefined} className={`ws-btn ${className}`} {...rest}>{children}</button>
  );
}

export const mmss = (t: number, tenths = true): string => {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = Math.floor(t % 60), d = Math.floor((t * 10) % 10);
  return `${m}:${String(s).padStart(2, '0')}${tenths ? '.' + d : ''}`;
};
