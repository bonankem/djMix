import { pickAndScanFolder } from '../lib/importer';
import { Fragment, useRef, useState } from 'react';
import { previewTrack, useStore } from '../store/useStore';
import { useOutput } from '../audio/output';
import { fmtTime } from '../lib/format';
import { pickFiles } from '../lib/picker';
import { Artwork } from './Artwork';
import { AlertIcon, DownIcon, FolderIcon, GripIcon, LockIcon, HeadphonesIcon, PlayIcon, PlusIcon, ShuffleIcon, SkipToIcon, SparkIcon, TrashIcon, UpIcon } from './Icons';

function Row({
  id, index, section, isNext, dropBefore, onDragStart, onDragOverRow, onDropRow, onDragEnd,
}: {
  id: string; index: number; section: 'played' | 'now' | 'next'; isNext: boolean; dropBefore: 'above' | 'below' | null;
  onDragStart: (id: string) => void; onDragOverRow: (index: number, below: boolean) => void; onDropRow: () => void; onDragEnd: () => void;
}) {
  const t = useStore((s) => s.tracks[id]);
  const locked = useStore((s) => s.locked.includes(id));
  const status = useStore((s) => s.snapshot.status);
  const moveTrack = useStore((s) => s.moveTrack);
  const queueLen = useStore((s) => s.queue.length);
  const removeTrack = useStore((s) => s.removeTrack);
  const toggleLock = useStore((s) => s.toggleLock);
  const lockNext = useStore((s) => s.lockNext);
  const playNow = useStore((s) => s.playNow);
  const previewing = useOutput((s) => s.previewId === id);
  const ref = useRef<HTMLLIElement>(null);
  if (!t) return null;
  const isNow = section === 'now';
  const err = t.status === 'error';
  const a = t.analysis;
  const dur = a?.duration ?? t.duration;

  return (
    <li
      ref={ref}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        const r = ref.current!.getBoundingClientRect();
        onDragOverRow(index, e.clientY > r.top + r.height / 2);
      }}
      onDrop={(e) => { e.preventDefault(); onDropRow(); }}
      onDoubleClick={() => !err && playNow(id)}
      className={`row-cv group relative flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition-colors sm:gap-3 sm:px-3 ${isNow ? 'bg-lime/[0.07] ring-1 ring-lime/20' : 'hover:bg-white/[0.04]'} ${section === 'played' ? 'opacity-55 hover:opacity-100' : ''}`}
    >
      {dropBefore && <div className={`pointer-events-none absolute inset-x-2 h-0.5 rounded bg-lime ${dropBefore === 'above' ? '-top-px' : '-bottom-px'}`} />}
      <span
        draggable
        onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); if (ref.current) e.dataTransfer.setDragImage(ref.current, 20, 20); onDragStart(id); }}
        onDragEnd={onDragEnd}
        className="hidden cursor-grab touch-none text-white/25 hover:text-white/70 active:cursor-grabbing md:block"
        title="Drag to reorder"
        aria-hidden="true"
      >
        <GripIcon size={16} />
      </span>

      <button
        disabled={err}
        onClick={() => playNow(id)}
        className="group/art relative shrink-0 overflow-hidden rounded-lg disabled:cursor-not-allowed"
        aria-label={`Play ${t.title}`}
      >
        <Artwork track={t} className="h-11 w-11" rounded="rounded-lg" />
        <span className={`absolute inset-0 grid place-items-center bg-black/55 text-white transition-opacity ${isNow ? 'opacity-100' : 'opacity-0 group-hover/art:opacity-100'}`}>
          {isNow && status === 'playing' ? <span className="ab-eq"><i /><i /><i /></span> : isNow ? <span className="ab-eq paused"><i /><i /><i /></span> : <PlayIcon size={16} />}
        </span>
      </button>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className={`truncate text-sm font-medium ${isNow ? 'text-lime' : err ? 'text-white/60' : ''}`}>{t.title}</span>
          {isNext && <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-white/70">Next</span>}
          {locked && <span className="shrink-0 text-lime/80" title="Locked in this slot — Auto DJ plans around it"><LockIcon size={13} /></span>}
        </div>
        <div className="truncate text-xs text-white/60">
          {err ? <span className="inline-flex items-center gap-1 text-red-300/80"><AlertIcon size={12} />{t.error ?? 'Cannot play'}</span>
            : t.status === 'analysing' ? <span className="inline-flex items-center gap-1.5 text-lime/80"><span className="ab-spin inline-block h-2.5 w-2.5 rounded-full border-2 border-lime/70 border-t-transparent" />Analysing — beats, key, energy…</span>
            : t.status === 'queued' && !a ? 'Waiting to be analysed'
            : <>{t.artist || 'Unknown artist'}{a && a.bpm > 0 && a.beatConfidence >= 0.3 ? <span className="hidden font-mono text-white/60 sm:inline"> · {Math.round(a.bpm)} BPM{a.camelot ? ` · ${a.camelot}` : ''}</span> : null}</>}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:opacity-100">
        <span className="flex [@media(pointer:fine)]:hidden">
          <IconBtn label="Move up" onClick={() => moveTrack(id, index - 1)} disabled={index === 0}><UpIcon size={16} /></IconBtn>
          <IconBtn label="Move down" onClick={() => moveTrack(id, index + 1)} disabled={index >= queueLen - 1}><DownIcon size={16} /></IconBtn>
        </span>
        {!err && <IconBtn label={previewing ? 'Stop preview' : 'Preview in headphones (private)'} active={previewing} onClick={() => void previewTrack(id)}><HeadphonesIcon size={16} /></IconBtn>}
        {!isNow && section === 'next' && !isNext && !err && <IconBtn label="Play next" onClick={() => lockNext(id)}><SkipToIcon size={16} /></IconBtn>}
        <IconBtn label={locked ? 'Unlock slot' : 'Lock in this slot'} active={locked} onClick={() => toggleLock(id)}><LockIcon open={!locked} size={16} /></IconBtn>
        <IconBtn label="Remove" onClick={() => removeTrack(id)} danger><TrashIcon size={16} /></IconBtn>
      </div>

      <span className="w-11 shrink-0 text-right font-mono text-xs tabular-nums text-white/60">{dur ? fmtTime(dur) : '–:––'}</span>
    </li>
  );
}

