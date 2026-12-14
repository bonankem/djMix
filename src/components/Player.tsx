import { useEffect, useMemo, useState } from 'react';
import { anotherNext, engine, previewTrack, useStore } from '../store/useStore';
import { scoreCompat } from '../audio/compat';
import { BAND_STYLE } from './AllMusic';
import { SmartTimeline } from './SmartTimeline';
import { TransitionBar } from './TransitionBar';
import { useTransition } from './useTransition';
import { useOutput } from '../audio/output';
import { fmtTime } from '../lib/format';
import type { Personality, TrackRecord } from '../types';
import { PERSONALITY_BLURB } from '../audio/transition';
import { Artwork } from './Artwork';
import { PlayButton } from './Controls';
import { openStudio, type Tab } from '../audio/studio/studio';
import { HeadphonesIcon, NextIcon, PrevIcon, VolumeIcon } from './Icons';
import { Visualizer } from './Visualizer';

function Chip({ children, title, tone = 'neutral' }: { children: React.ReactNode; title?: string; tone?: 'neutral' | 'lime' }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-[11px] tracking-wide ${tone === 'lime' ? 'bg-lime/12 text-lime ring-1 ring-lime/25' : 'bg-white/[0.06] text-white/70 ring-1 ring-white/[0.06]'}`}>
      {children}
    </span>
  );
}

export function TrackChips({ track }: { track: TrackRecord }) {
  const a = track.analysis;
  if (track.status === 'analysing' || (track.status === 'queued' && !a)) return <Chip>{track.status === 'analysing' ? 'Analysing…' : 'Queued for analysis'}</Chip>;
  if (!a) return track.error ? <Chip title={track.error}>No analysis</Chip> : null;
  return (
    <>
      {a.bpm > 0 && a.beatConfidence >= 0.3 ? <Chip title={`Estimated tempo (confidence ${(a.beatConfidence * 100).toFixed(0)}%)`}>{a.bpm.toFixed(a.bpm % 1 ? 1 : 0)} BPM</Chip> : <Chip title="No steady beat detected">No steady beat</Chip>}
      {a.camelot && <Chip title={`${a.keyName} (estimated, Camelot ${a.camelot})`}>{a.camelot} · {a.keyName}</Chip>}
      <Chip title="Estimated energy from loudness, tempo, brightness and bass"><Energy value={a.energy} /> energy</Chip>
    </>
  );
}

function Energy({ value }: { value: number }) {
  const n = Math.max(1, Math.round(value * 5));
  return (
    <span className="inline-flex items-end gap-[2px]" role="img" aria-label={`Energy ${n} of 5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={`block w-[3px] rounded-sm ${i <= n ? 'bg-lime' : 'bg-white/20'}`} style={{ height: 4 + i * 1.6 }} />
      ))}
    </span>
  );
}

function TimeReadout() {
  const id = useStore((s) => s.currentId);
  const [t, setT] = useState({ pos: 0, dur: 0 });
  const dur0 = useStore((s) => (s.currentId ? s.tracks[s.currentId]?.analysis?.duration ?? s.tracks[s.currentId]?.duration ?? 0 : 0));
  useEffect(() => {
    const f = () => { const p = engine.positionOf(id); setT({ pos: p?.pos ?? 0, dur: p?.duration || dur0 }); };
    f();
    const h = setInterval(f, 250);
    return () => clearInterval(h);
  }, [id, dur0]);
  return (
    <div className="flex justify-between font-mono text-xs tabular-nums text-white/50">
      <span>{fmtTime(t.pos)}</span>
      <span>-{fmtTime(Math.max(0, t.dur - t.pos))}</span>
    </div>
  );
}

