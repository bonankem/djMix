import { FFT } from './fft';
import { ANALYSIS_VERSION, CURVE_STEP, WAVE_BUCKETS, type Analysis } from '../../types';
import { keyName, toCamelot } from '../camelot';

const WIN = 1024;
const HOP = 256;
const hann1024 = (() => {
  const w = new Float32Array(WIN);
  for (let i = 0; i < WIN; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
  return w;
})();

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const db = (x: number) => 20 * Math.log10(Math.max(x, 1e-9));

// Krumhansl–Schmuckler key profiles
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function corr(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, dbb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; dbb += y * y;
  }
  return num / (Math.sqrt(da * dbb) + 1e-12);
}

function percentile(arr: ArrayLike<number>, p: number): number {
  const a = Array.from(arr).sort((x, y) => x - y);
  if (!a.length) return 0;
  return a[clamp(Math.floor(p * (a.length - 1)), 0, a.length - 1)];
}

function smooth(arr: number[], radius: number): number[] {
  const out = new Array(arr.length).fill(0);
  for (let i = 0; i < arr.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(arr.length - 1, i + radius); j++) { s += arr[j]; c++; }
    out[i] = s / c;
  }
  return out;
}

interface Stft {
  fps: number;
  flux: Float32Array;
  fluxLow: Float32Array;
  lowPow: Float64Array; // per curve bin
  vocPow: Float64Array;
  totPow: Float64Array;
  centroid: Float64Array;
  counts: Float64Array;
}

function stft(x: Float32Array, sr: number, nBins: number): Stft {
  const fft = new FFT(WIN);
  const re = new Float32Array(WIN);
  const im = new Float32Array(WIN);
  const nFrames = Math.max(0, Math.floor((x.length - WIN) / HOP) + 1);
  const flux = new Float32Array(nFrames);
  const fluxLow = new Float32Array(nFrames);
  const lowPow = new Float64Array(nBins);
  const vocPow = new Float64Array(nBins);
  const totPow = new Float64Array(nBins);
  const centroid = new Float64Array(nBins);
  const counts = new Float64Array(nBins);
  const binHz = sr / WIN;
  const fluxMax = Math.min(WIN / 2 - 1, Math.floor(5000 / binHz));
  const lowLo = Math.max(2, Math.round(30 / binHz)), lowHi = Math.round(150 / binHz);
  const vocLo = Math.round(300 / binHz), vocHi = Math.round(3400 / binHz);
  const prev = new Float32Array(fluxMax + 1);
  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    for (let i = 0; i < WIN; i++) { re[i] = x[off + i] * hann1024[i]; im[i] = 0; }
    fft.transform(re, im);
    let fl = 0, fll = 0, low = 0, voc = 0, tot = 0, cen = 0;
    for (let k = 1; k < WIN / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      tot += p;
      cen += p * k * binHz;
      if (k >= lowLo && k <= lowHi) low += p;
      if (k >= vocLo && k <= vocHi) voc += p;
      if (k <= fluxMax) {
        const m = Math.log(1 + Math.sqrt(p));
        const d = m - prev[k];
        if (d > 0) { fl += d; if (k <= lowHi) fll += d; }
        prev[k] = m;
      }
    }
    flux[f] = fl; fluxLow[f] = fll;
    const t = (off + WIN / 2) / sr;
    const bi = Math.min(nBins - 1, Math.floor(t / CURVE_STEP));
    lowPow[bi] += low; vocPow[bi] += voc; totPow[bi] += tot;
    centroid[bi] += tot > 0 ? cen / tot : 0;
    counts[bi]++;
  }
  return { fps: sr / HOP, flux, fluxLow, lowPow, vocPow, totPow, centroid, counts };
}

/** Subtract local mean, rectify, smooth, normalise. */
function onsetEnvelope(flux: Float32Array, fps: number): Float32Array {
  const n = flux.length;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + flux[i];
  const r = Math.round(0.3 * fps);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - r), b = Math.min(n, i + r + 1);
    const mean = (pre[b] - pre[a]) / (b - a);
    o[i] = Math.max(0, flux[i] - mean * 1.1);
  }
  const sm = new Float32Array(n);
  for (let i = 0; i < n; i++) sm[i] = 0.25 * (o[i - 1] ?? 0) + 0.5 * o[i] + 0.25 * (o[i + 1] ?? 0);
  const p99 = percentile(sm, 0.99) || 1;
  for (let i = 0; i < n; i++) sm[i] = Math.min(2, sm[i] / p99);
  return sm;
}

