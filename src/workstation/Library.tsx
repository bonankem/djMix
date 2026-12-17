import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { previewTrack, useStore } from '../store/useStore';
import { useLibrary } from '../store/useLibrary';
import { useOutput } from '../audio/output';
import { referenceId } from '../store/useView';
import { scoreLibraryAsync, type Compat, type LibraryScores } from '../audio/compat';
import { genreOf, type TrackRecord } from '../types';
import { fmtTime } from '../lib/format';
import { folderParts, groupBy } from '../lib/library';
import { COLLATE, matchesQuery } from '../lib/trackFilter';
import { createPlaylist, addToPlaylist, deletePlaylist, pruneFromPlaylists } from '../lib/playlists';
import { pickAndScanFolder } from '../lib/importer';
import { pickFiles } from '../lib/picker';
import { pickSafeDeck, type DeckId } from '../audio/dj/safe';
import { useDJ, type LoadTarget } from '../audio/dj/store';
import { DECK_COLOR } from '../audio/dj/engine';
import { loadOnDeck, requestLoad, useLoadPrompt } from '../audio/dj/actions';
import { autodj, useAutoDJ } from '../audio/dj/autodj';
import { usePlays } from '../audio/dj/plays';
import { BAND_STYLE } from '../components/AllMusic';
import { HeadphonesIcon } from '../components/Icons';
import { PlayScopeChip } from '../components/PlayScopeChip';

const ROW_H = 34;
type SortCol = 'title' | 'bpm' | 'key' | 'genre' | 'time' | 'match' | 'added';
const SEP = '\u0001';
const hasGrid = (t: TrackRecord) => !!t.analysis && t.analysis.bpm > 0 && t.analysis.beatConfidence >= 0.3;
const camNum = (k: string | null | undefined) => (k ? parseInt(k, 10) * 2 + (k.endsWith('B') ? 1 : 0) : -1);

interface RowProps {
  t: TrackRecord; c?: Compat; selected: boolean; cols: string; wide: boolean; onDeck: string; live: { A: boolean; B: boolean }; previewing: boolean; hasRef: boolean;
  onClick: (e: React.MouseEvent, id: string) => void; onOpen: (id: string) => void;
}

