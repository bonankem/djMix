import type { Analysis } from '../../types';

/** Longest file we decode for analysis (decoded PCM is held briefly in memory). */
export const MAX_ANALYSIS_SECONDS = 25 * 60;
const ANALYSIS_RATE = 22050;

let worker: Worker | null = null;
const pending = new Map<string, { resolve: (a: Analysis) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: string; analysis?: Analysis; error?: string }>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.analysis) p.resolve(e.data.analysis);
    else p.reject(new Error(e.data.error ?? 'Analysis failed'));
  };
  worker.onerror = (e) => {
    for (const [, p] of pending) p.reject(new Error(e.message || 'Analysis worker crashed'));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/**
 * Decode the file once at a reduced sample rate, hand the mono PCM to a worker, and discard it.
 * Nothing is kept in memory afterwards except the small Analysis object.
 */
export async function analyseFile(id: string, file: Blob): Promise<{ analysis: Analysis; duration: number }> {
  const bytes = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, ANALYSIS_RATE);
  let decoded: AudioBuffer;
  try {
    decoded = await ctx.decodeAudioData(bytes);
  } catch {
    throw new Error('This file could not be decoded by your browser.');
  }
  const duration = decoded.duration;
  if (duration > MAX_ANALYSIS_SECONDS) throw new Error('TOO_LONG');
  const n = decoded.length;
  const mono = new Float32Array(n);
  const ch = decoded.numberOfChannels;
  for (let c = 0; c < ch; c++) {
    const d = decoded.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }
  decoded = null as unknown as AudioBuffer;
  const analysis = await new Promise<Analysis>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, samples: mono, sampleRate: ANALYSIS_RATE }, [mono.buffer]);
  });
  return { analysis, duration };
}