function NextUp() {
  const snap = useStore((s) => s.snapshot);
  const nextId = snap.nextId;
  const next = useStore((s) => {
    if (nextId && s.tracks[nextId]) return s.tracks[nextId];
    const cur = s.currentId ? s.queue.indexOf(s.currentId) : -1;
    for (let i = cur + 1; i < s.queue.length; i++) { const t = s.tracks[s.queue[i]]; if (t && t.status !== 'error') return t; }
    return undefined;
  });
  const previewing = useOutput((s) => !!next && s.previewId === next.id);
  const cur = useStore((s) => (s.currentId ? s.tracks[s.currentId] : undefined));
  const compat = useMemo(() => (cur && next ? scoreCompat(cur, next) : null), [cur, next]);
  const [info, setInfo] = useState(engine.mixInfo());
  useEffect(() => {
    const h = setInterval(() => setInfo(engine.mixInfo()), 200);
    return () => clearInterval(h);
  }, []);
  if (!next) {
    return (
      <div className="rounded-2xl bg-white/[0.03] p-4 ring-1 ring-white/[0.06] text-sm text-white/50">
        Nothing queued after this track. Import more music, or turn on <em>Keep the set going</em> in settings.
      </div>
    );
  }
  const mixing = info.phase === 'mixing';
  const label = mixing ? 'Mixing in' : info.phase === 'armed' ? `Mixing in ${Math.ceil(info.secondsToMix ?? 0)}s` : info.secondsToMix !== null && info.plan ? `Mix in ${fmtTime(info.secondsToMix)}` : 'Up next';
  return (
    <div className="relative overflow-hidden rounded-2xl bg-white/[0.03] p-3 ring-1 ring-white/[0.07]">
      {mixing && <div className="absolute inset-y-0 left-0 bg-lime/10 transition-[width] duration-200" style={{ width: `${info.progress * 100}%` }} />}
      <div className="relative flex items-center gap-3">
        <Artwork track={next} className="h-12 w-12 shrink-0" rounded="rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.14em] text-lime">
            <span>{label}</span>
            {mixing && <span className="ab-eq"><i /><i /><i /></span>}
          </div>
          <div className="truncate text-sm font-medium">{next.title}</div>
          <div className="truncate text-xs text-white/50">{next.artist || 'Unknown artist'}</div>
        </div>
        {compat?.total != null && <span title="How well this mixes with the current track — tap All music for the breakdown" className={`shrink-0 rounded-full px-2.5 py-1 font-mono text-[13px] font-bold ${BAND_STYLE[compat.band].bg}`}>{compat.total}%</span>}
        <button onClick={() => anotherNext()} title="Skip this recommendation and use the next-best match" className="flex h-10 shrink-0 items-center rounded-full px-3 text-[12px] font-medium text-white/75 ring-1 ring-white/15 transition hover:bg-white/10 active:scale-95">Another</button>
        <button
          onClick={() => void previewTrack(next.id, info.plan?.bStart)}
          aria-pressed={previewing}
          title={previewing ? 'Stop preview' : 'Preview privately in your headphones, from the point where the mix would enter'}
          className={`flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium ring-1 transition active:scale-95 ${previewing ? 'bg-lime text-ink-950 ring-transparent' : 'text-white/75 ring-white/15 hover:bg-white/10'}`}
        >
          <HeadphonesIcon size={16} />{previewing ? 'Stop' : 'Preview'}
        </button>
      </div>
      {compat?.total != null && <div className="relative mt-2.5 border-t border-white/[0.06] pt-2 text-[11.5px] leading-snug text-white/70">{compat.summary}</div>}
      {snap.plan && (
        <div className="relative mt-2.5 border-t border-white/[0.06] pt-2 text-[11.5px] leading-snug text-white/55">
          <span className="text-white/60">Plan · </span>{snap.plan.note}
        </div>
      )}
    </div>
  );
}

const PERSONALITIES: { id: Personality; name: string }[] = [
  { id: 'smooth', name: 'Smooth' },
  { id: 'balanced', name: 'Balanced' },
  { id: 'energetic', name: 'Energetic' },
];

