import { create } from 'zustand';
import type { ReadMode } from '../lib/folderOrg';

export interface Root { id: string; name: string; handle?: FileSystemDirectoryHandle; /** 'session' = chosen through a plain folder input, can't be reopened after a reload */ perm: 'granted' | 'prompt' | 'denied' | 'session'; mode: ReadMode; addedAt: number }
export interface Playlist { id: string; name: string; trackIds: string[] }
export interface Failure { path: string; reason: string }
export type JobPhase = 'idle' | 'scanning' | 'ready' | 'importing' | 'done' | 'cancelled' | 'error';

export interface Job {
  phase: JobPhase;
  rootName: string;
  /** files seen while scanning */
  found: number;
  audio: number;
  unsupported: { label: string; count: number }[];
  mode: ReadMode;
  suggested: ReadMode;
  preview: { collection: string; count: number; genres: { name: string; count: number }[] }[];
  indexed: number;
  added: number;
  dupes: number;
  relinked: number;
  failed: Failure[];
  metaDone: number;
  metaTotal: number;
  message: string;
  startedAt: number;
}
export const EMPTY_JOB: Job = { phase: 'idle', rootName: '', found: 0, audio: 0, unsupported: [], mode: 'parents', suggested: 'parents', preview: [], indexed: 0, added: 0, dupes: 0, relinked: 0, failed: [], metaDone: 0, metaTotal: 0, message: '', startedAt: 0 };

interface LibState {
  roots: Root[];
  playlists: Playlist[];
  job: Job;
  /** background analysis switch (pausing never affects playback) */
  bgPaused: boolean;
  /** folder access has to be granted again (after a reload the browser asks once more) */
  needsReconnect: boolean;
  dialogOpen: boolean;
  setJob(p: Partial<Job>): void;
}

export const useLibrary = create<LibState>((set) => ({
  roots: [], playlists: [], job: EMPTY_JOB, bgPaused: false, needsReconnect: false, dialogOpen: false,
  setJob: (p) => set((s) => ({ job: { ...s.job, ...p } })),
}));
