/**
 * Drum voices synthesised from physical-style models (pitched sine bodies with pitch envelopes, band-passed noise, inharmonic
 * metallic partials), rendered once per kit into plain sample arrays. Nothing here runs when a pad is hit: the result is
 * uploaded to AudioBuffers ahead of time, so a hit is just "start this buffer".
 */
export const VOICES = ['kick', 'snare', 'clap', 'chat', 'ohat', 'ltom', 'htom', 'rim', 'crash', 'ride', 'perc', 'shaker', 'conga', 'bongo'] as const;
export type Voice = (typeof VOICES)[number];
export const VOICE_NAME: Record<Voice, string> = {
  kick: 'KICK', snare: 'SNARE', clap: 'CLAP', chat: 'CLOSED HAT', ohat: 'OPEN HAT', ltom: 'LOW TOM', htom: 'HIGH TOM', rim: 'RIMSHOT',
  crash: 'CRASH', ride: 'RIDE', perc: 'PERCUSSION', shaker: 'SHAKER', conga: 'CONGA', bongo: 'BONGO',
};

export type KitId = 'acoustic' | 'electronic' | 'afrobeat' | 'amapiano' | 'house' | 'hiphop';
export const KITS: { id: KitId; name: string; blurb: string }[] = [
  { id: 'acoustic', name: 'Acoustic drums', blurb: 'Natural kit: tight kick, snappy snare, real-sounding cymbals' },
  { id: 'electronic', name: 'Electronic drums', blurb: 'Drum-machine style: deep long kick, crisp hats' },
  { id: 'afrobeat', name: 'Afrobeat percussion', blurb: 'Dry kick and rim, big congas, bongos, shaker and agogo-style perc' },
  { id: 'amapiano', name: 'Amapiano percussion', blurb: 'Soft kick, log-drum style toms, long shaker, light snaps' },
  { id: 'house', name: 'Dance / house', blurb: 'Punchy four-on-the-floor kick, bright clap, open hat' },
  { id: 'hiphop', name: 'Hip-hop drums', blurb: 'Heavy 808-ish kick, fat snare, laid-back hats' },
];

type P = Record<string, number>;
const BASE: Record<Voice, P> = {
  kick: { f0: 135, f1: 52, pd: 0.035, decay: 0.3, click: 0.3, drive: 1.3, thump: 0.25, level: 1 },
  snare: { t1: 185, t2: 330, body: 0.13, noise: 0.24, nf: 2400, snap: 0.4, level: 0.9 },
  clap: { bursts: 4, gap: 0.011, decay: 0.17, f: 1300, q: 1.3, level: 0.85 },
  chat: { decay: 0.05, hp: 7000, level: 0.55 },
  ohat: { decay: 0.34, hp: 6500, level: 0.55 },
  ltom: { f: 105, drop: 0.55, decay: 0.42, noise: 0.15, level: 0.95 },
  htom: { f: 165, drop: 0.5, decay: 0.34, noise: 0.15, level: 0.95 },
  rim: { f1: 480, f2: 1750, decay: 0.06, click: 0.5, level: 0.85 },
  crash: { decay: 1.7, hp: 3800, level: 0.6 },
  ride: { decay: 1.2, base: 540, bell: 0.7, level: 0.55 },
  perc: { f: 880, ratio: 1.0, decay: 0.09, level: 0.85 },
  shaker: { decay: 0.09, hp: 5500, rise: 0.012, level: 0.6 },
  conga: { f: 320, drop: 0.28, decay: 0.3, slap: 0.35, level: 0.95 },
  bongo: { f: 480, drop: 0.22, decay: 0.17, slap: 0.35, level: 0.9 },
};