function at(o: Float32Array, x: number): number {
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= o.length) return 0;
  const f = x - i;
  return o[i] * (1 - f) + o[i + 1] * f;
}

/** mean onset strength on a comb with period P frames, best over phases */
function combScore(o: Float32Array, f0: number, f1: number, P: number, phaseStep: number): { score: number; phase: number } {
  let best = -1, bestPhase = f0;
  for (let ph = f0; ph < f0 + P; ph += phaseStep) {
    let s = 0, c = 0;
    for (let x = ph; x < f1 - 1; x += P) { s += at(o, x); c++; }
    const m = c ? s / c : 0;
    if (m > best) { best = m; bestPhase = ph; }
  }
  return { score: best, phase: bestPhase };
}

export interface BeatInfo { bpm: number; confidence: number; firstBeat: number; downbeat: number }

export function detectBeats(flux: Float32Array, fluxLow: Float32Array, fps: number, startSec: number, endSec: number): BeatInfo {
  const none = { bpm: 0, confidence: 0, firstBeat: 0, downbeat: 0 };
  const oAll = onsetEnvelope(flux, fps);
  const lowEnv = onsetEnvelope(fluxLow, fps);
  // The beat grid is weighted toward the low end (kick/bass): broadband flux alone tends to lock
  // onto off-beat hats. Both envelopes contribute so kick-less (acoustic) material still works.
  const o = new Float32Array(oAll.length);
  for (let i = 0; i < o.length; i++) o[i] = lowEnv[i] + 0.4 * oAll[i];
  const f0 = Math.max(0, Math.floor(startSec * fps));
  const f1 = Math.min(o.length, Math.floor(Math.min(endSec, startSec + 360) * fps));
  if (f1 - f0 < fps * 8) return none;

  // coarse tempo search
  const scores: { bpm: number; score: number; weighted: number }[] = [];
  for (let bpm = 75; bpm <= 175; bpm += 0.25) {
    const P = (60 * fps) / bpm;
    const { score } = combScore(o, f0, f1, P, 1);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 125) / 0.5, 2));
    scores.push({ bpm, score, weighted: score * (0.55 + 0.45 * prior) });
  }
  let best = scores[0];
  for (const s of scores) if (s.weighted > best.weighted) best = s;
  const median = percentile(scores.map((s) => s.score), 0.5) || 1e-9;
  const confidence = clamp((best.score / median - 1) / 3, 0, 1);
  if (best.score < 0.02) return none;

  // fine search
  let fineBpm = best.bpm, finePhase = f0, fineScore = -1;
  for (let bpm = best.bpm - 0.5; bpm <= best.bpm + 0.5; bpm += 0.01) {
    const P = (60 * fps) / bpm;
    const r = combScore(o, f0, f1, P, 0.25);
    if (r.score > fineScore) { fineScore = r.score; fineBpm = bpm; finePhase = r.phase; }
  }
  const P = (60 * fps) / fineBpm;
  // onset frame index → time: frame centre
  const centreOffset = WIN / 2 / (fps * HOP); // seconds (WIN/2 samples)
  const period = 60 / fineBpm;
  const firstFrame = finePhase - Math.floor(finePhase / P) * P;
  // parabolic refinement of phase using neighbouring phases
  const firstBeat = firstFrame / fps + centreOffset + 0.008; // flux peaks ~8 ms before the transient centre

  // downbeat: accumulate low-band + broadband onset at beats, grouped by (beat index mod 4)
  const acc = [0, 0, 0, 0];
  const n0 = Math.ceil((f0 - firstFrame) / P);
  let idx = 0;
  for (let x = firstFrame + n0 * P; x < f1 - 2; x += P, idx++) {
    const pk = (e: Float32Array) => Math.max(at(e, x - 1), at(e, x), at(e, x + 1));
    acc[((n0 + idx) % 4 + 4) % 4] += pk(lowEnv) + 0.5 * pk(oAll);
  }
  let bestK = 0;
  for (let k = 1; k < 4; k++) if (acc[k] > acc[bestK]) bestK = k;
  // bestK is the beat-index (counting from the first grid beat) that is a bar start
  let downbeat = firstBeat + bestK * period;
  // keep the grid anchors at their earliest values
  while (downbeat - 4 * period >= 0) downbeat -= 4 * period;
  return { bpm: Math.round(fineBpm * 100) / 100, confidence, firstBeat, downbeat };
}

