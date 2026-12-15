/**
 * Is a freshly loaded media element believable? Returns a reason when it is not (truncated / empty / wrong length).
 * `expected` is the duration measured when the song was analysed (0 = never measured). Pure, so it is unit-tested.
 */
export function mediaProblem(elementDuration: number, expected: number): string | null {
  if (!Number.isFinite(elementDuration) || elementDuration <= 0) return 'This file has no playable audio.';
  if (elementDuration < 0.2) return 'This file is cut short (almost no audio left in it).';
  // VBR files without a header can be mis-estimated by some percent: only a clearly short file is treated as broken
  if (Number.isFinite(expected) && expected > 2 && elementDuration < expected * 0.5 - 1) return 'This file is cut short — only part of the song is there. Re-import it.';
  return null;
}
