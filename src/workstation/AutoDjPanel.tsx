import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { autodj, useAutoDJ, type Stage } from '../audio/dj/autodj';
import { LENGTHS, VIBES, vibeOf, type LengthId, type StyleId, type VibeId } from '../audio/dj/autoplan';
import { MOVES, MOVE_LABEL, type MoveChoice } from '../audio/dj/moves';
import { DECK_COLOR } from '../audio/dj/engine';
import { usePlays } from '../audio/dj/plays';
import { useDJ } from '../audio/dj/store';
import { Btn, mmss, useFrame } from './controls';
import { PlayScopeChip } from '../components/PlayScopeChip';

const STAGE_LABEL: Record<Stage, string> = {
  off: 'OFF', starting: 'STARTING', selecting: 'SELECTING', loading: 'LOADING', preparing: 'PREPARING', ready: 'READY', waiting: 'WAITING',
  transition: 'TRANSITION', mixing: 'MIXING', complete: 'COMPLETE', holding: 'HOLDING', blocked: 'WAITING FOR MUSIC',
};
const STYLES: [StyleId, string][] = [['auto', 'Style: by vibe'], ['smooth', 'Smooth blend'], ['standard', 'Standard blend'], ['quick', 'Quick mix'], ['cut', 'Hard cut']];

const name = (id: string | null) => {
  const t = id ? useStore.getState().tracks[id] : null;
  return t ? { title: t.title || t.fileName, artist: t.artist } : { title: '—', artist: '' };
};

/** Countdown and mix progress: read straight from the engine every frame so nothing re-renders. */
function Live() {
  const txt = useRef<HTMLSpanElement>(null), bar = useRef<HTMLDivElement>(null), wrap = useRef<HTMLDivElement>(null);
  useFrame(() => {
    const m = autodj.mixProgress(), c = autodj.countdown(), mv = autodj.mixMove();
    if (txt.current) txt.current.textContent = m !== null ? `${mv ? `${MOVE_LABEL[mv]} · ` : ''}${Math.round(m * 100)}%` : c ? (c.secs > 0.05 ? `in ${mmss(c.secs, false)}` : 'now') : '';
    if (bar.current) bar.current.style.width = `${(m ?? 0) * 100}%`;
    if (wrap.current) wrap.current.style.opacity = m !== null ? '1' : '0.25';
  });
  return (
    <div className="flex w-[190px] shrink-0 flex-col gap-0.5" aria-live="off" title="Time until the transition starts, or how far through it is">
      <span ref={txt} className="text-right font-mono text-[12.5px] tabular-nums text-white/85" />
      <div ref={wrap} className="h-1 overflow-hidden rounded bg-white/10"><div ref={bar} className="h-full bg-lime" /></div>
    </div>
  );
}

function PlayedTag({ id }: { id: string | null }) {
  const n = usePlays((s) => (id ? s.n[id] ?? 0 : 0));
  return n > 0 ? <span className="ml-1.5 rounded bg-sky-400/20 px-1.5 text-[10.5px] font-bold text-sky-200">PLAYED{n > 1 ? ` ×${n}` : ''}</span> : null;
}

function Choose({ onClose }: { onClose: () => void }) {
  const c = useAutoDJ((s) => s.candidates), next = useAutoDJ((s) => s.nextId);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div role="listbox" aria-label="Choose the next track" className="absolute left-0 top-full z-40 mt-1 w-[520px] max-w-[90vw] rounded-lg border border-white/15 bg-[#12161b] p-1 shadow-2xl">
      <div className="px-2 py-1 text-[11px] text-white/55">Best matches for what is playing. Picking one locks it. You can also press NEXT on any song in the library.</div>
      {c.length === 0 && <div className="px-2 py-2 text-[12.5px] text-white/60">No suggestions yet.</div>}
      {c.map((p) => {
        const n = name(p.id);
        return (
          <button key={p.id} role="option" aria-selected={p.id === next} type="button" onClick={() => { autodj.setNext(p.id, true); onClose(); }}
            className={`block w-full rounded px-2 py-1 text-left hover:bg-white/[0.08] ${p.id === next ? 'bg-white/[0.06]' : ''}`}>
            <span className="block truncate text-[13px] font-medium">{n.title} <span className="font-normal text-white/55">{n.artist}</span><PlayedTag id={p.id} /></span>
            <span className="block truncate text-[11.5px] text-white/55">{p.reason}</span>
          </button>
        );
      })}
    </div>
  );
}