export function PersonalityPicker() {
  const p = useStore((s) => s.settings.personality);
  const update = useStore((s) => s.updateSettings);
  return (
    <div>
      <div className="grid grid-cols-3 gap-1 rounded-full bg-black/40 p-1 ring-1 ring-white/[0.06]" role="radiogroup" aria-label="Mixing style">
        {PERSONALITIES.map((x) => (
          <button
            key={x.id}
            role="radio"
            aria-checked={p === x.id}
            onClick={() => update({ personality: x.id })}
            className={`rounded-full px-3 py-2 text-[13px] font-medium transition ${p === x.id ? 'bg-lime text-ink-950 shadow-[0_4px_18px_rgba(182,255,59,0.25)]' : 'text-white/60 hover:text-white'}`}
          >
            {x.name}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-center text-[11.5px] text-white/60">{PERSONALITY_BLURB[p]}</p>
    </div>
  );
}

const QUICK: { tab: Tab; label: string; hint: string }[] = [
  { tab: 'fx', label: 'Effects', hint: 'Filter, echo, reverb, brakes, builds' },
  { tab: 'tags', label: 'DJ tags', hint: 'Import, record and place voice tags' },
  { tab: 'drums', label: 'Drums', hint: 'Step sequencer locked to the track' },
  { tab: 'pads', label: 'Pads', hint: 'Air horn, siren, impacts and your samples' },
];
function QuickTools() {
  return (
    <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Quick tools">
      {QUICK.map((q) => (
        <button key={q.tab} id={`quick-${q.tab}`} title={q.hint} onClick={() => openStudio(q.tab)}
          className="rounded-2xl bg-white/[0.05] px-2 py-2.5 text-[12.5px] font-medium text-white/80 ring-1 ring-white/[0.07] transition hover:bg-white/[0.11] hover:text-white active:scale-95">{q.label}</button>
      ))}
    </div>
  );
}

export function VolumeControl({ className = '' }: { className?: string }) {
  const v = useStore((s) => s.settings.volume);
  const update = useStore((s) => s.updateSettings);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <button onClick={() => update({ volume: v > 0 ? 0 : 0.85 })} className="-m-2 grid h-10 w-10 place-items-center text-white/60 hover:text-white" aria-label={v > 0 ? 'Mute' : 'Unmute'} title="Mute (M)">
        <VolumeIcon level={v === 0 ? 0 : v < 0.5 ? 0.4 : 1} size={20} />
      </button>
      <input
        type="range" min={0} max={1} step={0.01} value={v} aria-label="Volume"
        className="ab-range" style={{ ['--fill' as string]: `${v * 100}%` }}
        onChange={(e) => update({ volume: Number(e.target.value) })}
      />
    </div>
  );
}

export function Player() {
  const track = useStore((s) => (s.currentId ? s.tracks[s.currentId] : undefined));
  const first = useStore((s) => (s.queue.length ? s.tracks[s.queue[0]] : undefined));
  const status = useStore((s) => s.snapshot.status);
  const shown = track ?? first;
  const playing = status === 'playing';
  return (
    <section className="ab-rise space-y-5" aria-label="Now playing">
      <div className="relative mx-auto w-full" style={{ maxWidth: 'min(100%, 40vh)' }}>
        <div className="absolute -inset-6 -z-10 rounded-[40px] opacity-60 blur-3xl transition-opacity duration-700" style={{ background: 'radial-gradient(closest-side, rgba(182,255,59,0.20), transparent)', opacity: playing ? 0.7 : 0.25 }} />
        <Artwork track={shown} className={`aspect-square w-full shadow-[0_30px_80px_-20px_rgba(0,0,0,0.8)] ring-1 ring-white/10 transition-transform duration-700 ${playing ? 'scale-100' : 'scale-[0.97]'}`} rounded="rounded-3xl" />
      </div>

      <div className="space-y-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate font-display text-2xl font-semibold tracking-tight sm:text-[28px]">{shown?.title ?? 'Nothing playing'}</h2>
            <p className="truncate text-white/55">{shown?.artist || (shown ? 'Unknown artist' : '')}{shown?.album ? ` · ${shown.album}` : ''}</p>
          </div>
        </div>
        {shown && <div className="flex flex-wrap gap-1.5"><TrackChips track={shown} /></div>}
      </div>

      <div className="space-y-1.5">
        <PlayerTimeline />
        <TimeReadout />
      </div>

      <div className="flex items-center justify-center gap-3 sm:gap-5">
        <SkipBtn dir="prev" />
        <PlayButton size="lg" />
        <SkipBtn dir="next" />
      </div>

      <Visualizer className="h-10 opacity-90" />
      <NextUp />
      <QuickTools />
      <PersonalityPicker />
      <VolumeControl className="px-1" />
    </section>
  );
}

function PlayerTimeline() {
  const t = useTransition();
  const setCues = useStore((s) => s.setCustomCues);
  const customised = useStore((s) => (t.track ? !!s.customCues[t.track.id] : false));
  return (
    <div className="space-y-2">
      <TransitionBar info={t} />
      <SmartTimeline
        track={t.track} zones={t.zones} cues={t.cues} getPos={t.getPos} dur={t.dur} plan={t.plan}
        onSeek={(x) => engine.seek(x)}
        onCuesChange={(c) => t.track && setCues(t.track.id, c)}
        onResetCues={() => t.track && setCues(t.track.id, null)}
        customised={customised}
      />
    </div>
  );
}

function SkipBtn({ dir }: { dir: 'prev' | 'next' }) {
  const has = useStore((s) => { if (s.queue.length > 0) return true; for (const _ in s.tracks) return true; return false; });
  return (
    <button
      disabled={!has}
      onClick={() => (dir === 'prev' ? void engine.prev() : void engine.next())}
      aria-label={dir === 'prev' ? 'Previous track' : 'Next track'}
      title={dir === 'prev' ? 'Previous (←)' : 'Next (→)'}
      className="grid h-14 w-14 place-items-center rounded-full text-white/80 transition hover:bg-white/10 hover:text-white active:scale-90 disabled:opacity-30"
    >
      {dir === 'prev' ? <PrevIcon size={26} /> : <NextIcon size={26} />}
    </button>
  );
}
