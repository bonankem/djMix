import { pickAndScanFolder } from '../lib/importer';
import { useStore } from '../store/useStore';
import { pickFiles } from '../lib/picker';
import { FolderIcon, UploadIcon } from './Icons';

export function Hero() {
  const importFiles = useStore((s) => s.importFiles);
  return (
    <section className="mx-auto flex max-w-3xl flex-col items-center px-2 pb-10 pt-8 text-center sm:pt-16 ab-rise">
      <span className="rounded-full bg-lime/10 px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-lime ring-1 ring-lime/20">The automatic DJ studio</span>
      <h1 className="mt-6 font-display text-[44px] font-bold leading-[1.02] tracking-tight sm:text-7xl">
        Your music.<br />
        <span className="bg-gradient-to-r from-lime via-[#d8ff8a] to-lime bg-clip-text text-transparent">Zero DJ stress.</span>
      </h1>
      <p className="mt-6 max-w-xl text-base leading-relaxed text-white/60 sm:text-lg">
        Import your tracks and press play. DUMMY BEAT listens to every song — tempo, key, energy — then blends them together the way a DJ would.
      </p>

      <div className="mt-10 flex flex-col items-center gap-3 sm:flex-row">
        <button
          onClick={async () => importFiles(await pickFiles())}
          className="group flex items-center gap-3 rounded-full bg-lime px-8 py-4 font-display text-lg font-semibold text-ink-950 shadow-[0_14px_50px_-8px_rgba(182,255,59,0.55)] transition hover:scale-[1.03] active:scale-95"
        >
          <UploadIcon size={22} />
          Import your music
        </button>
        <button
          onClick={() => void pickAndScanFolder()}
          className="flex items-center gap-2 rounded-full px-5 py-4 text-sm font-medium text-white/70 ring-1 ring-white/12 transition hover:bg-white/[0.06] hover:text-white"
        >
          <FolderIcon size={18} /> Import a folder
        </button>
      </div>
      <p className="mt-4 text-xs text-white/60">or drop files anywhere · MP3 · WAV · M4A · AAC · OGG</p>

      <ol className="mt-14 grid w-full gap-3 text-left sm:grid-cols-3">
        {[
          ['01', 'Import', 'Pick songs or a whole folder. They never leave your device.'],
          ['02', 'Press play', 'Auto DJ orders the set and plans every transition.'],
          ['03', 'Enjoy', 'Beatmatched, EQ-swapped, phrase-aligned blends. Nothing to learn.'],
        ].map(([n, t, d]) => (
          <li key={n} className="rounded-2xl bg-white/[0.03] p-5 ring-1 ring-white/[0.06]">
            <div className="font-mono text-xs text-lime">{n}</div>
            <div className="mt-2 font-display text-lg font-semibold">{t}</div>
            <p className="mt-1 text-sm leading-relaxed text-white/50">{d}</p>
          </li>
        ))}
      </ol>
      <p className="mt-8 text-xs text-white/60">100% local — no account, no upload, no server.</p>
    </section>
  );
}
