/**
 * Turns a folder layout into DUMMY BEAT collections and genres. Pure, so it is unit-tested.
 *
 *   mode 'parents'    Music/Party Songs/Amapiano/x.mp3   → collection "Party Songs", genre "Amapiano"
 *   mode 'collection' Party Songs/Amapiano/x.mp3 (picked "Party Songs") → collection "Party Songs", genre "Amapiano"
 *
 * `dirs` are the folders between the chosen folder and the file (the chosen folder's own name and the file name are not
 * included). Original names and case are preserved; only stray whitespace is trimmed.
 */
export type ReadMode = 'parents' | 'collection';
export interface Org { collection: string; category: string; folder: string }

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

export function classifyPath(rootName: string, dirs: string[], mode: ReadMode): Org {
  const d = dirs.map(tidy).filter(Boolean);
  if (mode === 'parents') {
    if (!d.length) return { collection: tidy(rootName) || 'Library', category: '', folder: '' };
    return { collection: d[0], category: d[1] ?? '', folder: d.slice(1).join('/') };
  }
  return { collection: tidy(rootName) || 'Library', category: d[0] ?? '', folder: d.join('/') };
}

/** Pick the likelier reading: if any file sits two or more folders deep, the chosen folder is a parent of collections. */
export function suggestMode(depths: number[]): ReadMode {
  return depths.some((n) => n >= 2) ? 'parents' : 'collection';
}

/** Names of the collections / categories a scan would create, with counts (for the import preview). */
export function previewOrg(rootName: string, all: string[][], mode: ReadMode): { collection: string; count: number; genres: { name: string; count: number }[] }[] {
  const byC = new Map<string, { count: number; g: Map<string, number> }>();
  for (const dirs of all) {
    const o = classifyPath(rootName, dirs, mode);
    const c = byC.get(o.collection) ?? { count: 0, g: new Map() };
    c.count++;
    if (o.category) c.g.set(o.category, (c.g.get(o.category) ?? 0) + 1);
    byC.set(o.collection, c);
  }
  return [...byC.entries()].map(([collection, v]) => ({ collection, count: v.count, genres: [...v.g.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count) })).sort((a, b) => b.count - a.count);
}

/** Formats we can't decode in a browser, reported separately from "not music at all". */
export const KNOWN_UNSUPPORTED_AUDIO = /\.(wma|ape|wv|mpc|aiff?|amr|ra|rm|dsf|dff|mka|ac3|dts)$/i;
export const SUPPORTED_AUDIO = /\.(mp3|wav|wave|m4a|aac|ogg|oga|opus|flac|mp4)$/i;
const IGNORED = /(^|\/)(\.|desktop\.ini$|thumbs\.db$|\$)/i;

export type FileKind = 'audio' | 'unsupported-audio' | 'other' | 'ignored';
export function kindOf(name: string): FileKind {
  if (IGNORED.test(name)) return 'ignored';
  if (SUPPORTED_AUDIO.test(name)) return 'audio';
  if (KNOWN_UNSUPPORTED_AUDIO.test(name)) return 'unsupported-audio';
  return 'other';
}
