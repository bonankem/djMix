// Generates test music folders (real decodable WAVs plus deliberately broken files). Usage: node gen-fixtures.mjs <outDir> [bigCount]
import { mkdirSync, writeFileSync, copyFileSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2];
rmSync(out, { recursive: true, force: true });

function wav(seconds, rate, freq, bpm = 120) {
  const n = Math.floor(seconds * rate), buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  const beat = 60 / bpm;
  for (let i = 0; i < n; i++) {
    const t = i / rate, ph = (t % beat) / beat;
    const env = 0.55 + 0.45 * Math.exp(-ph * 6);               // never silent: a pulse on top of a constant tone
    const s = Math.sin(2 * Math.PI * freq * t) * 0.35 * env + Math.sin(2 * Math.PI * freq * 1.5 * t) * 0.1;
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}
const put = (p, data, mtime) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, data); if (mtime) utimesSync(p, mtime, mtime); };
const T0 = new Date('2024-01-01T00:00:00Z');

// ── small: five 40 s tracks (continuous tone) for the playback-continuity tests ──
const small = join(out, 'small', 'Music');
const names = [['Party Songs', 'Amapiano', 'Alpha', 220], ['Party Songs', 'Amapiano', 'Bravo', 262], ['Party Songs', 'Afrobeats', 'Charlie', 294], ['Slow Songs', 'R&B', 'Delta', 330], ['Workout', 'EDM', 'Echo', 392], ['Workout', 'EDM', 'Foxtrot', 440]];
for (const [c, g, n, f] of names) put(join(small, c, g, `${n}.wav`), wav(40, 22050, f, 120 + names.findIndex((x) => x[2] === n) * 2), T0);

// ── big: thousands of tiny files, nested, duplicates, broken, unsupported ──
const big = join(out, 'big', 'Music');
const cols = ['Party Songs', 'Slow Songs', 'Workout', 'Old School', 'Gospel'];
const gens = ['Amapiano', 'Afrobeats', 'Hip-Hop', 'R&B', 'Dancehall', 'Gospel'];
const N = Number(process.argv[3] || 2400);
const base = wav(1, 8000, 300);
for (let i = 0; i < N; i++) {
  const c = cols[i % cols.length], g = gens[(i >> 3) % gens.length], sub = i % 7 === 0 ? `Vol ${i % 5}` : '';
  put(join(big, c, g, sub, `Track ${String(i).padStart(4, '0')} - Artist ${i % 90}.wav`), wav(1, 8000, 200 + (i % 40) * 10), new Date(T0.getTime() + i * 1000));
}
put(join(big, 'Deep', ...Array.from({ length: 14 }, (_, i) => `level${i + 1}`), 'Bottom.wav'), base, T0);
put(join(big, 'Party Songs', 'Amapiano', 'corrupt1.mp3'), Buffer.from(Array.from({ length: 4000 }, () => Math.floor(Math.random() * 256))), T0);
put(join(big, 'Party Songs', 'Amapiano', 'corrupt2.wav'), Buffer.concat([wav(1, 8000, 300).subarray(0, 44), Buffer.alloc(100, 7)]), T0);
put(join(big, 'Party Songs', 'Amapiano', 'empty.mp3'), Buffer.alloc(0), T0);
put(join(big, 'Gospel', 'song.wma'), Buffer.alloc(500, 1), T0);
put(join(big, 'Gospel', 'song2.ape'), Buffer.alloc(500, 1), T0);
put(join(big, 'Gospel', 'cover.jpg'), Buffer.alloc(300, 2), T0);
put(join(big, 'Gospel', 'notes.txt'), Buffer.from('hi'), T0);
// exact duplicates (same name, size, modified time) in another folder
const dupSrc = join(big, 'Party Songs', 'Amapiano', 'Dupe Me.wav');
put(dupSrc, wav(1, 8000, 777), T0);
put(join(big, 'Workout', 'Copy of favourites', 'Dupe Me.wav'), readCopy(dupSrc), T0);
function readCopy(p) { return wav(1, 8000, 777); }
console.log('generated', out);
