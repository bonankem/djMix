import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { engine, hasAnyTrack, useStore } from './store/useStore';
import { collectDropped, pickFiles } from './lib/picker';
import { scanDropped } from './lib/importer';
import { Guard } from './components/Guard';
import { ImportDialog, ReconnectBanner } from './components/ImportDialog';
import { fmtTime } from './lib/format';
import { useDrumKeys, useHotkeys, useMediaSession } from './hooks';
import { AutopilotBar, AutopilotButton, DrumStrip } from './components/Performance';
import { Drawer } from './components/Drawer';
const HistoryPanel = lazy(() => import('./components/HistoryPanel').then((m) => ({ default: m.HistoryPanel })));
import { Hero } from './components/Hero';
import { DownloadIcon, GearIcon, HeadphonesIcon, HistoryIcon, MusicIcon, PlusIcon, SparkIcon, UploadIcon } from './components/Icons';
import { Playlist } from './components/Playlist';
import { Player } from './components/Player';
import { PlayButton } from './components/Controls';
import { Artwork } from './components/Artwork';
const SettingsPanel = lazy(() => import('./components/SettingsPanel').then((m) => ({ default: m.SettingsPanel })));
const FetchPanel = lazy(() => import('./components/FetchPanel').then((m) => ({ default: m.FetchPanel })));
const DevicesPanel = lazy(() => import('./components/DevicesPanel').then((m) => ({ default: m.DevicesPanel })));
import { AllMusic } from './components/AllMusic';
const StudioPanel = lazy(() => import('./components/StudioPanel').then((m) => ({ default: m.StudioPanel })));
import { initStudio, openStudio, setStudio, useStudio } from './audio/studio/studio';
import { Workstation } from './workstation/Workstation';
import { dj } from './audio/dj/engine';
import { useTheme } from './lib/theme';
import { useView, type View } from './store/useView';
import { useOutput } from './audio/output';

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#12161b" /><path d="M6.5 19.5v-7M11.5 23.5v-15M16 18v-4M20.5 22.5v-13M25.5 19v-6" stroke="#b6ff3b" strokeWidth="2.6" strokeLinecap="round" /></svg>
      <h1 className="hidden font-display text-[17px] font-bold tracking-[0.18em] min-[460px]:block">DUMMY BEAT</h1><span className="sr-only min-[460px]:hidden">DUMMY BEAT, the automatic DJ studio</span>
    </div>
  );
}

