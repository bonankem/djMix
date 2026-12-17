/**
 * Waveform data computed from the decoded audio of the loaded file (nothing simulated): for every 5 ms slice the
 * peak level, plus the peak of three frequency bands (bass / mids / highs) so the display can colour by content.
 */
export const WAVE_PPS = 200; // peaks per second

export interface Waveform {
  pps: number;
  n: number;
  duration: number;
  /** overall peak per slice, 0..1 (normalised to the loudest slice of the file) */
  peak: Float32Array;
  lo: Float32Array;
  mid: Float32Array;
  hi: Float32Array;
}

/**
 * Chunked so the interface keeps painting while a long file is processed. Returns null when `cancelled()` turns true
 * (a newer track was loaded onto the deck meanwhile).
 */
export async function computeWaveform(buf: AudioBuffer, cancelled: () => boolean): Promise<Waveform | null> {
  const sr = buf.sampleRate;
  const hop = Math.max(1, Math.floor(sr / WAVE_PPS));
  const n = Math.floor(buf.length / hop);
  const peak = new Float32Array(n), lo = new Float32Array(n), mid = new Float32Array(n), hi = new Float32Array(n);
  const chs: Float32Array[] = [];
  for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  const nch = chs.length || 1;
  const a1 = 1 - Math.exp((-2 * Math.PI * 200) / sr); // ~200 Hz: bass
  const a2 = 1 - Math.exp((-2 * Math.PI * 2500) / sr); // ~2.5 kHz: mids / highs split
  let l1 = 0, l1b = 0, l2 = 0;
  let b = 0;
  let max = 0;
  while (b < n) {
    const stop = performance.now() + 7;   // short slices: a 60 fps frame is 16 ms, so the screen keeps up while the next song is being prepared
    while (b < n && performance.now() < stop) {
      let p = 0, pl = 0, pm = 0, ph = 0;
      const s0 = b * hop;
      for (let i = 0; i < hop; i++) {
        let x = 0;
        for (let c = 0; c < nch; c++) x += chs[c][s0 + i];
        x /= nch;
        l1 += a1 * (x - l1); l1b += a1 * (l1 - l1b); // two poles for a steeper bass band
        l2 += a2 * (x - l2);
        const ax = Math.abs(x), alo = Math.abs(l1b), amid = Math.abs(l2 - l1b), ahi = Math.abs(x - l2);
        if (ax > p) p = ax;
        if (alo > pl) pl = alo;
        if (amid > pm) pm = amid;
        if (ahi > ph) ph = ahi;
      }
      peak[b] = p; lo[b] = pl; mid[b] = pm; hi[b] = ph;
      if (p > max) max = p;
      b++;
    }
    if (cancelled()) return null;
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  if (max > 0) {
    const k = 1 / max;
    for (let i = 0; i < n; i++) {
      peak[i] *= k;
      lo[i] = Math.min(peak[i], lo[i] * k);
      mid[i] = Math.min(peak[i], mid[i] * k);
      hi[i] = Math.min(peak[i], hi[i] * k);
    }
  }
  return { pps: WAVE_PPS, n, duration: buf.duration, peak, lo, mid, hi };
}
