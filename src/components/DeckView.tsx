import { useEffect, useRef } from 'react';
import { getBlob, previewTrack, useStore } from '../store/useStore';
import { useView, type DeckState } from '../store/useView';
import { detectCues, effectiveCues, padCues, type Cue } from '../audio/cues';
import { BAND_STYLE } from './AllMusic';
import { HeadphonesIcon } from './Icons';
import { SmartTimeline } from './SmartTimeline';
import { TransitionBar } from './TransitionBar';
import { useTransition } from './useTransition';

/**
 * The two-deck console (public/deck.html) embedded as a same-origin frame. AFTERBEAT owns the library and analysis;
 * the frame owns the decks. Messages are structured-cloned between them (origin-checked both ways):
 *   parent → frame  afterbeat:load { deck, id, name, blob, bpm?, grid? }
 *   frame → parent  deck-state { ready, x, A, B }   deck-files { deck, files }
 */
let frame: HTMLIFrameElement | null = null;
/** which cue sits on which hot-cue pad of each deck (so pad edits can be mapped back to cues) */
const padMap: Record<'A' | 'B', (Cue | null)[]> = { A: [], B: [] };

export async function loadOnDeck(deck: 'A' | 'B', id: string): Promise<void> {
  const st = useStore.getState();
  const t = st.tracks[id];
  if (!t) return;
  const blob = await getBlob(id);
  if (!blob) { st.notify('That file is no longer available. Re-import it to load it.', 'error'); return; }
  if (!frame?.contentWindow) { st.notify('The deck console is still loading — try again in a second.', 'error'); return; }
  const a = t.analysis;
  const all = a ? effectiveCues(detectCues(a), st.customCues[id]) : [];
  const pads = padCues(all);
  padMap[deck] = Array.from({ length: 8 }, (_, i) => pads[i] ?? null);
  const mixin = all.find((c) => c.kind === 'mixin');
  const reliable = !!a && a.bpm > 0 && a.beatConfidence >= 0.3;
  frame.contentWindow.postMessage({ type: 'afterbeat:load', deck, id, name: t.title || t.fileName, blob, bpm: reliable ? a!.bpm : 0, grid: reliable ? a!.firstBeat : 0, cues: pads.map((c) => ({ t: c.t, label: c.label })), cueT: mixin?.t }, location.origin);
  useView.getState().setView('decks');
  if (!useView.getState().decks.ready) st.notify(`Queued for Deck ${deck}. Press POWER ON in the deck console to start the audio engine.`);
}

/** Stop both decks of the console (Autopilot takes over from them). */
export function pauseDecks() { frame?.contentWindow?.postMessage({ type: 'afterbeat:pauseAll' }, location.origin); }
/** Fade the console's master out over `secs`, then pause its decks (the fader is restored afterwards). */
export function fadeOutDecks(secs: number) { frame?.contentWindow?.postMessage({ type: 'afterbeat:fadeOut', secs }, location.origin); }
/** Exact playback position of both decks right now (the 400 ms status updates are too coarse to line two copies up). */
export function deckPositions(): Promise<{ A: number; B: number } | null> {
  return new Promise((resolve) => {
    if (!frame?.contentWindow) { resolve(null); return; }
    const req = Math.random();
    const done = (v: { A: number; B: number } | null) => { window.removeEventListener('message', h); clearTimeout(to); resolve(v); };
    const h = (e: MessageEvent) => { if (e.origin === location.origin && e.data?.type === 'deck-pos' && e.data.req === req) done({ A: Number(e.data.A) || 0, B: Number(e.data.B) || 0 }); };
    const to = setTimeout(() => done(null), 400);
    window.addEventListener('message', h);
    frame.contentWindow.postMessage({ type: 'afterbeat:getPos', req }, location.origin);
  });
}

/** Files dropped/picked inside the console: import into the library, analyse, then load on that deck. */
async function importAndLoad(files: File[], deck: 'A' | 'B') {
  const st = useStore.getState();
  const before = new Set(Object.keys(st.tracks));
  await st.importFiles(files);
  const fresh = Object.keys(useStore.getState().tracks).find((id) => !before.has(id));
  if (!fresh) return;
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const t = useStore.getState().tracks[fresh];
    if (!t || t.status === 'ready' || t.status === 'error') break;
    await new Promise((r) => setTimeout(r, 400));
  }
  await loadOnDeck(deck, fresh);
}