function ViewTabs({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  const tab = (v: View, label: string, title: string) => (
    <button role="tab" aria-selected={view === v} title={title} onClick={() => onChange(v)}
      className={`h-8 flex-1 whitespace-nowrap rounded-full px-4 text-[13px] font-medium transition sm:flex-none ${view === v ? 'bg-white text-ink-950' : 'text-white/65 hover:text-white'}`}>{label}</button>
  );
  return (
    <div role="tablist" aria-label="Screen" className="order-3 flex w-full justify-center rounded-full bg-black/40 p-1 ring-1 ring-white/[0.07] sm:order-none sm:mx-2 sm:w-auto">
      {tab('decks', 'Decks', 'Two-deck console: you mix')}
      {tab('auto', 'Player', 'Queue and now-playing. Use Autopilot to let Auto DJ fly')}
    </div>
  );
}

function DevicesButton({ onClick }: { onClick: () => void }) {
  const hp = useOutput((s) => (s.split ? 'ok' : s.hpState));
  const main = useOutput((s) => s.mainState);
  const bad = main === 'missing' || main === 'error' || hp === 'missing' || hp === 'error' || hp === 'same';
  const dot = bad ? 'bg-red-400' : hp === 'ok' ? 'bg-lime' : 'bg-white/30';
  return (
    <button onClick={onClick} className="relative grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/65 transition hover:bg-white/10 hover:text-white" aria-label="Audio devices" title="Audio devices: speaker + headphones">
      <HeadphonesIcon size={19} />
      <span className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-ink-950 ${dot}`} />
    </button>
  );
}

function SessionTimer() {
  const [s, setS] = useState(0);
  const status = useStore((x) => x.snapshot.status);
  useEffect(() => {
    const h = setInterval(() => setS(engine.sessionSeconds()), 500);
    return () => clearInterval(h);
  }, []);
  return (
    <div className="hidden items-center gap-2 rounded-full bg-white/[0.05] px-3 py-1.5 font-mono text-xs tabular-nums text-white/60 ring-1 ring-white/[0.06] xl:flex" title="Time in this listening session">
      <span className={`h-1.5 w-1.5 rounded-full ${status === 'playing' ? 'bg-lime shadow-[0_0_8px_#b6ff3b]' : 'bg-white/25'}`} />
      {fmtTime(s)}
    </div>
  );
}

function Toast() {
  const n = useStore((s) => s.notice);
  if (!n) return null;
  return (
    <div role="status" className={`ab-rise fixed left-1/2 top-14 z-50 max-w-[92vw] -translate-x-1/2 rounded-full px-5 py-3 text-sm shadow-2xl ring-1 backdrop-blur-xl ${n.kind === 'error' ? 'bg-red-950/80 text-red-100 ring-red-400/30' : 'bg-ink-800/90 text-white/90 ring-white/10'}`}>
      {n.text}
    </div>
  );
}

function MiniBar() {
  const track = useStore((s) => (s.currentId ? s.tracks[s.currentId] : s.queue.length ? s.tracks[s.queue[0]] : undefined));
  if (!track) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.07] bg-ink-900/90 px-4 py-2.5 pb-[max(10px,env(safe-area-inset-bottom))] backdrop-blur-xl lg:hidden">
      <div className="mx-auto flex max-w-xl items-center gap-3">
        <Artwork track={track} className="h-11 w-11 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{track.title}</div>
          <div className="truncate text-xs text-white/50">{track.artist || 'Unknown artist'}</div>
        </div>
        <PlayButton size="sm" />
      </div>
    </div>
  );
}

export default function App() {
  const hydrated = useStore((s) => s.hydrated);
  const hasTracks = useStore(hasAnyTrack);
  const importFiles = useStore((s) => s.importFiles);
  const hydrate = useStore((s) => s.hydrate);
  const [panel, setPanel] = useState<null | 'settings' | 'history' | 'fetch' | 'devices' | 'music'>(null);
  const view = useView((s) => s.view);
  const setView = useView((s) => s.setView);
  const [dragging, setDragging] = useState(false);

  useEffect(() => { void hydrate(); }, [hydrate]);
  useEffect(() => () => { engine.dispose(); dj.dispose(); }, []);
  useEffect(() => {
    const open = () => setPanel('devices');
    window.addEventListener('afterbeat:open-devices', open);
    return () => window.removeEventListener('afterbeat:open-devices', open);
  }, []);
  const toggles = useMemo(() => ({
    settings: () => setPanel((p) => (p === 'settings' ? null : 'settings')),
    history: () => setPanel((p) => (p === 'history' ? null : 'history')),
  }), []);
  useHotkeys(toggles);
  useDrumKeys(view === 'auto');
  useMediaSession();

  // global drag & drop of files / folders
  useEffect(() => {
    let depth = 0;
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => { if (!isFiles(e)) return; depth++; setDragging(true); };
    const leave = (e: DragEvent) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
    const over = (e: DragEvent) => { if (isFiles(e)) e.preventDefault(); };
    const drop = async (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault(); depth = 0; setDragging(false);
      const dt = e.dataTransfer!;
      try { if (await scanDropped(dt)) return; } catch { /* fall through to plain files */ }
      const files = await collectDropped(dt);
      void importFiles(files);
    };
    window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave); window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, [importFiles]);

  const close = useCallback(() => setPanel(null), []);
  const studioOpen = useStudio((s) => s.open);
  useEffect(() => { initStudio(); }, []);

  const decks = view === 'decks';
  return (
    <div className={decks ? 'ws-app flex min-h-dvh flex-col' : 'min-h-full pb-28 lg:pb-12'}>
      <header className={`z-20 border-b border-white/[0.07] ${decks ? 'bg-[#0b0e12]' : 'sticky top-0 bg-ink-950/70 backdrop-blur-xl'}`}>
        <div className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-2 sm:flex-nowrap ${decks ? '' : 'mx-auto max-w-[1240px] sm:px-8 sm:py-3'}`}>
          <Brand />
          <ViewTabs view={view} onChange={setView} />
          <div className="flex items-center gap-1 sm:gap-2">
            {!decks && <SessionTimer />}
            <AutopilotButton />
            {decks && <Guard name="autopilot status" inline><AutopilotBar /></Guard>}
            {!decks && hasTracks && (
              <button onClick={async () => importFiles(await pickFiles())} className="hidden h-9 shrink-0 items-center gap-1.5 rounded-full bg-lime px-4 text-[13px] font-semibold text-ink-950 transition hover:brightness-110 active:scale-95 xl:flex">
                <PlusIcon size={16} /> Import
              </button>
            )}
            <button onClick={() => setPanel('fetch')} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-white/70 ring-1 ring-white/10 transition hover:bg-white/10 hover:text-white" title="Get music from YouTube (extra)"><DownloadIcon size={16} /><span className="hidden xl:inline">Get music</span></button>
            {!decks && <button onClick={() => setPanel('music')} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-white/80 ring-1 ring-white/15 transition hover:bg-white/10 hover:text-white" title="Every song, with how well it mixes with what is playing"><MusicIcon size={16} /><span className="hidden xl:inline">All music</span></button>}
            {!decks && <button onClick={() => openStudio()} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-white/80 ring-1 ring-white/15 transition hover:bg-white/10 hover:text-white" title="Effects, drums, pads, DJ tags and mix personalities (Auto DJ)" id="studio-btn"><SparkIcon size={16} /><span className="hidden xl:inline">Studio</span></button>}
            <DevicesButton onClick={() => setPanel('devices')} />
            <button onClick={() => setPanel('history')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/65 transition hover:bg-white/10 hover:text-white" aria-label="Mix history" title="Mix history (H)"><HistoryIcon size={19} /></button>
            <ThemeButton />
            <button onClick={() => setPanel('settings')} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/65 transition hover:bg-white/10 hover:text-white" aria-label="Settings" title="Settings (,)"><GearIcon size={19} /></button>
          </div>
        </div>
      </header>

      <ReconnectBanner />
      {decks && hydrated && <Guard name="DJ workstation" inline><Workstation /></Guard>}

      {!decks && (
        <main className="mx-auto w-full max-w-[1240px] px-4 pt-6 sm:px-8 sm:pt-10">
          {!hydrated ? null : !hasTracks ? (
            <Guard name="start screen"><Hero /></Guard>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(340px,430px)_minmax(0,1fr)] lg:gap-14">
              <div className="min-w-0 lg:sticky lg:top-[88px] lg:self-start"><Guard name="player"><Player /></Guard></div>
              <div className="min-w-0"><Guard name="playlist"><Playlist /></Guard></div>
            </div>
          )}
        </main>
      )}

      {hasTracks && view === 'auto' && <Guard name="mini player"><MiniBar /></Guard>}
      {hasTracks && view === 'auto' && <Guard name="drums"><DrumStrip /></Guard>}
      <Toast />

      <Guard name="import window"><ImportDialog /></Guard>
      <Drawer open={panel === 'settings'} onClose={close} title="Settings"><Suspense fallback={null}><SettingsPanel /></Suspense></Drawer>
      <Drawer open={panel === 'music'} onClose={close} title="All music" wide modeless><Guard name="library"><AllMusic /></Guard></Drawer>
      <Drawer open={studioOpen} onClose={() => setStudio({ open: false })} title="Studio" wide modeless><Guard name="studio"><Suspense fallback={null}><StudioPanel /></Suspense></Guard></Drawer>
      <Drawer open={panel === 'devices'} onClose={close} title="Audio devices"><Suspense fallback={null}><DevicesPanel /></Suspense></Drawer>
      <Drawer open={panel === 'fetch'} onClose={close} title="Get music"><Suspense fallback={null}><FetchPanel /></Suspense></Drawer>
      <Drawer open={panel === 'history'} onClose={close} title="Mix history"><Guard name="history"><Suspense fallback={null}><HistoryPanel /></Suspense></Guard></Drawer>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-ink-950/80 backdrop-blur-md">
          <div className="flex flex-col items-center gap-4 rounded-[32px] border-2 border-dashed border-white/50 px-16 py-14 text-white">
            <UploadIcon size={44} />
            <div className="font-display text-2xl font-semibold">{decks ? 'Drop on a deck to load it, or anywhere to import' : 'Drop to import'}</div>
            <div className="text-sm text-white/50">Songs or whole folders</div>
          </div>
        </div>
      )}
    </div>
  );
}

function ThemeButton() {
  const light = useTheme((s) => s.theme === 'light');
  const toggle = useTheme((s) => s.toggle);
  return (
    <button onClick={toggle} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/65 transition hover:bg-white/10 hover:text-white" aria-label={light ? 'Switch to dark theme' : 'Switch to light theme'} title={light ? 'Dark theme' : 'Light theme'}>
      {light
        ? <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        : <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  );
}
