import type { PrepMode } from './audio/countdown';

export type Personality = 'smooth' | 'balanced' | 'energetic';

/** Result of real signal analysis. Every field is computed from the audio, nothing is random. */
export interface Analysis {
  version: number;
  duration: number;
  /** Estimated tempo. 0 when no steady beat could be found. */
  bpm: number;
  /** 0..1 how steady/clear the beat looked. Below ~0.25 we treat the grid as unreliable. */
  beatConfidence: number;
  /** Time (s) of the first detected beat in the grid. */
  firstBeat: number;
  /** Time (s) of the first estimated downbeat (bar start). */
  downbeat: number;
  /** Musical key, Camelot notation e.g. "8A" (A minor). null when tonal content is unclear. */
  camelot: string | null;
  keyName: string | null;
  keyConfidence: number;
  /** 0..1 overall energy (loudness + rhythmic density + brightness). */
  energy: number;
  /** Integrated RMS loudness in dBFS and peak. */
  loudnessDb: number;
  peak: number;
  /** Linear gain that brings the track to the reference loudness (clamped). */
  normGain: number;
  /** Audible content start/end (s), silence trimmed. */
  trimStart: number;
  trimEnd: number;
  /** End of the intro (first sustained high-energy point, snapped to a phrase). */
  introEnd: number;
  /** Start of the outro (last sustained high-energy point, snapped to a phrase). */
  outroStart: number;
  /** 0.5 s resolution curves, 0..1. */
  energyCurve: number[];
  /** Low-end (kick/bass) presence. Drops indicate breakdowns. */
  bassCurve: number[];
  /** Mid-range (300–3400 Hz) dominance. A proxy for vocals, not a real vocal detector. */
  vocalCurve: number[];
  /** Overall vocal-proxy 0..1. */
  vocalness: number;
  /** Waveform peaks (0..1), WAVE_BUCKETS entries. */
  peaks: number[];
}

export const ANALYSIS_VERSION = 3;
export const WAVE_BUCKETS = 900;
export const CURVE_STEP = 0.5;

export interface TrackRecord {
  id: string;
  fileName: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  duration: number;
  mime: string;
  size: number;
  /** data URL for embedded artwork (resized) */
  artwork?: string;
  addedAt: number;
  analysis?: Analysis;
  status: 'queued' | 'analysing' | 'ready' | 'error';
  error?: string;
  /** Whether the audio blob is saved in this browser (IndexedDB) so it survives reload. */
  persisted: boolean;
  /** Small list thumbnail (≈96 px) for fast library rendering; `artwork` is the larger player image. */
  thumb?: string;
  // ── folder import (originals are never moved or modified; these only describe where they live) ──
  /** Library root the file was imported from (see useLibrary.roots). */
  rootId?: string;
  /** Path relative to the chosen folder, using "/" (includes the file name). */
  path?: string;
  /** Top-level collection derived from the folder structure (e.g. "Party Songs"). */
  collection?: string;
  /** Category / genre derived from the sub-folder (e.g. "Amapiano"). Kept even when the tag says otherwise. */
  category?: string;
  /** Folder path below the collection (e.g. "Amapiano/Old"). */
  folder?: string;
  /** Genre the user typed in; wins over folder and tag. */
  genreUser?: string;
  lastPlayed?: number;
  fileModified?: number;
  /** Tags / duration / thumbnail still to be read in the background. */
  needsMeta?: boolean;
}

/** The genre shown and used for matching: your edit, else the folder it lives in, else the file's own tag. */
export const genreOf = (t: Pick<TrackRecord, 'genre' | 'category' | 'genreUser'>): string => (t.genreUser || t.category || t.genre || '').trim();

export interface TransitionRecord {
  id: string;
  at: number; // session seconds
  fromId: string;
  toId: string;
  kind: 'beatmatched' | 'crossfade' | 'skip' | 'cut';
  seconds: number;
  rate: number; // incoming playbackRate applied
  note: string;
}

export interface Settings {
  personality: Personality;
  tempoMatch: boolean;
  eqMix: boolean;
  keyAware: boolean;
  autoDj: boolean; // false = classic gapless-ish crossfade only (queue order, no reorder of the rest)
  volume: number;
  persistFiles: boolean;
  /** Keep the set going: when the queue ends, Auto DJ builds another round from the same tracks. */
  loop: boolean;
  /** Auto DJ re-picks the next track live from the whole library (never overrides a locked track). */
  smartNext: boolean;
  /** Show live countdowns and the transition status. */
  countdowns: boolean;
  /** How far ahead previews / preparation are suggested. */
  prep: PrepMode;
}
