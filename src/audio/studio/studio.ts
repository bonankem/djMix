import { create } from 'zustand';
import { engine, useStore } from '../../store/useStore';
import { idb, safe } from '../../lib/db';
import { output } from '../output';
import { FxEngine, type SendFx } from './fx';
import { beatSeconds, secondsToBoundary, swingDelay, upcomingSteps } from './clock';
import { VOICES, audibleVoices, presetPattern, resizePattern, sanitizePattern, toggleStep, PRESET_INFO, type Pattern, type StepLen, type Voice } from './drumLogic';
import { playBuffer, playDrum, playPadSound, type PadSound } from './synth';
import { plannerFor, recipeOf, styleOf, type RecipeId, type StyleId } from './personality';
import { candidateSlots, pickSlot, type TagMode } from './tagLogic';

// ───────────────────────── persisted state ─────────────────────────
export type Tab = 'style' | 'fx' | 'drums' | 'pads' | 'tags';
export interface PadAssign { sound?: PadSound; sampleId?: string; name?: string }
export interface DjTag { id: string; name: string; collection: string; duration: number; volume: number; fadeIn: number; fadeOut: number; reverb: number; echo: number; pitch: number }
export interface Collection { id: string; name: string }
export type Quant = 'off' | 'beat' | 'bar';

export interface StudioState {
  open: boolean;
  tab: Tab;
  style: StyleId; recipe: RecipeId | 'auto'; intensity: number; styleOn: boolean;
  fx: Record<SendFx, number>; filter: number;
  drumsOn: boolean; pattern: Pattern; saved: Pattern[]; bpm: number; sync: boolean; swing: number; drumVol: number;
  mute: Voice[]; solo: Voice[]; voiceVol: Record<Voice, number>; voiceSample: Partial<Record<Voice, string>>; liveStep: number;
  pads: PadAssign[]; quant: Quant; padFlash: number[];
  midi: string;
  collections: Collection[]; tags: DjTag[]; tagVol: number; auto: boolean; modes: TagMode[]; every: number; random: boolean; duck: boolean;
  activeCollections: string[]; recording: boolean; tagPlaying: string | null; nextTag: string;
  message: string;
}

const KEY = 'afterbeat.studio.v1';
const DEFAULT_PADS: PadAssign[] = [
  { sound: 'airhorn' }, { sound: 'siren' }, { sound: 'cheer' }, { sound: 'scratch' },
  { sound: 'impact' }, { sound: 'riser' }, { sound: 'downlifter' }, { sound: 'fill' },
  {}, {}, {}, {},
];
// 1–5 are the drum keys (see DRUM_KEYS); the performance pads use the rest of the keyboard
export const PAD_KEYS = ['6', '7', '8', '9', 'q', 'w', 'e', 'r', 'z', 'x', 'c', 'v'];
const DEFAULT_COLLECTION: Collection = { id: 'mine', name: 'My tags' };

function initial(): StudioState {
  let saved: Partial<StudioState> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { /* corrupt → defaults */ }
  const pattern = sanitizePattern(saved.pattern) ?? presetPattern('four', 16);
  return {
    open: false, tab: 'style', style: saved.style ?? 'club', recipe: saved.recipe ?? 'auto', intensity: saved.intensity ?? 0.6, styleOn: saved.styleOn ?? false,
    fx: { echo: 0, delay: 0, reverb: 0, flanger: 0, phaser: 0 }, filter: 0,
    drumsOn: false, pattern, saved: (saved.saved ?? []).map(sanitizePattern).filter((p): p is Pattern => !!p),
    bpm: saved.bpm ?? 124, sync: saved.sync ?? true, swing: saved.swing ?? 0, drumVol: saved.drumVol ?? 0.7,
    mute: saved.mute ?? [], solo: [],
    voiceVol: { ...Object.fromEntries(VOICES.map((v) => [v, 0.8])), ...(saved.voiceVol ?? {}) } as Record<Voice, number>,
    voiceSample: saved.voiceSample ?? {}, liveStep: -1,
    pads: Array.isArray(saved.pads) && saved.pads.length === 12 ? saved.pads : DEFAULT_PADS, quant: saved.quant ?? 'beat', padFlash: new Array(12).fill(0),
    midi: '',
    collections: saved.collections?.length ? saved.collections : [DEFAULT_COLLECTION], tags: saved.tags ?? [], tagVol: saved.tagVol ?? 0.9,
    auto: saved.auto ?? false, modes: saved.modes ?? ['start', 'before'], every: saved.every ?? 4, random: saved.random ?? true, duck: saved.duck ?? true,
    activeCollections: saved.activeCollections ?? ['mine'], recording: false, tagPlaying: null, nextTag: '',
    message: '',
  };
}

