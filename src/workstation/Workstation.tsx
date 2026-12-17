import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store/useStore';
import { dj } from '../audio/dj/engine';
import { useDJ } from '../audio/dj/store';
import { SAMPLE_KEYS } from '../audio/dj/fx';
import { Guard } from '../components/Guard';
import { autodj } from '../audio/dj/autodj';
import { AutoDjPanel } from './AutoDjPanel';
import { Deck } from './Deck';
import { DrumMachine } from './DrumMachine';
import { drums } from '../audio/dj/drums';
import { Library } from './Library';
import { Mixer } from './Mixer';
import { FxPanel } from './FxPanel';
import { PerformanceStrip } from './PerformanceStrip';
import { Waveforms } from './Waveforms';
import { EntranceControl } from './Entrance';
import { Sfx } from './Sfx';
import { RequestControl } from './Requests';

const typing = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input:not([type=range]), textarea, select, [contenteditable="true"]');

/** Keyboard control of both decks. Ignored while typing in a field. */
function useDeckKeys() {
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || typing(e.target)) return;
      const k = e.key.toLowerCase();
      if (drums.claims(e)) return; // the drum pads own these letters while the drum machine's keys are on
      const A = dj.decks.A, B = dj.decks.B;
      if (!A || !B) return;
      const hot = (d: typeof A, i: number) => { e.preventDefault(); d.hotPress(i, e.shiftKey); };
      const sync = (d: typeof A) => { e.preventDefault(); if (d.sync) d.disengageSync(); else d.engageSync(); };
      switch (k) {
        case 'q': e.preventDefault(); A.toggle(); return;
        case 'p': e.preventDefault(); B.toggle(); return;
        case 'a': e.preventDefault(); A.cueDown(); return;
        case 'l': e.preventDefault(); B.cueDown(); return;
        case 's': sync(A); return;
        case 'k': sync(B); return;
        case 'e': A.autoLoop(4); return;
        case 'o': B.autoLoop(4); return;
        case 'w': e.preventDefault(); A.fxs[0].toggle(); return;
        case 'i': e.preventDefault(); B.fxs[0].toggle(); return;
        case 'escape': dj.fxDry(); return;
        case '1': case '2': case '3': case '4': hot(A, Number(k) - 1); return;
        case '7': case '8': case '9': hot(B, Number(k) - 7); return;
        case '0': hot(B, 3); return;
        case 'arrowleft': case 'arrowright': {
          if ((e.target as HTMLElement).matches?.('[role=slider]')) return; // the focused slider moves itself
          e.preventDefault(); dj.setCrossfader(Math.min(1, Math.max(0, dj.x + (k === 'arrowleft' ? -0.05 : 0.05)))); return;
        }
        case 'arrowdown': if (!(e.target as HTMLElement).matches?.('[role=slider]')) { e.preventDefault(); dj.setCrossfader(0.5); } return;
        default: { const i = (SAMPLE_KEYS as readonly string[]).indexOf(k); if (i >= 0) { e.preventDefault(); dj.triggerSample(i); } }
      }
    };
    const up = (e: KeyboardEvent) => { const k = e.key.toLowerCase(); if (k === 'a') dj.decks.A?.cueUp(); else if (k === 'l') dj.decks.B?.cueUp(); };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);
}

function KeysHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  const K = ({ children }: { children: React.ReactNode }) => <kbd className="rounded border border-white/20 bg-white/10 px-1.5 py-px font-mono text-[12px]">{children}</kbd>;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose} role="presentation">
      <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()} className="w-[min(640px,100%)] rounded-xl bg-[#12161b] p-5 text-[13.5px] ring-1 ring-white/15">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Keyboard shortcuts</h2><button type="button" className="ws-btn" onClick={onClose} autoFocus>Close</button></div>
        <table className="w-full text-left"><tbody className="[&_td]:py-1.5 [&_td:first-child]:w-[32%] [&_td:first-child]:text-white/60">
          <tr><td>Deck A</td><td><K>Q</K> play · <K>A</K> cue (hold to preview) · <K>S</K> sync · <K>1</K>–<K>4</K> hot cues · <K>E</K> 4-beat loop</td></tr>
          <tr><td>Deck B</td><td><K>P</K> play · <K>L</K> cue · <K>K</K> sync · <K>7</K> <K>8</K> <K>9</K> <K>0</K> hot cues · <K>O</K> 4-beat loop</td></tr>
          <tr><td>Delete a hot cue</td><td><K>Shift</K> + its key, <K>Shift</K>-click or right-click its pad</td></tr>
          <tr><td>Crossfader</td><td><K>←</K> <K>→</K> move · <K>↓</K> centre</td></tr>
          <tr><td>Effects</td><td><K>W</K> Deck A effect 1 on/off · <K>I</K> Deck B effect 1 on/off · <K>Esc</K> all effects dry</td></tr>
          <tr><td>Sampler</td><td><K>Z</K> <K>X</K> <K>C</K> <K>V</K> <K>B</K> <K>N</K> <K>M</K> <K>,</K></td></tr>
          <tr><td>Waveforms</td><td>drag = scrub / scratch · mouse wheel = zoom</td></tr>
          <tr><td>Library</td><td><K>↑</K> <K>↓</K> select · <K>Enter</K> or double-click loads · drag a row onto a deck · <K>Ctrl</K>/<K>Shift</K>-click selects several</td></tr>
          <tr><td>Knobs and faders</td><td>drag, scroll or arrow keys · double-click resets</td></tr>
        </tbody></table>
      </div>
    </div>
  );
}