const KIT_TWEAKS: Record<KitId, Partial<Record<Voice, P>>> = {
  acoustic: {},
  electronic: {
    kick: { f0: 165, f1: 46, pd: 0.06, decay: 0.55, click: 0.2, drive: 2, thump: 0 },
    snare: { t1: 215, t2: 340, body: 0.09, noise: 0.3, nf: 3000, snap: 0.2 },
    clap: { decay: 0.23, f: 1500 },
    chat: { decay: 0.032, hp: 8000 }, ohat: { decay: 0.26, hp: 7500 },
    ltom: { f: 90, drop: 0.9, decay: 0.5, noise: 0 }, htom: { f: 150, drop: 0.8, decay: 0.4, noise: 0 },
    crash: { decay: 1.2, hp: 5000 }, ride: { decay: 0.9, base: 700 },
  },
  afrobeat: {
    kick: { f0: 112, f1: 55, pd: 0.03, decay: 0.2, click: 0.5, drive: 1.2, thump: 0.15 },
    snare: { t1: 200, t2: 360, body: 0.09, noise: 0.2, nf: 2800, snap: 0.5 },
    clap: { decay: 0.12, f: 1500 },
    rim: { f1: 520, f2: 1900, decay: 0.07 },
    perc: { f: 1180, ratio: 1.504, decay: 0.16 },
    shaker: { decay: 0.13, hp: 4500, rise: 0.016 },
    conga: { f: 300, drop: 0.3, decay: 0.38, slap: 0.45 },
    bongo: { f: 520, drop: 0.24, decay: 0.2, slap: 0.4 },
    ltom: { f: 120, decay: 0.3 }, htom: { f: 190, decay: 0.26 },
  },
  amapiano: {
    kick: { f0: 98, f1: 48, pd: 0.04, decay: 0.45, click: 0.12, drive: 1.5, thump: 0.1 },
    snare: { t1: 175, t2: 300, body: 0.1, noise: 0.18, nf: 2000, snap: 0.3, level: 0.8 },
    clap: { decay: 0.12, f: 1700, level: 0.75 },
    ltom: { f: 82, drop: 0.25, decay: 0.7, noise: 0.05 },   // log-drum style
    htom: { f: 128, drop: 0.22, decay: 0.55, noise: 0.05 },
    shaker: { decay: 0.15, hp: 5000, rise: 0.02 },
    chat: { decay: 0.04, hp: 7500, level: 0.45 }, ohat: { decay: 0.3, hp: 7000, level: 0.45 },
    perc: { f: 1450, ratio: 1.0, decay: 0.07 },
  },
  house: {
    kick: { f0: 150, f1: 50, pd: 0.03, decay: 0.32, click: 0.5, drive: 2.2, thump: 0.1 },
    snare: { t1: 200, t2: 350, body: 0.1, noise: 0.26, nf: 2800, snap: 0.5 },
    clap: { decay: 0.21, f: 1500, bursts: 4, gap: 0.012 },
    chat: { decay: 0.04, hp: 7800 }, ohat: { decay: 0.4, hp: 7000, level: 0.6 },
    crash: { decay: 2.2, hp: 4200, level: 0.65 },
  },
  hiphop: {
    kick: { f0: 92, f1: 42, pd: 0.045, decay: 0.62, click: 0.15, drive: 2.6, thump: 0.1 },
    snare: { t1: 170, t2: 300, body: 0.17, noise: 0.28, nf: 2000, snap: 0.3 },
    clap: { decay: 0.2, f: 1000 },
    chat: { decay: 0.065, hp: 6000 }, ohat: { decay: 0.3, hp: 5800 },
    ltom: { f: 80, decay: 0.5 }, htom: { f: 130, decay: 0.4 },
  },
};
const params = (kit: KitId, v: Voice): P => ({ ...BASE[v], ...(KIT_TWEAKS[kit][v] ?? {}) });

// ───────────── tiny DSP helpers ─────────────
function rng(seed: number) { let s = seed >>> 0 || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; }; }
const TAU = Math.PI * 2;
/** state-variable filter, in place */
function filt(x: Float32Array, f: number, q: number, mode: 'hp' | 'bp' | 'lp', sr: number) {
  const g = 2 * Math.sin((Math.PI * Math.min(f, sr * 0.2)) / sr), k = 1 / q;
  let lp = 0, bp = 0;
  for (let i = 0; i < x.length; i++) {
    const hp = x[i] - lp - k * bp; bp += g * hp; lp += g * bp;
    x[i] = mode === 'hp' ? hp : mode === 'bp' ? bp : lp;
  }
}
function finish(x: Float32Array, level: number, fadeMs = 3): Float32Array {
  let pk = 0; for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]));
  const k = pk > 0 ? (0.92 * level) / pk : 0;
  const fade = Math.min(x.length, Math.floor((fadeMs / 1000) * 44100));
  for (let i = 0; i < x.length; i++) x[i] *= k;
  for (let i = 0; i < fade; i++) x[x.length - 1 - i] *= i / fade; // no click at the end of the buffer
  return x;
}
const len = (sr: number, sec: number) => new Float32Array(Math.max(64, Math.ceil(sec * sr)));
const METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];

