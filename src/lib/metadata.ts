/** Tiny, dependency-free tag readers: ID3v2 (MP3), MP4/M4A atoms, Ogg Vorbis/Opus comments. */
export interface Meta { title?: string; artist?: string; album?: string; genre?: string; picture?: Blob }

const dec = (enc: string) => new TextDecoder(enc, { fatal: false });
const clean = (s: string) => s.replace(/\u0000/g, '').trim();

function decodeText(b: Uint8Array, enc: number): string {
  if (enc === 1) {
    if (b[0] === 0xff && b[1] === 0xfe) return clean(dec('utf-16le').decode(b.subarray(2)));
    if (b[0] === 0xfe && b[1] === 0xff) return clean(dec('utf-16be').decode(b.subarray(2)));
    return clean(dec('utf-16le').decode(b));
  }
  if (enc === 2) return clean(dec('utf-16be').decode(b));
  if (enc === 3) return clean(dec('utf-8').decode(b));
  return clean(dec('windows-1252').decode(b));
}

function cleanGenre(g: string): string {
  const m = /^\((\d+)\)\s*(.*)$/.exec(g);
  if (m) return m[2] || '';
  return /^\d+$/.test(g) ? '' : g;
}

const syncsafe = (b: Uint8Array, o: number) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

async function readId3(file: File, head: Uint8Array): Promise<Meta> {
  const ver = head[3];
  const size = syncsafe(head, 6);
  const buf = new Uint8Array(await file.slice(10, 10 + Math.min(size, 16 * 1024 * 1024)).arrayBuffer());
  const out: Meta = {};
  let pos = 0;
  if (head[5] & 0x40 && ver >= 3) {
    const ext = ver === 4 ? syncsafe(buf, 0) : u32(buf, 0) + 4;
    pos = ext;
  }
  const hdr = ver === 2 ? 6 : 10;
  while (pos + hdr <= buf.length) {
    const id = String.fromCharCode(...buf.subarray(pos, pos + (ver === 2 ? 3 : 4)));
    if (!id.trim() || buf[pos] === 0) break;
    const fsz = ver === 2 ? (buf[pos + 3] << 16) | (buf[pos + 4] << 8) | buf[pos + 5] : ver === 4 ? syncsafe(buf, pos + 4) : u32(buf, pos + 4);
    const start = pos + hdr;
    const end = start + fsz;
    if (fsz <= 0 || end > buf.length) break;
    const d = buf.subarray(start, end);
    const text = () => decodeText(d.subarray(1), d[0]);
    switch (id) {
      case 'TIT2': case 'TT2': out.title = text(); break;
      case 'TPE1': case 'TP1': out.artist = text(); break;
      case 'TALB': case 'TAL': out.album = text(); break;
      case 'TCON': case 'TCO': out.genre = cleanGenre(text()); break;
      case 'APIC': case 'PIC': {
        if (out.picture) break;
        const enc = d[0];
        let i = 1;
        let mime = 'image/jpeg';
        if (id === 'PIC') { mime = /png/i.test(String.fromCharCode(...d.subarray(1, 4))) ? 'image/png' : 'image/jpeg'; i = 4; }
        else { const z = d.indexOf(0, i); mime = String.fromCharCode(...d.subarray(i, z)) || 'image/jpeg'; i = z + 1; }
        i += 1; // picture type
        if (enc === 1 || enc === 2) { while (i + 1 < d.length && !(d[i] === 0 && d[i + 1] === 0)) i += 2; i += 2; }
        else { while (i < d.length && d[i] !== 0) i++; i += 1; }
        if (mime === 'image/jpg') mime = 'image/jpeg';
        if (i < d.length) out.picture = new Blob([d.slice(i)], { type: mime });
        break;
      }
    }
    pos = end;
  }
  return out;
}

