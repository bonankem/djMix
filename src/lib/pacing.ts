/** Grow the batch while slices are quick, shrink it when one runs long (target ≈ 15–40 ms per slice). Pure, unit-tested. */
export function nextChunkSize(current: number, sliceMs: number): number {
  const next = sliceMs > 40 ? current * 0.6 : sliceMs < 15 ? current * 1.5 : current;
  return Math.round(Math.min(200, Math.max(20, next)));
}
