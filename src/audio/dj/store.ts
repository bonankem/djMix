import { create } from 'zustand';
import type { FxSlotSnap } from './effects';
import type { DeckId, XfCurve } from './safe';
import type { CueKind } from '../cues';

/**
 * Low-frequency deck/mixer state mirrored from the engine for React (loaded track, transport state, knob positions…).
 * Playback position, waveform scrolling and meters are NOT here: they change every frame and are read straight from
 * the engine by the components that draw them.
 */
export type DeckPhase = 'empty' | 'loading' | 'decoding' | 'ready' | 'error';
export interface HotCue { t: number; label: string; /** id of the saved / automatic cue this pad stands for */ cueId?: string; kind?: CueKind }
export interface LoopState { on: boolean; s: number; e: number }
export interface Band3 { lo: number; mid: number; hi: number }

export interface DeckSnap {
  id: DeckId;
  phase: DeckPhase;
  /** progress text while loading */
  note: string;
  error: string;
  trackId: string | null;
  name: string;
  duration: number;
  playing: boolean;
  pitch: number;
  range: number;
  rate: number;
  sync: boolean;
  loop: LoopState;
  cue: number;
  hot: (HotCue | null)[];
  mem: number[];
  fader: number;
  trimDb: number;
  eq: Band3;
  kill: { lo: boolean; mid: boolean; hi: boolean };
  filt: number;
  pfl: boolean;
  /** how loud this deck is in the main output right now (fader × crossfader × master), 0..1 */
  audible: number;
  /** playing and audible: loading into it would interrupt the music */
  live: boolean;
  /** the two effect slots in this deck's own signal chain */
  fx: FxSlotSnap[];
  /** brake / backspin duration in seconds, restart-after, and whether one is running now */
  brakeT: number; spinT: number; resume: boolean; braking: boolean; rolling: boolean;
}

export const emptyDeck = (id: DeckId): DeckSnap => ({
  id, phase: 'empty', note: '', error: '', trackId: null, name: '', duration: 0, playing: false, pitch: 0, range: 0.08, rate: 1, sync: false,
  loop: { on: false, s: 0, e: 0 }, cue: 0, hot: Array(8).fill(null), mem: [], fader: 1, trimDb: 0, eq: { lo: 0, mid: 0, hi: 0 },
  kill: { lo: false, mid: false, hi: false }, filt: 0, pfl: false, audible: 0, live: false,
  fx: [], brakeT: 1.5, spinT: 1, resume: false, braking: false, rolling: false,
});

export interface MixerSnap { x: number; curve: XfCurve; master: number; autoMix: boolean; recording: boolean; audio: 'off' | 'running' | 'suspended' }

export type LoadTarget = 'auto' | 'A' | 'B';
export interface UiPrefs {
  /** seconds of audio visible across the waveform lanes */
  zoom: number;
  /** snap new hot cues and loops to the beat grid */
  quant: boolean;
  /** library panel height in px; 0 = fill whatever the decks leave */
  libHeight: number;
  loadTarget: LoadTarget;
  libSource: string;
  /** what the bottom panel shows: the music library or the drum machine */
  bottom: 'library' | 'drums';
  /** hide jumps while a deck plays: cross-fade, sweep and beat-matched landing */
  skipFx: boolean;
  /** Easy mode: only the essential controls are shown (everything stays available in Pro) */
  easy: boolean;
}

const KEY = 'afterbeat.dj.ui';
const DEFAULT_UI: UiPrefs = { zoom: 16, quant: true, libHeight: 0, loadTarget: 'auto', libSource: 'all', bottom: 'library', skipFx: true, easy: true };
function loadUi(): UiPrefs {
  try { return { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return DEFAULT_UI; }
}

interface DJState {
  ready: boolean;
  A: DeckSnap;
  B: DeckSnap;
  mixer: MixerSnap;
  ui: UiPrefs;
  lastLoaded: DeckId | null;
  setUi(p: Partial<UiPrefs>): void;
}

export const useDJ = create<DJState>((set, get) => ({
  ready: false,
  A: emptyDeck('A'),
  B: emptyDeck('B'),
  mixer: { x: 0.5, curve: 'smooth', master: 0.8, autoMix: false, recording: false, audio: 'off' },
  ui: loadUi(),
  lastLoaded: null,
  setUi: (p) => {
    const ui = { ...get().ui, ...p };
    set({ ui });
    try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* private mode */ }
  },
}));