function DeckTag({ id }: { id: string | null }) {
  if (!id) return null;
  return <span className="mr-1.5 inline-block rounded px-1.5 text-[11px] font-extrabold text-black" style={{ background: DECK_COLOR[id as 'A' | 'B'] }}>{id}</span>;
}

export function AutoDjPanel() {
  const s = useAutoDJ();
  const easy = useDJ((x) => x.ui.easy);
  const [pick, setPick] = useState(false);
  const cur = name(s.currentId), nxt = name(s.nextId);
  const vibe = vibeOf(s.vibe);
  const busy = s.stage === 'loading' || s.stage === 'selecting' || s.stage === 'preparing';

  return (
    <section aria-label="Auto-DJ" className="relative border-b border-white/10 bg-[#0d1116] px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Btn
          className="!h-9 !px-3 !text-[13px]" pressed={s.on} color="#b6ff3b" onClick={() => (s.on ? autodj.stop() : void autodj.start())}
          title={s.on ? 'Switch Auto-DJ off: the music keeps playing and the decks are yours straight away' : 'Auto-DJ takes over: picks, loads and mixes the next songs by itself'}
        ><span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${s.on ? (s.paused ? 'bg-amber-300' : 'animate-pulse bg-ink-950') : 'bg-white/40'}`} />{s.on ? 'AUTO-DJ ON' : 'START AUTO-DJ'}</Btn>

        {s.on ? (
          <>
            <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold tracking-wider ${s.stage === 'mixing' || s.stage === 'transition' ? 'bg-red-500 text-white' : s.stage === 'holding' || s.stage === 'blocked' ? 'bg-amber-300 text-black' : 'bg-white/12 text-white/80'}`}>{STAGE_LABEL[s.stage]}</span>
            <span className="min-w-[200px] flex-1 truncate text-[13px] text-white/90" role="status" aria-live="polite" title={s.action}>
              {busy && <span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-lime" />}{s.action}
            </span>
            <Live />
            {s.paused ? <Btn className="!h-8 !px-3" color="#b6ff3b" onClick={() => autodj.resume()} title="Let Auto-DJ carry on deciding">▶ RESUME</Btn> : <Btn className="!h-8 !px-3" onClick={() => autodj.pause()} title="Hold: nothing new is loaded or mixed. A transition already under way finishes first.">❚❚ PAUSE</Btn>}
            {s.lastMix && (
              <span className="flex items-center gap-1 rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11.5px]" title="The last transition. Thumbs up or down make that kind of move more or less likely next time.">
                <span className="text-white/70">{MOVE_LABEL[s.lastMix.move]}</span>
                <button type="button" aria-label={`Like the ${MOVE_LABEL[s.lastMix.move]} transition`} aria-pressed={s.lastMix.rated === 1} onClick={() => autodj.rateLast(1)} className={`rounded px-1 ${s.lastMix.rated === 1 ? 'bg-lime text-ink-950' : 'hover:bg-white/10'}`}>▲</button>
                <button type="button" aria-label={`Dislike the ${MOVE_LABEL[s.lastMix.move]} transition`} aria-pressed={s.lastMix.rated === -1} onClick={() => autodj.rateLast(-1)} className={`rounded px-1 ${s.lastMix.rated === -1 ? 'bg-red-500 text-white' : 'hover:bg-white/10'}`}>▼</button>
              </span>
            )}
            <Btn className="!h-8 !px-3" onClick={() => autodj.skipCurrent()} title="Move on now: mixes into the next song at the next bar">SKIP TRACK ▶▶</Btn>
          </>
        ) : (
          <span className="min-w-[200px] flex-1 truncate text-[12.5px] text-white/60">Manual mode. Auto-DJ will take over the playing deck, choose and load the next songs, and mix them in at musical boundaries.</span>
        )}

        <PlayScopeChip />
        <select aria-label="Auto-DJ vibe" value={s.vibe} onChange={(e) => autodj.setVibe(e.target.value as VibeId)} title={vibe.blurb}
          className="h-8 rounded-md border border-white/15 bg-[#161b22] px-2 text-[12.5px]">
          {VIBES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
        {!easy && <label className="flex items-center gap-1.5 text-[11.5px] text-white/65" title="How energetic the next songs should be">
          Energy
          <input type="range" min={5} max={95} step={1} value={Math.round(s.energy * 100)} onChange={(e) => autodj.setEnergy(Number(e.target.value) / 100)} className="h-1 w-24 accent-[#b6ff3b]" aria-label="Energy target" />
          <span className="w-8 font-mono tabular-nums text-white/85">{Math.round(s.energy * 100)}%</span>
        </label>}
        {!easy && <select aria-label="Song length" value={s.length} onChange={(e) => autodj.setLength(e.target.value as LengthId)} title="How long each song plays before the hand-over. Flexible varies it by vibe and energy; songs also come in at different points, not always the start." className="h-8 rounded-md border border-white/15 bg-[#161b22] px-2 text-[12.5px]">
          {LENGTHS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>}
        {!easy && <select aria-label="Transition move" value={s.move} onChange={(e) => autodj.setMove(e.target.value as MoveChoice)} title="The trick used to get from one song to the next. Auto picks one for each pair from tempo, key, vocals and energy." className="h-8 rounded-md border border-white/15 bg-[#161b22] px-2 text-[12.5px]">
          <option value="auto">Move: auto</option>
          {MOVES.map((m) => <option key={m.id} value={m.id} title={m.blurb}>{m.label}</option>)}
        </select>}
        {!easy && <select aria-label="Transition style" value={s.style} onChange={(e) => autodj.setStyle(e.target.value as StyleId)} className="h-8 rounded-md border border-white/15 bg-[#161b22] px-2 text-[12.5px]">
          {STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>}
      </div>

      {s.on && (
        <div className="mt-1.5 grid gap-2 text-[12.5px] min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.3fr)]">
          <div className="min-w-0 rounded-md bg-white/[0.04] px-2 py-1">
            <div className="text-[10.5px] font-bold tracking-wider text-white/50">NOW PLAYING</div>
            <div className="truncate"><DeckTag id={s.active} />{s.active ? <><b className="font-semibold">{cur.title}</b> <span className="text-white/55">{cur.artist}</span></> : <span className="text-white/55">Nothing playing yet</span>}</div>
          </div>
          <div className="relative min-w-0 rounded-md bg-white/[0.04] px-2 py-1">
            <div className="flex items-center gap-1.5 text-[10.5px] font-bold tracking-wider text-white/50">
              <span>UP NEXT{s.nextId && s.incoming ? ` · DECK ${s.incoming}` : ''}</span>
              {s.nextLocked && <span className="rounded bg-lime px-1 text-ink-950">LOCKED</span>}
              <span className="ml-auto flex gap-1">
                {s.nextId && <button type="button" onClick={() => autodj.lockNext(!s.nextLocked)} aria-pressed={s.nextLocked} className="rounded border border-white/20 px-1.5 text-[11px] font-semibold normal-case tracking-normal text-white/85 hover:bg-white/10">{s.nextLocked ? 'Unlock' : 'Lock'}</button>}
                {s.nextId && <button type="button" onClick={() => autodj.skipNext()} className="rounded border border-white/20 px-1.5 text-[11px] font-semibold normal-case tracking-normal text-white/85 hover:bg-white/10" title="Pick a different suggestion">Skip</button>}
                <button type="button" onClick={() => setPick((v) => !v)} aria-expanded={pick} className="rounded border border-white/20 px-1.5 text-[11px] font-semibold normal-case tracking-normal text-white/85 hover:bg-white/10">Choose ▾</button>
              </span>
            </div>
            <div className="truncate">{s.nextId ? <><DeckTag id={s.incoming} /><b className="font-semibold">{nxt.title}</b> <span className="text-white/55">{nxt.artist}</span><PlayedTag id={s.nextId} /></> : <span className="text-white/55">{busy ? 'Selecting…' : 'No track chosen yet'}</span>}</div>
            {pick && <Choose onClose={() => setPick(false)} />}
          </div>
          {!easy && <div className="min-w-0 rounded-md bg-white/[0.04] px-2 py-1">
            <div className="text-[10.5px] font-bold tracking-wider text-white/50">WHY THIS TRACK · PLAN</div>
            <div className="truncate text-white/85" title={s.reason}>{s.reason || '—'}</div>
            <div className="truncate text-white/60" title={s.plan?.text}>{s.plan ? s.plan.text : 'No plan yet: waiting for the next track to be loaded'}</div>
          </div>}
        </div>
      )}
      {s.on && s.log.length > 0 && (
        <div className="mt-1 hidden truncate text-[11px] text-white/40 min-[1100px]:block" title={s.log.map((l) => l.text).join('\n')}>
          {s.log.slice(-3).map((l) => l.text).join('  ›  ')}
        </div>
      )}
    </section>
  );
}