export const useStudio = create<StudioState>(() => initial());
const set = useStudio.setState, get = useStudio.getState;
export const setStudio = set;

let saveT: number | null = null;
useStudio.subscribe(() => {
  if (saveT) return;
  saveT = window.setTimeout(() => {
    saveT = null;
    const s = useStudio.getState();
    const out = {
      style: s.style, recipe: s.recipe, intensity: s.intensity, styleOn: s.styleOn, pattern: s.pattern, saved: s.saved, bpm: s.bpm, sync: s.sync,
      swing: s.swing, drumVol: s.drumVol, mute: s.mute, voiceVol: s.voiceVol, voiceSample: s.voiceSample, pads: s.pads, quant: s.quant,
      collections: s.collections, tags: s.tags, tagVol: s.tagVol, auto: s.auto, modes: s.modes, every: s.every, random: s.random, duck: s.duck,
      activeCollections: s.activeCollections,
    };
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch { /* storage full / private mode */ }
  }, 300);
});

// ───────────────────────── runtime ─────────────────────────
class Runtime {
  ctx: AudioContext | null = null;
  fx: FxEngine | null = null;
  drumBus!: GainNode; padBus!: GainNode; tagBus!: GainNode;
  samples = new Map<string, AudioBuffer>();
  autoDrums = false;
  private tagReverb: ConvolverNode | null = null;
  private lastStep = -Infinity; private lastTrack: string | null = null;
  private freeNext = 0; private freeStep = 0;
  private autoStopAt = 0;
  private fast: number | null = null; private slow: number | null = null;
  private tagPlan: { trackId: string; mode: TagMode; at: number; tagId: string } | null = null;
  private tagDecided = new Set<string>();
  private tracksSinceTag = 99;
  private lastTrackId: string | null = null;
  private firstOfSet = true;
  private txDone = new Set<string>();
  private active: { src: AudioBufferSourceNode } | null = null;
  private rec: { mr: MediaRecorder; chunks: Blob[]; stream: MediaStream } | null = null;

  attach(g: { ctx: AudioContext; deckBus: GainNode; master: GainNode }) {
    this.detach();
    const { ctx } = g;
    this.ctx = ctx;
    this.fx = new FxEngine(ctx);
    g.deckBus.disconnect();
    g.deckBus.connect(this.fx.input);
    this.fx.output.connect(g.master);
    const bus = (v: number) => { const n = ctx.createGain(); n.gain.value = v; n.connect(g.master); return n; };
    this.drumBus = bus(get().drumVol); this.padBus = bus(0.9); this.tagBus = bus(get().tagVol);
    const f = get();
    for (const k of Object.keys(f.fx) as SendFx[]) this.fx.setLevel(k, f.fx[k]);
    this.fx.setFilter(f.filter);
    this.fast = window.setInterval(() => this.drumTick(), 30);
    this.slow = window.setInterval(() => this.slowTick(), 200);
  }
  detach() {
    if (this.fast) clearInterval(this.fast);
    if (this.slow) clearInterval(this.slow);
    this.fast = this.slow = null;
    try { this.active?.src.stop(); } catch { /* ok */ }
    this.active = null;
    this.fx?.dispose(); this.fx = null;
    if (this.ctx) for (const n of [this.drumBus, this.padBus, this.tagBus]) { try { n.disconnect(); } catch { /* ok */ } }
    this.ctx = null; this.autoDrums = false; this.tagReverb = null;
    this.lastStep = -Infinity;
    set({ drumsOn: false, tagPlaying: null });
  }

