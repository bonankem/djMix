/// <reference lib="webworker" />
import { readMetadata } from './metadata';

/**
 * Tag + artwork-thumbnail extraction off the main thread. Only the first few KB / MB of each file are read; the audio
 * is never decoded here. Result: text tags and a small (≈96 px) JPEG data URL.
 */
const THUMB = 96;

async function thumbOf(blob: Blob): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, THUMB / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    return await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(out); });
  } catch { return undefined; }
}

self.onmessage = async (e: MessageEvent<{ id: string; file: File }>) => {
  const { id, file } = e.data;
  try {
    const m = await readMetadata(file);
    const thumb = m.picture ? await thumbOf(m.picture) : undefined;
    (self as unknown as Worker).postMessage({ id, title: m.title, artist: m.artist, album: m.album, genre: m.genre, thumb });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String((err as Error)?.message ?? err) });
  }
};
