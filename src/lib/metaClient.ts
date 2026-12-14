export interface MetaResult { id: string; title?: string; artist?: string; album?: string; genre?: string; thumb?: string; error?: string }

let worker: Worker | null = null;
const pending = new Map<string, { resolve: (m: MetaResult) => void; t: number }>();

function get(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL('./meta.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<MetaResult>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id); clearTimeout(p.t);
    p.resolve(e.data);
  };
  w.onerror = () => {
    for (const [id, p] of pending) { clearTimeout(p.t); p.resolve({ id, error: 'tag reader crashed' }); }
    pending.clear(); w.terminate(); if (worker === w) worker = null;
  };
  worker = w;
  return w;
}

/** Read tags + thumbnail in the worker. Never rejects: failures come back as `{ error }` so one bad file can't stop a folder. */
export function readTags(id: string, file: File): Promise<MetaResult> {
  return new Promise((resolve) => {
    const t = window.setTimeout(() => { pending.delete(id); resolve({ id, error: 'timed out reading tags' }); }, 20000);
    pending.set(id, { resolve, t });
    try { get().postMessage({ id, file }); } catch (e) { pending.delete(id); clearTimeout(t); resolve({ id, error: String((e as Error).message) }); }
  });
}