function IconBtn({ children, label, onClick, active, danger, disabled }: { children: React.ReactNode; label: string; onClick: () => void; active?: boolean; danger?: boolean; disabled?: boolean }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={`grid h-8 w-8 place-items-center rounded-lg transition disabled:opacity-25 ${active ? 'text-lime' : 'text-white/60'} ${danger ? 'hover:bg-red-500/15 hover:text-red-300' : 'hover:bg-white/10 hover:text-white'}`}
    >
      {children}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <li className="px-3 pb-1 pt-4 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-white/60" aria-hidden="true">{children}</li>;
}

export function Playlist() {
  const queue = useStore((s) => s.queue);
  const currentId = useStore((s) => s.currentId);
  const nextId = useStore((s) => s.snapshot.nextId);
  const analysis = useStore((s) => s.analysis);
  const importing = useStore((s) => s.importing);
  const tracks = useStore((s) => s.tracks);
  const { importFiles, shuffle, autoArrange, moveTrack } = useStore.getState();
  const [drop, setDrop] = useState<{ at: number } | null>(null);
  const dragId = useRef<string | null>(null);

  const curIdx = currentId ? queue.indexOf(currentId) : -1;
  const effectiveNext = (() => {
    if (nextId && queue.includes(nextId)) return nextId;
    for (let i = curIdx + 1; i < queue.length; i++) if (tracks[queue[i]] && tracks[queue[i]].status !== 'error') return queue[i];
    return null;
  })();
  const analysed = queue.filter((id) => tracks[id]?.analysis).length;
  const pending = queue.filter((id) => tracks[id]?.status === 'queued' || tracks[id]?.status === 'analysing').length;
  const totalSecs = queue.reduce((s, id) => s + (tracks[id]?.analysis?.duration ?? tracks[id]?.duration ?? 0), 0);

  const onDropRow = () => {
    const id = dragId.current;
    if (id && drop) {
      const from = queue.indexOf(id);
      const final = drop.at > from ? drop.at - 1 : drop.at;
      moveTrack(id, final);
    }
    dragId.current = null; setDrop(null);
  };

  return (
    <section className="ab-rise" aria-label="Playlist">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold tracking-tight">Your set</h3>
          <p className="text-xs text-white/60">
            {queue.length} track{queue.length === 1 ? '' : 's'} · {fmtTime(totalSecs)}
            {analysed > 0 && <> · {analysed} analysed</>}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <ToolBtn label="Add music" onClick={async () => importFiles(await pickFiles())}><PlusIcon size={16} /><span className="hidden sm:inline">Add music</span></ToolBtn>
          <ToolBtn label="Folder: add a whole folder" onClick={() => void pickAndScanFolder()}><FolderIcon size={16} /><span className="hidden lg:inline">Folder</span></ToolBtn>
          <ToolBtn label="Shuffle upcoming tracks (S)" onClick={shuffle}><ShuffleIcon size={16} /><span className="hidden sm:inline">Shuffle</span></ToolBtn>
          <ToolBtn label="Auto-arrange: let Auto DJ re-sequence the unlocked tracks" onClick={autoArrange} accent><SparkIcon size={16} /><span className="hidden sm:inline">Auto-arrange</span></ToolBtn>
        </div>
      </div>

      {(pending > 0 || importing > 0) && (
        <div className="mb-3 overflow-hidden rounded-xl bg-white/[0.03] ring-1 ring-white/[0.06]" role="status">
          <div className="flex items-center justify-between px-3.5 py-2.5 text-xs text-white/65">
            <span className="flex items-center gap-2">
              <span className="ab-spin inline-block h-3 w-3 rounded-full border-2 border-lime border-t-transparent" />
              {importing > 0 && pending === 0 ? 'Reading your files…' : `Listening to your music · ${analysis.done} of ${Math.max(analysis.total, analysis.done)} done`}
            </span>
            <span className="text-white/60">tempo · key · energy · intro/outro</span>
          </div>
          <div className="h-0.5 bg-white/5"><div className="h-full bg-lime transition-all duration-500" style={{ width: `${analysis.total ? (analysis.done / analysis.total) * 100 : 8}%` }} /></div>
        </div>
      )}

      <ul className="space-y-0.5" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop(null); }}>
        {queue.map((id, i) => {
          const section: 'played' | 'now' | 'next' = curIdx < 0 ? 'next' : i < curIdx ? 'played' : i === curIdx ? 'now' : 'next';
          const label = curIdx >= 0 && (i === 0 && curIdx > 0 ? 'Played' : i === curIdx ? 'Now playing' : i === curIdx + 1 ? 'Up next — chosen by Auto DJ' : null);
          const label2 = curIdx < 0 && i === 0 ? 'Up next — chosen by Auto DJ' : label;
          const dropBefore = drop ? (drop.at === i ? 'above' : drop.at === i + 1 && i === queue.length - 1 ? 'below' : null) : null;
          return (
            <Fragment key={id}>
              {label2 && <SectionLabel>{label2}</SectionLabel>}
              <Row
                id={id} index={i} section={section} isNext={id === effectiveNext && section === 'next'}
                dropBefore={dropBefore}
                onDragStart={(d) => { dragId.current = d; }}
                onDragOverRow={(idx, below) => setDrop({ at: idx + (below ? 1 : 0) })}
                onDropRow={onDropRow}
                onDragEnd={() => { dragId.current = null; setDrop(null); }}
              />
            </Fragment>
          );
        })}
      </ul>
      <p className="mt-4 px-1 text-[11.5px] leading-relaxed text-white/60">
        Drag a track to place it by hand — it locks into that slot and Auto DJ plans around it. Double-click a row to jump to it.
      </p>
    </section>
  );
}

function ToolBtn({ children, onClick, label, accent }: { children: React.ReactNode; onClick: () => void; label: string; accent?: boolean }) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition active:scale-95 ${accent ? 'bg-lime/12 text-lime ring-1 ring-lime/25 hover:bg-lime/20' : 'bg-white/[0.06] text-white/75 ring-1 ring-white/[0.06] hover:bg-white/10 hover:text-white'}`}
    >
      {children}
    </button>
  );
}

