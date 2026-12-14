/** Client for the Music Fetcher API (server/index.mjs), served by the same dev server as the app. */
export const HELPER = ''; // same server as the app

export interface HelperStatus { ok: boolean; ytdlp: string | null; ffmpeg: string | null; defaultFolder: string; platform: string }
export interface SearchResult { id: string; url: string; title: string; channel: string; duration: number; thumbnail: string }
export interface JobEvent { id: string; status: 'starting' | 'downloading' | 'converting' | 'done' | 'error'; percent: number; title: string; file: string | null; error: string | null }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(HELPER + path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error || `Helper error ${r.status}`);
  return j as T;
}
const post = <T,>(path: string, body: unknown) => call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const fetcher = {
  status: () => call<HelperStatus>('/api/status'),
  pickFolder: () => post<{ folder: string | null }>('/api/pick-folder', {}),
  search: (query: string) => post<{ results: SearchResult[] }>('/api/search', { query }),
  download: (url: string, folder: string) => post<{ id: string }>('/api/download', { url, folder }),
  library: (folder: string) => call<{ folder: string; files: { name: string; size: number; modified: number }[] }>(`/api/library?folder=${encodeURIComponent(folder)}`),
  async fetchFile(folder: string, name: string, modified: number): Promise<File> {
    const r = await fetch(`${HELPER}/api/file?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error('Could not read the saved file.');
    const blob = await r.blob();
    return new File([blob], name, { type: blob.type, lastModified: Math.round(modified) }); // stable mtime → duplicates are recognised
  },
  /** Subscribe to progress of a job. Returns an unsubscribe function. */
  watch(id: string, cb: (e: JobEvent) => void): () => void {
    const es = new EventSource(`${HELPER}/api/progress?id=${encodeURIComponent(id)}`);
    es.onmessage = (m) => { const e = JSON.parse(m.data) as JobEvent; cb(e); if (e.status === 'done' || e.status === 'error') es.close(); };
    es.onerror = () => es.close();
    return () => es.close();
  },
};