function metallic(n: number, sr: number, scale: number, tau: number, attack = 0): Float32Array {
  const x = new Float32Array(n);
  for (let j = 0; j < METAL.length; j++) {
    const w = (TAU * METAL[j] * scale) / sr; let ph = (j * 1.7) % TAU;
    for (let i = 0; i < n; i++) { ph += w; x[i] += Math.sin(ph) > 0 ? 1 : -1; }
  }
  for (let i = 0; i < n; i++) { const t = i / sr; x[i] *= Math.exp(-t / tau) * (attack ? Math.min(1, t / attack) : 1); }
  return x;
}

const render: Record<Voice, (p: P, sr: number) => Float32Array> = {
  kick(p, sr) {
    const x = len(sr, p.decay + 0.12), r = rng(11), tau = p.decay / 6.5; let ph = 0, lp = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / sr, f = p.f1 + (p.f0 - p.f1) * Math.exp(-t / p.pd);
      ph += (TAU * f) / sr;
      let s = Math.sin(ph) * Math.exp(-t / tau);
      lp += 0.12 * (r() - lp);
      s += lp * p.thump * 3 * Math.exp(-t / 0.025);
      s += r() * p.click * Math.exp(-t / 0.0025);
      x[i] = Math.tanh(s * p.drive);
    }
    return finish(x, p.level);
  },
  snare(p, sr) {
    const x = len(sr, 0.4), r = rng(23), n = new Float32Array(x.length);
    for (let i = 0; i < n.length; i++) n[i] = r();
    filt(n, p.nf, 0.9, 'hp', sr);
    let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / sr;
      a += (TAU * (p.t1 * (1 + 0.35 * Math.exp(-t / 0.012)))) / sr; b += (TAU * p.t2) / sr;
      x[i] = (Math.sin(a) * 0.8 + Math.sin(b) * 0.4) * Math.exp(-t / p.body) * 0.9 + n[i] * p.noise * 4 * (Math.exp(-t / 0.1) * (1 - p.snap) + Math.exp(-t / 0.035) * p.snap);
    }
    return finish(x, p.level);
  },
  clap(p, sr) {
    const x = len(sr, p.decay + p.bursts * p.gap + 0.1), r = rng(31);
    for (let i = 0; i < x.length; i++) {
      const t = i / sr; let e = 0;
      for (let b = 0; b < p.bursts - 1; b++) { const tb = t - b * p.gap; if (tb >= 0) e += Math.exp(-tb / 0.0028) * 0.9; }
      const tl = t - (p.bursts - 1) * p.gap; if (tl >= 0) e += Math.exp(-tl / (p.decay / 4.5));
      x[i] = r() * e;
    }
    filt(x, p.f, p.q, 'bp', sr);
    return finish(x, p.level);
  },
  chat(p, sr) {
    const n = Math.ceil((p.decay * 1.4 + 0.02) * sr), x = metallic(n, sr, 1, p.decay / 4.5), r = rng(41);
    for (let i = 0; i < n; i++) x[i] += r() * 2.2 * Math.exp(-(i / sr) / (p.decay / 4));
    filt(x, p.hp, 0.8, 'hp', sr);
    return finish(x, p.level, 2);
  },
  ohat(p, sr) {
    const n = Math.ceil((p.decay * 1.3 + 0.03) * sr), x = metallic(n, sr, 1, p.decay / 4), r = rng(43);
    for (let i = 0; i < n; i++) x[i] += r() * 2 * Math.exp(-(i / sr) / (p.decay / 3.2));
    filt(x, p.hp, 0.8, 'hp', sr);
    return finish(x, p.level, 12);
  },
  ltom: (p, sr) => tom(p, sr, 51),
  htom: (p, sr) => tom(p, sr, 53),
  rim(p, sr) {
    const x = len(sr, p.decay * 2.5 + 0.03), r = rng(61); let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / sr; a += (TAU * p.f1) / sr; b += (TAU * p.f2) / sr;
      x[i] = (Math.sin(a) * 0.9 + Math.sin(b) * 0.55) * Math.exp(-t / (p.decay / 3.2)) + r() * p.click * Math.exp(-t / 0.0015);
    }
    filt(x, 300, 0.7, 'hp', sr);
    return finish(x, p.level, 2);
  },
  crash(p, sr) {
    const n = Math.ceil(p.decay * 1.25 * sr), x = metallic(n, sr, 1.35, p.decay / 5, 0.004), r = rng(71);
    for (let i = 0; i < n; i++) { const t = i / sr; x[i] += r() * 1.6 * (Math.exp(-t / (p.decay / 6)) * 0.7 + Math.exp(-t / (p.decay / 2.4)) * 0.3); }
    filt(x, p.hp, 0.7, 'hp', sr);
    return finish(x, p.level, 25);
  },
  ride(p, sr) {
    const n = Math.ceil(p.decay * 1.25 * sr), x = metallic(n, sr, p.base / 540 * 1.1, p.decay / 4.8, 0.002), r = rng(73);
    let ping = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr; ping += (TAU * 3300) / sr;
      x[i] += r() * 0.7 * Math.exp(-t / 0.35) + Math.sin(ping) * p.bell * 3 * Math.exp(-t / 0.18);
    }
    filt(x, 3000, 0.7, 'hp', sr);
    return finish(x, p.level, 20);
  },
  perc(p, sr) {
    const x = len(sr, p.decay * 2.4 + 0.02); let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) {
      const t = i / sr; a += (TAU * p.f) / sr; b += (TAU * p.f * (p.ratio === 1 ? 2.76 : p.ratio)) / sr;
      x[i] = (Math.sin(a) + 0.6 * Math.sin(b)) * Math.exp(-t / (p.decay / 3)) * (1 - Math.exp(-t / 0.0004));
    }
    return finish(x, p.level, 3);
  },
  shaker(p, sr) {
    const x = len(sr, p.decay * 1.6 + p.rise), r = rng(81);
    for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = r() * (t < p.rise ? t / p.rise : Math.exp(-(t - p.rise) / (p.decay / 3.5))); }
    filt(x, p.hp, 1.1, 'hp', sr);
    return finish(x, p.level, 6);
  },
  conga: (p, sr) => hand(p, sr, 91),
  bongo: (p, sr) => hand(p, sr, 93),
};

