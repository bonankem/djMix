import { analyseSamples } from '../src/audio/analysis/dsp';
import { camelotDistance, toCamelot } from '../src/audio/camelot';

const SR = 22050;
function synth(bpm: number, offset: number, chord: number[], secs: number, introSecs = 0): Float32Array {
  const x = new Float32Array(Math.floor(secs * SR));
  const beat = 60 / bpm;
  // pad
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    if (t < introSecs) continue;
    let v = 0;
    for (const f of chord) v += Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * 2 * f * t);
    x[i] += 0.06 * v;
  }
  let n = 0;
  for (let t = offset; t < secs - 0.3; t += beat, n++) {
    const s0 = Math.floor(t * SR);
    const accent = n % 4 === 0 ? 1 : 0.7;
    for (let i = 0; i < 0.18 * SR && s0 + i < x.length; i++) {
      const tt = i / SR;
      x[s0 + i] += accent * 0.8 * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-tt * 30)) * tt) * Math.exp(-tt * 18);
    }
    // off-beat hat
    const h0 = Math.floor((t + beat / 2) * SR);
    let seed = 12345 + n;
    for (let i = 0; i < 0.03 * SR && h0 + i < x.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      x[h0 + i] += 0.15 * ((seed / 4294967296) * 2 - 1) * Math.exp(-i / (0.008 * SR));
    }
  }
  return x;
}
const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);
let fail = 0;
function check(name: string, ok: boolean, info: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`);
  if (!ok) fail++;
}

const cases = [
  { bpm: 128, off: 0.31, chord: [57, 60, 64], key: '8A', secs: 70 }, // A minor
  { bpm: 100, off: 0.12, chord: [60, 64, 67], key: '8B', secs: 70 }, // C major
  { bpm: 140, off: 0.5, chord: [62, 65, 69], key: '7A', secs: 70 }, // D minor
  { bpm: 174, off: 0.2, chord: [43, 55, 67, 71, 74], key: '9B', secs: 70 }, // G major
  { bpm: 87.5, off: 0.0, chord: [52, 55, 59], key: '9A', secs: 80 }, // E minor
];
const t0 = Date.now();
for (const c of cases) {
  const a = analyseSamples(synth(c.bpm, c.off, c.chord.map(hz), c.secs), SR);
  const phaseErr = (() => {
    const beat = 60 / c.bpm;
    let d = ((a.firstBeat - c.off) % beat + beat) % beat;
    if (d > beat / 2) d -= beat;
    return d;
  })();
  const octave = [1, 2, 0.5].some((m) => Math.abs(a.bpm * m - c.bpm) < 0.3);
  check(`bpm ${c.bpm}`, octave, `detected ${a.bpm} conf ${a.beatConfidence.toFixed(2)}`);
  check(`grid ${c.bpm}`, Math.abs(phaseErr) < 0.025, `phase error ${(phaseErr * 1000).toFixed(1)} ms`);
  check(`key ${c.key}`, a.camelot === c.key, `detected ${a.camelot} (${a.keyName}) conf ${a.keyConfidence.toFixed(2)}`);
  // downbeat should be on an accented beat (every 4th beat from offset)
  const beat = 60 / c.bpm;
  const k = (a.downbeat - c.off) / beat;
  check(`downbeat ${c.bpm}`, Math.abs(k - Math.round(k)) < 0.15 && ((Math.round(k) % 4) + 4) % 4 === 0, `beat index ${k.toFixed(2)}`);
}
// silence → no crash, no fake bpm
const sil = analyseSamples(new Float32Array(SR * 30), SR);
check('silence has no bpm', sil.bpm === 0, `bpm ${sil.bpm}`);
// noise → low confidence
const noise = new Float32Array(SR * 40);
let s = 1;
for (let i = 0; i < noise.length; i++) { s = (s * 1664525 + 1013904223) >>> 0; noise[i] = 0.3 * ((s / 4294967296) * 2 - 1); }
const nz = analyseSamples(noise, SR);
check('noise low beat confidence', nz.beatConfidence < 0.35, `conf ${nz.beatConfidence.toFixed(2)} bpm ${nz.bpm}`);
check('camelot distance', camelotDistance('8A', '8B') === 1 && camelotDistance('8A', '9A') === 1 && camelotDistance('8A', '3B')! >= 3 && toCamelot(0, false) === '8B', 'wheel math');
console.log(`analysis time ${Date.now() - t0} ms`);
if (fail) { console.error(`${fail} FAILED`); throw new Error("tests failed"); }
