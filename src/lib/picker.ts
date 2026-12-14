import { isAudioFile } from './format';

/** Open the native file / folder chooser. Must be called from a user gesture. */
export function pickFiles(folder = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    else input.accept = 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac';
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

type FsEntry = { isFile: boolean; isDirectory: boolean; file?: (cb: (f: File) => void, err: () => void) => void; createReader?: () => { readEntries: (cb: (e: FsEntry[]) => void, err: () => void) => void } };

async function walk(entry: FsEntry, out: File[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const f = await new Promise<File | null>((r) => entry.file!(r, () => r(null)));
    if (f) out.push(f);
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise<FsEntry[]>((r) => reader.readEntries(r, () => r([])));
      if (!batch.length) break;
      for (const e of batch) await walk(e, out);
    }
  }
}

/** Files (and folders, recursively) from a drop event. */
export async function collectDropped(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const entries: FsEntry[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    const e = (item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  if (entries.length) for (const e of entries) await walk(e, out);
  else out.push(...Array.from(dt.files));
  return out.filter(isAudioFile);
}