async function readMp4(file: File): Promise<Meta> {
  let off = 0;
  let moov: Uint8Array | null = null;
  while (off + 8 <= file.size) {
    const h = new Uint8Array(await file.slice(off, off + 16).arrayBuffer());
    let size = u32(h, 0);
    const type = String.fromCharCode(...h.subarray(4, 8));
    let hl = 8;
    if (size === 1) { size = u32(h, 8) * 4294967296 + u32(h, 12); hl = 16; }
    else if (size === 0) size = file.size - off;
    if (size < 8) break;
    if (type === 'moov') {
      if (size > 48 * 1024 * 1024) break;
      moov = new Uint8Array(await file.slice(off + hl, off + size).arrayBuffer());
      break;
    }
    off += size;
  }
  const out: Meta = {};
  if (!moov) return out;
  const children = (b: Uint8Array, s: number, e: number) => {
    const list: { type: string; s: number; e: number }[] = [];
    let p = s;
    while (p + 8 <= e) {
      const sz = u32(b, p);
      if (sz < 8 || p + sz > e) break;
      list.push({ type: String.fromCharCode(...b.subarray(p + 4, p + 8)), s: p + 8, e: p + sz });
      p += sz;
    }
    return list;
  };
  const find = (b: Uint8Array, s: number, e: number, path: string[], skipMeta = false): { s: number; e: number } | null => {
    for (const c of children(b, s, e)) {
      if (c.type === path[0]) {
        const cs = c.type === 'meta' && !skipMeta ? c.s + 4 : c.s;
        return path.length === 1 ? { s: cs, e: c.e } : find(moov!, cs, c.e, path.slice(1));
      }
    }
    return null;
  };
  const ilst = find(moov, 0, moov.length, ['udta', 'meta', 'ilst']);
  if (!ilst) return out;
  for (const item of children(moov, ilst.s, ilst.e)) {
    const data = children(moov, item.s, item.e).find((c) => c.type === 'data');
    if (!data) continue;
    const payload = moov.subarray(data.s + 8, data.e);
    const flag = u32(moov, data.s) & 0xffffff;
    switch (item.type) {
      case '\u00a9nam': out.title = clean(dec('utf-8').decode(payload)); break;
      case '\u00a9ART': out.artist = clean(dec('utf-8').decode(payload)); break;
      case '\u00a9alb': out.album = clean(dec('utf-8').decode(payload)); break;
      case '\u00a9gen': out.genre = clean(dec('utf-8').decode(payload)); break;
      case 'covr': out.picture = new Blob([payload.slice()], { type: flag === 14 ? 'image/png' : 'image/jpeg' }); break;
    }
  }
  return out;
}

async function readOgg(file: File): Promise<Meta> {
  const b = new Uint8Array(await file.slice(0, 128 * 1024).arrayBuffer());
  const find = (needle: string) => {
    const n = Array.from(needle, (c) => c.charCodeAt(0));
    outer: for (let i = 0; i < b.length - n.length; i++) {
      for (let j = 0; j < n.length; j++) if (b[i + j] !== n[j]) continue outer;
      return i;
    }
    return -1;
  };
  let p = find('OpusTags');
  if (p >= 0) p += 8;
  else { p = find('\u0003vorbis'); if (p >= 0) p += 7; }
  const out: Meta = {};
  if (p < 0) return out;
  const le32 = (o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  p += 4 + le32(p);
  const count = le32(p); p += 4;
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = le32(p); p += 4;
    if (p + len > b.length) break;
    const s = dec('utf-8').decode(b.subarray(p, p + len));
    p += len;
    const eq = s.indexOf('=');
    if (eq < 0) continue;
    const k = s.slice(0, eq).toUpperCase(), v = s.slice(eq + 1).trim();
    if (k === 'TITLE') out.title = v;
    else if (k === 'ARTIST') out.artist = v;
    else if (k === 'ALBUM') out.album = v;
    else if (k === 'GENRE') out.genre = v;
  }
  return out;
}

export async function readMetadata(file: File): Promise<Meta> {
  try {
    const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const tag = String.fromCharCode(...head.subarray(0, 3));
    if (tag === 'ID3') return await readId3(file, head);
    if (String.fromCharCode(...head.subarray(4, 8)) === 'ftyp') return await readMp4(file);
    if (String.fromCharCode(...head.subarray(0, 4)) === 'OggS') return await readOgg(file);
  } catch (e) {
    console.warn('[afterbeat] tag read failed', e);
  }
  return {};
}

export async function resizeArtwork(blob: Blob, max = 360): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s));
    c.height = Math.max(1, Math.round(bmp.height * s));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.82);
  } catch {
    return undefined;
  }
}

/** Fast duration probe via a detached media element — no decoding of the whole file. */
export function probeDuration(file: Blob): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = 'metadata';
    const done = (d: number) => { a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); resolve(d); };
    const t = setTimeout(() => done(0), 8000);
    a.onloadedmetadata = () => { clearTimeout(t); done(isFinite(a.duration) ? a.duration : 0); };
    a.onerror = () => { clearTimeout(t); done(0); };
    a.src = url;
  });
}