function tom(p: P, sr: number, seed: number): Float32Array {
  const x = len(sr, p.decay + 0.1), r = rng(seed); let ph = 0, lp = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / sr; ph += (TAU * p.f * (1 + p.drop * Math.exp(-t / 0.04))) / sr;
    lp += 0.2 * (r() - lp);
    x[i] = Math.tanh((Math.sin(ph) * Math.exp(-t / (p.decay / 5.5)) + lp * p.noise * 3 * Math.exp(-t / 0.012)) * 1.4);
  }
  return finish(x, p.level);
}
function hand(p: P, sr: number, seed: number): Float32Array {
  const x = len(sr, p.decay + 0.08), r = rng(seed), n = new Float32Array(x.length); let ph = 0;
  for (let i = 0; i < n.length; i++) n[i] = r();
  filt(n, 1800, 1.2, 'bp', sr);
  for (let i = 0; i < x.length; i++) {
    const t = i / sr; ph += (TAU * p.f * (1 + p.drop * Math.exp(-t / 0.018))) / sr;
    x[i] = Math.sin(ph) * Math.exp(-t / (p.decay / 5)) + 0.3 * Math.sin(ph * 2.3) * Math.exp(-t / (p.decay / 9)) + n[i] * p.slap * 3 * Math.exp(-t / 0.008);
  }
  return finish(x, p.level, 4);
}

export function renderVoice(kit: KitId, voice: Voice, sampleRate: number): Float32Array {
  return render[voice](params(kit, voice), sampleRate);
}
