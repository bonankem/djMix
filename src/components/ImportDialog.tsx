import { useLibrary } from '../store/useLibrary';
import { Drawer } from './Drawer';
import { cancelImport, canPersistFolders, closeImport, confirmImport, pickAndScanFolder, reconnect, setMode } from '../lib/importer';

const pct = (a: number, b: number) => (b > 0 ? Math.min(100, Math.round((a / b) * 100)) : 0);

/** Folder import: choose once, see what will happen, watch it run in the background, read what failed. */
export function ImportDialog() {
  const open = useLibrary((s) => s.dialogOpen);
  const j = useLibrary((s) => s.job);
  const busy = j.phase === 'importing';
  const btn = 'h-10 rounded-full px-5 text-[13px] font-semibold transition active:scale-95';
  return (
    <Drawer open={open} onClose={() => { if (!busy) closeImport(); else useLibrary.setState({ dialogOpen: false }); }} title="Import a folder" modeless>
      <div className="space-y-4 p-1 text-sm" data-testid="import-dialog">
        {j.phase === 'idle' && (
          <>
            <p className="text-white/75">Pick your main music folder once. DUMMY BEAT finds every song in it, including all subfolders, and organises them by folder. Your files are only read, never copied, moved or changed.</p>
            <button className={`${btn} bg-lime text-ink-950`} onClick={() => void pickAndScanFolder()}>Choose folder</button>
          </>
        )}
        {j.phase === 'scanning' && (
          <div role="status"><p className="text-white/80">Looking through <b>{j.rootName}</b>…</p><p className="mt-1 font-mono text-[12px] text-white/60">{j.found} files seen · {j.audio} songs so far</p></div>
        )}
        {j.phase === 'ready' && (
          <>
            <div><div className="text-base font-semibold">{j.rootName}</div>
              <p className="mt-0.5 text-white/70">{j.audio} song{j.audio === 1 ? '' : 's'} found among {j.found} files.</p></div>
            {j.audio > 0 && (
              <>
                <fieldset className="space-y-1.5">
                  <legend className="mb-1 text-[11px] uppercase tracking-wider text-white/60">How is this folder laid out?</legend>
                  {([['parents', 'It holds several collections', 'e.g. Music / Party Songs / Amapiano / song.mp3 → collection “Party Songs”, genre “Amapiano”'], ['collection', 'It is one collection', `Everything becomes “${j.rootName}”; its subfolders become genres`]] as const).map(([v, t, d]) => (
                    <label key={v} className={`flex cursor-pointer gap-3 rounded-xl p-3 ring-1 ${j.mode === v ? 'bg-lime/[0.07] ring-lime/50' : 'ring-white/10 hover:bg-white/[0.04]'}`}>
                      <input type="radio" name="mode" checked={j.mode === v} onChange={() => setMode(v)} className="mt-1 accent-[#b6ff3b]" />
                      <span><span className="block font-medium">{t}{j.suggested === v ? <span className="ml-2 text-[11px] text-lime">suggested</span> : null}</span><span className="block text-[12px] text-white/60">{d}</span></span>
                    </label>
                  ))}
                </fieldset>
                <div>
                  <div className="mb-1 text-[11px] uppercase tracking-wider text-white/60">Preview</div>
                  <ul className="max-h-56 space-y-1 overflow-y-auto rounded-xl bg-black/30 p-2 text-[12.5px]">
                    {j.preview.slice(0, 40).map((c) => (
                      <li key={c.collection}><span className="font-medium">{c.collection}</span> <span className="text-white/60">· {c.count}</span>
                        {c.genres.length > 0 && <span className="block truncate pl-3 text-white/60">{c.genres.slice(0, 6).map((g) => `${g.name} (${g.count})`).join(' · ')}</span>}</li>
                    ))}
                    {j.preview.length > 40 && <li className="text-white/60">…and {j.preview.length - 40} more collections</li>}
                  </ul>
                </div>
              </>
            )}
            {j.unsupported.length > 0 && <p className="text-[12px] text-amber-200/90">Skipping: {j.unsupported.map((u) => `${u.count} × ${u.label}`).join('; ')}</p>}
            {j.failed.length > 0 && <p className="text-[12px] text-amber-200/90">{j.failed.length} folder{j.failed.length > 1 ? 's' : ''} could not be read.</p>}
            {!canPersistFolders() && <p className="text-[12px] text-white/60">This browser can only keep the folder for this session. Your library stays, and choosing the same folder again reconnects the songs.</p>}
            {j.message && <p className="text-white/70">{j.message}</p>}
            <div className="flex gap-2">
              {j.audio > 0 && <button className={`${btn} bg-lime text-ink-950`} onClick={() => void confirmImport(j.mode)}>Import {j.audio} songs</button>}
              <button className={`${btn} ring-1 ring-white/15 hover:bg-white/10`} onClick={() => closeImport()}>Cancel</button>
            </div>
          </>
        )}
        {(busy || j.phase === 'done' || j.phase === 'cancelled' || j.phase === 'error') && (
          <div role="status" aria-live="polite" className="space-y-3">
            <div className="font-medium">{busy ? 'Importing' : j.phase === 'done' ? 'Import finished' : j.phase === 'cancelled' ? 'Import stopped' : 'Import problem'} · {j.rootName}</div>
            <Bar label={`Adding songs ${j.indexed} / ${j.audio}`} value={pct(j.indexed, j.audio)} />
            <Bar label={`Reading tags & duration ${Math.min(j.metaDone, j.metaTotal)} / ${j.metaTotal}`} value={pct(j.metaDone, j.metaTotal)} />
            <p className="font-mono text-[12px] text-white/70">{j.added} added · {j.dupes} duplicates skipped{j.relinked ? ` · ${j.relinked} reconnected` : ''} · {j.failed.length} failed</p>
            {j.message && <p className="text-white/80">{j.message}</p>}
            <p className="text-[12px] text-white/60">You can close this and keep using the app. Songs are analysed in the background and never interrupt what is playing.</p>
            {j.failed.length > 0 && (
              <details className="rounded-xl bg-black/30 p-2 text-[12px]"><summary className="cursor-pointer text-amber-200/90">Show {j.failed.length} problem{j.failed.length > 1 ? 's' : ''}</summary>
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">{j.failed.map((f, i) => <li key={i} className="break-all"><span className="text-white/80">{f.path}</span> <span className="text-white/60">— {f.reason}</span></li>)}</ul></details>
            )}
            {j.unsupported.length > 0 && <p className="text-[12px] text-white/60">Not imported: {j.unsupported.map((u) => `${u.count} × ${u.label}`).join('; ')}</p>}
            <div className="flex gap-2">
              {busy ? <button className={`${btn} ring-1 ring-white/15 hover:bg-white/10`} onClick={cancelImport}>Stop import</button>
                : <><button className={`${btn} bg-lime text-ink-950`} onClick={() => closeImport()}>Done</button>
                  <button className={`${btn} ring-1 ring-white/15 hover:bg-white/10`} onClick={() => { closeImport(); useLibrary.setState({ dialogOpen: true }); void pickAndScanFolder(); }}>Add another folder</button></>}
            </div>
          </div>
        )}
      </div>
    </Drawer>
  );
}

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div><div className="mb-1 flex justify-between text-[12px] text-white/70"><span>{label}</span><span className="font-mono">{value}%</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-lime transition-[width] duration-300" style={{ width: `${value}%` }} /></div></div>
  );
}

/** Shown after a reload when the browser needs to be told again that it may read the music folder. */
export function ReconnectBanner() {
  const need = useLibrary((s) => s.needsReconnect);
  if (!need) return null;
  return (
    <div role="alert" className="mx-auto mt-2 flex max-w-[1240px] flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-400/10 px-4 py-2.5 text-sm ring-1 ring-amber-300/30">
      <span className="text-white/80">Your library is here, but the browser needs your OK before it can read the music folder again.</span>
      <button onClick={() => void reconnect()} className="h-9 rounded-full bg-lime px-4 text-[13px] font-semibold text-ink-950 active:scale-95">Reconnect</button>
    </div>
  );
}
