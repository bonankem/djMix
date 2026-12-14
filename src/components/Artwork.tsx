import { useId, useMemo } from 'react';
import type { TrackRecord } from '../types';
import { hashString } from '../lib/format';

/** Embedded cover art when present; otherwise artwork generated from the track's own waveform. */
export function Artwork({ track, className = '', rounded = 'rounded-lg' }: { track?: TrackRecord; className?: string; rounded?: string }) {
  const uid = useId().replace(/:/g, '');
  const gen = useMemo(() => {
    const seed = parseInt(hashString(`${track?.title ?? ''}${track?.artist ?? ''}${track?.id ?? ''}`).slice(0, 6), 16);
    const hue = seed % 360;
    const bars = track?.analysis?.peaks;
    let heights: number[];
    if (bars?.length) {
      const n = 22, per = bars.length / n;
      heights = Array.from({ length: n }, (_, i) => {
        let m = 0;
        for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per); j++) m = Math.max(m, bars[j] ?? 0);
        return Math.max(0.08, Math.min(1, m));
      });
    } else {
      heights = Array.from({ length: 22 }, (_, i) => 0.18 + 0.5 * Math.abs(Math.sin((seed % 97) + i * 0.7)));
    }
    return { hue, heights, initial: (track?.title ?? '♪').trim().charAt(0).toUpperCase() || '♪' };
  }, [track?.id, track?.title, track?.artist, track?.analysis?.peaks]);

  const img = track?.artwork ?? track?.thumb;
  if (img) {
    return <img src={img} loading="lazy"  alt="" draggable={false} className={`${className} ${rounded} object-cover bg-ink-700`} />;
  }
  const { hue, heights, initial } = gen;
  return (
    <svg viewBox="0 0 100 100" className={`${className} ${rounded} bg-ink-700`} role="img" aria-label="Generated artwork">
      <defs>
        <linearGradient id={`g${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={`hsl(${hue} 62% 30%)`} />
          <stop offset="1" stopColor={`hsl(${(hue + 55) % 360} 70% 11%)`} />
        </linearGradient>
        <radialGradient id={`r${uid}`} cx="0.25" cy="0.15" r="0.9">
          <stop offset="0" stopColor={`hsl(${(hue + 20) % 360} 90% 65%)`} stopOpacity="0.38" />
          <stop offset="1" stopColor="transparent" />
        </radialGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#g${uid})`} />
      <rect width="100" height="100" fill={`url(#r${uid})`} />
      <g transform="translate(0 78)" fill="#b6ff3b" opacity="0.85">
        {heights.map((h, i) => (
          <rect key={i} x={6 + i * 4.1} y={-h * 34} width="2.6" height={Math.max(3, h * 34)} rx="1.3" opacity={0.35 + h * 0.6} />
        ))}
      </g>
      <text x="9" y="30" fontFamily="Space Grotesk, Inter, sans-serif" fontWeight="700" fontSize="26" fill="white" opacity="0.92">{initial}</text>
    </svg>
  );
}
