/** Drum machine data model and presets (pure, unit-tested). */
export const VOICES = ['kick', 'snare', 'clap', 'chat', 'ohat', 'shaker', 'tomLo', 'tomHi', 'crash', 'perc'] as const;
export type Voice = (typeof VOICES)[number];
export const VOICE_LABEL: Record<Voice, string> = {
  kick: 'Kick', snare: 'Snare', clap: 'Clap', chat: 'Closed hat', ohat: 'Open hat', shaker: 'Shaker', tomLo: 'Low tom', tomHi: 'Hi tom', crash: 'Cymbal', perc: 'Perc',
};
export type StepLen = 16 | 32;
export type Steps = Record<Voice, number[]>;
export interface Pattern { id: string; name: string; len: StepLen; steps: Steps; builtin?: boolean }

export const emptySteps = (len: StepLen): Steps => Object.fromEntries(VOICES.map((v) => [v, new Array(len).fill(0)])) as Steps;

/** 'x' full hit, 'o' soft hit, '.' rest */
export function parseRow(s: string, len: StepLen): number[] {
  const clean = s.replace(/[\s|]/g, '');
  const out = new Array(len).fill(0);
  for (let i = 0; i < len; i++) { const c = clean[i % Math.max(1, clean.length)]; out[i] = c === 'x' ? 1 : c === 'o' ? 0.55 : 0; }
  return out;
}

type Spec = Partial<Record<Voice, string>>;
const PRESET_SPECS: { id: string; name: string; bpm: number; swing: number; spec: Spec }[] = [
  { id: 'four', name: 'Four on the floor', bpm: 124, swing: 0, spec: { kick: 'x...x...x...x...', clap: '....x.......x...', chat: 'x.x...x.x.x...x.', ohat: '..x...x...x...x.' } },
  { id: 'house', name: 'House', bpm: 124, swing: 0.12, spec: { kick: 'x...x...x...x...', clap: '....x.......x...', chat: 'x.xox.xox.xox.xo', ohat: '..x...x...x...x.', shaker: 'oxoxoxoxoxoxoxox' } },
  { id: 'techno', name: 'Techno', bpm: 130, swing: 0, spec: { kick: 'x...x...x...x...', chat: 'o.o.o.o.o.o.o.o.', ohat: '..x...x...x...x.', perc: '...x..x....x..x.', clap: '........x.......' } },
  { id: 'disco', name: 'Disco', bpm: 118, swing: 0, spec: { kick: 'x...x...x...x...', snare: '....x.......x...', chat: 'x.x.x.x.x.x.x.x.', ohat: '.x...x...x...x..', shaker: 'oooooooooooooooo' } },
  { id: 'hiphop', name: 'Hip-hop', bpm: 90, swing: 0.3, spec: { kick: 'x.....x...x.....', snare: '....x.......x...', chat: 'x.x.x.x.x.x.x.x.', ohat: '..............x.' } },
  { id: 'trap', name: 'Trap', bpm: 140, swing: 0, spec: { kick: 'x.....x...x.....', snare: '........x.......', clap: '........x.......', chat: 'xoxoxoxoxoxoxxxx', ohat: '......x.......x.' } },
  { id: 'breaks', name: 'Breakbeat', bpm: 130, swing: 0.1, spec: { kick: 'x.....x...x.....', snare: '....x..o.o..x...', chat: 'x.x.x.x.x.x.x.x.', crash: 'x...............' } },
  { id: 'latin', name: 'Reggaeton', bpm: 96, swing: 0, spec: { kick: 'x..x..x...x..x..', snare: '...x..x....x..x.', chat: 'x.x.x.x.x.x.x.x.', perc: '.o..o..o.o..o..o' } },
  { id: 'dnb', name: 'Drum & bass', bpm: 174, swing: 0, spec: { kick: 'x.........x.....', snare: '....x.......x...', chat: 'x.x.x.x.x.x.x.x.', ohat: '.......x.......x' } },
  { id: 'toms', name: 'Tom groove', bpm: 110, swing: 0, spec: { kick: 'x...x...x...x...', tomLo: '..x...x...x..x..', tomHi: '.x..x..x..x.....', shaker: 'xoxoxoxoxoxoxoxo', crash: 'x...............' } },
];

export function buildPreset(p: (typeof PRESET_SPECS)[number], len: StepLen): Pattern {
  const steps = emptySteps(len);
  for (const v of VOICES) { const r = p.spec[v]; if (r) steps[v] = parseRow(r, len); }
  if (len === 32) { // 4x8: second bar gets a small fill so the loop breathes
    for (const [v, i, x] of [['snare', 28, 0.55], ['snare', 30, 0.8], ['tomHi', 29, 0.7], ['tomLo', 31, 0.9]] as [Voice, number, number][]) steps[v][i] = x;
  }
  return { id: `${p.id}${len}`, name: p.name, len, steps, builtin: true };
}
export const PRESET_INFO = PRESET_SPECS.map((p) => ({ id: p.id, name: p.name, bpm: p.bpm, swing: p.swing }));
export const presetPattern = (id: string, len: StepLen): Pattern => buildPreset(PRESET_SPECS.find((p) => p.id === id) ?? PRESET_SPECS[0], len);

/** Resize a pattern 16 ↔ 32 steps, keeping what's there (16→32 repeats the bar). */
export function resizePattern(p: Pattern, len: StepLen): Pattern {
  if (p.len === len) return p;
  const steps = emptySteps(len);
  for (const v of VOICES) for (let i = 0; i < len; i++) steps[v][i] = p.steps[v][i % p.len] ?? 0;
  return { ...p, len, steps };
}

export function toggleStep(p: Pattern, v: Voice, i: number): Pattern {
  const row = p.steps[v].slice();
  row[i] = row[i] > 0 ? 0 : 1;
  return { ...p, builtin: false, steps: { ...p.steps, [v]: row } };
}

/** Voices that actually sound given mute/solo state. */
export function audibleVoices(mute: Set<Voice>, solo: Set<Voice>): Voice[] {
  return VOICES.filter((v) => (solo.size ? solo.has(v) : !mute.has(v)));
}

/** Validate a pattern loaded from storage. Returns null when malformed. */
export function sanitizePattern(x: unknown): Pattern | null {
  const p = x as Pattern;
  if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || (p.len !== 16 && p.len !== 32) || !p.steps) return null;
  const steps = emptySteps(p.len);
  for (const v of VOICES) {
    const r = p.steps[v];
    if (Array.isArray(r)) for (let i = 0; i < p.len; i++) steps[v][i] = Math.max(0, Math.min(1, Number(r[i]) || 0));
  }
  return { id: p.id, name: p.name.slice(0, 40), len: p.len, steps };
}
