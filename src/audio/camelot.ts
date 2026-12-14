const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** tonic: 0=C … 11=B. Returns Camelot code such as "8A". */
export function toCamelot(tonic: number, minor: boolean): string {
  const majorTonic = minor ? (tonic + 3) % 12 : tonic;
  const n = ((majorTonic * 7) % 12 + 7) % 12 + 1;
  return `${n}${minor ? 'A' : 'B'}`;
}

export function keyName(tonic: number, minor: boolean): string {
  return `${NOTE_NAMES[tonic]} ${minor ? 'minor' : 'major'}`;
}

function parse(c: string): { n: number; m: 'A' | 'B' } | null {
  const mm = /^(\d{1,2})([AB])$/.exec(c);
  if (!mm) return null;
  return { n: Number(mm[1]), m: mm[2] as 'A' | 'B' };
}

/**
 * Harmonic distance on the Camelot wheel. 0 = same key, 1 = adjacent / relative (smooth mix),
 * 2 = two steps (still usable), >=3 = clashing. Unknown key → null.
 */
export function camelotDistance(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return null;
  let step = Math.abs(pa.n - pb.n);
  step = Math.min(step, 12 - step);
  const modeDiff = pa.m !== pb.m ? 1 : 0;
  if (modeDiff && step === 0) return 1; // relative major/minor
  return step + modeDiff;
}