const Row = memo(function Row({ t, c, selected, cols, wide, onDeck, live, previewing, hasRef, onClick, onOpen }: RowProps) {
  const a = t.analysis;
  const err = t.status === 'error';
  const dur = a?.duration || t.duration;
  const bpm = a ? (hasGrid(t) ? String(Math.round(a.bpm * 10) / 10) : '—') : err ? '!' : t.status === 'analysing' ? 'analysing' : 'queued';
  const band = c ? BAND_STYLE[c.band] : null;
  const autoOn = useAutoDJ((s) => s.on);
  const plays = usePlays((s) => s.n[t.id] ?? 0);
  const isNext = useAutoDJ((s) => s.on && s.nextId === t.id);
  const deckBtn = (d: DeckId) => (
    <button
      type="button" disabled={err} onClick={(e) => { e.stopPropagation(); void requestLoad(t.id, d); }}
      title={live[d] ? `Deck ${d} is LIVE — you will be asked before it is replaced` : `Load onto Deck ${d} (safe: not playing to the audience)`}
      className="relative h-7 w-8 rounded border text-[12px] font-bold transition-colors hover:brightness-125 disabled:opacity-30"
      style={{ borderColor: DECK_COLOR[d], color: DECK_COLOR[d], background: onDeck.includes(d) ? `${DECK_COLOR[d]}33` : 'transparent' }}
    >{d}<span aria-hidden="true" className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-1 ring-black ${live[d] ? 'bg-red-500' : 'bg-emerald-400'}`} /></button>
  );
  return (
    <div
      role="row" aria-selected={selected} draggable onDragStart={(e) => { e.dataTransfer.setData('text/afterbeat-track', t.id); e.dataTransfer.effectAllowed = 'copy'; }}
      onClick={(e) => onClick(e, t.id)} onDoubleClick={() => onOpen(t.id)}
      style={{ height: ROW_H, gridTemplateColumns: cols }}
      className={`grid cursor-default items-center gap-2 border-b border-white/[0.04] px-2 text-[13px] ${selected ? 'bg-white/[0.1]' : 'hover:bg-white/[0.04]'} ${err ? 'opacity-60' : ''}`}
    >
      <span className="flex items-center gap-0.5 text-[11px] font-bold">
        {onDeck ? onDeck.split('').map((d) => <span key={d} className="rounded px-1 text-black" style={{ background: DECK_COLOR[d as DeckId] }}>{d}</span>) : <span className={`h-1.5 w-1.5 rounded-full ${err ? 'bg-red-400' : a ? 'bg-emerald-400/70' : 'bg-white/25'}`} title={err ? t.error : a ? 'Analysed' : 'Waiting for analysis'} />}
      </span>
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium">{t.title}</span>
        <span className="truncate text-[12px] text-white/55">{t.artist}</span>
        {plays > 0 && <span className="shrink-0 rounded bg-sky-400/20 px-1.5 text-[10.5px] font-bold tracking-wide text-sky-200" title={`Played ${plays} time${plays > 1 ? 's' : ''}`}>PLAYED{plays > 1 ? ` ×${plays}` : ''}</span>}
        {err && <span className="shrink-0 truncate text-[11.5px] text-red-300" title={t.error}>{t.error}</span>}
      </span>
      <span className={`text-right font-mono text-[12.5px] tabular-nums ${a ? (hasGrid(t) ? 'text-white/90' : 'text-white/40') : 'text-amber-200/70'}`} title={a && !hasGrid(t) ? 'No steady beat found' : undefined}>{bpm}</span>
      <span className="text-center font-mono text-[12.5px] text-white/80">{a?.camelot ?? '—'}</span>
      {wide && <span className="truncate text-[12px] text-white/60">{genreOf(t)}</span>}
      <span className="text-right font-mono text-[12px] tabular-nums text-white/70">{dur ? fmtTime(dur) : '—'}</span>
      <span className="flex justify-center">{hasRef && (band && c?.total != null ? <span className={`rounded-full px-1.5 font-mono text-[11.5px] font-bold ${band.bg}`} title={c.summary}>{c.total}%</span> : <span className="text-white/30">—</span>)}</span>
      <span className="flex items-center justify-end gap-1">
        <button type="button" disabled={err} onClick={(e) => { e.stopPropagation(); void previewTrack(t.id); }} title={previewing ? 'Stop preview' : 'Preview privately in your headphones'} aria-label={previewing ? 'Stop preview' : 'Preview in headphones'}
          className={`grid h-7 w-8 place-items-center rounded border border-white/15 transition-colors hover:bg-white/10 disabled:opacity-30 ${previewing ? '!bg-amber-300 !text-black' : 'text-white/75'}`}><HeadphonesIcon size={15} /></button>
        {autoOn && (
          <button type="button" disabled={err} onClick={(e) => { e.stopPropagation(); autodj.setNext(t.id, true); }} title={isNext ? 'Auto-DJ will play this next (locked)' : 'Auto-DJ: play this one next (locks the choice)'} aria-label="Play next with Auto-DJ"
            className={`h-7 rounded border px-1.5 text-[11px] font-bold transition-colors disabled:opacity-30 ${isNext ? 'border-lime bg-lime text-ink-950' : 'border-white/20 text-white/80 hover:bg-white/10'}`}>NEXT</button>
        )}
        {deckBtn('A')}{deckBtn('B')}
      </span>
    </div>
  );
});

function SideItem({ active, onClick, label, count, depth = 0, title }: { active: boolean; onClick: () => void; label: string; count?: number; depth?: number; title?: string }) {
  return (
    <button type="button" onClick={onClick} title={title ?? label} aria-current={active} style={{ paddingLeft: 10 + depth * 12 }}
      className={`flex h-8 w-full items-center justify-between gap-2 pr-2 text-left text-[12.5px] transition-colors ${active ? 'bg-white/[0.12] font-semibold text-white' : 'text-white/70 hover:bg-white/[0.06]'}`}>
      <span className="truncate">{label}</span>{count !== undefined && <span className="shrink-0 font-mono text-[11px] text-white/45">{count}</span>}
    </button>
  );
}
const SideHead = ({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) => (
  <div className="sticky top-0 z-10 flex items-center justify-between bg-[#0e1217] px-2.5 pb-1 pt-2.5 text-[10.5px] font-bold tracking-[0.14em] text-white/45">{children}{action}</div>
);

/** The music library: always at the bottom, never covers the decks, keeps working while music plays. */
export function Library() {
  const tracks = useStore((s) => s.tracks);
  const history = useStore((s) => s.history);
  const analysis = useStore((s) => s.analysis);
  const importing = useStore((s) => s.importing);
  const job = useLibrary((s) => s.job);
  const removeTracks = useStore((s) => s.removeTracks);
  const notify = useStore((s) => s.notify);
  const playlists = useLibrary((s) => s.playlists);
  const previewId = useOutput((s) => s.previewId);
  const ui = useDJ((s) => s.ui);
  const setUi = useDJ((s) => s.setUi);
  const A = useDJ((s) => s.A), B = useDJ((s) => s.B), lastLoaded = useDJ((s) => s.lastLoaded);
  const pending = useLoadPrompt((s) => s.pending);
  const setPending = useLoadPrompt((s) => s.set);

  const [q, setQ] = useState('');
  const [bpmMin, setBpmMin] = useState(''), [bpmMax, setBpmMax] = useState('');
  const [key, setKey] = useState(''), [genre, setGenre] = useState('');
  const [sort, setSort] = useState<{ col: SortCol; asc: boolean }>({ col: 'title', asc: true });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [newPl, setNewPl] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [scroll, setScroll] = useState(0);
  const [size, setSize] = useState({ w: 900, h: 200 });
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const all = useMemo(() => Object.values(tracks), [tracks]);
  const defAll = useDeferredValue(all);
  const dq = useDeferredValue(q);

  // reference = what the audience hears now; the MATCH column scores every song against it
  const refId = useDJ((s) => referenceId('decks', { ready: true, x: s.mixer.x, A: { id: s.A.trackId, playing: s.A.playing, loaded: s.A.phase === 'ready', name: '' }, B: { id: s.B.trackId, playing: s.B.playing, loaded: s.B.phase === 'ready', name: '' } }, null));
  const ref = refId ? tracks[refId] : undefined;
  // scored in the background in short slices: pressing play must not freeze the screen while the whole library is compared with the new song
  const [lib, setLib] = useState<LibraryScores | null>(null);
  useEffect(() => {
    if (!ref) { setLib(null); return; }
    let stale = false;
    const h = setTimeout(() => { void scoreLibraryAsync(ref, defAll, () => stale).then((r) => { if (r && !stale) setLib(r); }); }, 120);
    return () => { stale = true; clearTimeout(h); };
  }, [ref, defAll]);

  const src = ui.libSource;
  const folders = useMemo(() => {
    const m = new Map<string, { path: string[]; n: number }>();
    for (const t of defAll) {
      const p = folderParts(t);
      for (let i = 1; i <= p.length; i++) { const k = p.slice(0, i).join(SEP); const e = m.get(k); if (e) e.n++; else m.set(k, { path: p.slice(0, i), n: 1 }); }
    }
    return [...m.entries()].sort((a, b) => COLLATE(a[1].path.join('/'), b[1].path.join('/'))).slice(0, 600);
  }, [defAll]);
  const genres = useMemo(() => groupBy(defAll, 'genres'), [defAll]);
  const keys = useMemo(() => [...new Set(defAll.map((t) => t.analysis?.camelot).filter(Boolean) as string[])].sort((a, b) => camNum(a) - camNum(b)), [defAll]);
  const unanalysed = useMemo(() => defAll.filter((t) => !t.analysis && t.status !== 'error').length, [defAll]);

  const rows = useMemo(() => {
    const week = Date.now() - 14 * 86400000;
    const pl = src.startsWith('pl:') ? new Set(playlists.find((p) => p.id === src.slice(3))?.trackIds ?? []) : null;
    const fp = src.startsWith('folder:') ? src.slice(7).split(SEP) : null;
    const gn = src.startsWith('genre:') ? src.slice(6) : null;
    const lo = bpmMin ? Number(bpmMin) : null, hi = bpmMax ? Number(bpmMax) : null;
    const out = defAll.filter((t) => {
      if (src === 'added' && t.addedAt < week) return false;
      if (src === 'played' && !t.lastPlayed) return false;
      if (src === 'unanalysed' && (t.analysis || t.status === 'error')) return false;
      if (pl && !pl.has(t.id)) return false;
      if (fp) { const p = folderParts(t); if (p.length < fp.length || !fp.every((x, i) => p[i] === x)) return false; }
      if (gn !== null && (genreOf(t) || 'No genre') !== gn) return false;
      if (!matchesQuery(t, dq)) return false;
      const a = t.analysis;
      if (lo !== null && !(a && a.bpm >= lo)) return false;
      if (hi !== null && !(a && a.bpm > 0 && a.bpm <= hi)) return false;
      if (key && a?.camelot !== key) return false;
      if (genre && genreOf(t) !== genre) return false;
      return true;
    });
    const dir = sort.asc ? 1 : -1;
    const num = (t: TrackRecord): number => {
      switch (sort.col) {
        case 'bpm': return t.analysis?.bpm ?? -1;
        case 'key': return camNum(t.analysis?.camelot);
        case 'time': return t.analysis?.duration || t.duration;
        case 'match': return lib?.scores.get(t.id)?.total ?? -1;
        case 'added': return t.addedAt;
        default: return 0;
      }
    };
    if (src === 'played') return out.sort((x, y) => (y.lastPlayed ?? 0) - (x.lastPlayed ?? 0));
    out.sort((x, y) => {
      if (sort.col === 'title') return dir * COLLATE(x.title, y.title) || COLLATE(x.artist, y.artist);
      if (sort.col === 'genre') return dir * COLLATE(genreOf(x), genreOf(y)) || COLLATE(x.title, y.title);
      return dir * (num(x) - num(y)) || COLLATE(x.title, y.title);
    });
    return out;
  }, [defAll, src, dq, bpmMin, bpmMax, key, genre, sort, lib, playlists, history]);

  const wide = size.w >= 820;
  const cols = wide ? '30px minmax(0,1fr) 66px 46px minmax(0,0.45fr) 54px 56px 168px' : '30px minmax(0,1fr) 62px 44px 54px 56px 168px';
  const total = rows.length;
  const first = Math.max(0, Math.floor(scroll / ROW_H) - 4);
  const lastRow = Math.min(total, Math.ceil((scroll + size.h) / ROW_H) + 4);

  const level = (d: typeof A) => ({ loaded: d.phase === 'ready', playing: d.playing, audible: d.audible });
  const safe = pickSafeDeck(level(A), level(B), lastLoaded);
  const onDeckOf = (id: string) => (A.trackId === id ? 'A' : '') + (B.trackId === id ? 'B' : '');

  const open = (id: string) => void requestLoad(id, ui.loadTarget);
  const onClick = (e: React.MouseEvent, id: string) => {
    setConfirmRemove(false);
    if (e.shiftKey && last.current) {
      const i0 = rows.findIndex((t) => t.id === last.current), i1 = rows.findIndex((t) => t.id === id);
      if (i0 >= 0 && i1 >= 0) { setSel(new Set(rows.slice(Math.min(i0, i1), Math.max(i0, i1) + 1).map((t) => t.id))); setActive(id); return; }
    }
    if (e.ctrlKey || e.metaKey) setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    else setSel(new Set([id]));
    last.current = id; setActive(id);
  };
  const move = (dir: 1 | -1) => {
    if (!rows.length) return;
    const i = active ? rows.findIndex((t) => t.id === active) : -1;
    const n = rows[Math.min(rows.length - 1, Math.max(0, i + dir))];
    setSel(new Set([n.id])); setActive(n.id); last.current = n.id;
    const el = box.current, top = rows.indexOf(n) * ROW_H;
    if (el) { if (top < el.scrollTop) el.scrollTop = top; else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight; }
  };
  const setSrc = (s: string) => { setUi({ libSource: s }); setSel(new Set()); setScroll(0); box.current?.scrollTo({ top: 0 }); };
  const sortBy = (col: SortCol) => setSort((s) => (s.col === col ? { col, asc: !s.asc } : { col, asc: col === 'title' || col === 'genre' }));

  const selectedIds = [...sel];
  const filtered = !!(q || bpmMin || bpmMax || key || genre);
  const bestId = lib?.best.overall;
  const best = bestId ? tracks[bestId] : undefined;
  const bestC = bestId ? lib?.scores.get(bestId) : undefined;
  const target: LoadTarget = ui.loadTarget;
  const head = (col: SortCol, label: string, cls = '') => (
    <button type="button" onClick={() => sortBy(col)} className={`flex items-center gap-1 text-left hover:text-white ${sort.col === col ? 'text-white' : ''} ${cls}`} aria-sort={sort.col === col ? (sort.asc ? 'ascending' : 'descending') : 'none'}>
      {label}{sort.col === col && <span aria-hidden="true">{sort.asc ? '▲' : '▼'}</span>}
    </button>
  );
  const field = 'h-8 rounded-md bg-black/40 px-2 text-[12.5px] text-white ring-1 ring-white/10 placeholder:text-white/45 focus:outline-none focus:ring-white/40';
  const seg = (t: LoadTarget, label: string, dot?: DeckId) => (
    <button key={t} type="button" aria-pressed={target === t} onClick={() => setUi({ loadTarget: t })}
      className={`flex h-8 items-center gap-1.5 px-2.5 text-[12px] font-bold transition-colors first:rounded-l-md last:rounded-r-md ${target === t ? 'bg-white text-ink-950' : 'bg-[#1a1f26] text-white/80 hover:bg-[#252c35]'}`}
      title={t === 'auto' ? 'Load into whichever deck is not live' : `Always load into Deck ${t}`}>
      {dot && <span className={`h-2 w-2 rounded-full ${(dot === 'A' ? A : B).live ? 'bg-red-500' : 'bg-emerald-400'}`} aria-hidden="true" />}{label}
    </button>
  );

  return (
    <section aria-label="Music library" className="flex min-h-0 flex-1 border-t border-white/10 bg-[#0b0e12]">
      {/* sources */}
      <nav aria-label="Library sources" className="hidden w-[196px] shrink-0 overflow-y-auto border-r border-white/[0.07] bg-[#0e1217] md:block">
        <SideHead>LIBRARY</SideHead>
        <SideItem active={src === 'all'} onClick={() => setSrc('all')} label="All music" count={defAll.length} />
        <SideItem active={src === 'added'} onClick={() => setSrc('added')} label="Recently added" />
        <SideItem active={src === 'played'} onClick={() => setSrc('played')} label="Recently played" />
        <SideItem active={src === 'unanalysed'} onClick={() => setSrc('unanalysed')} label="Not analysed yet" count={unanalysed} />
        <SideHead action={<button type="button" onClick={() => setNewPl('')} className="rounded px-1.5 text-[13px] text-white/70 hover:bg-white/10" title="New playlist" aria-label="New playlist">+</button>}>PLAYLISTS</SideHead>
        {newPl !== null && (
          <form className="px-2 pb-1" onSubmit={(e) => { e.preventDefault(); const id = createPlaylist(newPl, selectedIds); if (id) setSrc('pl:' + id); setNewPl(null); }}>
            <input autoFocus value={newPl} onChange={(e) => setNewPl(e.target.value)} onBlur={() => !newPl && setNewPl(null)} placeholder={selectedIds.length ? `Name (adds ${selectedIds.length} selected)` : 'Playlist name'} aria-label="Playlist name" className={`${field} w-full`} />
          </form>
        )}
        {playlists.length === 0 && newPl === null && <div className="px-3 py-1 text-[11.5px] text-white/40">None yet. Select songs, then press +.</div>}
        {playlists.map((p) => <SideItem key={p.id} active={src === 'pl:' + p.id} onClick={() => setSrc('pl:' + p.id)} label={p.name} count={p.trackIds.filter((id) => tracks[id]).length} />)}
        <SideHead>FOLDERS</SideHead>
        {folders.length === 0 && <div className="px-3 py-1 text-[11.5px] text-white/40">Import a folder to see it here.</div>}
        {folders.map(([k, f]) => <SideItem key={k} active={src === 'folder:' + k} onClick={() => setSrc('folder:' + k)} label={f.path[f.path.length - 1]} title={f.path.join(' › ')} count={f.n} depth={f.path.length - 1} />)}
        <SideHead>GENRES</SideHead>
        {genres.length === 0 && <div className="px-3 py-1 text-[11.5px] text-white/40">No genres yet.</div>}
        {genres.slice(0, 200).map((g) => <SideItem key={g.key} active={src === 'genre:' + g.key} onClick={() => setSrc('genre:' + g.key)} label={g.label} count={g.count} />)}
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* toolbar */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-white/[0.07] px-2.5 py-1.5">
          <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setScroll(0); box.current?.scrollTo({ top: 0 }); }} placeholder="Search title, artist, genre, key (8A) or BPM (124)…" aria-label="Search the library" className={`${field} w-[min(300px,100%)] flex-1 sm:flex-none sm:w-[300px]`} />
          <div className="flex items-center gap-1" role="group" aria-label="BPM range">
            <input inputMode="numeric" placeholder="BPM" value={bpmMin} onChange={(e) => setBpmMin(e.target.value.replace(/\D/g, ''))} className={`${field} w-[56px]`} aria-label="Minimum BPM" />
            <span className="text-white/40">–</span>
            <input inputMode="numeric" placeholder="BPM" value={bpmMax} onChange={(e) => setBpmMax(e.target.value.replace(/\D/g, ''))} className={`${field} w-[56px]`} aria-label="Maximum BPM" />
          </div>
          <select value={key} onChange={(e) => setKey(e.target.value)} className={`${field} w-[78px]`} aria-label="Key"><option value="">Key</option>{keys.map((k) => <option key={k}>{k}</option>)}</select>
          <select value={genre} onChange={(e) => setGenre(e.target.value)} className={`${field} hidden w-[116px] lg:block`} aria-label="Genre"><option value="">Genre</option>{genres.filter((g) => g.key !== 'No genre').map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}</select>
          {filtered && <button type="button" className="text-[12px] text-sky-300 hover:underline" onClick={() => { setQ(''); setBpmMin(''); setBpmMax(''); setKey(''); setGenre(''); }}>clear</button>}
          <span className="mx-1 hidden h-5 w-px bg-white/10 xl:block" />
          <div className="flex items-center gap-2" role="group" aria-label="Which deck a double-click loads into">
            <span className="text-[11px] font-bold tracking-wider text-white/50">LOAD TO</span>
            <div className="flex">{seg('auto', safe ? `AUTO → ${safe}` : 'AUTO')}{seg('A', 'A', 'A')}{seg('B', 'B', 'B')}</div>
          </div>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            {best && bestC && !pending && (
              <button type="button" onClick={() => void requestLoad(best.id, 'auto')} className="hidden max-w-[280px] items-center gap-1.5 truncate rounded-md border border-white/15 px-2 py-1 text-[12px] hover:bg-white/10 2xl:flex" title="Best match for what is playing now. Click to load it into the safe deck.">
                <span className="text-amber-300">★</span><span className="truncate">{best.title}</span><span className={`rounded-full px-1.5 font-mono text-[11px] font-bold ${BAND_STYLE[bestC.band].bg}`}>{bestC.total}%</span>
              </button>
            )}
            <PlayScopeChip />
            {src.startsWith('folder:') && <button type="button" className="ws-btn !h-8 !text-[12px] !border-lime/60 !text-lime" title="Auto-DJ plays only the songs in this folder (and its sub-folders)" onClick={() => void autodj.playFolder(src.slice(7).split(SEP))}>▶ Play this folder</button>}
            <button type="button" className="ws-btn !h-8 !text-[12px]" onClick={async () => { await useStore.getState().importFiles(await pickFiles()); }}>+ Songs</button>
            <button type="button" className="ws-btn !h-8 !text-[12px]" onClick={() => void pickAndScanFolder()}>+ Folder</button>
          </span>
        </div>

        {pending && (
          <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-red-500/40 bg-red-950/40 px-3 py-1.5 text-[12.5px] text-red-100">
            <span className="font-semibold">{pending.deck ? `Deck ${pending.deck} is live.` : 'Both decks are live.'}</span>
            <span className="truncate">Loading “{tracks[pending.trackId]?.title}” would cut the music the audience is hearing.</span>
            <span className="ml-auto flex gap-1.5">
              {(pending.deck ? [pending.deck] : (['A', 'B'] as const)).map((d) => <button key={d} type="button" className="ws-btn !h-7 !border-red-400/50 !text-[12px]" onClick={() => void loadOnDeck(d, pending.trackId)}>Replace Deck {d}</button>)}
              <button type="button" className="ws-btn !h-7 !text-[12px]" onClick={() => setPending(null)}>Cancel</button>
            </span>
          </div>
        )}

        {sel.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] bg-white/[0.04] px-3 py-1 text-[12.5px]">
            <b>{sel.size} selected</b>
            <select aria-label="Add selected songs to a playlist" value="" className={`${field} !h-7 w-[150px]`} onChange={(e) => { const v = e.target.value; if (!v) return; if (v === '__new') { setNewPl(''); return; } addToPlaylist(v, selectedIds); notify(`Added ${selectedIds.length} to the playlist.`); setSel(new Set()); }}>
              <option value="">Add to playlist…</option>{playlists.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}<option value="__new">New playlist…</option>
            </select>
            {src.startsWith('pl:') && <button type="button" className="ws-btn !h-7 !text-[12px]" onClick={() => { const pid = src.slice(3); import('../lib/playlists').then((m) => m.removeFromPlaylist(pid, selectedIds)); setSel(new Set()); }}>Remove from playlist</button>}
            {confirmRemove
              ? <span className="flex items-center gap-1.5"><span className="text-red-200">Remove from DUMMY BEAT? Your files are not touched.</span><button type="button" className="ws-btn !h-7 !border-red-400/50 !text-[12px]" onClick={() => { removeTracks(selectedIds); pruneFromPlaylists(selectedIds); setSel(new Set()); setConfirmRemove(false); }}>Remove {sel.size}</button><button type="button" className="ws-btn !h-7 !text-[12px]" onClick={() => setConfirmRemove(false)}>Keep</button></span>
              : <button type="button" className="ws-btn !h-7 !text-[12px]" onClick={() => setConfirmRemove(true)}>Remove from library</button>}
            {src.startsWith('pl:') && <button type="button" className="ml-auto text-[12px] text-white/50 hover:text-white" onClick={() => { deletePlaylist(src.slice(3)); setSrc('all'); }}>Delete this playlist</button>}
            <button type="button" className={`${src.startsWith('pl:') ? '' : 'ml-auto '}text-[12px] text-white/60 hover:text-white`} onClick={() => setSel(new Set())}>Clear selection</button>
          </div>
        )}

        {/* column heads */}
        <div role="row" className="grid items-center gap-2 border-b border-white/[0.07] bg-[#0e1217] px-2 text-[10.5px] font-bold tracking-wider text-white/50" style={{ height: 26, gridTemplateColumns: cols }}>
          <span />{head('title', 'TITLE · ARTIST')}{head('bpm', 'BPM', 'justify-end')}{head('key', 'KEY', 'justify-center')}{wide && head('genre', 'GENRE')}{head('time', 'TIME', 'justify-end')}
          <span className="flex justify-center">{ref ? head('match', 'MATCH') : <span title="Load or play a track to score every song against it">MATCH</span>}</span><span />
        </div>

        {/* rows (virtualised: only what is on screen exists, so a 20,000-song library scrolls smoothly) */}
        <div
          ref={box} role="grid" aria-label="Songs" aria-rowcount={total} tabIndex={0} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
            else if (e.key === 'Enter' && active) { e.preventDefault(); open(active); }
          }}
          className="relative min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-white/30"
        >
          {all.length === 0 ? (
            <div className="grid h-full place-items-center p-6 text-center">
              <div>
                <p className="text-[15px] font-semibold">Your library is empty</p>
                <p className="mx-auto mt-1 max-w-sm text-[13px] text-white/60">Add songs or pick your music folder once. They show up here, get analysed in the background, and load onto the decks with a double-click.</p>
                <div className="mt-3 flex justify-center gap-2"><button type="button" className="ws-btn" onClick={async () => { await useStore.getState().importFiles(await pickFiles()); }}>+ Songs</button><button type="button" className="ws-btn !bg-white !text-black" onClick={() => void pickAndScanFolder()}>+ Music folder</button></div>
                <p className="mt-2 text-[12px] text-white/40">…or drop files or a folder anywhere on this page.</p>
              </div>
            </div>
          ) : total === 0 ? <p className="py-10 text-center text-[13px] text-white/55">{src === 'unanalysed' ? 'Everything has been analysed.' : 'Nothing matches.'}</p>
            : (
              <div style={{ height: total * ROW_H, position: 'relative' }}>
                <div style={{ position: 'absolute', top: first * ROW_H, left: 0, right: 0 }}>
                  {rows.slice(first, lastRow).map((t) => (
                    <Row key={t.id} t={t} c={lib?.scores.get(t.id)} selected={sel.has(t.id)} cols={cols} wide={wide} onDeck={onDeckOf(t.id)} live={{ A: A.live, B: B.live }} previewing={previewId === t.id} hasRef={!!ref} onClick={onClick} onOpen={open} />
                  ))}
                </div>
              </div>
            )}
        </div>

        {/* status */}
        <div className="flex h-7 shrink-0 items-center gap-3 border-t border-white/[0.07] bg-[#0e1217] px-3 text-[11.5px] text-white/55">
          <span>{total.toLocaleString()} of {all.length.toLocaleString()} songs</span>
          {ref && <span className="hidden truncate sm:inline">MATCH is measured against <b className="text-white/75">{ref.title}</b></span>}
          <span className="ml-auto flex items-center gap-3">
            {job.phase === 'importing' && <span>Importing… {job.metaTotal ? `${job.metaDone}/${job.metaTotal}` : ''}</span>}
            {importing > 0 && <span>Reading tags… {importing}</span>}
            {analysis.total > 0 && (
              <span className="flex items-center gap-2" role="status">Analysing {analysis.done.toLocaleString()} of {analysis.total.toLocaleString()}
                <span className="h-1.5 w-24 overflow-hidden rounded-full bg-white/10"><span className="block h-full bg-emerald-400/80" style={{ width: `${Math.min(100, (analysis.done / Math.max(1, analysis.total)) * 100)}%` }} /></span>
              </span>
            )}
            <span className="hidden lg:inline">Double-click or Enter loads · drag a row onto a deck · Ctrl/Shift-click selects several</span>
          </span>
        </div>
      </div>
    </section>
  );
}
