import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { previewTrack, useStore } from '../store/useStore';
import { useOutput } from '../audio/output';
import { useView, referenceId } from '../store/useView';
import { CATEGORY_LABEL, scoreLibrary, type Category, type Compat } from '../audio/compat';
import { fmtTime } from '../lib/format';
import type { TrackRecord } from '../types';
import { Artwork } from './Artwork';
import { HeadphonesIcon } from './Icons';
import { loadOnDeck } from './DeckView';

export const BAND_STYLE: Record<Compat['band'], { bg: string; label: string }> = {
  excellent: { bg: 'bg-[#22c55e] text-black', label: 'Excellent' },
  strong: { bg: 'bg-[#86efac] text-black', label: 'Strong' },
  possible: { bg: 'bg-[#fb923c] text-black', label: 'Possible' },
  poor: { bg: 'bg-[#ef4444] text-white', label: 'Poor' },
  unknown: { bg: 'bg-white/10 text-white/50', label: 'Not scored' },
};
const ROW_H = 64;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const COLLATE = (a: string, b: string) => collator.compare(a, b);

type Sort = 'compat' | 'bpm' | 'energy' | 'az' | 'added' | 'duration';
type Recent = '' | 'added' | 'played' | 'unanalysed';
interface Filters { q: string; match: '' | 'good' | 'excellent'; bpmMin: string; bpmMax: string; key: string; energy: '' | 'low' | 'mid' | 'high'; genre: string; recent: Recent }
const NO_FILTER: Filters = { q: '', match: '', bpmMin: '', bpmMax: '', key: '', energy: '', genre: '', recent: '' };

function haystack(t: TrackRecord): string {
  const a = t.analysis;
  return [t.title, t.artist, t.album, t.genre, t.fileName, a?.camelot, a?.keyName, a && a.bpm > 0 ? String(Math.round(a.bpm)) : ''].filter(Boolean).join(' ').toLowerCase();
}

function matchesQuery(t: TrackRecord, q: string): boolean {
  if (!q.trim()) return true;
  const h = haystack(t);
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((tok) => {
    if (h.includes(tok)) return true;
    const n = Number(tok);
    return !Number.isNaN(n) && !!t.analysis && t.analysis.bpm > 0 && Math.abs(t.analysis.bpm - n) <= 0.5;
  });
}

function Pill({ c, onClick }: { c: Compat | undefined; onClick: () => void }) {
  const band = c?.band ?? 'unknown';
  const st = BAND_STYLE[band];
  return (
    <button onClick={(e) => { e.stopPropagation(); onClick(); }} title={c?.summary ?? 'Play or load a track to compare'} aria-label={c?.total != null ? `${c.total}% match — ${st.label}. Show why.` : 'No score'}
      className={`h-8 min-w-[52px] shrink-0 rounded-full px-2.5 font-mono text-[13px] font-bold tabular-nums transition active:scale-95 ${st.bg}`}>
      {c?.total != null ? `${c.total}%` : '—'}
    </button>
  );
}

