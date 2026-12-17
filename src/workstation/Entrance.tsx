import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { dj } from '../audio/dj/engine';
import { entrance, useEntrance } from '../audio/dj/entrance';
import { Btn, mmss } from './controls';
import { useRequest } from '../audio/dj/request';

/**
 * Entrance song button (top bar). Click: the decks fade out of the speakers (they keep playing, silently) and the entrance song
 * fades in from its start point. Click again: it fades out and the decks fade back in, right where the music is by now.
 * The ▾ opens the setup: which song, where it starts, how long the switch takes.
 */
export function EntranceControl() {
  const s = useEntrance();
  const tracks = useStore((st) => st.tracks);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { dj.ensure(); void entrance.restore(); }, []);
  useEffect(() => { if (!s.playing) return; const h = setInterval(() => setPos(entrance.getPos()), 200); return () => clearInterval(h); }, [s.playing]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', away); window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc); };
  }, [open]);

  const results = useMemo(() => {
    const n = q.trim().toLowerCase();
    if (!n) return [];
    return Object.values(tracks).filter((t) => t.status !== 'error' && `${t.title} ${t.artist} ${t.fileName}`.toLowerCase().includes(n)).slice(0, 8);
  }, [q, tracks]);

  const ready = !!s.trackId && s.duration > 0 && !s.loading;
  const requestOn = useRequest((r) => r.active);
  const click = () => { if (requestOn) { useStore.getState().notify('A song request is on air. Press BACK TO LIVE first.'); return; } if (ready) entrance.toggle(); else setOpen(true); };

  return (
    <div ref={box} className="relative flex items-center">
      {s.songs.length > 0 && (
        <select
          aria-label="Entrance song" title="Pick the entrance song" value={s.trackId ?? ''} disabled={s.playing || s.loading}
          onChange={(e) => void entrance.select(e.target.value)}
          className="mr-1 h-8 max-w-[170px] truncate rounded-md border border-white/15 bg-[#1a1f26] px-1.5 text-[12px] text-white/85 disabled:opacity-50"
        >
          {s.songs.map((x) => <option key={x.trackId} value={x.trackId}>{x.name || x.trackId}</option>)}
        </select>
      )}
      <Btn
        className={`!h-8 !rounded-r-none !px-3 !text-[12px] ${s.playing ? '!border-transparent !bg-amber-300 !text-black' : ''}`}
        onClick={click}
        title={ready ? (s.playing ? 'Pause the entrance song: the decks fade back in' : `Play the entrance song: ${s.name}. The decks keep playing silently.`) : 'Choose an entrance song first'}
      >{s.playing ? `■ ENTRANCE · ${mmss(pos, false)}` : s.loading ? 'LOADING…' : '▶ ENTRANCE'}</Btn>
      <Btn className="!h-8 !min-w-0 !rounded-l-none !border-l-0 !px-2 !text-[12px]" aria-expanded={open} aria-label="Entrance song settings" title="Choose the entrance song, its start point and fade" onClick={() => setOpen((o) => !o)}>▾</Btn>
      {open && (
        <div role="dialog" aria-label="Entrance song" className="absolute right-0 top-full z-40 mt-1 w-[340px] max-w-[92vw] space-y-2.5 rounded-lg border border-white/15 bg-[#12161b] p-3 text-[12.5px] text-white/80 shadow-2xl">
          <div className="font-bold text-white">Entrance song</div>
          {s.songs.length > 0 ? (
            <ul className="max-h-32 overflow-auto rounded-md border border-white/10">
              {s.songs.map((x) => (
                <li key={x.trackId} className={`flex items-center gap-1 ${x.trackId === s.trackId ? 'bg-white/10' : ''}`}>
                  <button type="button" disabled={s.playing} className="min-w-0 flex-1 truncate px-2 py-1.5 text-left hover:bg-white/10 disabled:opacity-60" onClick={() => void entrance.select(x.trackId)} title="Use this entrance song">
                    {x.trackId === s.trackId ? '● ' : ''}<b className="text-white/90">{x.name || x.trackId}</b> <span className="text-white/45">from {mmss(x.start, false)}</span>
                  </button>
                  <button type="button" aria-label={`Remove ${x.name}`} title="Remove from the list" className="px-2 py-1.5 text-white/50 hover:text-red-300" onClick={() => entrance.remove(x.trackId)}>✕</button>
                </li>
              ))}
            </ul>
          ) : <div className="text-white/60">No entrance songs yet. Search your library to add one:</div>}
          {s.songs.length > 0 && <div className="text-white/60">Add another song:</div>}
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or artist to add…" className="h-8 w-full rounded-md border border-white/15 bg-black/30 px-2 text-white placeholder:text-white/35" />
          {results.length > 0 && (
            <ul className="max-h-44 overflow-auto rounded-md border border-white/10">
              {results.map((t) => (
                <li key={t.id}>
                  <button type="button" className="block w-full truncate px-2 py-1.5 text-left hover:bg-white/10" onClick={() => { setQ(''); void entrance.add(t.id); }}>
                    <b className="text-white/90">{t.title || t.fileName}</b> <span className="text-white/50">{t.artist}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {s.error && <div role="alert" className="text-red-300">{s.error}</div>}
          {ready && (
            <>
              <label className="block">
                <span className="flex justify-between"><span>Start point</span><b className="text-white/90">{mmss(s.start)}</b></span>
                <input type="range" className="ab-range" min={0} max={Math.max(1, s.duration - 1)} step={0.1} value={s.start} onChange={(e) => entrance.setStart(Number(e.target.value))} aria-label="Start point" />
              </label>
              <div className="flex gap-1.5">
                <Btn className="!h-8 flex-1 !text-[12px]" disabled={!s.playing} onClick={() => entrance.startHere()} title={s.playing ? 'Make this moment the start point' : 'Play the entrance song first, then press this at the moment you want it to start from'}>SET START HERE</Btn>
                <Btn className="!h-8 flex-1 !text-[12px]" onClick={() => entrance.setStart(0)}>START FROM 0:00</Btn>
              </div>
              {!s.playing && <div className="text-[11.5px] text-white/50">Drag the slider, or press ▶ ENTRANCE and then SET START HERE at the moment you want.</div>}
              <label className="block">
                <span className="flex justify-between"><span>Switch time</span><b className="text-white/90">{s.fade.toFixed(1)} s</b></span>
                <input type="range" className="ab-range" min={0.3} max={6} step={0.1} value={s.fade} onChange={(e) => entrance.setFade(Number(e.target.value))} aria-label="Switch time" />
              </label>
              <div className="text-[11.5px] text-white/50">Every play starts at the start point. The decks keep playing silently while it plays, and fade back in when you pause it.</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