  /** The audio graph exists only after the first Play. */
  async ready(): Promise<boolean> {
    if (this.ctx) { if (this.ctx.state !== 'running') await this.ctx.resume().catch(() => undefined); return true; }
    try { await engine.ensureReady(); } catch { /* handled below */ }
    const g = engine.graph();
    if (!g) { set({ message: 'Press play on a track first. The studio needs the audio engine running.' }); return false; }
    if (!this.ctx) this.attach(g);
    return !!this.ctx;
  }

  // ───────── playhead / beat clock ─────────
  playhead() {
    const st = useStore.getState();
    const id = st.currentId;
    const track = id ? st.tracks[id] : undefined;
    const p = engine.positionOf(id);
    return { id, track, an: track?.analysis, pos: p?.pos ?? 0, rate: engine.currentRate() || 1, playing: st.snapshot.status === 'playing' };
  }
  beat(): number {
    const h = this.playhead();
    return beatSeconds(h.an, h.rate) ?? 60 / get().bpm;
  }
  /** Delay (real s) until the quantisation boundary; 0 when off or no beat grid. */
  quantDelay(q: Quant = get().quant): number {
    if (q === 'off') return 0;
    const h = this.playhead();
    if (!h.playing) return 0;
    return secondsToBoundary(h.an, h.pos, h.rate, q === 'bar' ? 4 : 1) ?? 0;
  }