const Row = memo(function Row({ t, c, selected, onSel, onDetail, view, hasRef }: {
  t: TrackRecord; c?: Compat; selected: boolean; onSel: (id: string) => void; onDetail: (id: string) => void; view: 'decks' | 'auto'; hasRef: boolean;
}) {
  const previewing = useOutput((s) => s.previewId === t.id);
  const playNow = useStore((s) => s.playNow);
  const lockNext = useStore((s) => s.lockNext);
  const a = t.analysis;
  const err = t.status === 'error';
  const btn = 'h-8 rounded-full px-2.5 text-[12px] font-medium ring-1 ring-white/15 text-white/80 transition hover:bg-white/10 active:scale-95 disabled:opacity-30';
  return (
    <div style={{ height: ROW_H }} className={`flex items-center gap-2.5 rounded-xl px-2 ${selected ? 'bg-lime/[0.07]' : 'hover:bg-white/[0.04]'}`}>
      <input type="checkbox" checked={selected} onChange={() => onSel(t.id)} aria-label={`Select ${t.title}`} className="h-4 w-4 shrink-0 accent-[#b6ff3b]" />
      <Artwork track={t} className="h-11 w-11 shrink-0" rounded="rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-medium">{t.title}</div>
        <div className="truncate text-[11.5px] text-white/60">
          {t.artist || 'Unknown artist'}
          {err ? <span className="text-red-300"> · {t.error ?? 'error'}</span>
            : t.status !== 'ready' && !a ? <span> · {t.status === 'analysing' ? 'analysing…' : 'queued for analysis'}</span>
            : a ? <span className="font-mono text-white/60"> · {a.bpm > 0 && a.beatConfidence >= 0.3 ? `${Math.round(a.bpm)} BPM` : 'no beat'}{a.camelot ? ` · ${a.camelot}` : ''} · E{Math.round(a.energy * 100)} · {fmtTime(a.duration)}</span> : null}
        </div>
      </div>
      {hasRef && <Pill c={c} onClick={() => onDetail(t.id)} />}
      <div className="flex shrink-0 gap-1">
        <button className={`${btn} ${previewing ? '!bg-lime !text-ink-950 ring-transparent' : ''}`} disabled={err} onClick={() => void previewTrack(t.id)} aria-label={previewing ? 'Stop preview' : 'Private preview'} title={previewing ? 'Stop preview' : 'Preview privately in your headphones'}><HeadphonesIcon size={15} /></button>
        {view === 'decks' ? (
          <>
            <button className={`${btn} text-[#19d3ff]`} disabled={err} onClick={() => void loadOnDeck('A', t.id)} title="Load onto Deck A">A</button>
            <button className={`${btn} text-[#ff4d9d]`} disabled={err} onClick={() => void loadOnDeck('B', t.id)} title="Load onto Deck B">B</button>
          </>
        ) : (
          <>
            <button className={btn} disabled={err} onClick={() => lockNext(t.id)} title="Lock this as the next track">Next</button>
            <button className={btn} disabled={err} onClick={() => playNow(t.id)} title="Mix to this track now">Now</button>
          </>
        )}
      </div>
    </div>
  );
});

