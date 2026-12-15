import { useCallback, useEffect, useRef, useState } from 'react';
import { fetcher, type HelperStatus, type JobEvent, type SearchResult } from '../lib/fetcher';
import { fmtTime } from '../lib/format';
import { useStore } from '../store/useStore';
import { FolderIcon, PlusIcon } from './Icons';

const FOLDER_KEY = 'afterbeat.fetchFolder';
const ACK_KEY = 'afterbeat.fetchAck';

export function FetchPanel() {
  const importFiles = useStore((s) => s.importFiles);
  const notify = useStore((s) => s.notify);
  const [status, setStatus] = useState<HelperStatus | null | 'offline'>(null);
  const [folder, setFolder] = useState(localStorage.getItem(FOLDER_KEY) ?? '');
  const [ack, setAck] = useState(localStorage.getItem(ACK_KEY) === '1');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [err, setErr] = useState('');
  const [jobs, setJobs] = useState<Record<string, JobEvent & { key: string }>>({});
  const unsubs = useRef<(() => void)[]>([]);

  const refresh = useCallback(async () => {
    try {
      const s = await fetcher.status();
      setStatus(s);
      setFolder((f) => f || s.defaultFolder);
    } catch { setStatus('offline'); }
  }, []);
  useEffect(() => { void refresh(); const u = unsubs.current; return () => u.forEach((f) => f()); }, [refresh]);
  useEffect(() => { if (folder) localStorage.setItem(FOLDER_KEY, folder); }, [folder]);

  const ready = status && status !== 'offline' && status.ytdlp && status.ffmpeg;

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true); setErr('');
    try { setResults((await fetcher.search(q)).results); } catch (x) { setErr((x as Error).message); }
    setBusy(false);
  };

  const download = async (r: { url: string; title: string; id: string }) => {
    setErr('');
    try {
      const { id } = await fetcher.download(r.url, folder);
      setJobs((j) => ({ ...j, [r.id]: { id, key: r.id, status: 'starting', percent: 0, title: r.title, file: null, error: null } }));
      unsubs.current.push(fetcher.watch(id, async (ev) => {
        setJobs((j) => ({ ...j, [r.id]: { ...ev, key: r.id, title: ev.title || r.title } }));
        if (ev.status === 'done' && ev.file) {
          try {
            const lib = await fetcher.library(folder);
            const info = lib.files.find((f) => f.name === ev.file);
            const file = await fetcher.fetchFile(folder, ev.file, info?.modified ?? Date.now());
            await importFiles([file]);
            notify(`Added “${ev.title || ev.file}” to your set.`);
          } catch (x) { notify((x as Error).message, 'error'); }
        }
      }));
    } catch (x) { setErr((x as Error).message); }
  };

  const importFolder = async () => {
    try {
      const lib = await fetcher.library(folder);
      if (!lib.files.length) { notify('No audio files in that folder yet.'); return; }
      const files = await Promise.all(lib.files.map((f) => fetcher.fetchFile(folder, f.name, f.modified)));
      await importFiles(files);
    } catch (x) { notify((x as Error).message, 'error'); }
  };

  const browse = async () => { try { const { folder: f } = await fetcher.pickFolder(); if (f) setFolder(f); } catch (x) { setErr((x as Error).message); } };

  if (status === null) return <p className="text-sm text-white/50">Checking for the helper…</p>;

  return (
    <div className="space-y-5">
      <p className="rounded-xl bg-amber-400/[0.07] p-3.5 text-xs leading-relaxed text-amber-100/80 ring-1 ring-amber-300/20">
        Only fetch audio you own or have permission to use — your own uploads, Creative Commons or royalty-free music.
        Downloading other people's content can break YouTube's Terms of Service and copyright law.
      </p>

      {status === 'offline' && (
        <div className="space-y-2 rounded-2xl bg-white/[0.03] p-4 text-sm ring-1 ring-white/[0.07]">
          <b>Music Fetcher isn't available here.</b>
          <p className="text-white/55">It runs inside the DUMMY BEAT dev server. Open the app with <code className="font-mono text-lime">npm run dev</code> (or <code className="font-mono text-lime">npm run preview</code>) and try again.</p>
          <button onClick={() => void refresh()} className="rounded-full bg-lime px-4 py-2 text-[13px] font-semibold text-ink-950">Retry</button>
        </div>
      )}

      {status !== 'offline' && !ready && (
        <div className="space-y-2 rounded-2xl bg-white/[0.03] p-4 text-sm ring-1 ring-white/[0.07]">
          <b>Missing tools</b>
          <ul className="text-white/60">
            <li>yt-dlp: {status.ytdlp ? `✓ ${status.ytdlp}` : '✗ not found'}</li>
            <li>ffmpeg: {status.ffmpeg ? '✓ found' : '✗ not found'}</li>
          </ul>
          <pre className="overflow-x-auto rounded-lg bg-black/50 p-3 font-mono text-xs text-lime">{status.platform === 'win32' ? 'winget install yt-dlp.yt-dlp\nwinget install Gyan.FFmpeg' : status.platform === 'darwin' ? 'brew install yt-dlp ffmpeg' : 'pipx install yt-dlp   # and install ffmpeg'}</pre>
          <button onClick={() => void refresh()} className="rounded-full bg-lime px-4 py-2 text-[13px] font-semibold text-ink-950">Check again</button>
        </div>
      )}

      {ready && (
        <>
          <div>
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.16em] text-white/60">Save to folder</label>
            <div className="flex gap-2">
              <input value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} type="text" className="min-w-0 flex-1 rounded-xl bg-black/40 px-3 py-2.5 font-mono text-xs ring-1 ring-white/10 focus:outline-none focus:ring-lime/60" aria-label="Folder path" />
              <button onClick={() => void browse()} className="flex items-center gap-1.5 rounded-xl bg-white/[0.07] px-3.5 text-[13px] font-medium ring-1 ring-white/10 hover:bg-white/10"><FolderIcon size={16} />Browse</button>
            </div>
            <button onClick={() => void importFolder()} className="mt-2 text-xs text-lime/90 hover:underline">Add everything already in this folder to my set →</button>
          </div>

          <label className="flex items-start gap-2.5 text-xs leading-relaxed text-white/60">
            <input type="checkbox" checked={ack} onChange={(e) => { setAck(e.target.checked); localStorage.setItem(ACK_KEY, e.target.checked ? '1' : '0'); }} className="mt-0.5 accent-[#b6ff3b]" />
            I have the right to download and use the audio I fetch.
          </label>

          <form onSubmit={search} className="flex gap-2">
            <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Search YouTube, or paste a link" className="min-w-0 flex-1 rounded-xl bg-black/40 px-3.5 py-2.5 text-sm ring-1 ring-white/10 placeholder:text-white/60 focus:outline-none focus:ring-lime/60" aria-label="Search" />
            <button disabled={busy || !q.trim()} className="rounded-xl bg-lime px-4 text-[13px] font-semibold text-ink-950 disabled:opacity-40">{busy ? '…' : 'Search'}</button>
          </form>
          {/^https?:\/\//i.test(q.trim()) && (
            <button disabled={!ack} onClick={() => void download({ url: q.trim(), title: q.trim(), id: 'url:' + q.trim() })} className="flex items-center gap-1.5 text-xs text-lime disabled:opacity-40"><PlusIcon size={14} />Download this link</button>
          )}
          {err && <p role="alert" className="text-xs text-red-300">{err}</p>}

          <ul className="space-y-2">
            {results.map((r) => {
              const j = jobs[r.id];
              return (
                <li key={r.id} className="flex items-center gap-3 rounded-xl bg-white/[0.03] p-2 ring-1 ring-white/[0.06]">
                  <img src={r.thumbnail} alt="" className="h-12 w-20 shrink-0 rounded-lg bg-ink-700 object-cover" loading="lazy" referrerPolicy="no-referrer" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{r.title}</div>
                    <div className="truncate text-xs text-white/60">{r.channel}{r.duration ? ` · ${fmtTime(r.duration)}` : ''}</div>
                    {j && <div className="mt-1 h-1 overflow-hidden rounded bg-white/10"><div className={`h-full ${j.status === 'error' ? 'bg-red-400' : 'bg-lime'}`} style={{ width: `${j.status === 'error' ? 100 : j.percent}%` }} /></div>}
                    {j?.status === 'error' && <div className="mt-1 text-[11px] text-red-300">{j.error}</div>}
                  </div>
                  <button
                    disabled={!ack || (!!j && j.status !== 'error')}
                    onClick={() => void download(r)}
                    className="shrink-0 rounded-full bg-white/[0.08] px-3.5 py-2 text-xs font-medium ring-1 ring-white/10 hover:bg-lime hover:text-ink-950 disabled:opacity-40 disabled:hover:bg-white/[0.08] disabled:hover:text-white"
                  >
                    {!j ? 'Get' : j.status === 'done' ? 'Added ✓' : j.status === 'error' ? 'Retry' : j.status === 'converting' ? 'Converting…' : `${Math.round(j.percent)}%`}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="text-[11.5px] leading-relaxed text-white/60">Saved as MP3 with title, artist and cover art in your folder, then added to your set and analysed like any other track. Files stay on this computer.</p>
        </>
      )}
    </div>
  );
}