/** Drag bar between the decks and the library: resize the library, double-click for automatic height. */
function LibraryHandle({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  const setUi = useDJ((s) => s.setUi);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const clampH = (h: number) => Math.round(Math.min(window.innerHeight * 0.8, Math.max(140, h)));
  return (
    <div
      role="separator" aria-orientation="horizontal" aria-label="Resize the library. Double-click for automatic height." tabIndex={0} title="Drag to resize the library · double-click for automatic height"
      className="group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center bg-[#0b0e12] outline-none hover:bg-white/[0.06] focus-visible:bg-white/[0.1]"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { y: e.clientY, h: target.current?.getBoundingClientRect().height ?? 260 }; }}
      onPointerMove={(e) => { if (drag.current) setUi({ libHeight: clampH(drag.current.h + (drag.current.y - e.clientY)) }); }}
      onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
      onDoubleClick={() => setUi({ libHeight: 0 })}
      onKeyDown={(e) => {
        const cur = target.current?.getBoundingClientRect().height ?? 260;
        if (e.key === 'ArrowUp') { e.preventDefault(); setUi({ libHeight: clampH(cur + 30) }); } else if (e.key === 'ArrowDown') { e.preventDefault(); setUi({ libHeight: clampH(cur - 30) }); } else if (e.key === 'Home') setUi({ libHeight: 0 });
      }}
    >
      <span className="h-1 w-14 rounded-full bg-white/25 group-hover:bg-white/50" />
    </div>
  );
}

/**
 * The DJ workstation. Top to bottom: stacked waveforms, Deck A · mixer · Deck B, effects/sampler row, and the music
 * library, which owns the bottom of the screen and never covers any of the above.
 */
export function Workstation() {
  const ready = useDJ((s) => s.ready);
  const audio = useDJ((s) => s.mixer.audio);
  const libHeight = useDJ((s) => s.ui.libHeight);
  const bottom = useDJ((s) => s.ui.easy ? 'library' : s.ui.bottom);
  const easy = useDJ((s) => s.ui.easy);
  const setUi = useDJ((s) => s.setUi);
  const [help, setHelp] = useState(false);
  const lib = useRef<HTMLDivElement>(null);
  useEffect(() => { dj.ensure(); if (location.hostname === 'localhost') (window as unknown as Record<string, unknown>).__ws = { dj, autodj, drums, store: useStore }; }, []);
  useDeckKeys();
  if (!ready) return <div className="grid flex-1 place-items-center text-white/50">Starting the audio engine…</div>;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0b0e12]">
      {audio === 'suspended' && (
        <div role="status" className="bg-amber-400/15 px-3 py-1 text-center text-[12.5px] text-amber-100">The browser is holding the audio until you click or press a key anywhere on this page.</div>
      )}
      <div className="flex items-center gap-3 border-b border-white/10 bg-[#0d1116] px-3 py-1">
        <div className="flex" role="group" aria-label="Interface mode">
          <button type="button" aria-pressed={easy} onClick={() => setUi({ easy: true })} className={`rounded-l-md border px-3 py-1 text-[12px] font-bold ${easy ? 'border-transparent bg-lime text-ink-950' : 'border-white/15 text-white/70 hover:bg-white/10'}`} title="Simple screen: just play, mix and a few effects">EASY</button>
          <button type="button" aria-pressed={!easy} onClick={() => setUi({ easy: false })} className={`rounded-r-md border px-3 py-1 text-[12px] font-bold ${!easy ? 'border-transparent bg-white text-ink-950' : 'border-white/15 text-white/70 hover:bg-white/10'}`} title="Every control: hot cues, loops, EQ, two effects per deck, drum machine">PRO</button>
        </div>
        <span className="truncate text-[12px] text-white/55">{easy ? 'Easy mode: load a song on each deck, press PLAY, then slide the crossfader or press AUTO MIX.' : 'Pro mode: all controls shown.'}</span>
        <div className="ml-auto flex items-center gap-2">
          <Guard name="song requests" inline><RequestControl /></Guard>
          <Guard name="entrance song" inline><EntranceControl /></Guard>
        </div>
      </div>
      <Guard name="sound effects"><Sfx /></Guard>
      <Guard name="waveforms"><Waveforms /></Guard>
      <Guard name="Auto-DJ"><AutoDjPanel /></Guard>
      <div className="grid gap-2 p-2 min-[1240px]:grid-cols-[minmax(0,1fr)_minmax(340px,410px)_minmax(0,1fr)]">
        <Guard name="Deck A" inline><Deck id="A" /></Guard>
        <Guard name="mixer" inline><Mixer /></Guard>
        <Guard name="Deck B" inline><Deck id="B" /></Guard>
      </div>
      <Guard name="effects"><FxPanel /></Guard>
      <div className="px-2 pb-2"><Guard name="sampler and recorder"><PerformanceStrip onHelp={() => setHelp(true)} /></Guard></div>
      <LibraryHandle target={lib} />
      <div ref={lib} className={`flex flex-col ${bottom === 'drums' ? 'min-h-[290px]' : 'min-h-[220px]'}`} style={libHeight ? { height: libHeight, flex: 'none' } : { flex: '1 1 260px' }}>
        {bottom === 'drums' ? <Guard name="drum machine" inline><DrumMachine /></Guard> : <Guard name="library" inline><Library /></Guard>}
      </div>
      {help && <KeysHelp onClose={() => setHelp(false)} />}
    </div>
  );
}