function Breakdown({ t, c, onClose, best }: { t: TrackRecord; c: Compat; onClose: () => void; best: Category[] }) {
  const st = BAND_STYLE[c.band];
  return (
    <div className="mb-3 rounded-2xl bg-white/[0.04] p-4 ring-1 ring-white/10">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">{t.title}</div>
          <div className="mt-1 flex items-center gap-2"><span className={`rounded-full px-3 py-1 font-mono text-lg font-bold ${st.bg}`}>{c.total ?? '—'}%</span><span className="text-sm text-white/70">{st.label} match</span></div>
        </div>
        <button onClick={onClose} className="rounded-full px-3 py-1 text-xs text-white/60 ring-1 ring-white/15 hover:bg-white/10">Close</button>
      </div>
      <p className="mt-2 text-[13px] leading-snug text-white/80">{c.summary}</p>
      {best.length > 0 && <p className="mt-1.5 text-[12px] text-lime">★ {best.map((b) => CATEGORY_LABEL[b]).join(' · ')}</p>}
      <ul className="mt-3 space-y-2">
        {c.parts.map((p) => (
          <li key={p.id}>
            <div className="flex items-center justify-between text-[12.5px]"><span className="text-white/75">{p.label}</span><span className="font-mono tabular-nums text-white/90">{p.score === null ? 'n/a' : `${p.score}%`}</span></div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full" style={{ width: `${p.score ?? 0}%`, background: p.score === null ? 'transparent' : p.score >= 85 ? '#22c55e' : p.score >= 70 ? '#86efac' : p.score >= 50 ? '#fb923c' : '#ef4444' }} /></div>
            <div className="mt-0.5 text-[11px] text-white/60">{p.note} · weight {Math.round(p.weight * 100)}%</div>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[11px] leading-snug text-white/60">Computed from the analysed audio of both tracks (genre from file tags; vocal risk is a mid-range proxy). Ranking also favours tracks with a real transition window{c.windowSec !== null ? ` (${c.windowSec.toFixed(0)} s here)` : ''}.</p>
    </div>
  );
}

export function AllMusic() {
  const tracks = useStore((s) => s.tracks);
  const history = useStore((s) => s.history);
  const currentId = useStore((s) => s.currentId);
  const lockNext = useStore((s) => s.lockNext);
  const view = useView((s) => s.view);
  const deckState = useView((s) => s.decks);
  const [f, setF] = useState<Filters>(NO_FILTER);
  const [sort, setSort] = useState<Sort>('compat');
  const [asc, setAsc] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<string | null>(null);
  const [scroll, setScroll] = useState(0);
  const [h, setH] = useState(500);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setH(el.clientHeight));
    ro.observe(el); setH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const all = useMemo(() => Object.values(tracks), [tracks]);
  const refId = referenceId(view, deckState, currentId);
  const ref = refId ? tracks[refId] : undefined;
  const lib = useMemo(() => (ref ? scoreLibrary(ref, all) : null), [ref, all]);
  const hasRef = !!ref;
  const keys = useMemo(() => [...new Set(all.map((t) => t.analysis?.camelot).filter(Boolean) as string[])].sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b)), [all]);
  const genres = useMemo(() => [...new Set(all.map((t) => t.genre.trim()).filter(Boolean))].sort(), [all]);

  const fq = useDeferredValue(f);
  const rows = useMemo(() => {
    const f = fq;
    const played = new Set(history.slice(-50));
    const week = Date.now() - 7 * 86400000;
    const lo = f.bpmMin ? Number(f.bpmMin) : null, hi = f.bpmMax ? Number(f.bpmMax) : null;
    let out = all.filter((t) => {
      if (ref && t.id === ref.id) return false;
      const a = t.analysis;
      if (!matchesQuery(t, f.q)) return false;
      const c = lib?.scores.get(t.id);
      if (f.match === 'good' && !((c?.total ?? -1) >= 70)) return false;
      if (f.match === 'excellent' && !((c?.total ?? -1) >= 85)) return false;
      if (lo !== null && !(a && a.bpm >= lo)) return false;
      if (hi !== null && !(a && a.bpm > 0 && a.bpm <= hi)) return false;
      if (f.key && a?.camelot !== f.key) return false;
      if (f.energy && !(a && (f.energy === 'low' ? a.energy < 0.4 : f.energy === 'mid' ? a.energy >= 0.4 && a.energy < 0.7 : a.energy >= 0.7))) return false;
      if (f.genre && t.genre.trim() !== f.genre) return false;
      if (f.recent === 'added' && t.addedAt < week) return false;
      if (f.recent === 'played' && !played.has(t.id)) return false;
      if (f.recent === 'unanalysed' && t.analysis) return false;
      return true;
    });
    const dir = asc ? 1 : -1;
    const num = (t: TrackRecord, k: Sort): number => {
      const a = t.analysis;
      switch (k) {
        case 'compat': return lib?.scores.get(t.id)?.total ?? -1;
        case 'bpm': return a?.bpm ?? -1;
        case 'energy': return a?.energy ?? -1;
        case 'duration': return a?.duration ?? t.duration;
        default: return t.addedAt;
      }
    };
    if (sort === 'az') out = out.sort((x, y) => dir * COLLATE(x.title, y.title));
    else out = out.sort((x, y) => dir * (num(x, sort) - num(y, sort)) || COLLATE(x.title, y.title));
    return out;
  }, [all, fq, sort, asc, lib, history, ref]);

  const total = rows.length;
  const first = Math.max(0, Math.floor(scroll / ROW_H) - 4);
  const last = Math.min(total, Math.ceil((scroll + h) / ROW_H) + 4);
  const toggleSel = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const upd = (p: Partial<Filters>) => { setF((x) => ({ ...x, ...p })); box.current?.scrollTo({ top: 0 }); };
  const sc = 'h-9 rounded-lg bg-black/40 px-2 text-[12.5px] ring-1 ring-white/10 focus:outline-none focus:ring-lime/60';
  const filtered = JSON.stringify(f) !== JSON.stringify(NO_FILTER);
  const detailTrack = detail ? tracks[detail] : undefined;
  const detailC = detail ? lib?.scores.get(detail) : undefined;
  const detailBest = useMemo(() => (lib && detail ? (Object.entries(lib.best).filter(([, id]) => id === detail).map(([k]) => k) as Category[]) : []), [lib, detail]);
  const analysing = all.filter((t) => !t.analysis && t.status !== 'error').length;

  return (
    <div className="flex h-[calc(100vh-112px)] flex-col gap-3">
      <div className="space-y-2">
        <input type="search" value={f.q} onChange={(e) => upd({ q: e.target.value })} placeholder="Search title, artist, album, genre, BPM (124) or key (8A)…" aria-label="Search the whole library"
          className="h-11 w-full rounded-xl bg-black/40 px-4 text-sm ring-1 ring-white/10 placeholder:text-white/60 focus:outline-none focus:ring-lime/60" />
        <div className="flex flex-wrap gap-1.5">
          {([['', 'All'], ['good', 'Best matches 70+'], ['excellent', 'Excellent 85+']] as const).map(([v, l]) => (
            <button key={l} disabled={v !== '' && !hasRef} onClick={() => upd({ match: v })} aria-pressed={f.match === v} className={`h-8 rounded-full px-3 text-[12px] font-medium ring-1 transition disabled:opacity-30 ${f.match === v ? 'bg-lime text-ink-950 ring-transparent' : 'text-white/70 ring-white/15 hover:bg-white/10'}`}>{l}</button>
          ))}
          {([['added', 'Recently added'], ['played', 'Recently played'], ['unanalysed', 'Not analysed']] as const).map(([v, l]) => (
            <button key={v} onClick={() => upd({ recent: f.recent === v ? '' : v })} aria-pressed={f.recent === v} className={`h-8 rounded-full px-3 text-[12px] font-medium ring-1 transition ${f.recent === v ? 'bg-lime text-ink-950 ring-transparent' : 'text-white/70 ring-white/15 hover:bg-white/10'}`}>{l}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input inputMode="numeric" placeholder="BPM min" value={f.bpmMin} onChange={(e) => upd({ bpmMin: e.target.value.replace(/\D/g, '') })} className={`${sc} w-[74px]`} aria-label="Minimum BPM" />
          <input inputMode="numeric" placeholder="BPM max" value={f.bpmMax} onChange={(e) => upd({ bpmMax: e.target.value.replace(/\D/g, '') })} className={`${sc} w-[74px]`} aria-label="Maximum BPM" />
          <select value={f.key} onChange={(e) => upd({ key: e.target.value })} className={sc} aria-label="Key"><option value="">Any key</option>{keys.map((k) => <option key={k}>{k}</option>)}</select>
          <select value={f.energy} onChange={(e) => upd({ energy: e.target.value as Filters['energy'] })} className={sc} aria-label="Energy"><option value="">Any energy</option><option value="low">Low</option><option value="mid">Medium</option><option value="high">High</option></select>
          <select value={f.genre} onChange={(e) => upd({ genre: e.target.value })} className={`${sc} max-w-[130px]`} aria-label="Genre"><option value="">Any genre</option>{genres.map((g) => <option key={g}>{g}</option>)}</select>
          <span className="ml-auto flex items-center gap-1.5">
            <select value={sort} onChange={(e) => { setSort(e.target.value as Sort); setAsc(e.target.value === 'az'); }} className={sc} aria-label="Sort by">
              <option value="compat">Sort: Compatibility</option><option value="bpm">BPM</option><option value="energy">Energy</option><option value="az">A–Z</option><option value="added">Recently imported</option><option value="duration">Duration</option>
            </select>
            <button onClick={() => setAsc((a) => !a)} className={`${sc} w-9`} aria-label={asc ? 'Ascending' : 'Descending'} title={asc ? 'Ascending' : 'Descending'}>{asc ? '↑' : '↓'}</button>
          </span>
        </div>
        <div className="flex items-center justify-between text-[11.5px] text-white/60">
          <span>{hasRef ? <>Compared with <b className="text-white/70">{ref!.title}</b>{refId === currentId && view === 'auto' ? ' (playing now)' : ''}</> : 'Play or load a track to see how well every song mixes with it.'}</span>
          <span>{total} of {all.length - (ref ? 1 : 0)}{analysing ? ` · ${analysing} analysing…` : ''}{filtered && <button className="ml-2 text-lime" onClick={() => setF(NO_FILTER)}>clear</button>}</span>
        </div>
      </div>

      <div ref={box} onScroll={(e) => setScroll(e.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto pr-1">
        {lib && Object.keys(lib.best).length > 0 && !detail && (
          <div className="mb-3 grid grid-cols-2 gap-2">
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((k) => {
              const id = lib.best[k], t = id ? tracks[id] : undefined, c = id ? lib.scores.get(id) : undefined;
              if (!t || !c) return null;
              return (
                <button key={k} onClick={() => setDetail(t.id)} className="flex items-center gap-2 rounded-xl bg-white/[0.04] p-2 text-left ring-1 ring-white/[0.07] transition hover:bg-white/[0.08]">
                  <span className={`shrink-0 rounded-full px-2 py-1 font-mono text-[12px] font-bold ${BAND_STYLE[c.band].bg}`}>{c.total}%</span>
                  <span className="min-w-0"><span className="block truncate text-[10.5px] uppercase tracking-wider text-lime">{CATEGORY_LABEL[k]}</span><span className="block truncate text-[12.5px]">{t.title}</span></span>
                </button>
              );
            })}
          </div>
        )}
        {detailTrack && detailC && detailC.total !== null && <Breakdown t={detailTrack} c={detailC} best={detailBest} onClose={() => setDetail(null)} />}
        {all.length === 0 ? <p className="py-10 text-center text-sm text-white/60">No music yet. Import songs or a folder to fill your library.</p>
          : total === 0 ? <p className="py-10 text-center text-sm text-white/60">Nothing matches these filters.</p>
          : (
            <div style={{ height: total * ROW_H, position: 'relative' }}>
              <div style={{ position: 'absolute', top: first * ROW_H, left: 0, right: 0 }}>
                {rows.slice(first, last).map((t) => <Row key={t.id} t={t} c={lib?.scores.get(t.id)} selected={sel.has(t.id)} onSel={toggleSel} onDetail={setDetail} view={view} hasRef={hasRef} />)}
              </div>
            </div>
          )}
      </div>

      {sel.size > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-2xl bg-ink-800 px-4 py-2.5 ring-1 ring-white/10">
          <span className="text-sm">{sel.size} selected</span>
          <span className="flex gap-2">
            <button className="h-9 rounded-full bg-lime px-4 text-[13px] font-semibold text-ink-950 active:scale-95" onClick={() => { const ids = rows.filter((t) => sel.has(t.id)).map((t) => t.id).reverse(); ids.forEach((id) => lockNext(id)); setSel(new Set()); }}>Play these next</button>
            <button className="h-9 rounded-full px-4 text-[13px] ring-1 ring-white/15 hover:bg-white/10" onClick={() => setSel(new Set())}>Clear</button>
          </span>
        </div>
      )}
    </div>
  );
}
