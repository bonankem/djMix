import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { dj } from '../audio/dj/engine';
import { requests, useRequest } from '../audio/dj/request';
import { Btn, mmss } from './controls';

/**
 * Song requests (top bar). Search the library and press PLAY on a song: the live music fades out (paused where it is, by default),
 * the request fades in, and when you press BACK TO LIVE (or the request ends) it fades out and the live music carries on from the same spot.
 */
export function RequestControl() {
  const s = useRequest();
  const tracks = useStore((st) => st.tracks);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { dj.ensure(); }, []);
  useEffect(() => { if (!s.active) { setPos(0); return; } const h = setInterval(() => setPos(requests.getPos()), 250); return () => clearInterval(h); }, [s.active, s.playing]);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);

  const results = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const out = [];
    for (const t of Object.values(tracks)) {
      if (t.status === 'error') continue;
      const h = `${t.title} ${t.artist} ${t.album} ${t.fileName}`.toLowerCase();
      if (words.every((w) => h.includes(w))) { out.push(t); if (out.length >= 30) break; }
    }
    return out;
  }, [q, tracks]);

  const play = (id: string) => { void requests.play(id); };
  const row = (id: string, title: string, artist: string, extra?: string) => (
    <li key={id} className={`flex items-center gap-2 px-2 py-1.5 ${s.active && s.trackId === id ? 'bg-amber-300/15' : 'hover:bg-white/5'}`}>
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-white/90">{title}</div>
        <div className="truncate text-[11.5px] text-white/50">{artist || 'Unknown artist'}{extra ? ` · ${extra}` : ''}</div>
      </div>
      <Btn className="!h-8 !px-3 !text-[12px]" disabled={s.loading} onClick={() => play(id)} title={`Play “${title}” now`}>▶ PLAY</Btn>
    </li>
  );

  return (
    <div ref={box} className="relative flex items-center">
      <Btn
        className={`!h-8 !px-3 !text-[12px] ${s.active ? '!border-transparent !bg-red-500 !text-white' : ''}`}
        onClick={() => setOpen((o) => !o)} aria-expanded={open}
        title={s.active ? `Request on air: ${s.name}` : 'Song requests: search and play a song, then go back to the live music'}
      >{s.active ? `● REQUEST · ${mmss(pos, false)}` : '♪ REQUESTS'}</Btn>
      {open && (
        <div role="dialog" aria-label="Song requests" className="absolute left-0 top-full z-40 mt-1 w-[420px] max-w-[94vw] space-y-2.5 rounded-lg border border-white/15 bg-[#12161b] p-3 text-[12.5px] text-white/80 shadow-2xl">
          <div className="flex items-center justify-between"><span className="font-bold text-white">Song requests</span>
            {s.active && <span className="rounded bg-red-500 px-1.5 py-0.5 text-[10.5px] font-extrabold tracking-wider text-white">ON AIR</span>}</div>

          {s.active && (
            <div className="space-y-2 rounded-md border border-red-400/40 bg-red-500/10 p-2.5">
              <div className="truncate"><b className="text-white">{s.name}</b> <span className="text-white/55">{s.artist}</span></div>
              <input type="range" className="ab-range" min={0} max={Math.max(1, s.duration)} step={0.5} value={Math.min(pos, s.duration)} onChange={(e) => { setPos(Number(e.target.value)); requests.seek(Number(e.target.value)); }} aria-label="Position in the request" />
              <div className="flex justify-between text-[11.5px] text-white/55"><span>{mmss(pos, false)}</span><span>{mmss(s.duration, false)}</span></div>
              <div className="flex gap-1.5">
                <Btn className="!h-9 flex-1 !text-[12.5px]" onClick={() => requests.toggle()}>{s.playing ? '❚❚ PAUSE REQUEST' : '▶ RESUME REQUEST'}</Btn>
                <Btn className="!h-9 flex-1 !text-[12.5px]" onClick={() => requests.backToLive()} title="Fade the request out and bring the live music back from where it stopped">⏮ BACK TO LIVE</Btn>
              </div>
            </div>
          )}

          <input
            ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a song or artist to play…" aria-label="Search the library"
            onKeyDown={(e) => { if (e.key === 'Enter' && results[0]) play(results[0].id); }}
            className="h-9 w-full rounded-md border border-white/15 bg-black/30 px-2.5 text-white placeholder:text-white/35"
          />
          {s.loading && <div className="text-white/60">Loading “{s.name}”…</div>}
          {s.error && <div role="alert" className="text-red-300">{s.error}</div>}
          {q.trim() ? (
            results.length ? (
              <ul className="max-h-64 divide-y divide-white/5 overflow-auto rounded-md border border-white/10">
                {results.map((t) => row(t.id, t.title || t.fileName, t.artist, t.analysis?.bpm ? `${Math.round(t.analysis.bpm)} BPM` : undefined))}
              </ul>
            ) : <div className="text-white/50">No song matches “{q}”.</div>
          ) : s.recent.length ? (
            <>
              <div className="text-[11.5px] font-bold tracking-wider text-white/45">RECENT REQUESTS</div>
              <ul className="max-h-48 divide-y divide-white/5 overflow-auto rounded-md border border-white/10">{s.recent.map((r) => row(r.trackId, r.name, r.artist))}</ul>
            </>
          ) : <div className="text-white/50">Type a song or artist name. Press Enter to play the first match.</div>}

          <div className="space-y-1.5 border-t border-white/10 pt-2">
            <label className={`flex items-center gap-2 ${s.active ? 'opacity-50' : ''}`}>
              <input type="checkbox" checked={s.pauseLive} disabled={s.active} onChange={(e) => requests.setPauseLive(e.target.checked)} className="accent-[#b6ff3b]" />
              <span>Pause the live music while the request plays <span className="text-white/45">(off: it keeps running silently)</span></span>
            </label>
            <label className="block">
              <span className="flex justify-between"><span>Switch time</span><b className="text-white/90">{s.fade.toFixed(1)} s</b></span>
              <input type="range" className="ab-range" min={0.3} max={4} step={0.1} value={s.fade} onChange={(e) => requests.setFade(Number(e.target.value))} aria-label="Switch time" />
            </label>
            <div className="text-[11.5px] text-white/50">Auto-DJ waits while a request plays and carries on when you go back to live.</div>
          </div>
        </div>
      )}
    </div>
  );
}