export function detectKey(x: Float32Array, sr: number, startSec: number, endSec: number): { camelot: string | null; name: string | null; confidence: number } {
  const N = 8192;
  const fft = new FFT(N);
  const re = new Float32Array(N), im = new Float32Array(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const binHz = sr / N;
  const lo = Math.ceil(110 / binHz), hi = Math.floor(2000 / binHz);
  const pcOf = new Int8Array(hi + 1).fill(-1);
  for (let k = lo; k <= hi; k++) pcOf[k] = ((Math.round(12 * Math.log2((k * binHz) / 440) + 69) % 12) + 12) % 12;
  const chroma = new Array(12).fill(0);
  const s0 = Math.floor(startSec * sr), s1 = Math.min(x.length - N, Math.floor(endSec * sr));
  if (s1 <= s0) return { camelot: null, name: null, confidence: 0 };
  const frames = Math.min(160, Math.max(1, Math.floor((s1 - s0) / sr)));
  const stride = (s1 - s0) / frames;
  for (let f = 0; f < frames; f++) {
    const off = Math.floor(s0 + f * stride);
    let energy = 0;
    for (let i = 0; i < N; i++) { const v = x[off + i]; re[i] = v * win[i]; im[i] = 0; energy += v * v; }
    if (energy / N < 1e-6) continue;
    fft.transform(re, im);
    const local = new Array(12).fill(0);
    let tot = 0;
    for (let k = lo; k <= hi; k++) {
      const m = Math.sqrt(Math.sqrt(re[k] * re[k] + im[k] * im[k])); // compress
      local[pcOf[k]] += m; tot += m;
    }
    if (tot > 0) for (let p = 0; p < 12; p++) chroma[p] += local[p] / tot;
  }
  if (chroma.every((v) => v === 0)) return { camelot: null, name: null, confidence: 0 };
  const res: { tonic: number; minor: boolean; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    const rot = (prof: number[]) => prof.map((_, i) => prof[(i - t + 12) % 12]);
    res.push({ tonic: t, minor: false, r: corr(chroma, rot(MAJOR)) });
    res.push({ tonic: t, minor: true, r: corr(chroma, rot(MINOR)) });
  }
  res.sort((a, b) => b.r - a.r);
  const b = res[0], s = res[1];
  const confidence = clamp(0.5 * ((b.r - 0.3) / 0.4) + 0.5 * ((b.r - s.r) / 0.08), 0, 1);
  if (confidence < 0.2) return { camelot: null, name: null, confidence };
  return { camelot: toCamelot(b.tonic, b.minor), name: keyName(b.tonic, b.minor), confidence };
}

export function analyseSamples(x: Float32Array, sr: number): Analysis {
  const duration = x.length / sr;
  const nBins = Math.max(1, Math.ceil(duration / CURVE_STEP));

  // peaks, RMS curve, peak
  const peaks = new Array<number>(WAVE_BUCKETS).fill(0);
  const per = x.length / WAVE_BUCKETS;
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) peak = a;
    const b = Math.min(WAVE_BUCKETS - 1, Math.floor(i / per));
    if (a > peaks[b]) peaks[b] = a;
  }
  const rmsDb: number[] = [];
  const stepS = Math.round(CURVE_STEP * sr);
  for (let b = 0; b < nBins; b++) {
    let s = 0, c = 0;
    for (let i = b * stepS; i < Math.min(x.length, (b + 1) * stepS); i++) { s += x[i] * x[i]; c++; }
    rmsDb.push(db(Math.sqrt(s / Math.max(1, c))));
  }

  const st = stft(x, sr, nBins);

  // loudness (gated)
  const gate = Math.max(-60, percentile(rmsDb, 0.9) - 30);
  let powSum = 0, powN = 0;
  for (const d of rmsDb) if (d > gate) { powSum += Math.pow(10, d / 10); powN++; }
  const loudnessDb = powN ? 10 * Math.log10(powSum / powN) : -60;
  let normGain = Math.pow(10, (-14 - loudnessDb) / 20);
  normGain = clamp(normGain, 0.35, 2.2);
  if (peak * normGain > 1.0 && normGain > 1) normGain = Math.max(1, 1 / Math.max(peak, 1e-6));

  // silence trim
  const loudBins = rmsDb.map((d) => d > gate);
  let first = loudBins.indexOf(true);
  let last = loudBins.lastIndexOf(true);
  if (first < 0) { first = 0; last = nBins - 1; }
  const trimStart = first * CURVE_STEP;
  const trimEnd = Math.min(duration, (last + 1) * CURVE_STEP);

  const energyCurve = rmsDb.map((d) => clamp((d + 50) / 42, 0, 1));
  const bassCurve = Array.from({ length: nBins }, (_, b) => {
    const c = st.counts[b] || 1;
    return clamp((db(Math.sqrt(st.lowPow[b] / c)) + 55) / 45, 0, 1);
  });
  const vocalCurve = Array.from({ length: nBins }, (_, b) => {
    const t = st.totPow[b];
    return t > 1e-7 && loudBins[b] ? clamp((st.vocPow[b] / t) * 1.8, 0, 1) : 0;
  });
  const vocalness = (() => {
    let s = 0, c = 0;
    for (let b = 0; b < nBins; b++) if (loudBins[b]) { s += vocalCurve[b]; c++; }
    return c ? s / c : 0;
  })();

  const beat = detectBeats(st.flux, st.fluxLow, st.fps, trimStart, trimEnd);
  const key = detectKey(x, sr, trimStart + 5 < trimEnd ? trimStart + 5 : trimStart, trimEnd - 5 > trimStart ? trimEnd - 5 : trimEnd);

  // sections from smoothed energy
  const beatLen = beat.bpm > 0 ? 60 / beat.bpm : 0;
  const phraseLen = beatLen * 16;
  const snapNext = (t: number) => {
    if (!beatLen || beat.confidence < 0.2) return t;
    const n = Math.ceil((t - beat.downbeat) / phraseLen - 1e-6);
    return beat.downbeat + n * phraseLen;
  };
  const sm = smooth(energyCurve, 3);
  const loudVals = sm.filter((_, i) => loudBins[i]);
  const ref = percentile(loudVals, 0.85);
  const thr = ref * 0.88;
  let iFirst = sm.findIndex((v, i) => i >= first && v >= thr);
  let iLast = -1;
  for (let i = Math.min(last, sm.length - 1); i >= 0; i--) if (sm[i] >= thr) { iLast = i; break; }
  if (iFirst < 0) iFirst = first;
  if (iLast < 0) iLast = last;
  let introEnd = snapNext(iFirst * CURVE_STEP);
  introEnd = clamp(introEnd, trimStart, Math.max(trimStart, Math.min(trimEnd * 0.45, introEnd)));
  let outroStart = snapNext((iLast + 1) * CURVE_STEP);
  outroStart = clamp(outroStart, Math.max(duration * 0.5, introEnd), trimEnd);

  // overall energy
  const loud = clamp((loudnessDb + 24) / 16, 0, 1);
  const tempoF = beat.bpm ? clamp((beat.bpm - 70) / 90, 0, 1) : 0.4;
  let cen = 0, cc = 0, lowShare = 0;
  for (let b = 0; b < nBins; b++) if (loudBins[b] && st.counts[b]) { cen += st.centroid[b] / st.counts[b]; cc++; lowShare += st.lowPow[b] / (st.totPow[b] + 1e-12); }
  const bright = cc ? clamp((cen / cc - 600) / 3000, 0, 1) : 0.4;
  const bassF = cc ? clamp((lowShare / cc) * 1.5, 0, 1) : 0.3;
  const energy = clamp(0.45 * loud + 0.25 * tempoF + 0.2 * bright + 0.1 * bassF, 0, 1);

  return {
    version: ANALYSIS_VERSION,
    duration,
    bpm: beat.bpm,
    beatConfidence: beat.confidence,
    firstBeat: beat.firstBeat,
    downbeat: beat.downbeat,
    camelot: key.camelot,
    keyName: key.name,
    keyConfidence: key.confidence,
    energy,
    loudnessDb,
    peak,
    normGain,
    trimStart,
    trimEnd,
    introEnd,
    outroStart,
    energyCurve: energyCurve.map((v) => Math.round(v * 1000) / 1000),
    bassCurve: bassCurve.map((v) => Math.round(v * 1000) / 1000),
    vocalCurve: vocalCurve.map((v) => Math.round(v * 1000) / 1000),
    vocalness,
    peaks: peaks.map((v) => Math.round(v * 1000) / 1000),
  };
}