  // ───────── drums ─────────
  async startDrums(auto = false) {
    if (!(await this.ready())) return;
    if (get().drumsOn) return;
    this.autoDrums = auto;
    this.lastStep = -Infinity; this.freeNext = 0;
    this.drumBus.gain.cancelScheduledValues(0);
    this.drumBus.gain.setValueAtTime(get().drumVol, this.ctx!.currentTime);
    set({ drumsOn: true });
  }
  stopDrums(fade = 0.15) {
    if (!this.ctx || !get().drumsOn) return;
    const t = this.ctx.currentTime;
    this.drumBus.gain.cancelScheduledValues(t);
    this.drumBus.gain.setValueAtTime(this.drumBus.gain.value, t);
    this.drumBus.gain.linearRampToValueAtTime(0, t + fade);
    this.autoDrums = false;
    window.setTimeout(() => {
      if (!this.ctx) return;
      set({ drumsOn: false, liveStep: -1 });
      this.drumBus.gain.cancelScheduledValues(0);
      this.drumBus.gain.setValueAtTime(get().drumVol, this.ctx.currentTime);
    }, fade * 1000 + 30);
  }
  setDrumVolume(v: number) {
    set({ drumVol: v });
    if (this.ctx && !this.autoDrums) this.drumBus.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03);
  }

  private hit(v: Voice, when: number, vel: number) {
    const ctx = this.ctx!;
    const s = get();
    const gain = vel * (s.voiceVol[v] ?? 0.8);
    const sid = s.voiceSample[v];
    const buf = sid ? this.samples.get(sid) : undefined;
    if (buf) playBuffer(ctx, this.drumBus, buf, when, gain, 1, 4);
    else playDrum(ctx, this.drumBus, v, when, gain);
  }
  /** Finger-drumming: sounds immediately, no beat quantising. */
  hitNow(v: Voice) {
    void this.ready().then((ok) => { if (ok) this.hit(v, this.ctx!.currentTime, 1); });
  }
  hitLive(v: Voice) {
    void this.ready().then((ok) => { if (ok) this.hit(v, this.ctx!.currentTime + this.quantDelay(), 1); });
  }

  private drumTick() {
    const ctx = this.ctx; const s = get();
    if (!ctx || !s.drumsOn) return;
    if (this.autoDrums && this.autoStopAt && ctx.currentTime > this.autoStopAt) { this.autoStopAt = 0; this.stopDrums(this.beat() * 3); return; }
    const voices = audibleVoices(new Set(s.mute), new Set(s.solo));
    const len = s.pattern.len;
    const h = this.playhead();
    const play = (step: number, inSec: number, sec: number) => {
      const i = ((step % len) + len) % len;
      const when = ctx.currentTime + inSec + swingDelay(i, sec, s.swing);
      for (const v of voices) { const vel = s.pattern.steps[v][i]; if (vel > 0) this.hit(v, when, vel); }
      window.setTimeout(() => { if (get().drumsOn) set({ liveStep: i }); }, Math.max(0, (when - ctx.currentTime) * 1000));
    };
    const grid = s.sync && h.playing && h.an && h.an.bpm > 0 && h.an.beatConfidence >= 0.3;
    if (grid) {
      if (h.id !== this.lastTrack) { this.lastTrack = h.id; this.lastStep = -Infinity; }
      const stepSec = 60 / h.an!.bpm / 4 / h.rate;
      for (const u of upcomingSteps(h.an!, h.pos, h.rate, 4, 0.2, this.lastStep)) { play(u.step, u.inSec, stepSec); this.lastStep = u.step; }
    } else {
      // free-running clock: no steady beat to follow, or sync is off
      const stepSec = 60 / s.bpm / 4;
      if (!this.freeNext || this.freeNext < ctx.currentTime - 0.1) { this.freeNext = ctx.currentTime + 0.06; this.freeStep = 0; }
      while (this.freeNext < ctx.currentTime + 0.2) { play(this.freeStep, this.freeNext - ctx.currentTime, stepSec); this.freeNext += stepSec; this.freeStep++; }
      this.lastStep = -Infinity;
    }
  }

  // ───────── pads ─────────
  async firePad(i: number) {
    const a = get().pads[i];
    if (!a || (!a.sound && !a.sampleId)) { set({ message: 'This pad is empty. Choose a sound or load your own sample for it.' }); return; }
    if (!(await this.ready())) return;
    const ctx = this.ctx!;
    const when = ctx.currentTime + this.quantDelay();
    if (a.sampleId) {
      const buf = this.samples.get(a.sampleId) ?? (await this.loadSampleBuffer(a.sampleId));
      if (!buf) { set({ message: 'That sample could not be loaded. Re-assign the pad.' }); return; }
      playBuffer(ctx, this.padBus, buf, when, 1, 1, 12);
    } else if (a.sound) playPadSound(ctx, this.padBus, a.sound, when, this.beat());
    const f = get().padFlash.slice(); f[i] = performance.now(); set({ padFlash: f });
  }
  setPadSound(i: number, sound: PadSound | '') {
    const pads = get().pads.slice();
    pads[i] = sound ? { sound } : {};
    set({ pads });
  }
  async assignSample(target: { pad: number } | { voice: Voice }, file: File) {
    const id = await this.saveSample(file);
    if (!id) return;
    if ('pad' in target) { const pads = get().pads.slice(); pads[target.pad] = { sampleId: id, name: file.name.replace(/\.[^.]+$/, '').slice(0, 14) }; set({ pads }); }
    else set({ voiceSample: { ...get().voiceSample, [target.voice]: id } });
  }
  clearVoiceSample(v: Voice) { const m = { ...get().voiceSample }; delete m[v]; set({ voiceSample: m }); }
  async saveSample(file: File): Promise<string | null> {
    if (file.size > 8 * 1024 * 1024) { set({ message: 'Samples must be under 8 MB.' }); return null; }
    const buf = await this.decode(file);
    if (!buf) { set({ message: `${file.name} could not be decoded as audio.` }); return null; }
    if (buf.duration > 30) { set({ message: 'Samples can be at most 30 seconds.' }); return null; }
    const id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.samples.set(id, buf);
    await safe(idb.put('kv', file, 'sample:' + id));
    return id;
  }
  async loadSampleBuffer(id: string): Promise<AudioBuffer | null> {
    const b2 = await safe(idb.get<Blob>('kv', id.startsWith('tag:') ? id : 'sample:' + id));
    if (!b2) return null;
    const b = await this.decode(b2);
    if (b) this.samples.set(id, b);
    return b;
  }
  async decode(blob: Blob): Promise<AudioBuffer | null> {
    try {
      const off = new OfflineAudioContext(1, 1, 44100);
      return await off.decodeAudioData(await blob.arrayBuffer());
    } catch { return null; }
  }
  async warmSamples() {
    const s = get();
    const ids = new Set<string>([...Object.values(s.voiceSample), ...s.pads.map((p) => p.sampleId)].filter((x): x is string => !!x));
    for (const id of ids) if (!this.samples.has(id)) await this.loadSampleBuffer(id);
  }

  /** MIDI notes 36..47 (General-MIDI drum pads) trigger pads 1..12. Opt-in; needs a browser with Web MIDI. */
  async connectMidi() {
    if (!('requestMIDIAccess' in navigator)) { set({ midi: 'Web MIDI is not supported in this browser (try Chrome or Edge).' }); return; }
    try {
      const acc = await navigator.requestMIDIAccess();
      const bind = () => {
        const names: string[] = [];
        acc.inputs.forEach((inp) => {
          names.push(inp.name || 'MIDI input');
          inp.onmidimessage = (e) => {
            const d = e.data; if (!d || d.length < 3) return;
            if ((d[0] & 0xf0) === 0x90 && d[2] > 0 && d[1] >= 36 && d[1] <= 47) void this.firePad(d[1] - 36);
          };
        });
        set({ midi: names.length ? `Connected: ${names.join(', ')}. Notes 36–47 play the pads.` : 'No MIDI controller found. Plug one in and press Connect again.' });
      };
      acc.onstatechange = bind;
      bind();
    } catch { set({ midi: 'MIDI access was blocked. Allow it in the browser to use a controller.' }); }
  }

  // ───────── fx ─────────
  setSend(k: SendFx, v: number) { set({ fx: { ...get().fx, [k]: v } }); this.fx?.setLevel(k, v); }
  setFilter(v: number) { set({ filter: v }); this.fx?.setFilter(v); }
  async momentary(kind: 'stutter' | 'repeat', on: boolean) {
    if (!(await this.ready())) return;
    this.fx!.setBeat(this.beat());
    const when = this.ctx!.currentTime + (on ? this.quantDelay('beat') : 0);
    if (kind === 'stutter') this.fx!.stutter(on, 0.25, when); else this.fx!.beatRepeat(on, 1, when);
  }
  async oneShot(kind: 'tape' | 'vinyl' | 'brake' | 'spinback' | 'sweep' | 'build' | 'drop' | RecipeId) {
    if (!(await this.ready())) return;
    const ctx = this.ctx!, fx = this.fx!;
    const b = this.beat();
    fx.setBeat(b);
    const when = ctx.currentTime + this.quantDelay();
    const I = get().intensity;
    switch (kind) {
      case 'tape': case 'vinyl': case 'brake': case 'spinback': {
        const secs = kind === 'tape' ? 1.8 : kind === 'vinyl' ? 0.7 : 1.2;
        if (!engine.rateFx(kind, secs)) set({ message: 'Brake effects work on the playing track, outside of a mix. Wait for the transition to finish.' });
        else if (kind === 'spinback') playPadSound(ctx, this.padBus, 'scratch', ctx.currentTime);
        break;
      }
      case 'sweep': fx.noiseSweep(when, b * 8, true); break;
      case 'build': fx.buildUp(when, b * 8, I); break;
      case 'drop': fx.bassDrop(when, Math.max(0.5, I)); break;
      default: fx.recipe(kind, when, b * 8, I);
    }
  }
  resetFx() {
    this.fx?.reset();
    set({ fx: { echo: 0, delay: 0, reverb: 0, flanger: 0, phaser: 0 }, filter: 0 });
  }

  // ───────── mix style ─────────
  applyStyle() {
    const s = get();
    const st = styleOf(s.style);
    useStore.getState().updateSettings({ personality: plannerFor(st, s.recipe) });
  }

  // ───────── tags ─────────
  async importTag(file: File, collection: string) {
    if (file.size > 10 * 1024 * 1024) { set({ message: 'Tags must be under 10 MB.' }); return; }
    const buf = await this.decode(file);
    if (!buf) { set({ message: `${file.name} could not be decoded as audio.` }); return; }
    if (buf.duration > 20) { set({ message: 'A DJ tag should be 20 seconds or shorter.' }); return; }
    await this.addTag(file, buf.duration, file.name.replace(/\.[^.]+$/, ''), collection, buf);
  }
  private async addTag(blob: Blob, duration: number, name: string, collection: string, buf: AudioBuffer) {
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    await safe(idb.put('kv', blob, 'tag:' + id));
    this.samples.set('tag:' + id, buf);
    const tag: DjTag = { id, name: name.slice(0, 28), collection, duration, volume: 1, fadeIn: 0.05, fadeOut: 0.25, reverb: 0, echo: 0, pitch: 0 };
    set({ tags: [...get().tags, tag], nextTag: get().nextTag || id });
  }
  updateTag(id: string, patch: Partial<DjTag>) { set({ tags: get().tags.map((t) => (t.id === id ? { ...t, ...patch } : t)) }); }
  async deleteTag(id: string) { this.samples.delete('tag:' + id); await safe(idb.delete('kv', 'tag:' + id)); set({ tags: get().tags.filter((t) => t.id !== id) }); }
  addCollection(name: string) {
    const n = name.trim().slice(0, 24); if (!n) return;
    const id = 'c' + Date.now().toString(36);
    set({ collections: [...get().collections, { id, name: n }], activeCollections: [...get().activeCollections, id] });
  }
  async deleteCollection(id: string) {
    if (id === 'mine') return;
    for (const t of get().tags.filter((x) => x.collection === id)) await this.deleteTag(t.id);
    set({ collections: get().collections.filter((c) => c.id !== id), activeCollections: get().activeCollections.filter((c) => c !== id) });
  }
  private async tagBuffer(id: string): Promise<AudioBuffer | null> {
    return this.samples.get('tag:' + id) ?? (await this.loadSampleBuffer('tag:' + id));
  }
  /** Private preview through the headphone route. Refuses (with the reason) when no private route exists. */
  async previewTag(id: string) {
    const blob = await safe(idb.get<Blob>('kv', 'tag:' + id));
    if (!blob) { set({ message: 'Tag audio not found.' }); return; }
    if (!(await this.ready())) return;
    const ok = await output.startPreview('tag:' + id, blob, 0);
    if (!ok) set({ message: output.blockedReason() ?? 'Preview could not start.' });
  }
  async playTag(id: string, whenCtx?: number) {
    const tag = get().tags.find((t) => t.id === id);
    if (!tag || !(await this.ready())) return;
    const buf = await this.tagBuffer(id);
    if (!buf) { set({ message: `${tag.name} could not be loaded.` }); return; }
    const ctx = this.ctx!;
    const t = Math.max(whenCtx ?? ctx.currentTime, ctx.currentTime);
    try { this.active?.src.stop(); } catch { /* already finished */ }
    const rate = Math.pow(2, tag.pitch / 12);
    const dur = buf.duration / rate;
    const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rate;
    const g = ctx.createGain();
    const peak = Math.min(1.6, tag.volume);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + Math.max(0.005, tag.fadeIn));
    g.gain.setValueAtTime(peak, Math.max(t + tag.fadeIn, t + dur - tag.fadeOut));
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    src.connect(g); g.connect(this.tagBus);
    if (tag.echo > 0) {
      const d = ctx.createDelay(1.5); d.delayTime.value = Math.min(1.4, this.beat() * 0.75);
      const fb = ctx.createGain(); fb.gain.value = 0.38; const w = ctx.createGain(); w.gain.value = tag.echo * 0.7;
      g.connect(d); d.connect(fb).connect(d); d.connect(w).connect(this.tagBus);
    }
    if (tag.reverb > 0) {
      if (!this.tagReverb) {
        const c = ctx.createConvolver(); const len = Math.floor(ctx.sampleRate * 1.8); const ib = ctx.createBuffer(2, len, ctx.sampleRate);
        for (let ch = 0; ch < 2; ch++) { const dd = ib.getChannelData(ch); for (let i = 0; i < len; i++) dd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.4); }
        c.buffer = ib; c.connect(this.tagBus); this.tagReverb = c;
      }
      const w = ctx.createGain(); w.gain.value = tag.reverb * 0.9; g.connect(w).connect(this.tagReverb);
    }
    src.start(t);
    this.active = { src };
    if (get().duck) this.fx?.duck(0.35, 0.1, Math.max(0.2, dur - 0.3), 0.45, t - 0.05);
    window.setTimeout(() => set({ tagPlaying: tag.name }), Math.max(0, (t - ctx.currentTime) * 1000));
    window.setTimeout(() => { if (get().tagPlaying === tag.name) set({ tagPlaying: null }); }, Math.max(0, (t - ctx.currentTime + dur) * 1000) + 100);
    this.tracksSinceTag = 0;
  }
  async startRecording() {
    if (this.rec) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { set({ message: 'Recording is not supported in this browser.' }); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
      const mr = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      this.rec = { mr, chunks, stream };
      mr.start();
      set({ recording: true });
      window.setTimeout(() => { if (this.rec?.mr === mr) void this.stopRecording(); }, 15000); // safety cap
    } catch (e) {
      set({ message: (e as DOMException).name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in the address bar to record a tag.' : 'No microphone could be opened.' });
    }
  }
  async stopRecording(collection = get().collections[0].id) {
    const r = this.rec; if (!r) return;
    this.rec = null;
    const done = new Promise<void>((res) => { r.mr.onstop = () => res(); });
    r.mr.stop(); await done;
    r.stream.getTracks().forEach((t) => t.stop());
    set({ recording: false });
    const blob = new Blob(r.chunks, { type: r.mr.mimeType || 'audio/webm' });
    const buf = await this.decode(blob);
    if (!buf || buf.duration < 0.2) { set({ message: 'That recording was empty. Try again, a little closer to the mic.' }); return; }
    await this.addTag(blob, buf.duration, `Recording ${get().tags.length + 1}`, collection, buf);
  }
  pool(): DjTag[] { const s = get(); return s.tags.filter((t) => s.activeCollections.includes(t.collection)); }
  pickTag(): DjTag | null {
    const p = this.pool(); if (!p.length) return null;
    const s = get();
    if (s.random) return p[Math.floor(Math.random() * p.length)];
    return p.find((t) => t.id === s.nextTag) ?? p[0];
  }
  /** Manual schedule: put this tag on the next transition (or the next instrumental part). */
  queueTag(tagId: string, mode: TagMode) {
    const h = this.playhead();
    if (!h.id) { set({ message: 'Start a track first.' }); return; }
    const tag = get().tags.find((t) => t.id === tagId); if (!tag) return;
    const info = engine.mixInfo();
    const dur = tag.duration / Math.pow(2, tag.pitch / 12) / h.rate;
    const slot = pickSlot(candidateSlots({ an: h.an, mode, pos: h.pos, dur, window: info.window }), false);
    if (slot === null) { set({ message: 'No suitable moment was found in this track for that placement. Try another one or play it now.' }); return; }
    this.tagPlan = { trackId: h.id, mode, at: slot, tagId };
    set({ message: `“${tag.name}” will play ${Math.max(0, Math.round((slot - h.pos) / h.rate))} s from now.` });
  }
  planned() { return this.tagPlan; }

  // ───────── automation (transitions, tags) ─────────
  private slowTick() {
    const ctx = this.ctx; if (!ctx) return;
    const s = get();
    const h = this.playhead();
    this.fx?.setBeat(beatSeconds(h.an, h.rate));
    if (!h.playing || !h.id) return;
    const info = engine.mixInfo();

    if (h.id !== this.lastTrackId) {
      if (this.lastTrackId) { this.tracksSinceTag++; this.firstOfSet = false; }
      this.lastTrackId = h.id; this.tagPlan = null;
    }

    // 1. transition style: effect recipe + drums, locked to the planned mix start
    if (s.styleOn && info.phase !== 'mixing' && info.plan && info.secondsToMix !== null && info.secondsToMix < 4.5 && info.nextId) {
      const key = h.id + '>' + info.nextId;
      if (!this.txDone.has(key)) {
        this.txDone.add(key);
        if (this.txDone.size > 40) this.txDone = new Set([...this.txDone].slice(-10));
        const st = styleOf(s.style);
        const rid = s.recipe === 'auto' ? st.recipe : s.recipe;
        const start = ctx.currentTime + info.secondsToMix;
        const len = info.plan.duration;
        if (recipeOf(rid).live) this.fx?.recipe(rid, start, len, s.intensity);
        if (st.drums.onTransition && !s.drumsOn && st.drums.level > 0) {
          set({ pattern: presetPattern(st.drums.preset, 16) });
          void this.startDrums(true).then(() => {
            if (!this.ctx) return;
            const b = this.beat(), t = this.ctx.currentTime;
            const level = st.drums.level * get().drumVol;
            this.drumBus.gain.cancelScheduledValues(t);
            this.drumBus.gain.setValueAtTime(0.0001, t);
            this.drumBus.gain.setValueAtTime(0.0001, Math.max(t, start - 0.05));
            this.drumBus.gain.linearRampToValueAtTime(level, Math.max(t + 0.1, start + b * 4));
            this.autoStopAt = start + len + b * 4;
          });
        }
      }
    }

    // 2. DJ tags
    if (s.tagPlaying) return;
    const pool = this.pool();
    if (!pool.length) return;
    if (this.tagPlan && this.tagPlan.trackId === h.id) {
      const wait = (this.tagPlan.at - h.pos) / h.rate;
      if (wait < -0.5) this.tagPlan = null;
      else if (wait <= 0.45) { const p = this.tagPlan; this.tagPlan = null; void this.playTag(p.tagId, ctx.currentTime + Math.max(0, wait)); }
      return;
    }
    const doneKey = h.id + '|' + (info.nextId ?? '');
    if (!s.auto || this.tagDecided.has(doneKey)) return;
    const due = this.firstOfSet ? s.modes.includes('start') : this.tracksSinceTag >= s.every;
    if (!due) return;
    const tag = this.pickTag(); if (!tag) return;
    const dur = tag.duration / Math.pow(2, tag.pitch / 12) / h.rate;
    const order = [...s.modes].sort(() => Math.random() - 0.5);
    const modes: TagMode[] = this.firstOfSet && s.modes.includes('start') ? ['start'] : order.filter((m) => m !== 'start');
    for (const mode of modes) {
      const slot = pickSlot(candidateSlots({ an: h.an, mode, pos: h.pos, dur, window: info.window }), s.random);
      if (slot !== null) { this.tagPlan = { trackId: h.id, mode, at: slot, tagId: tag.id }; return; }
    }
    // window-based modes may only become available later; give up near the end of the track
    if ((h.an?.duration ?? 0) - h.pos < 8) { this.tagDecided.add(doneKey); if (this.firstOfSet) this.firstOfSet = false; }
  }
}

export const studio = new Runtime();

let hooked = false;
export function initStudio() {
  if (hooked) return;
  hooked = true;
  (window as unknown as { __studio: unknown }).__studio = { studio, useStudio, setStudio }; // read-only debugging / test hook
  engine.onGraph = (g) => { if (g) studio.attach(g); else studio.detach(); };
  const g = engine.graph();
  if (g) studio.attach(g);
  void studio.warmSamples();
  for (const t of get().tags) void studio.loadSampleBuffer('tag:' + t.id);
}

export const patternActions = {
  setPreset(id: string) { const info = PRESET_INFO.find((p) => p.id === id); set({ pattern: presetPattern(id, get().pattern.len), ...(info ? { bpm: info.bpm, swing: info.swing } : {}) }); },
  toggle(v: Voice, i: number) { set({ pattern: toggleStep(get().pattern, v, i) }); },
  setLen(len: StepLen) { set({ pattern: resizePattern(get().pattern, len) }); },
  clear() {
    const p = get().pattern;
    const steps = Object.fromEntries(VOICES.map((v) => [v, new Array(p.len).fill(0)])) as Pattern['steps'];
    set({ pattern: { ...p, builtin: false, steps } });
  },
  save(name: string) {
    const p = get().pattern; const n = name.trim().slice(0, 30) || 'My pattern';
    const rec: Pattern = { ...p, id: 'u' + Date.now().toString(36), name: n, builtin: false };
    set({ saved: [...get().saved, rec], pattern: rec });
  },
  load(id: string) { const p = get().saved.find((x) => x.id === id); if (p) set({ pattern: p }); },
  remove(id: string) { set({ saved: get().saved.filter((x) => x.id !== id) }); },
  toggleMute(v: Voice) { const m = new Set(get().mute); if (m.has(v)) m.delete(v); else m.add(v); set({ mute: [...m] }); },
  toggleSolo(v: Voice) { const m = new Set(get().solo); if (m.has(v)) m.delete(v); else m.add(v); set({ solo: [...m] }); },
};

export const openStudio = (tab?: Tab) => set(tab ? { open: true, tab } : { open: true });