/** Hot-cue pad edits made on a deck become the track's saved cue points. */
function saveDeckCues(deck: 'A' | 'B', trackId: string, hot: (number | null)[]) {
  const st = useStore.getState();
  const tr = st.tracks[trackId];
  if (!tr?.analysis) return;
  const base = effectiveCues(detectCues(tr.analysis), st.customCues[trackId]);
  const map = padMap[deck];
  const onPads = new Set(map.filter((c): c is Cue => !!c).map((c) => c.id));
  const rest = base.filter((c) => !onPads.has(c.id));
  const nextMap: (Cue | null)[] = [];
  const fresh: Cue[] = [];
  hot.forEach((t, i) => {
    if (t == null) { nextMap[i] = null; return; }
    const orig = map[i];
    const cue: Cue = orig
      ? { ...orig, t: Math.round(t * 100) / 100, auto: orig.auto && Math.abs(orig.t - t) < 0.01 }
      : { id: `c${Date.now()}${i}`, t: Math.round(t * 100) / 100, label: `Cue ${i + 1}`, kind: 'custom', auto: false };
    nextMap[i] = cue; fresh.push(cue);
  });
  padMap[deck] = nextMap;
  st.setCustomCues(trackId, [...rest, ...fresh].sort((a, b) => a.t - b.t));
}

/** Decks screen: transition assistant (zones, countdowns, recommended next) above the console. */
export function DeckScreen({ hidden }: { hidden: boolean }) {
  const t = useTransition();
  const deckState = useView((s) => s.decks);
  const show = !hidden && !!t.track;
  const other: 'A' | 'B' = deckState.A.id === t.track?.id ? 'B' : 'A';
  const nextOnDeck = !!t.next && deckState[other].id === t.next.id;
  return (
    <>
      {show && (
        <div className="mb-3 rounded-2xl bg-white/[0.035] p-3 ring-1 ring-white/[0.07]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TransitionBar info={t} />
            {t.next && (
              <div className="flex min-w-0 items-center gap-2 text-[12.5px]">
                <span className="text-white/60">Best next:</span>
                <span className="max-w-[220px] truncate font-medium">{t.next.title}</span>
                {t.compat?.total != null && <span title={t.compat.summary} className={`rounded-full px-2 py-0.5 font-mono text-[12px] font-bold ${BAND_STYLE[t.compat.band].bg}`}>{t.compat.total}%</span>}
                <button onClick={() => void previewTrack(t.next!.id)} className="grid h-8 w-8 place-items-center rounded-full ring-1 ring-white/15 hover:bg-white/10" title="Preview privately in your headphones" aria-label="Preview next"><HeadphonesIcon size={15} /></button>
                {nextOnDeck ? <span className="text-lime">on Deck {other} ✓</span> : <button onClick={() => void loadOnDeck(other, t.next!.id)} className="h-8 rounded-full bg-lime px-3 text-[12px] font-semibold text-ink-950 active:scale-95">Load on Deck {other}</button>}
              </div>
            )}
          </div>
          <div className="mt-2"><SmartTimeline track={t.track} zones={t.zones} cues={t.cues} getPos={t.getPos} dur={t.dur} height={56} /></div>
        </div>
      )}
      <DeckView hidden={hidden} offset={show ? 262 : 96} />
    </>
  );
}

export function DeckView({ hidden, offset = 96 }: { hidden: boolean; offset?: number }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const setDecks = useView((s) => s.setDecks);
  useEffect(() => {
    frame = ref.current;
    const h = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== ref.current?.contentWindow || !e.data) return;
      if (e.data.type === 'deck-state') setDecks(e.data as DeckState);
      else if (e.data.type === 'deck-cues' && (e.data.deck === 'A' || e.data.deck === 'B') && typeof e.data.trackId === 'string') saveDeckCues(e.data.deck, e.data.trackId, e.data.hot as (number | null)[]);
      else if (e.data.type === 'deck-files' && (e.data.deck === 'A' || e.data.deck === 'B') && Array.isArray(e.data.files)) void importAndLoad(e.data.files as File[], e.data.deck);
    };
    window.addEventListener('message', h);
    return () => { window.removeEventListener('message', h); if (frame === ref.current) frame = null; };
  }, [setDecks]);
  return (
    <iframe
      ref={ref}
      src="/deck.html?embed=1"
      title="Two-deck DJ console"
      // stays mounted when hidden so a running mix is not cut off when you look at another screen
      className={hidden ? 'hidden' : 'block w-full rounded-2xl border border-white/[0.06] bg-black'}
      style={hidden ? undefined : { height: `calc(100vh - ${offset}px)`, minHeight: 640 }}
    />
  );
}
